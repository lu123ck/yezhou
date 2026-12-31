import { articlePage,joinArticlePages } from './article';
import { matchesCell,parallelTables } from './articleGrid';
import { journalPage } from './articleJournal';
import { hasChanges, refinedPage, type PageEdits } from './refinePlan';
import type { PdfBlock,PdfPage } from './document';
import { flowGap,sourceFlow,joinFlowPages as joinPairs } from './flowBase';
import { joined } from './sentences';
import { expressionRegions,union } from './flowMath';
import type { CellParagraph,FlowBlock,FlowRun,InlineExpression,TableCell } from './flowTypes';
import { separatedPage } from './sheetGeometry';
import type { PdfMark } from './types';
import { readableTranslation,sentenceRange } from './typography';
import { mathProse } from './mathProse';
import { pairParagraphs, paragraphVersion } from './paragraphs';

export { formulaBlock,headingText,outlineLabel,referenceNumber,flowGap,flowText,mayContinue } from './flowBase';

export function joinFlowPages(left:FlowBlock[],right:FlowBlock[]) {
  return left[0]?.article && right[0]?.article ? joinArticlePages(left,right) : joinPairs(left,right);
}

function intersects(a:number[],b:number[]) {
  const w=Math.min(a[0]+a[2],b[0]+b[2])-Math.max(a[0],b[0]);
  const h=Math.min(a[1]+a[3],b[1]+b[3])-Math.max(a[1],b[1]);
  return w>Math.min(a[2],b[2])*.25 && h>Math.min(a[3],b[3])*.3;
}

// 原有逐句对照和可交互表格优先。遇到跨栏裁片、被拆开的数学环境或图内文字，再用分栏后的显示计划。
function fragmented(source:FlowBlock[],article:FlowBlock[]) {
  const formulas=source.filter(b=>b.kind==='formula');
  const displays=article.filter(b=>b.kind==='formula');
  const graphics=article.filter(b=>b.kind==='image' || b.kind==='table');
  if (graphics.some(b=>b.structure==='panel' || b.structure==='grid' && (b.columns || !b.runs[0]?.cells))) return true;
  if (graphics.some(b=>b.kind==='image' && !source.some(s=>s.kind==='image' && intersects(s.box,b.box)))) return true;
  for (const b of graphics) if (b.kind==='table' && b.runs[0]?.cells) {
    const same=source.find(s=>s.kind==='table' && !s.crop && intersects(s.box,b.box) && s.runs.length===b.runs.length &&
      s.runs.every((r,i)=>r.block===b.runs[i].block && r.original===b.runs[i].original));
    if (!same || b.runs.some(r=>r.cells?.some(c=>c.block!==r.block)) || same.runs.some(r=>{
      const translated=r.translation?.split('\t');
      return translated && r.original.split('\t').some((s,i)=>changedNumber(s,translated[i]));
    })) return true;
    // 旧表分格已正确时保留逐句计划，只附上更细的原页坐标和字重。
    same.runs.forEach((r,i)=>{r.cells=b.runs[i].cells;});
  }
  if (source.some(b=>b.kind==='table' && b.runs.length<3 && b.box[1]>5 &&
      (b.box[2]>50 && b.runs.some(r=>/\p{L}{2,} +\p{L}{2,}/u.test(r.original)) || graphics.some(g=>intersects(g.box,b.box))))) return true;
  if (!displays.length && !article.some(b=>b.runs.some(r=>r.expressions?.length))) return false;
  if (formulas.some(b=>b.box[2]>48 && b.runs.some(r=>/\p{L}{3,} +\p{L}{3,}/u.test(r.original)))) return true;
  if (formulas.length>displays.length+1 && formulas.some(b=>b.box[2]<8 || b.runs.some(r=>r.original.includes('\t')))) return true;
  if (source.some(b=>b.kind==='table' && !b.crop && b.runs.length>=3)) return false;
  if (article.some(b=>b.runs.some(r=>r.expressions?.some(e=>e.typeset))) &&
      (source.some(b=>b.kind==='table') || !displays.length && !formulas.length && !source.some(b=>b.crop))) return true;
  return displays.some(b=>b.typeset || b.runs.some(r=>/\(\d{1,4}[a-z]?\)/i.test(r.original)) && !formulas.some(s=>
    intersects(b.box,s.box) && Math.abs(s.box[2]-b.box[2])<4 && s.box[3]>=b.box[3]*.56));
}

