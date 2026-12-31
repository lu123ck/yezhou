import type { ToolContext, ToolOutput, Permit } from '@/core/tools/types';
import type { BuiltinToolName } from '@/shared/types';
import { parseSourceRef, type SourceDoc } from '@/core/content/sources';
import { checkPage, checkNetwork, redactLinks, type PageRead } from '@/core/content/pageRead';
import { searchDocs } from '@/core/content/search';
import { loadSettings, resolveModel } from '@/shared/settings';
import { LIMITS } from '@/shared/constants';
import { isPdfTab, pdfAttachment, readerId } from './address';
import { checkLocalAccess, type PdfSource } from './source';
import { readerTicket } from './session';
import { detailedPage, type PdfBlock, type PdfPage } from './document';
import { sentenceTargets } from './sentences';

export function pdfTarget(ctx: ToolContext, input: unknown) {
  const current = input == null || (typeof input === 'string' && /^(?:current|tab:current|当前页(?:面)?)$/i.test(input.trim()));
  const only = input == null && ctx.activeTabId == null && ctx.inputs?.length === 1 && ctx.inputs[0].kind === 'file' ? ctx.inputs[0] : undefined;
  const ref = parseSourceRef(only ? `file:${only.id}` : current ? ctx.activeTabId : input);
  if (ref?.kind === 'tab') {
    const tab = ctx.contextTabs.find(t => t.tabId === ref.tabId);
    if (tab && (isPdfTab(tab) || ctx.sources.pdf?.(`tab:${ref.tabId}`))) return `tab:${ref.tabId}`;
  }
  if (ref?.kind === 'file' && ctx.attachments.some(f => f.id === ref.id && pdfAttachment(f))) return `file:${ref.id}`;
}

export function pdfPage(ctx: ToolContext, id: string, tool: BuiltinToolName): PageRead | undefined {
  if (id.startsWith('file:')) return;
  const tab = ctx.contextTabs.find(t => `tab:${t.tabId}` === id);
  if (!tab) throw new Error('PDF 标签页超出本轮范围，仅限当前或本轮 @ 的 PDF。');
  return {tab,tool,approve:ctx.approve,liveOnly:ctx.liveOnly,
    checkNavigation(n) { ctx.targets?.assertUnchanged(n); ctx.checkNavigation?.(n); }};
}

export async function checkPdf(ctx: ToolContext, page: PageRead | undefined, tool: BuiltinToolName) {
  ctx.signal.throwIfAborted();
  if (ctx.settings.tools.disabled.includes(tool)) throw new Error('此读取工具已关闭。');
  if (page) {
    await checkPage(page,ctx.signal);
    if (readerId(page.tab.url)) {
      const ticket = await readerTicket(page.tab);
      if (ticket.original?.startsWith('file:')) await checkLocalAccess();
    } else if (page.tab.url.startsWith('file:')) await checkLocalAccess();
    else await checkNetwork(page,ctx.settings,ctx.signal);
  }
  const latest = await loadSettings();
  const now = resolveModel(latest), before = resolveModel(ctx.settings);
  if (!now?.model.tools || !before || latest.tools.disabled.includes(tool) || latest.tools.approvalMode !== ctx.settings.tools.approvalMode ||
      (!ctx.comparison && (now.provider.id !== before.provider.id || now.model.id !== before.model.id || now.provider.baseUrl !== before.provider.baseUrl)) ||
      (tool === 'screenshot' && (!now.model.vision || !ctx.vision || ctx.comparison))) throw new Error('模型或 PDF 读取设置已变化，本次读取已停止。');
  ctx.signal.throwIfAborted();
}

export async function pdfInput(ctx: ToolContext, input: unknown, tool: BuiltinToolName) {
  const id = pdfTarget(ctx,input);
  if (!id) throw new Error('PDF 来源无效。支持当前或本轮 @ 的 PDF 标签页、本会话的 PDF 附件，不支持文件路径。');
  const page = pdfPage(ctx,id,tool);
  const check = () => checkPdf(ctx,page,tool);
  await check();
  const source = await ctx.sources.openPdf(id,page,ctx.signal,!!page && ctx.refreshPages?.delete(page.tab.tabId));
  await check();
  return {source,id,check};
}

export function pdfNumber(n: unknown, pages: number) {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > pages) throw new Error(`PDF 页码应为 1–${pages} 的整数。`);
  return n;
}

