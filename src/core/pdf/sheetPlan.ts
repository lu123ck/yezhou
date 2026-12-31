import type { PdfBlock, PdfPage } from './document';
import { sourceText } from './translate';
import { mathProse } from './mathProse';
import { paragraphFor, paragraphs, sameFormulas } from './paragraphs';
import type { Decision } from './proofReport';
import { makePlan, textBoxes, type PagePlan } from './typography';
import { sentencesFor } from './sentences';
import { equationLine, figureLabel, separatedPage } from './sheetGeometry';
import { privateParts, privateText, revisionIssue, type PrintedMark, type SheetAlign, type SheetChange } from './sheetTypes';

interface Target {
  id:string; mark:PrintedMark; block:PdfBlock; cell?:number; original:string; text:string; box:number[];
}
const round=(v:number)=>Math.round(v*10)/10;
const plain=(s:string)=>s.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const nonText=/^[\d\p{P}\p{S}\s]*$/u;
const targetKey=(m:PrintedMark)=>m.paragraph?`${m.block}q${m.paragraph}`:m.block;
const tokens=(s:string)=>s.match(/\{\{\d+\}\}/g)?.join() ?? '';
const invalid='本页没有有效的校订项，已保留当前译稿。';

// 按实际 tab 拆格，和分批翻译时的片段编号无关。外发数据仅含页内锚点，不含图层 id 或批注。
export function sheetDraft(page:PdfPage,items:PrintedMark[],contextOnly=false) {
  const marks=items.filter(m=>m.page===page.page && (m.translation || m.figure));
  page=separatedPage(page,marks);
  const plan=makePlan(page,contextOnly?[]:marks),targets=new Map<string,Target>();
  const outside=new Set(plan.overflow.map(m=>`${m.id}:${m.cell ?? ''}`));
  const byId=new Map(marks.filter(m=>m.translation && !m.paragraph).map(m=>[m.sentence ?? m.block,m]));
  const rows:(string|number)[][]=[];
  const hidden=privateParts(page.blocks,b=>b.text);
  const privateMarks=privateParts(marks,m=>m.translation ?? '');
  let sensitive=!!(hidden.size || privateMarks.size);
  function add(t:Target) {
    const {id,mark,original,text,box}=t;
    if (privateMarks.has(mark)) return;
    if (!text || !original || /[\r\n]/.test(text) || nonText.test(original) || !/\p{L}/u.test(original.replace(/\{\{\d+\}\}/g,'')) ||
        (mark.paragraph?!sameFormulas(original,text):tokens(original)!==tokens(text)) ||
        !mark.prose && t.cell!==undefined && (equationLine(t.block.lines[t.cell]) || figureLabel(page,t.block.lines[t.cell]))) return;
    if (privateText(text) || privateText(original)) {sensitive=true;return;}
    const pieces=plan.pieces.filter(p=>p.mark===mark && p.cell===t.cell);
    const size=pieces.length?round(Math.min(...pieces.map(p=>p.size))):0;
    const missing=outside.has(`${mark.id}:${t.cell ?? ''}`) && !pieces.length;
    if (t.cell!==undefined && !missing && original===text) return;
    rows.push([id,original,text,...box.map(round),size,missing?'outside':mark.paragraph?'paragraph':mark.prose?'phrase':t.cell!==undefined?'cell':t.block.lines[0]?.bold?'bold':'']);
    targets.set(id,t);
  }
  const linked=new Map(marks.filter(m=>m.paragraph).map(m=>[m.paragraph,m]));
  if (linked.size) for (const p of paragraphs(page,marks).values()) {
    const mark=linked.get(p.key),block=page.blocks.find(b=>b.id===p.block);
    if (block && mark?.translation && mark.block===p.block && !p.hidden && !p.crossed) {
      add({id:p.id,mark,original:p.source,text:mark.translation,block,box:p.frame});
    }
  }
  for (const block of page.blocks) {
    if (hidden.has(block)) continue;
    const whole=byId.get(block.id);
    if (whole?.prose) {
      const parts=mathProse(page).get(block.id),values=whole.translation!.split('\t');
      if (parts?.length===values.length) for (const [i,part] of parts.entries()) {
        add({id:`${block.id}r${i+1}`,mark:whole,original:part.text,text:values[i],cell:i,block,box:part.box});
      }
      continue;
    }
    if (!block.lines.length || block.lines.every(equationLine) || !block.text.includes('\t') && block.lines.some(l=>figureLabel(page,l))) continue;
    if (whole) {
      const src=sourceText(block,0,block.text.length).split('\t'),dest=whole.translation!.split('\t');
      if (src.length!==dest.length || src.length>1 && src.length!==block.lines.length) continue;
      for (const [i,original] of src.entries()) {
        const cell=src.length>1?i:undefined;
        add({id:cell===undefined?block.id:`${block.id}c${i+1}`,mark:whole,original,text:dest[i],cell,block,
          box:cell===undefined?block.box:block.lines[i].box});
      }
    } else for (const span of sentencesFor(block)) {
      const mark=byId.get(span.id);
      if (mark) add({id:span.id,mark,original:sourceText(block,span.start,span.end),text:mark.translation!,block,
        box:textBoxes(block,span)[0] ?? block.box});
    }
  }
  if (marks.some(m=>m.prose)) rows.sort((a,b)=>{
    const left=Number(a[3]),right=Number(b[3]),dy=Number(a[4])-Number(b[4]);
    return Number(left>=50)-Number(right>=50) || (Math.abs(dy)<.15?left-right:dy);
  });
  return {page,marks,plan,targets,rows,sensitive};
}
export type SheetDraft=ReturnType<typeof sheetDraft>;