// 只在原句文字、原页位置都相符时恢复句对。句首可在一行中间，一句也可跨好几行。
// 行内式使用新字形和坐标，译文位置由旧占位符确定。
function align(b:FlowBlock,original:FlowRun[],used:Set<string>) {
  let text='';
  const math:InlineExpression[]=[];
  const rows=b.runs.map(run=>{
    text+=flowGap(text,run.original,run.join);
    const start=text.length;
    for (const e of run.expressions ?? []) math.push({...e,originalAt:start+e.originalAt});
    text+=run.original;
    return {run,start,end:text.length};
  });
  const insideMath=(at:number)=>math.some(e=>e.originalAt<at && at<e.originalAt+e.text.length);
  const matches=[];
  for (const r of original) {
    if (!r.box || !intersects(r.box,b.box) || !r.original || r.mark && used.has(r.mark.id)) continue;
    const from=text.indexOf(r.original),to=from+r.original.length;
    if (from<0 || text.indexOf(r.original,from+1)>=0 || insideMath(from) || insideMath(to)) continue;
    const hit=rows.filter(l=>l.start<to && l.end>from);
    if (!hit.every(l=>l.run.box && intersects(l.run.box,r.box!)) ||
        !hit.some(l=>l.run.block===r.block) && !(hit.length===1 && r.original.length>=12)) continue;
    if (from && /\p{L}/u.test(text[from-1]) && /\p{L}/u.test(text[from]) ||
        to<text.length && /\p{L}/u.test(text[to-1]) && /\p{L}/u.test(text[to])) continue;
    matches.push({from,to,r});
  }
  if (!matches.length) return;
  matches.sort((a,b)=>a.from-b.from);
  const out:FlowRun[]=[];
  function add(start:number,end:number,run:FlowRun) {
    const original=text.slice(start,end).trim();
    if (!original) return;
    const offset=text.indexOf(original,start);
    const expressions=math.filter(e=>e.originalAt>=offset && e.originalAt<end).map(e=>{
      const originalAt=e.originalAt-offset;
      const prior=run.expressions?.find(q=>q.originalAt===originalAt && e.text.startsWith(q.text) && q.translatedAt!=null &&
        run.translation?.startsWith(e.text,q.translatedAt) && intersects(e.box,q.box));
      return {...e,originalAt,translatedAt:prior?.translatedAt};
    });
    out.push({...run,original,join:offset===0?b.runs[0].join:!/\s/.test(text[offset-1]),expressions:expressions.length?expressions:undefined});
  }
  function keep(from:number,to:number) {
    for (const l of rows) if (l.start<to && l.end>from) add(Math.max(l.start,from),Math.min(l.end,to),l.run);
  }
  let at=0;
  for (const [i,{from,to,r}] of matches.entries()) {
    if (from<at || matches[i+1]?.from<to || matches[i-1]?.to>from) continue;
    keep(at,from);add(from,to,r);at=to;
    if (r.mark) used.add(r.mark.id);
  }
  if (at) {keep(at,text.length);b.runs=out;}
}

// 旧版行内占位可能漏掉部分上下标。合段或拆格后只替换能完整核实的文字。
function attach(data:PdfPage,block:PdfBlock,run:FlowRun,m:PdfMark,raw:string) {
  const value=readableTranslation({...m,translation:raw},block);
  run.translation=value;run.mark=m;
  if (!run.expressions?.length || !raw.includes('{{') || !block.math?.length) return;
  const regions=expressionRegions(data,block,[]),sentence=sentenceRange(block,m.sentence);
  const formulas=sentence?block.math.filter(q=>q.start>=sentence.start && q.end<=sentence.end):block.math;
  let offset=0;
  for (const token of raw.matchAll(/\{\{(\d+)\}\}/g)) {
    const span=formulas[Number(token[1])-1];
    if (!span) continue;
    const at=token.index!+offset;
    offset+=span.end-span.start-token[0].length;
    const area=regions.find(r=>r.start===span.start);
    if (!area) continue;
    const hits=run.expressions.filter(e=>intersects(area.box,e.box) && value.startsWith(e.text,at) && e.text.length>=span.end-span.start);
    if (hits.length===1) hits[0].translatedAt=at;
  }
}

function combine(runs:FlowRun[]) {
  let original='',box=runs[0].box!;
  const expressions:InlineExpression[]=[];
  for (const r of runs) {
    original+=flowGap(original,r.original,r.join);
    for (const e of r.expressions ?? []) expressions.push({...e,originalAt:original.length+e.originalAt});
    original+=r.original;
    box=union(box,r.box!);
  }
  return {...runs[0],original,box,expressions};
}

