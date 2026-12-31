import { plainLabel } from '@/core/workbench/dom';
import { PDF_LIMITS, type PdfInput, type PdfLayer, type PdfMark, type PdfPatch } from './types';

type Row = Record<string,unknown>;
const object=(v:unknown):v is Row=>!!v && typeof v==='object' && !Array.isArray(v);
const blank=(v:unknown)=>v==null || typeof v==='string' && !v.trim();
const effects=['translation','note','highlight','button','scene','figure','style','content'];
const fields=['page','block','sentence','box','id','paragraph','prose','tag',...effects];
const emptyStyle=(v:unknown)=>blank(v) || object(v) && !Object.keys(v).length;

// 只处理调用格式。真正的目标归一化、内容检查和容量核对仍在阅读层进行。
export function pdfChanges(raw:unknown[],layer:PdfLayer,script:boolean) {
  const patches:PdfPatch[]=[],ids=new Map(layer.items.map(m=>[m.id,m]));
  let skipped=0,count=0;
  const settings:PdfPatch={};
  for (const action of raw) {
    if (!object(action)) throw new Error('PDF 修改参数格式为 pdf.apply(组名,项目数组)，与网页命令互斥。');
    if (!script && ('remove' in action || 'clear' in action)) {
      patches.push(action as PdfPatch);
      continue;
    }
    if (Object.keys(action).some(k=>!['group','items','layout','theme'].includes(k))) {
      throw new Error('pdf.apply 仅支持阅读层的 group、items、layout、theme。');
    }
    if (action.layout!==undefined) {
      if (action.layout!=='beside' && action.layout!=='replace') throw new Error('layout 的取值为 beside（对照）或 replace（译文）。');
      settings.layout=action.layout;
    }
    if (action.theme!==undefined) {
      if (action.theme!=='paper' && action.theme!=='sage' && action.theme!=='dark') throw new Error('theme 的取值为 paper、sage 或 dark。');
      settings.theme=action.theme;
    }
    if (action.items===undefined && !('group' in action)) {
      if (action.layout===undefined && action.theme===undefined) {
        if (!script) throw new Error('缺少 PDF 改动、排版或主题。');
        skipped++;
      }
      continue;
    }
    const incoming=Array.isArray(action.items)?action.items:[action.items];
    const items:PdfInput[]=[];
    if (!incoming.length) skipped++;
    for (const input of incoming) {
      if (input==null) {skipped++;continue;}
      if (!object(input)) throw new Error('PDF 修改项格式为对象或对象数组。');
      const item={...input};
      if ('group' in item && item.group===action.group) delete item.group;
      if (Object.keys(item).some(k=>!fields.includes(k))) throw new Error(`PDF 修改项可用字段：${fields.join('、')}。每个修改项属于所在批次的组。`);
      for (const key of effects) if (blank(item[key])) delete item[key];
      if (blank(item.tag)) delete item.tag;
      if (emptyStyle(item.style)) delete item.style;
      if (object(item.content)) {
        const content={...item.content};
        if (emptyStyle(content.style)) delete content.style;
        // 忽略空替换，保留原文；未知字段交给白名单校验。
        if (!Object.keys(content).length || 'text' in content && blank(content.text) &&
            Object.keys(content).every(k=>['text','placement','style'].includes(k))) delete item.content;
        else item.content=content;
      }
      if (!effects.some(k=>k in item)) {skipped++;continue;}
      // 空定位从不自动扩大为整页。显式整页改动只传 page 和效果。
      if (['id','block','sentence','box'].some(k=>k in item && blank(item[k]))) {skipped++;continue;}
      if (item.page===undefined) {
        const block=item.sentence ?? item.block;
        const match=typeof block==='string' && /^p([1-9]\d*)b/.exec(block);
        if (match) item.page=Number(match[1]);
        else if (typeof item.id==='string') item.page=ids.get(item.id)?.page;
      }
      if (++count>PDF_LIMITS.maxItems) throw new Error(`每份 PDF 最多 ${PDF_LIMITS.maxItems} 项改动。`);
      items.push(item as unknown as PdfInput);
    }
    if (items.length) {
      const group=plainLabel(action.group,40,'PDF 操作组名');
      const prior=patches.at(-1);
      if (prior?.group===group && prior.items) for (const item of items) prior.items.push(item);
      else patches.push({group,items});
    }
  }
  if (settings.layout || settings.theme) {
    if (patches.length) Object.assign(patches[0],settings);
    else patches.push(settings);
  }
  return {patches,skipped};
}

// 基线只存在于本轮。查询仅刷新对应页或条目，其余页沿用先前版本以检测并发撤销。
export function layerBaseline(old:PdfLayer|undefined, current:PdfLayer, pages:ReadonlySet<number>, settingsRead=false, partial?:Set<string>):PdfLayer {
  if (!old) return current;
  const replace=(m:PdfMark)=>partial ? partial.has(m.id) : pages.has(m.page);
  return {revision:current.revision,layout:settingsRead?current.layout:old.layout,theme:settingsRead?current.theme:old.theme,
    items:pages.size ? [...old.items.filter(m=>!replace(m)),...current.items.filter(replace)] : old.items};
}

// 只把本次真正提交的差异并回基线；别处并发增加、删除的项目要等到查询对应页才算已核对。
export function rememberChanges(base:PdfLayer,previous:PdfLayer,after:PdfLayer) {
  const old=new Map(previous.items.map(m=>[m.id,m])),known=new Map(base.items.map(m=>[m.id,m]));
  const changes:PdfMark[]=[];
  let added=0;
  if (previous.revision!==after.revision) {
    const kept=new Set<string>();
    for (const mark of after.items) {
      kept.add(mark.id);
      const before=old.get(mark.id);
      if (before===mark || before && JSON.stringify(before)===JSON.stringify(mark)) continue;
      if (!before) added++;
      known.set(mark.id,mark);
      changes.push(mark);
    }
    for (const id of old.keys()) if (!kept.has(id)) known.delete(id);
  }
  const baseline={...after,items:[...known.values()]};
  return {baseline,changes,old,added,removed:previous.items.length+added-after.items.length};
}