// 只记录本轮实际交给模型的页和段，访问权限由来源和本轮授权限定。
export function seen(ctx: ToolContext, source: Pick<PdfSource,'tab'|'attachment'> & {book: {key:string}}, page: number, text = '', block?: string) {
  const id = source.tab?.tabId ?? source.attachment;
  if (id == null) return;
  const all: NonNullable<ToolContext['pdfSeen']> = ctx.pdfSeen ??= new Map();
  let pages = all.get(id);
  if (!pages) { pages = new Map(); all.set(id,pages); }
  const rows = pages.get(page) ?? [];
  if (!rows.some(r => r.block === block && r.text === text)) rows.push({key:source.book.key,text,block});
  pages.set(page,rows);
}

export function blockText(source: PdfSource, b: PdfBlock) {
  return source.tab ? redactLinks(b.text,source.tab.url) : b.text;
}

/** 按句阅读与 QuickJS 共用同一份可写目标。脱敏改变偏移时不从原串再切回内容。 */
export function pdfTextBlock(source: PdfSource, block: PdfBlock) {
  const text = blockText(source,block);
  const parts = text === block.text ? sentenceTargets(block) : [];
  const spans = text === block.text ? block.math ?? [] : [];
  const math = spans.map(({start,end}) => text.slice(start,end));
  let cursor = 0;
  const sentences = parts.map(s => {
    const formulas: string[] = [];
    while (cursor < spans.length && spans[cursor].start < s.end) {
      if (spans[cursor].start >= s.start && spans[cursor].end <= s.end) formulas.push(math[cursor]);
      cursor++;
    }
    return { ...s, text:source.tab ? redactLinks(s.text,source.tab.url) : s.text, ...(formulas.length && {math:formulas}) };
  });
  return {id:block.id,box:block.box,text,sentences,...(math.length && {math})};
}

// 取四位小数，右/下边界贴页时避免分别四舍五入导致坐标越界。
export function pdfAreas(page: PdfPage, limit = 12) {
  const clipped = (boxes?: number[][]) => boxes?.slice(0,limit).map(box => {
    const [x,y,w,h] = box.map(n => +n.toFixed(4));
    return [x,y,x+w > 100 ? +(100-x).toFixed(4) : w,y+h > 100 ? +(100-y).toFixed(4) : h];
  });
  return {images:clipped(page.images),displayMath:clipped(page.displayMath)};
}

function inlineMath(math?: string[]) {
  return math?.length ? `[${math.map((m,i) => `{{${i+1}}}=${JSON.stringify(m)}`).join('；')}] ` : '';
}

function readRows(source: PdfSource, block: PdfBlock, split: boolean) {
  const id = block.id, prefix = `[${id} ${block.box.map(x=>+x.toFixed(2)).join(',')}] `;
  if (!split) return [{id,prefix,text:blockText(source,block)}];
  const {text,sentences,math} = pdfTextBlock(source,block);
  if (!sentences.length) return [{id,prefix:prefix+inlineMath(math),text}];
  return sentences.map((s,i) => ({id,prefix:`${i ? '' : prefix}[${s.id}${s.reliable ? '' : ' 片段'}] ${inlineMath(s.math)}`,text:s.text}));
}

export async function pdfOutline(ctx: ToolContext, input: unknown): Promise<ToolOutput> {
  const {source,id,check} = await pdfInput(ctx,input,'get_outline');
  const {book,title,tab} = source;
  const headings = (await book.outline().catch(()=>[])).slice(0,100).map(({page,title}) => ({page,title:tab ? redactLinks(title,tab.url).slice(0,120) : title.slice(0,120)}));
  const first = await book.page(1).catch(()=>undefined);
  const text = first?.blocks.map(b=>blockText(source,b)).join('\n') ?? '';
  const preview = text.slice(0,1300);
  await check();
  if (preview) seen(ctx,source,1,preview);
  return {text:JSON.stringify({id,title,summary:`PDF · ${book.pages} 页`,meta:{type:'pdf',pages:book.pages},headings,
    preview,previewPage:1,previewTruncated:preview.length<text.length}),
    ui:{kind:'page',source:id,title,scope:`PDF · ${book.pages} 页`}};
}

export function pageNumbers(start: unknown, end: unknown, total: number) {
  const a = pdfNumber(start,total), b = end === undefined ? a : pdfNumber(end,total);
  if (b < a || b-a >= 10) throw new Error('起始页须小于或等于结束页，每批最多 10 页。');
  return Array.from({length:b-a+1},(_,i)=>a+i);
}