interface CellTarget {run:FlowRun;cell:TableCell;index:number;paragraph?:CellParagraph}
const compact=(s:string)=>s.replace(/\s/g,'');
function changedNumber(source:string,value:string) {
  return /^[\d.,+−%‰*＊()（）-]+$/.test(compact(source)) && compact(value)!==compact(source);
}

// 先按旧逻辑行切分，再按原件字框和原文逐格核对。
// 同一条记录可能含图中刻度、另一栏的段落，甚至左右两张表的同行数据。
function pairCells(data:PdfPage,block:PdfBlock,m:PdfMark,targets:CellTarget[],runs:FlowRun[],article:FlowBlock[]) {
  if (m.sentence && sentenceRange(block,m.sentence)?.text!==block.text) return false;
  const values=readableTranslation(m,block).split('\t'),raw=m.translation?.split('\t');
  const split=block.text.split('\t');
  if (split.length!==block.lines.length || raw && (raw.length!==split.length || values.length!==split.length)) return false;
  const pending=new Map<FlowRun,string>(),missing:string[]=[];
  let matched=false;
  for (const [i,line] of block.lines.entries()) {
    const source=compact(line.text),value=values[i];
    const cells=targets.filter(t=>matchesCell(t.paragraph ?? t.cell,line));
    if (cells.length===1 && source===compact(split[i])) {
      const {cell,run,index,paragraph}=cells[0];
      if (m.highlight) {
        if (paragraph) {
          const pair=paragraph.paired ??= [{page:data.page,block:paragraph.block,box:paragraph.box,original:paragraph.original}];
          for (const r of pair) r.highlight=m.highlight;
        } else cell.highlight=m.highlight;
      }
      if (raw && value && !(paragraph?paragraph.paired?.[0]?.mark:cell.mark)) {
        const same=compact(value)===source;
        // 数值沿用原表，发生变化的数值列入未匹配稿。
        if (changedNumber(source,value)) {missing.push(value);continue;}
        if (paragraph) {
          if (!same) paragraph.paired=[{page:data.page,block:paragraph.block,box:paragraph.box,original:paragraph.original,
            translation:value,mark:m,highlight:m.highlight ?? paragraph.paired?.[0]?.highlight}];
        } else {
          const row=(run.translation ?? run.original).split('\t');
          row[index]=same?cell.original:value;
          run.translation=row.join('\t');cell.mark=m;
        }
        matched=true;continue;
      }
    }
    if (!raw || !value || compact(value)===source) continue;
    const hits=runs.filter(r=>r.box && !r.translation && intersects(r.box,line.box) && compact(r.original)===source);
    if (hits.length!==1 || pending.has(hits[0])) missing.push(value);
    else pending.set(hits[0],raw[i]);
  }
  for (const [r,text] of pending) attach(data,block,r,m,text);
  if (!matched && !pending.size) return false;
  if (missing.length) article.push({kind:'extra',page:data.page,box:block.box,runs:[{
    page:data.page,block:block.id,original:'',translation:missing.join('\t'),mark:m,
  }]});
  return true;
}

// 原件中省略号后可能紧跟下一句。按原文逐句定位，忽略重排自动补出的句间空格。
function sameSentences(value:string,runs:FlowRun[]) {
  let at=0;
  for (const r of runs) {
    while (value[at]===' ') at++;
    if (!r.original || !value.startsWith(r.original,at)) return false;
    at+=r.original.length;
  }
  return at===value.length;
}

