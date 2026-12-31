import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { plainLabel, styleOf, type Style } from '@/core/workbench/dom';
import { checkedContent, MAX_BLOCK_TEXT, mergeContent, type ContentBlock } from '@/core/workbench/content';
import { itemId } from '@/core/workbench/program';
import { checkedScene, MAX_SCENES, sceneFor } from '@/core/workbench/scene';
import { detailedPage, type PdfBlock, type PdfBook, type PdfPage } from './document';
import { checkFigure, intersects } from './typography';
import { sentenceTargets, type PdfSentence } from './sentences';
import { discardStaleProofs } from './sheetStore';
import { mathProse } from './mathProse';
import { matchesParagraph, paragraphFor } from './paragraphs';
import { PDF_LIMITS, type PdfInput, type PdfLayer, type PdfMark, type PdfPatch } from './types';

export const emptyPdfLayer = (): PdfLayer => ({ items: [], layout: 'beside', theme: 'paper', revision: 0 });
const { maxItems, maxText, pageItems, pageText } = PDF_LIMITS;
const invalid = '本地 PDF 改动记录无效，未应用。';
export class PdfRevisionConflict extends Error {
  constructor() { super('PDF 阅读层版本已变化。'); }
}
const quota = '本机保存 PDF 改动的空间不足（上限 128 MiB）。';
const badBlock = '段号与原页不符。';
const badSentence = '句子编号与页码或段落不符。';
const mixed = '同一段的整段译文与逐句译文互斥。由整段改为逐句时，原组同一批次须包含该段所有句子和片段的译文。';