interface Suggestion { target:Target; align?:SheetAlign; text:string }
function suggestions(reply:string,draft:SheetDraft,decisions:Decision[]) {
  const raw=reply.trim().replace(/^```(?:text|txt)?\s*\n([\s\S]*?)\n```$/i,'$1').trim();
  if (!raw) throw new Error('模型回复为空，已保留当前译稿。');
  const changes=new Map<string,Suggestion>(),seen=new Set<string>();
  if (/^(?:OK|无需修改|无修改|无需调整)[。.]?$/i.test(raw)) return {changes,missed:0};
  if (!raw.includes('|')) throw new Error('校订格式有误，应为「编号 | 对齐 | 译文」。已保留当前译稿。');
  let missed=0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    // 兼容常见 Markdown 外框和全角分隔符。仍然只认三个字段及本页真实编号。
    const row=line.trim().replace(/｜/g,'|').replace(/^\|\s*([^|]+\|[^|]*\|[^|]+)\s*\|$/,'$1');
    const [id,align,text,...extra]=row.split('|').map(s=>s.trim());
    const target=draft.targets.get(id);
    if (!target) {
      if (/^p\d+b\d+(?:[qrsc]\d+)?$/.test(id)) decisions.push({title:id,after:text,reason:'编号不在本页可校订的译稿中'});
      else decisions.push({title:'未匹配的建议',after:line,reason:'本行格式有误，应为「编号 | 对齐 | 译文」'});
      missed++;continue;
    }
    if (seen.has(id)) {
      const other=changes.get(id);
      changes.delete(id);decisions.push({title:target.original,before:target.text,after:[other?.text,text].filter(Boolean).join(' / '),
        reason:'编号重复，冲突的建议都未采用'});missed++;continue;
    }
    seen.add(id);
    if (extra.length || !text || !['','-','left','center','right'].includes(align) ||
        text==='-' && (!align || align==='-')) {
      decisions.push({title:id,reason:'缺少有效译文或对齐方式'});missed++;continue;
    }
    changes.set(id,{target,align:align && align!=='-' ? align as SheetAlign:undefined,text:text==='-'?'':text});
  }
  if (!changes.size) throw new Error(invalid);
  return {changes,missed};
}