// 以原段 id 和真实位置连接，而非按重排后的段序套用。混栏旧段只在格数、坐标均吻合时拆译文。
function pair(data:PdfPage,article:FlowBlock[],source:FlowBlock[],marks:PdfMark[]) {
  if (article.some(b=>b.structure==='panel')) data=separatedPage(data,marks);
  const blocks=new Map(data.blocks.map(b=>[b.id,b]));
  const original=source.filter(b=>!b.crop && b.kind!=='extra' && b.kind!=='table').flatMap(b=>b.runs)
    .filter(r=>(r.translation || r.highlight) && !blocks.get(r.block)?.text.includes('\t'));
  const used=new Set<string>();
  // 即使只译了一句，也必须核对整段（包括未译的句子），防止借用同一旧块在邻格的文字。
  const sentences=new Map<string,FlowRun[]>();
  for (const b of source) if (!b.crop && b.kind!=='extra' && b.kind!=='table') for (const r of b.runs) {
    const list=sentences.get(r.block) ?? [];list.push(r);sentences.set(r.block,list);
  }
  const byId=new Map<string,FlowRun[]>();
  const owner=new Map<FlowRun,FlowBlock>();
  const table=new Map<string,CellTarget[]>();
  for (const b of article) {
    if (b.kind==='table' && b.runs[0]?.cells) {
      for (const run of b.runs) run.cells?.forEach((cell,index)=>{
        if (cell.paragraphs) {
          for (const p of cell.paragraphs) {
            const block=blocks.get(p.block),list=sentences.get(p.block);
            if (block?.text.includes('\t')) {
              const targets=table.get(p.block) ?? [];
              targets.push({cell,index,run,paragraph:p});table.set(p.block,targets);continue;
            }
            if (!block || !list || !list.some(r=>r.translation || r.highlight) ||
              compact(joined(block.text))!==compact(p.original) || !sameSentences(p.original,list) ||
              !list.every(r=>r.box && intersects(r.box,p.box) && !r.expressions?.length && (!r.mark || !used.has(r.mark.id)) &&
                (!r.translation || !changedNumber(r.original,r.translation)))) continue;
            p.paired=list;
            for (const r of list) if (r.mark) used.add(r.mark.id);
          }
          return;
        }
        const targets=table.get(cell.block) ?? [];
        targets.push({cell,index,run});table.set(cell.block,targets);
      });
    }
    if (b.crop) continue;
    if (original.length) align(b,original,used);
    for (const r of b.runs) {
      const a=byId.get(r.block) ?? [];a.push(r);byId.set(r.block,a);
      owner.set(r,b);
    }
  }
  for (const m of marks) {
    if (used.has(m.id)) continue;
    const block=m.block && blocks.get(m.block),runs=m.block?byId.get(m.block):undefined;
    const targets=block && table.get(block.id);
    if (block && targets && pairCells(data,block,m,targets,runs ?? [],article)) continue;
    const value=block?readableTranslation(m,block):undefined;
    if (!targets && block && runs && value && !m.sentence && block.text.includes('\t')) {
      const cells=value.split('\t'),raw=m.translation!.split('\t');
      if (cells.length===block.lines.length && raw.length===cells.length) {
        const mapped=new Map<FlowRun,string[]>();
        let complete=true;
        for (const [i,line] of block.lines.entries()) {
          if (!cells[i] || cells[i]===line.text) continue;
          const matches=runs.filter(r=>r.box && intersects(r.box,line.box));
          if (matches.length!==1) {complete=false;break;}
          const r=matches[0],a=mapped.get(r) ?? [];a.push(raw[i]);mapped.set(r,a);
        }
        if (complete && mapped.size && [...mapped.keys()].every(r=>!r.translation)) {
          for (const [r,a] of mapped) attach(data,block,r,m,a.join(' '));
          continue;
        }
      }
    }
    if (!targets && block && runs && !block.text.includes('\t')) {
      const sentence=sentenceRange(block,m.sentence);
      const matches=sentence?runs.filter(r=>r.sentence===sentence.id || r.original===sentence.text):runs;
      const first=matches[0],b=owner.get(first);
      if (first && b && (sentence?matches.length===1:!m.sentence && matches.every(q=>q.box && intersects(block.box,q.box)))) {
        if (m.highlight) for (const q of matches) if (sentence || !q.highlight) q.highlight=m.highlight;
        if (!value) continue;
        const start=b.runs.indexOf(first);
        // 同栏同段的连续原文行共用一条译文时合为一条，避免仅译文视图重复显示后续原文行。
        if (matches.every((q,i)=>b.runs[start+i]===q && !q.translation && !!q.box) &&
            (sentence || block.lines.every(l=>matches.some(r=>intersects(r.box!,l.box))))) {
          if (matches.length>1) {
            Object.assign(first,combine(matches));
            b.runs.splice(start+1,matches.length-1);
            byId.set(block.id,[first]);
          }
          attach(data,block,first,m,m.translation!);
          continue;
        }
      }
    }
    if (!m.translation) continue;
    const legacy=block || data.legacyBlocks?.find(b=>b.id===m.block);
    article.push({kind:'extra',page:data.page,box:legacy?.box ?? m.box ?? [0,0,100,100],runs:[{
      page:data.page,block:m.block ?? '',sentence:m.sentence,original:'',translation:readableTranslation(m,legacy),mark:m,
    }]});
  }
}