export async function pdfRead(ctx: ToolContext, args: Record<string,unknown>): Promise<ToolOutput> {
  if (args.startLine != null || args.lineCount != null) throw new Error('按页阅读使用 page、endPage 和页内 offset，与行号参数互斥。');
  if (args.sentences !== undefined && typeof args.sentences !== 'boolean') throw new Error('sentences 为布尔值，true 表示按句读取指定页。');
  const split = args.sentences === true;
  const {source,id,check} = await pdfInput(ctx,args.source,'read_content');
  const {book,title} = source;
  const numbers = pageNumbers(args.page,args.endPage,book.pages);
  const limit = args.length === undefined ? LIMITS.defaultReadLength : args.length;
  const offset = args.offset ?? 0;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('阅读长度须为正整数，页内偏移从 0 开始。');
  }
  let content = '', nextPage: number | undefined, nextOffset = 0;
  const range: {page:number; block?:string; text:string}[] = [];
  const pdfRanges: {page:number; start:number; end:number}[] = [];
  const cap = Math.min(limit,LIMITS.maxReadLength);
  for (const n of numbers) {
    ctx.signal.throwIfAborted();
    const header = `## 第 ${n} 页\n`;
    if (content.length && content.length+header.length >= cap) { nextPage = n; break; }
    const page = await (split ? detailedPage(book,n) : book.page(n));
    if (page.page !== n) throw new Error('PDF 原文页与请求页码不匹配。');
    const start = numbers[0] === n ? offset : 0;
    const rows = page.blocks.flatMap(b=>readRows(source,b,split));
    const lines = rows.map(b=>`${b.prefix}${b.text}\n`);
    if (!lines.length) lines.push('（本页没有可提取的文字）\n');
    const areas = split ? pdfAreas(page) : undefined;
    const positions = areas?.images?.length || areas?.displayMath?.length ? `第 ${n} 页（图与独立公式，各前 12）：${JSON.stringify(areas)}\n` : '';
    const text = positions + lines.join('');
    if (start >= text.length && start !== 0) throw new Error('页内偏移超出范围。');
    const size = Math.max(1,cap-content.length-header.length);
    let part = text.slice(start,start+size).replace(/[\uD800-\uDBFF]$/,'') || text.slice(start,start+2);
    // 能在完整句处分页时，不把下一条的编号和正文分给两轮。
    if (split && start+part.length<text.length && part.lastIndexOf('\n')>0) part=part.slice(0,part.lastIndexOf('\n')+1);
    const base = content.length+header.length;
    if (!split || !rows.length || start+part.length <= positions.length) pdfRanges.push({page:n,start:base,end:base+(split ? 0 : part.length)});
    content += header+part;
    if (start+part.length <= positions.length) range.push({page:n,text:''});
    let cursor = positions.length;
    for (const [i,line] of lines.entries()) {
      const end = cursor+line.length;
      if (end > start && cursor < start+part.length) {
        // 段号和矩形仅用于定位。已读文字取原文与返回范围的交集，空页只记录页码。
        const raw = rows[i]?.text ?? '', from = end-1-raw.length;
        const read = raw.slice(Math.max(0,start-from),Math.max(0,start+part.length-from));
        range.push({page:n,block:rows[i]?.id,text:read});
        if (split && rows[i]) {
          const offset = base+Math.min(part.length,Math.max(0,from-start));
          pdfRanges.push({page:n,start:offset,end:offset+read.length});
        }
      }
      cursor = end;
    }
    if (start+part.length < text.length) { nextPage=n; nextOffset=start+part.length; break; }
  }
  await check();
  for (const r of range) seen(ctx,source,r.page,r.text,r.block);
  const first = numbers[0], last = range.at(-1)?.page ?? first;
  const label = `PDF · 第 ${first}${last !== first ? '–'+last : ''} 页`;
  return {text:JSON.stringify({id,title,page:first,endPage:last,pages:book.pages,scope:label,
    nextPage:nextPage ?? null,nextOffset:nextPage ? nextOffset : null,format:split
      ? '[段号 左,上,宽,高] [句子编号] 原文；坐标为整页百分比。block 为段号，sentence 为句子或片段编号，片段不参与联动。{{1}} 等是本句或本段的公式占位符。'
      : '[段号 左,上,宽,高] 原文；坐标为整页百分比。'})+'\n'+content,
    ui:{kind:'page',source:id,title,scope:label,total:content.length,pdfRanges}};
}