// 长句按相邻字符对的重合度筛选，过滤数字相同但内容相距较远的译文。
function related(previous:string,next:string) {
  const a=plain(previous),b=plain(next);
  if (a.length<10) return true;
  const words=new Set(Array.from(a.slice(1),(_,i)=>a.slice(i,i+2)));
  let count=0;
  for (let i=1;i<b.length;i++) if (words.has(b.slice(i-1,i+1))) count++;
  return count>=Math.min(a.length,b.length)*.22;
}
function byBlock(plan:PagePlan,id:string) {return plan.pieces.filter(p=>targetKey(p.mark)===id);}
function samePosition(a:PagePlan,b:PagePlan,id:string) {
  const before=byBlock(a,id),after=byBlock(b,id);
  return after.length===before.length && after.every((p,i)=>p.box.every((v,j)=>Math.abs(v-before[i].box[j])<.015));
}
function worse(a:PagePlan,b:PagePlan,block:string) {
  if (b.overflow.some(m=>targetKey(m)===block && !a.overflow.some(p=>p.id===m.id && p.cell===m.cell && p.translation===m.translation))) return true;
  const before=byBlock(a,block),after=byBlock(b,block);
  return !after.length || before.length>0 && Math.min(...after.map(p=>p.size))<Math.min(...before.map(p=>p.size))*.94;
}

// 同行各格独立量排，只回退溢出或字号明显缩小的单元格。
function restoreCells(a:PagePlan,b:PagePlan,old:PrintedMark,value:PrintedMark) {
  const sizes=(plan:PagePlan)=>{
    const out=new Map<number,number>();
    for (const p of plan.pieces) if (p.mark.id===old.id && p.cell!==undefined) {
      out.set(p.cell,Math.min(out.get(p.cell) ?? Infinity,p.size));
    }
    return out;
  };
  const before=sizes(a),after=sizes(b);
  const cells=old.translation!.split('\t'),next=value.translation!.split('\t');
  let missed=0;
  for (const [i,text] of next.entries()) {
    if (text===cells[i]) continue;
    if (!after.has(i) || after.get(i)!<(before.get(i) ?? 0)*.94) {next[i]=cells[i];missed++;}
  }
  value.translation=next.join('\t');
  return missed;
}