// 制表符在此分隔公式间的正文短语。按字位和原文定位到唯一一行后逐处替换。
function pairProse(data:PdfPage,article:FlowBlock[],marks:PdfMark[]) {
  const parts=mathProse(data);
  const rows=article.filter(b=>!b.crop && b.kind!=='table' && b.kind!=='formula').flatMap(b=>b.runs).filter(r=>r.box && !r.translation);
  const edits=new Map<FlowRun,{from:number;to:number;value:string;mark:PdfMark}[]>();
  function extra(mark:PdfMark,box:number[],translation:string) {
    article.push({kind:'extra',page:data.page,box,runs:[{page:data.page,block:mark.block!,original:'',translation,mark}]});
  }
  for (const mark of marks) {
    const spans=parts.get(mark.block!),values=mark.translation!.split('\t');
    if (spans?.length!==values.length) {extra(mark,[0,0,100,100],mark.translation!);continue;}
    for (const [i,{text,box}] of spans.entries()) {
      const value=values[i];
      const hits=rows.filter(r=>intersects(r.box!,box) && r.original.includes(text));
      if (hits.length!==1) {extra(mark,box,value);continue;}
      const r=hits[0],list=edits.get(r) ?? [];
      let from=-1;
      for (let at=r.original.indexOf(text);at>=0;at=r.original.indexOf(text,at+1)) {
        const end=at+text.length;
        if (/[a-z]/i.test(r.original[at-1] ?? '') && /^[a-z]/i.test(text) || /[a-z]$/i.test(text) && /[a-z]/i.test(r.original[end] ?? '') ||
            r.expressions?.some(e=>at<e.originalAt+e.text.length && end>e.originalAt)) continue;
        if (from>=0) {from=-1;break;}
        from=at;
      }
      const to=from+text.length;
      if (from<0 || list.some(e=>from<e.to && to>e.from)) {extra(mark,box,value);continue;}
      list.push({from,to,value,mark});edits.set(r,list);
    }
  }
  for (const [r,list] of edits) {
    let text=r.original;
    for (const {from,to,value} of list.sort((a,b)=>b.from-a.from)) text=text.slice(0,from)+value+text.slice(to);
    r.translation=text;
    r.mark=list.at(-1)!.mark;
    r.expressions=r.expressions?.map(e=>({...e,translatedAt:list.reduce((at,v)=>v.to<=e.originalAt?at+v.value.length-(v.to-v.from):at,e.originalAt)}));
  }
}

export function flowPage(data:PdfPage,items:PdfMark[],patch?:PageEdits):FlowBlock[] {
  const prose=items.filter(m=>m.page===data.page && m.prose && m.translation);
  const translated=items.filter(m=>m.page===data.page && m.paragraph && m.translation);
  if (translated.length || prose.length || hasChanges(patch) || journalPage(data)) {
    // 旧字体的公式按原字形回放。已有图表分区时沿用当前分栏。
    const prior=translated.length && !hasChanges(patch) && paragraphVersion(data,translated)===3;
    let article=refinedPage(data,patch);
    if (prior && !article.some(b=>b.structure)) article=parallelTables(articlePage(data,3,true));
    const marks=items.filter(m=>m.page===data.page && !m.prose && !m.paragraph && (m.translation || m.highlight));
    if (marks.length) pair(data,article,sourceFlow(data,marks),marks);
    if (prose.length) pairProse(data,article,prose);
    if (translated.length) pairParagraphs(data,article,translated);
    if (!marks.length && !prose.length && !translated.length) for (const b of article) b.article=true;
    return article;
  }
  const source=sourceFlow(data,items);
  if (!data.blocks.length || data.blocks.some(b=>!b.lines.length || b.lines.some(l=>!l.pieces?.length))) return source;
  if (!data.forms?.length && (data.images?.length ?? 0)<2 && !data.paths?.length && !data.mathChars?.length &&
      !data.blocks.some(b=>b.math?.length || b.text.includes('\t'))) return source;
  const article=refinedPage(data).filter(b=>b.role!=='metadata');
  if (!article.length || !fragmented(source,article)) return source;
  const marks=items.filter(m=>m.page===data.page && (m.translation || m.highlight));
  if (marks.length) pair(data,article,source,marks);
  return article;
}