function fields(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Object.keys(value).some(k => !keys.includes(k))) {
    throw new Error(`PDF 改动只接受 ${keys.join('、')}。`);
  }
}
function options({ layout, theme }: PdfPatch) {
  if (layout !== undefined && !['beside','paragraph','replace'].includes(layout)) throw new Error('layout 的取值为 beside、paragraph 或 replace。');
  if (theme !== undefined && !['paper','sage','dark'].includes(theme)) throw new Error('theme 的取值为 paper、sage 或 dark。');
  return { ...(layout && { layout }), ...(theme && { theme }) };
}
function idOf(value: unknown) {
  if (typeof value !== 'string' || !itemId.test(value)) throw new Error('PDF 改动的 id 格式无效。');
  return value;
}
function groupOf(value: unknown) { return plainLabel(value, 40, 'PDF 操作组名'); }
function prose(value: unknown, max: number, name: string) {
  if (typeof value !== 'string' || value.length > max || !value.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(value)) {
    throw new Error(`${name}需要 1–${max} 个普通字符，可分行。`);
  }
  return value.trim().replace(/\r\n?/g, '\n');
}
function boxOf(value: unknown) {
  const error = 'box 使用整页内 [左,上,宽,高] 百分比，范围 0–100，宽高必须为正。';
  if (!Array.isArray(value) || value.length !== 4) throw new Error(error);
  const [x,y,w,h] = value;
  if (![x,y,w,h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x+w > 100 || y+h > 100) throw new Error(error);
  return [x,y,w,h] as number[];
}
// 网页 CSS 可定位、分层，阅读器只把排印属性直接交给正文。新增容器可另设边框和宽度。
const readingKeys = new Set(['fontSize','fontFamily','fontWeight','fontStyle','lineHeight','letterSpacing','wordSpacing',
  'color','backgroundColor','textAlign','whiteSpace','overflowWrap','maxWidth','marginInline','userSelect',
  'textDecorationLine','textDecorationColor','borderRadius','paddingBlock','paddingInline']);
const contentKeys = new Set(['border','borderLeft','marginBlock','width']);
function readingStyle(style: Style, content = false) {
  for (const [k,v] of Object.entries(style)) {
    if (!(readingKeys.has(k) || content && contentKeys.has(k)) || k==='userSelect' && !['text','auto'].includes(v) ||
        k==='marginInline' && v!=='auto' || k==='marginBlock' && !/^(?:0|\d*\.?\d+(?:px|em|rem|%))$/.test(v)) {
      throw new Error(`PDF 阅读样式不支持此属性或取值：${k.slice(0,40)}。`);
    }
  }
  // inspect 分段返回正文时，仍须能在同一批带上两处样式。
  if (JSON.stringify(style).length>2048) throw new Error('每处 PDF 阅读样式最多 2048 个字符。');
  return style;
}
function hasEffect(item: PdfInput) {
  return !!(item.translation || item.note || item.highlight || item.button || item.scene || item.figure || item.style || item.content);
}
const itemFields = ['id','page','block','sentence','box','figure','translation','prose','paragraph','note','tag','style','content','highlight','button','scene'];
function checkedInput(raw: PdfInput, pages: number, stored = false): PdfInput {
  fields(raw, stored ? [...itemFields,'group'] : itemFields);
  const { page, block, sentence, box, figure, id, translation, note, highlight, button, scene } = raw;
  if (!Number.isSafeInteger(page) || page < 1 || page > pages) throw new Error(`PDF 页码须为 1–${pages} 的整数。`);
  const item: PdfInput = { page };
  if (id !== undefined) item.id = idOf(id);
  if (figure !== undefined) {
    if (Object.keys(raw).some(k => !['page','id','figure','group'].includes(k))) throw new Error('插图调整项仅支持 figure、page 和可选 id。');
    fields(figure,['source','destination']);
    item.figure = { source: boxOf(figure.source), destination: boxOf(figure.destination) };
    return item;
  }
  if (sentence !== undefined) {
    const match = typeof sentence === 'string' && /^(p[1-9]\d{0,15}b[1-9]\d{0,5})s[1-9]\d{0,5}$/.exec(sentence);
    if (!match || !match[1].startsWith(`p${page}b`) || (block !== undefined && block !== match[1])) throw new Error(badSentence);
    item.block = match[1];
    item.sentence = sentence;
  } else if (block !== undefined) {
    if (typeof block !== 'string' || !/^p[1-9]\d{0,15}b[1-9]\d{0,5}$/.test(block) || !block.startsWith(`p${page}b`)) throw new Error(badBlock);
    item.block = block;
  }
  if (box !== undefined) {
    if (item.block) throw new Error('box 与文字定位字段 block、sentence 互斥。');
    item.box = boxOf(box);
  }
  if (translation !== undefined) item.translation = prose(translation, MAX_BLOCK_TEXT, '每段译文');
  if (raw.prose!==undefined) {
    if (raw.prose!==true || !item.translation || !item.block || sentence || /[\n{}]/.test(item.translation) ||
        item.translation.split('\t').some(cell=>!cell.trim())) throw new Error(invalid);
    item.prose=true;
  }
  if (raw.paragraph!==undefined) {
    if (typeof raw.paragraph!=='string' || !/^[a-z0-9]{1,8}$/.test(raw.paragraph) || !item.block || sentence ||
        !item.translation || item.prose || /[\n\t]/.test(item.translation)) throw new Error(invalid);
    item.paragraph=raw.paragraph;
  }
  if (note !== undefined) item.note = prose(note, PDF_LIMITS.note, '笔记');
  if (raw.tag !== undefined) {
    if (!item.note && !button) throw new Error('tag 依赖 note 或 button。');
    item.tag = plainLabel(raw.tag, 20, '笔记类别');
  }
  if (raw.style !== undefined) item.style = readingStyle(styleOf(raw.style));
  if (raw.content !== undefined) {
    // 只认文字正文，不走网页 HTML 的解析和命名替换。增量未指定位置时沿用原项。
    fields(raw.content,['text','placement','style']);
    if (typeof raw.content.text==='string' && raw.content.text.length>MAX_BLOCK_TEXT) throw new Error(`每段 PDF 正文最多 ${MAX_BLOCK_TEXT} 个字符。`);
    item.content = checkedContent(raw.content) as ContentBlock;
    if (item.content.style) readingStyle(item.content.style,true);
    if (stored) item.content.placement ??= 'after';
  }
  if (highlight !== undefined) {
    if (typeof highlight !== 'string' || !/^#[a-f\d]{6}$/i.test(highlight)) throw new Error('高亮色格式为 #RRGGBB。');
    item.highlight = highlight;
  }
  if (button !== undefined) {
    fields(button, ['label','info']);
    item.button = { label: plainLabel(button.label, 80, '按钮文字'), info: prose(button.info, 2000, '按钮说明') };
  }
  if (scene !== undefined) {
    item.scene = checkedScene(scene, !stored);
    if (stored && (!item.scene.title || item.scene.placement !== 'overlay')) throw new Error(invalid);
    if (item.scene.placement && item.scene.placement !== 'overlay') throw new Error('PDF 演示仅支持 overlay（叠加在原图上）。');
  }
  if (!hasEffect(item)) throw new Error('每项至少需要译文、笔记、样式、内容、高亮、按钮、演示或插图调整。');
  return item;
}
function target({ page, block, sentence, box, figure, paragraph }: PdfInput) {
  if (paragraph) return `${block}q${paragraph}`;
  if (figure) return `figure:${page}:${figure.source.join(',')}`;
  return sentence ?? block ?? `${page}:${box?.join(',') ?? ''}`;
}
function chars(item: PdfInput) {
  return (item.translation?.length ?? 0) + (item.note?.length ?? 0) + (item.button ? item.button.label.length + item.button.info.length : 0)
    + (item.tag?.length ?? 0) + (item.content?.text.length ?? 0)
    + (item.style ? JSON.stringify(item.style).length : 0) + (item.content?.style ? JSON.stringify(item.content.style).length : 0)
    + (item.scene ? JSON.stringify(item.scene).length : 0);
}

// 读回和写入共用白名单，重新生成普通数据，不重放操作或保留脚本、路径、原文等附加字段。
export function checkedPdfLayer(value: unknown, pages = Number.MAX_SAFE_INTEGER): PdfLayer {
  fields(value, ['items','layout','theme','revision']);
  const layer = value as PdfLayer;
  if (!Number.isSafeInteger(layer.revision) || layer.revision < 0 || !Array.isArray(layer.items) || !layer.theme || !layer.layout) throw new Error(invalid);
  options(layer);
  if (layer.items.length > maxItems) throw new Error(`每份 PDF 最多保留 ${maxItems} 项改动。`);
  const ids = new Set<string>(), owned = new Set<string>(), exclusive = new Set<string>(), bySentence = new Set<string>();
  const usage = new Map<number, { count: number; text: number; figures: NonNullable<PdfMark['figure']>[] }>();
  const mode=new Map<number,boolean>();
  const items: PdfMark[] = [];
  let total = 0, scenes = 0;
  for (const raw of layer.items) {
    const { scene, ...item } = checkedInput(raw, pages, true);
    const id = idOf(item.id), group = groupOf(raw.group), key = target(item), owner = `${key}:${group}`;
    if (ids.has(id) || owned.has(owner)) throw new Error(invalid);
    ids.add(id); owned.add(owner);
    if (item.translation && item.block) {
      if (mode.has(item.page) && mode.get(item.page)!==!!item.paragraph) throw new Error('每页仅支持一套译文，分栏译段与普通段句译文互斥。');
      mode.set(item.page,!!item.paragraph);
    }
    if (item.figure || item.translation) {
      if (exclusive.has(key)) throw new Error(item.figure ? '此处已有另一组插图调整。' : invalid);
      if (item.block && !item.paragraph && (item.sentence ? exclusive.has(item.block) : bySentence.has(item.block))) throw new Error(mixed);
      if (item.sentence) bySentence.add(item.block!);
      exclusive.add(key);
    }
    if (scene && ++scenes > MAX_SCENES) throw new Error(`每份 PDF 最多保留 ${MAX_SCENES} 个演示。`);
    const mark: PdfMark = { ...item, id, group, ...(scene && { scene: sceneFor(scene, true) }) };
    let page = usage.get(mark.page);
    if (!page) {
      page = {count:0,text:0,figures:[]};
      usage.set(mark.page,page);
    }
    const size = chars(mark);
    if (++page.count > pageItems || (page.text += size) > pageText) throw new Error(`第 ${mark.page} 页最多保留 ${pageItems} 项、40 万字符。`);
    const figure = mark.figure;
    if (figure) {
      if (page.figures.some(f => intersects(f.source,figure.source) || intersects(f.destination,figure.destination))) {
        throw new Error('本页插图的原始选框或目标位置有重叠。');
      }
      page.figures.push(figure);
    }
    if ((total += size) > maxText) throw new Error('每份 PDF 最多保留 600 万字符。');
    items.push(mark);
  }
  return { items, layout: layer.layout, theme: layer.theme, revision: layer.revision };
}

export function checkedPdfPatch(value: unknown, pages: number): PdfPatch {
  fields(value, ['layout','theme','group','items','remove','clear']);
  const patch = value as PdfPatch;
  if (patch.clear !== undefined || patch.remove !== undefined) {
    if (Object.keys(patch).length !== 1) throw new Error('撤销或清除 PDF 改动各自独立，与其他操作互斥。');
    if (patch.clear === true) return { clear: true };
    if (!patch.remove) throw new Error('清除全部改动的参数为 clear:true。');
    fields(patch.remove, ['group','id']);
    const { group, id } = patch.remove;
    return { remove: { group: groupOf(group), ...(id !== undefined && { id: idOf(id) }) } };
  }
  const out: PdfPatch = options(patch);
  if (patch.items !== undefined || patch.group !== undefined) {
    out.group = groupOf(patch.group);
    if (!Array.isArray(patch.items) || !patch.items.length || patch.items.length > maxItems) throw new Error(`每批 PDF 改动需要 1–${maxItems} 项。`);
    const text = new Map<number,number>();
    let scenes = 0, total = 0;
    out.items = Array.from(patch.items, raw => {
      const item = checkedInput(raw, pages);
      if (item.scene && ++scenes > MAX_SCENES) throw new Error(`每批 PDF 改动最多 ${MAX_SCENES} 个演示。`);
      const size = chars(item), count = (text.get(item.page) ?? 0) + size;
      if (count > pageText || (total += size) > maxText) throw new Error('每页 PDF 改动最多 40 万字符，整份最多 600 万字符。');
      text.set(item.page,count);
      return item;
    });
  }
  if (!Object.keys(out).length) throw new Error('缺少 PDF 改动、排版或主题。');
  return out;
}

const normalized = (text: string) => text.trim().replace(/\s+/g, ' ');
const hasFormula = (item: PdfInput) => !!item.translation && /\{\{\d+\}\}/.test(item.translation);
// 不强制使用占位符。若使用，编号仅相对于这句或这段，原式直写可以跳过编号。
function checkFormulas(translation: string, block: PdfBlock, part?: PdfSentence) {
  const count = block.math?.filter(m => !part || (m.start >= part.start && m.end <= part.end)).length ?? 0;
  let previous = 0;
  for (const match of translation.matchAll(/\{\{(\d+)\}\}/g)) {
    const index = Number(match[1]);
    if (index <= previous || index > count || match[1] !== String(index)) throw new Error('公式占位符按原文顺序编号为 {{1}}、{{2}} 等，每个编号最多出现一次。');
    previous = index;
  }
}

// 只查本批涉及的页；逐页处理，不把整本书的文字层留在内存里。
async function resolveTargets(book: PdfBook, patches: PdfPatch[], previous: PdfLayer, baseline?: PdfLayer) {
  const groups = new Map<PdfInput,string>();
  const ids = new Map(previous.items.map(item => [item.id, item]));
  const paragraphs = new Map<string, PdfMark>();
  for (const item of previous.items) {
    if (item.block && item.translation && !item.sentence && !item.paragraph) paragraphs.set(item.block,item);
  }
  const replaced = new Set<string>();
  const pages = new Map<number, PdfInput[]>();
  for (const patch of patches) for (const item of patch.items ?? []) {
    groups.set(item,patch.group!);
    if (item.id) {
      const old = ids.get(item.id);
      if (!old && baseline?.items.some(m=>m.id===item.id)) throw targetChanged(item.page);
      if (!old || old.group !== patch.group || old.page !== item.page) throw new Error('id 与原组或页码不匹配。');
      if (old.paragraph) {
        if (item.paragraph && item.paragraph!==old.paragraph) throw new Error(badBlock);
        item.paragraph=old.paragraph;
      }
      if (old.figure || item.figure) {
        if (target(old) !== target(item)) throw new Error('插图更新的 figure.source 与原选框不符，仅 destination 可变。');
      } else if (!item.box && !item.block) {
        if (old.block) item.block = old.block;
        if (old.sentence) item.sentence = old.sentence;
        if (old.box) item.box = old.box;
        // 只改同一 id 的展示或批注时，沿用已保存的锚点；不因重排、重拆句而改挂或阻止编辑。
        if (!item.translation) continue;
      }
    }
    if (!item.block && !item.box && !item.translation && !item.figure) continue;
    if (!pages.has(item.page)) pages.set(item.page, []);
    pages.get(item.page)!.push(item);
  }
  for (const [n, items] of pages) {
    const detailed = items.some(i => i.sentence || i.figure || i.prose || i.paragraph || hasFormula(i) || i.id && ids.get(i.id)?.prose);
    const page: PdfPage = await (detailed ? detailedPage(book,n) : book.page(n)).catch(error => {
      // 已能按页看图时，文字层超限也不应阻止用截图坐标作标注；段号仍需严格核实。
      if (error instanceof RangeError && items.every(item => !item.block)) return {page:n,width:0,height:0,blocks:[]};
      throw error;
    });
    if (page.page !== n) throw new Error(badBlock);
    const blocks = new Map(page.blocks.map(b => [b.id, b]));
    const sentences = new Map<string, PdfSentence[]>();
    let whole: string | undefined;
    for (const item of items) {
      if (item.figure) {
        const issue = checkFigure(page,item.figure);
        if (issue) throw new Error(issue);
        continue;
      }
      const box = item.box;
      if (box) {
        // 重排的表、图和合并段保留自己的选框，邻近文字行另有段号。
        const old=item.id && ids.get(item.id);
        const keep=old ? !!old.box : !!(item.style || item.content) && !item.translation;
        if (!keep && box.join(',')==='0,0,100,100') delete item.box;
        else if (!keep) {
          const match=page.blocks.find(b=>b.box.every((v,i)=>Math.abs(v-box[i])<.05));
          if (match) {item.block=match.id;delete item.box;}
        }
      }
      // 旧版错栏目标只在已保存的 id 与原段号同时匹配时参与校订。
      const block = item.block ? blocks.get(item.block) ?? (item.id && ids.get(item.id)?.block===item.block ? page.legacyBlocks?.find(b=>b.id===item.block) : undefined) : undefined;
      if (item.block && !block) throw new Error(badBlock);
      if (item.id && target(ids.get(item.id)!) !== target(item)) throw new Error('更新目标与原句子编号、段号或选框不符。');
      let part: PdfSentence | undefined;
      if (item.sentence && block) {
        let parts = sentences.get(block.id);
        if (!parts) {
          parts = sentenceTargets(block);
          sentences.set(block.id,parts);
        }
        part = parts[Number(item.sentence.slice(block.id.length+1))-1];
        if (part?.id !== item.sentence) throw new Error(badSentence);
      }
      if (item.paragraph) {
        const p=paragraphFor(page,item);
        if (!p || item.translation && !matchesParagraph(p,item.translation)) throw new Error('译段与原页不对应，每个原公式编号须保留一次。');
        continue;
      }
      if (item.translation && (item.prose || item.id && ids.get(item.id)?.prose)) {
        const parts=block && mathProse(page).get(block.id);
        const cells=item.translation.split('\t');
        if (!parts?.length || cells.length!==parts.length || cells.some(c=>!c.trim() || /[{}\n]/.test(c))) {
          throw new Error('公式间的正文片段格式不符。片段数与原文一致，以制表符分隔，数学符号由原件提供。');
        }
        item.prose=true;
      }
      if (item.translation && !item.box) {
        const source = block ? normalized(block.text) : (whole ??= normalized(page.blocks.map(b => b.text).join(' ')));
        const text = normalized(item.translation);
        if (text === source || (part && block && (text === normalized(part.text) || text === normalized(block.text.slice(part.start,part.end))))) delete item.translation;
        else if (block && hasFormula(item)) checkFormulas(item.translation,block,part);
        if (!item.translation) delete item.prose;
      }
    }
    // 必须同组、同批且每个句号都有实际译文，才能安全移除旧整段译文；不拆、不猜旧译文。
    const translated = new Map<string,Set<string>>();
    for (const item of items) if (item.translation) {
      const key=target(item),owners=translated.get(key) ?? new Set<string>();
      owners.add(groups.get(item)!);
      translated.set(key,owners);
    }
    for (const [block, parts] of sentences) {
      const old = paragraphs.get(block);
      if (!old || !parts.some(s => translated.has(s.id))) continue;
      if (translated.has(block) || !parts.every(s => {
        const owners=translated.get(s.id);
        return owners?.size===1 && owners.has(old.group);
      })) throw new Error(mixed);
      replaced.add(old.id);
    }
  }
  return replaced;
}

function apply(previous: PdfLayer, patches: PdfPatch[], replaced: Set<string>): PdfLayer {
  if (patches[0].clear) return { ...emptyPdfLayer(), revision: previous.revision };
  const { remove } = patches[0];
  if (remove) {
    const items = previous.items.filter(item => item.group !== remove.group || (remove.id && item.id !== remove.id));
    if (items.length === previous.items.length) throw new Error('未找到对应组或改动。');
    return { ...previous, items, layout: items.length ? previous.layout : 'beside' };
  }
  const next = { ...previous };
  for (const change of patches) Object.assign(next,options(change));
  if (!patches.some(p=>p.items)) return next;
  const owned = new Map<string, PdfMark>(), translations = new Map<string, PdfMark>();
  const items = new Map<string, PdfMark>();
  for (const item of previous.items) {
    items.set(item.id, item);
    owned.set(`${target(item)}:${item.group}`, item);
    if (item.translation) translations.set(target(item), item);
  }
  for (const patch of patches) for (const { scene, ...item } of patch.items ?? []) {
    const group = patch.group!, key = target(item), owner = `${key}:${group}`;
    const old = owned.get(owner), other = translations.get(key);
    if (other && other.group !== group && item.translation) {
      if (normalized(item.translation) !== normalized(other.translation!)) throw new Error('此处已有另一组译文。');
      delete item.translation;
      if (item.paragraph && (scene || hasEffect(item))) throw new Error('此译段已有标记，组名或 id 不匹配。');
    }
    if (!scene && !hasEffect(item)) continue;
    const id = old?.id ?? crypto.randomUUID().replace(/-/g,'').slice(0,24);
    const mark: PdfMark = { ...old, ...item, id, group };
    if (old?.prose && item.translation && !item.prose) {
      if (old.translation!.split('\t').length!==item.translation.split('\t').length || /[{}\n]/.test(item.translation) ||
          item.translation.split('\t').some(cell=>!cell.trim())) {
        throw new Error('公式间的正文片段格式不符。片段数与原译文一致，以制表符分隔。');
      }
    }
    if (item.style) mark.style = { ...old?.style, ...item.style };
    if (item.content) mark.content = mergeContent(old?.content, item.content);
    if (scene) mark.scene = sceneFor({ ...old?.scene, ...scene }, true);
    items.set(id, mark); owned.set(owner, mark);
    if (mark.translation) translations.set(key,mark);
  }
  for (const id of replaced) {
    const { translation, prose, ...rest } = items.get(id)!;
    if (hasEffect(rest)) items.set(id,rest);
    else items.delete(id);
  }
  return { ...next, items: [...items.values()] };
}

// 索引只保留版本和字节数。清空后版本继续递增，用于识别旧窗口的过期写入。
interface Layers extends DBSchema {
  layers: { key: string; value: PdfLayer };
  sizes: { key: string; value: { revision: number; bytes: number } };
}
let connection: Promise<IDBPDatabase<Layers>> | undefined;
function database() {
  return connection ??= openDB<Layers>('yezhou-pdf', 1, {
    upgrade(db) { db.createObjectStore('layers'); db.createObjectStore('sizes'); },
    terminated() { connection = undefined; },
  }).catch(error => { connection = undefined; throw error; });
}
function keyOf(key: string) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new Error('PDF 内容标识无效。');
  return key;
}
function storageError(error: unknown): never {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') throw new Error(quota);
  throw new Error('本机 PDF 改动读写失败。');
}
export async function readPdfLayer(key: string): Promise<PdfLayer> {
  keyOf(key);
  const raw = await database().then(db => db.get('layers', key)).catch(storageError);
  if (raw === undefined) return emptyPdfLayer();
  try { return checkedPdfLayer(raw); } catch { throw new Error(invalid); }
}

function targetChanged(page:number) {
  return new Error(`第 ${page} 页的目标内容已修改或撤销，整批未写入。`);
}

// 比较实际写入的原件目标，不把同一文档的其他变化当冲突。此处的 box 已按原件归一到真实段号。
function checkTargets(base:PdfLayer, current:PdfLayer, patches:PdfPatch[]) {
  const targets=new Set<string>(),whole=new Set<string>(),parts=new Set<string>(),translated=new Set<string>();
  const {clear,remove}=patches[0];
  for (const patch of patches) {
    for (const k of ['theme','layout'] as const) {
      if ((clear || patch[k]!==undefined && patch[k]!==current[k]) && current[k]!==base[k]) {
        throw new Error('PDF 主题或阅读模式已更改，已保留最新设置。');
      }
    }
    for (const item of patch.items ?? []) {
      const key=target(item);
      targets.add(`${key}:${patch.group}`);
      if (item.figure || item.translation) translated.add(key);
      if (item.translation && item.block && !item.paragraph) (item.sentence ? parts : whole).add(item.block);
    }
  }
  const relevant=(m:PdfMark)=>clear || remove && m.group===remove.group && (!remove.id || m.id===remove.id) ||
    targets.has(`${target(m)}:${m.group}`) || (m.figure || m.translation) && translated.has(target(m)) ||
    m.translation && m.block && !m.paragraph && (m.sentence ? whole : parts).has(m.block);
  const old=new Map(base.items.filter(relevant).map(m=>[m.id,m]));
  for (const item of current.items) if (relevant(item)) {
    const known=old.get(item.id);
    if (!known || known!==item && JSON.stringify(known)!==JSON.stringify(item)) throw targetChanged(item.page);
    old.delete(item.id);
  }
  for (const m of old.values()) throw targetChanged(m.page);
}

export async function changePdfLayer(book: PdfBook, expectedRevision: number, patch: PdfPatch | PdfPatch[], check?: () => Promise<void>, baseline?:PdfLayer): Promise<PdfLayer> {
  const key = keyOf(book.key);
  const changes = (Array.isArray(patch) ? patch : [patch]).map(p=>checkedPdfPatch(p, book.pages));
  if (!changes.length || changes.length>1 && changes.some(p=>p.clear || p.remove)) throw new Error('撤销或清除 PDF 改动各自独立，与其他操作互斥。');
  const previous = await readPdfLayer(key);
  if (previous.revision !== expectedRevision) throw new PdfRevisionConflict();
  if (previous.items.some(item => item.page > book.pages)) throw new Error(invalid);
  const replaced = await resolveTargets(book, changes, previous, baseline);
  if (baseline) checkTargets(baseline,previous,changes);
  const candidate = apply(previous, changes, replaced);
  const next = checkedPdfLayer(candidate, book.pages);
  // apply 复用未改动的项。只比较本批可能变动的内容，不为判重重复序列化整本书。
  const changed = next.theme !== previous.theme || next.layout !== previous.layout || next.items.length !== previous.items.length
    || candidate.items.some((item, i) => item !== previous.items[i] && JSON.stringify(next.items[i]) !== JSON.stringify(previous.items[i]));
  if (changed) next.revision++;
  if (!Number.isSafeInteger(next.revision)) throw new Error(invalid);
  const bytes = changed ? new TextEncoder().encode(JSON.stringify(next)).length : 0;
  const db = await database();
  // 解析原文、授权检查在事务外完成。事务内以同步写入的版本作比较交换，不跨 await 等待外部任务。
  await check?.();
  try {
    const tx = db.transaction(['layers','sizes'], 'readwrite');
    const sizes = tx.objectStore('sizes');
    async function commit() {
      const current = await sizes.get(key);
      if ((current?.revision ?? 0) !== expectedRevision) throw new PdfRevisionConflict();
      if (!changed) return;
      const total = (await sizes.getAll()).reduce((n, entry) => n + entry.bytes, bytes - (current?.bytes ?? 0));
      if (!Number.isSafeInteger(total) || total > 128 * 1024 * 1024) throw new Error(quota);
      await Promise.all([tx.objectStore('layers').put(next, key), sizes.put({ bytes, revision: next.revision }, key)]);
    }
    await Promise.all([commit(), tx.done]);
    // 阅读层提交成功后再清理失效校订稿。清理失败时仍返回已提交的结果。
    if (changed && candidate.items!==previous.items && typeof indexedDB!=='undefined') {
      await discardStaleProofs(book,previous.items,candidate.items).catch(()=>{});
    }
    return changed ? next : previous;
  } catch (error) {
    if (error instanceof DOMException) storageError(error);
    throw error;
  }
}