// 一次试排全部候选。可用区域在文字写入前就已固定，各段互不借位，回退某一段不改变其他段。
export function reviseSheet(draft:SheetDraft,reply:string,readOnly:string[][]=[],initial:PrintedMark[]=draft.marks,decisions:Decision[]=[]) {
  const parsed=suggestions(reply,draft,decisions),next=new Map<string,PrintedMark>();
  const rejected=new Map<string,string>();
  const basis=new Map(initial.map(m=>[m.id,m.translation]));
  const alignment=new Map<string,SheetAlign>();
  const previous=new Map<string,string>();
  const letters=(s:string)=>plain(s).replace(/[\p{P}\p{S}]/gu,'');
  const adjacent=readOnly.flat().map(letters).filter(s=>s.length>=4);
  for (const t of draft.targets.values()) previous.set(plain(t.text),t.id);
  let missed=parsed.missed;
  for (const {target,align,text} of parsed.changes.values()) {
    const {block,mark,cell}=target;
    if (text && text!==target.text) {
      const duplicate=previous.get(plain(text));
      const first=basis.get(mark.id)?.split('\t')[cell ?? 0];
      const initialIssue=first && first!==target.text && revisionIssue(first,text);
      const reason=adjacent.some(s=>letters(text).includes(s) && !letters(target.text).includes(s))?'包含相邻页的只读内容':
        duplicate && duplicate!==target.id && plain(text).length>9?'与本页其他译文重复':
        plain(text)===plain(target.original) && plain(text)!==plain(target.text)?'建议内容与原文相同':
        !first?'找不到对应的初译':revisionIssue(target.text,text) ||
        (initialIssue?`对照初译：${initialIssue}`:'') ||
        (!related(target.text,text)?'与当前译文差异过大':'');
      if (reason) {rejected.set(target.id,reason);missed++;continue;}
      const value={...next.get(mark.id) ?? mark};
      if (cell===undefined) value.translation=text;
      else {
        const cells=value.translation!.split('\t');cells[cell]=text;value.translation=cells.join('\t');
      }
      if (value.translation.length>32000) {rejected.set(target.id,'修改后整段超过 32000 字符');missed++;continue;}
      next.set(mark.id,value);
    }
    if (align && mark.paragraph) {
      const p=paragraphFor(draft.page,mark);
      if (p && p.runs.length<=2 && (p.bold || p.kind==='caption')) alignment.set(targetKey(mark)!,align);
    } else if (align && cell===undefined && !block.math?.length && block.lines.length<=2 && block.text.length<240 &&
        (!mark.sentence || mark.sentence.endsWith('s1')) && (block.lines[0]?.bold || block.lines.length===1 || block.text.length<120)) {
      alignment.set(block.id,align);
    }
  }
  const marks=draft.marks.map(m=>next.get(m.id) ?? m);
  const textPlan=next.size ? makePlan(draft.page,marks):draft.plan;
  const failed=new Set<string>();
  let restored=0;
  for (const [i,m] of marks.entries()) if (next.has(m.id)) {
    if (m.prose || m.translation!.includes('\t')) restored+=restoreCells(draft.plan,textPlan,draft.marks[i],m);
    else if (worse(draft.plan,textPlan,targetKey(m)!)) failed.add(targetKey(m)!);
  }
  const keep=marks.map((m,i)=>{
    if (m===draft.marks[i]) return m;
    if (failed.has(targetKey(m)!)) {missed++;alignment.delete(targetKey(m)!);return draft.marks[i];}
    return m.translation===draft.marks[i].translation?draft.marks[i]:m;
  });
  missed+=restored;
  const base=failed.size || restored ? makePlan(draft.page,keep):textPlan;
  const tried=keep.map(m=>{
    const align=m.translation && m.block && alignment.get(targetKey(m)!);
    return align?{...m,printAlign:align}:m;
  });
  const trial=alignment.size?makePlan(draft.page,tried):base;
  for (const id of alignment.keys()) {
    if (samePosition(base,trial,id)) {alignment.delete(id);continue;}
    const origin=marks.find(m=>targetKey(m)===id)!;
    const [x,,w]=origin.paragraph?paragraphFor(draft.page,origin)!.box:draft.page.blocks.find(b=>b.id===id)!.box;
    const distance=(plan:PagePlan)=>{
      const pieces=byBlock(plan,id);
      const l=Math.min(...pieces.map(p=>p.box[0])),r=Math.max(...pieces.map(p=>p.box[0]+p.box[2]));
      return Math.abs((l+r-2*x-w)/2);
    };
    // 调整对齐后若文字中心相对原件的偏差增加超过页面宽度的 0.4%，则沿用原对齐。
    if (worse(base,trial,id) || distance(trial)>distance(base)+.4) {alignment.delete(id);missed++;}
  }
  const result=keep.map((m,i)=>alignment.has(targetKey(m)!)?tried[i]:m);
  const changed=result.filter((m,i)=>m.translation!==draft.marks[i].translation || m.printAlign!==draft.marks[i].printAlign);
  const byId=new Map(result.map(m=>[m.id,m]));
  for (const {target,align,text} of parsed.changes.values()) {
    const current=byId.get(target.mark.id)!;
    const applied=current.translation!.split('\t')[target.cell ?? 0];
    if (text && text!==target.text) {
      decisions.push({title:target.original,before:target.text,after:text,
        reason:applied===text?undefined:rejected.get(target.id) ?? '试排后文字超出版面或字号缩小过多'});
    }
    if (align && current.printAlign===align && target.mark.printAlign!==align) {
      decisions.push({title:target.original,after:{left:'左对齐',center:'居中',right:'右对齐'}[align]});
    } else if (align && !rejected.has(target.id) && current.printAlign!==align) {
      decisions.push({title:target.original,after:{left:'左对齐',center:'居中',right:'右对齐'}[align],
        reason:target.cell!==undefined?'表格和公式间短语保留原位':'位置相同，或调整后更偏离原件'});
    }
  }
  const confirmed=Array.from(parsed.changes.values()).some(s=>s.text===s.target.text && !s.align);
  if (!changed.length && missed && !confirmed) throw new Error(`${missed} 处建议未通过核对，已保留当前译稿。`);
  const plan=alignment.size ? makePlan(draft.page,result):base;
  return {result,missed,changed:changed.length,overflow:plan.overflow.length};
}

export function sheetChanges(original:PrintedMark[],revised:PrintedMark[]):SheetChange[] {
  const source=new Map(original.map(m=>[m.id,m])),changes:SheetChange[]=[];
  for (const mark of revised) {
    const old=source.get(mark.id);
    if (!old?.translation || !mark.translation) continue;
    const translation=mark.translation!==old.translation?mark.translation:undefined;
    if (translation || mark.printAlign) changes.push({id:mark.id,...(translation && {translation}),...(mark.printAlign && {align:mark.printAlign})});
  }
  return changes;
}