export function pdfSearch(docs: SourceDoc[], query: string, count: number): (import('@/core/content/search').SearchHit & {page?:number})[] {
  // 各页分别分块，避免跨页命中却把页码挂在上一页；返回偏移仍以整份文档为准。
  const mapping = new Map<string,{sourceId:string;page:number;offset:number}>();
  const parts = docs.flatMap(doc=>{
    const starts = doc.meta?.type === 'pdf' && Array.isArray(doc.meta.pageStarts) ? doc.meta.pageStarts as number[] : undefined;
    if (!starts) return [{sourceId:doc.id,text:doc.text}];
    return starts.map((offset,i)=>{
      const key = `${doc.id}\u0000${i}`;
      mapping.set(key,{sourceId:doc.id,page:i+1,offset});
      return {sourceId:key,text:doc.text.slice(offset,starts[i+1])};
    });
  });
  return searchDocs(parts,query,count).map(hit=>{
    const m = mapping.get(hit.sourceId);
    return m ? {...hit,page:m.page,sourceId:m.sourceId,start:hit.start+m.offset,end:hit.end+m.offset} : hit;
  });
}

export function notePdfResult(ctx:ToolContext, doc:SourceDoc, start:number,end:number) {
  const source = ctx.sources.pdf?.(doc.id);
  if (!source || !Array.isArray(doc.meta.pageStarts)) return;
  const starts = doc.meta.pageStarts as number[];
  for (const [i,offset] of starts.entries()) {
    const to = starts[i+1] ?? doc.text.length;
    if (to>start && offset<end) seen(ctx,source,i+1,doc.text.slice(Math.max(offset,start),Math.min(to,end)));
  }
}

export async function pdfCapture(ctx: ToolContext, a: Record<string,unknown>, permit: Permit): Promise<ToolOutput> {
  if (a.source != null && a.tabId != null || a.page !== undefined && a.pages !== undefined || a.fullPage) throw new Error('PDF 截图仅支持一个来源。source 与 tabId 互斥，page 与 pages 互斥，不支持 fullPage 滚动截图。');
  const crop = a.crop;
  if (crop !== undefined && (!Array.isArray(crop) || crop.length !== 4 || !Array.from(crop).every(Number.isFinite) || crop[0]<0 || crop[1]<0 || crop[2]<.1 || crop[3]<.1 || crop[0]+crop[2]>100 || crop[1]+crop[3]>100)) throw new Error('裁剪区域为 PDF 页面内的 [左,上,宽,高]，按整页百分比计算，宽高至少为 0.1%。');
  if (a.pages !== undefined && (!Array.isArray(a.pages) || !a.pages.length || a.pages.length > 4 || new Set(a.pages).size !== a.pages.length)) throw new Error('每次截取 1–4 个不同 PDF 页码。');
  const {source,id,check} = await pdfInput(ctx,a.source ?? a.tabId,'screenshot');
  const {book,title,tab} = source;
  const current = tab && ctx.pdfViews?.get(tab.tabId)?.page;
  if (a.pages === undefined && a.page === undefined && !current) throw new Error('缺少 PDF 页码（page 或 pages），当前没有可用的默认页码。');
  const numbers = Array.isArray(a.pages) ? a.pages : [a.page === undefined ? current : a.page];
  const pages = Array.from(numbers,n=>pdfNumber(n,book.pages));
  await permit(ctx,'read','发送 PDF 页面截图给视觉模型？',`${title} · 第 ${pages.join('、')} 页${crop ? '（局部）' : ''}\n本次只发送所选原页的图像，不含侧栏、批注和其他页面。`);
  await check();
  const images: string[] = [], sizes = [];
  const canvas = document.createElement('canvas');
  try {
    for (const page of pages) {
      await book.render(page,canvas,{width:pages.length > 1 ? 1240 : 1600,crop,signal:ctx.signal});
      sizes.push([canvas.width,canvas.height]);
      const data = canvas.toDataURL('image/jpeg',.91);
      if (!data.startsWith('data:image/jpeg;base64,') || data.length > 6000000) throw new Error('页面图像过大或 JPEG 编码失败。');
      images.push(data);
    }
  } finally { canvas.width=canvas.height=0; }
  await check();
  for (const page of pages) seen(ctx,source,page);
  return {text:JSON.stringify({id,title,pages,sizes,crop,description:`截图依次为 PDF 原件第 ${pages.join('、')} 页${crop?'的裁剪区域':''}。`}),images,
    ui:{kind:'images',images:[],caption:`PDF · 第 ${pages.join('、')} 页`}};
}
