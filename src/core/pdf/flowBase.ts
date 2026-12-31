import type { PdfBlock, PdfPage } from './document';
import type { CellParagraph, FlowBlock, FlowKind, FlowRun, InlineExpression } from './flowTypes';
import { joined, sentenceTargets, singleSentence } from './sentences';
import { readableTranslation } from './typography';
import { bodyEm, expressionRegions, mathRows, padded, union } from './flowMath';
import type { PdfMark } from './types';

export { formulaBlock } from './flowMath';

// 有原图的表格只有逐格核实后才走文本渲染；旧的宽表、算法和合并裁片仍显示原图。
export function textTable(b:FlowBlock) {
  return b.kind==='table' && b.role!=='algorithm' && (!b.crop || !!b.runs[0]?.cells);
}
export function tableHeader(run:FlowRun) {
  return !!run.colSpan || !!run.cells && run.cells.every(c=>!/^\d/.test(c.original)) && run.cells.some(c=>/\p{L}/u.test(c.original));
}
// 只有各列的段首也逐一水平对齐时，才在同一物理行内同步段间留白。
export function alignedParagraphs(run:FlowRun) {
  const first=run.cells?.[0]?.paragraphs;
  if (!first || first.length<2) return 0;
  return run.cells!.every(c=>c.paragraphs?.length===first.length && c.paragraphs.every((p,i)=>
    Math.abs(first[i].box[1]-p.box[1])<.5))?first.length:0;
}
export function tableColumns(b:FlowBlock) {
  return b.columns?.map(w=>`minmax(0,${w.toFixed(3)}fr)`).join(' ');
}

// 切句只影响高亮和译文锚点，原段中的字重、斜体不以句界为限。
export function cellRuns(p:CellParagraph) {
  const runs:FlowRun[]=p.paired ?? [{block:p.block,box:p.box,original:p.original}];
  let pos=0;
  return runs.map(run=>{
    const start=p.original.indexOf(run.original,pos),end=start+run.original.length;
    const gap=p.original.slice(pos,start);pos=end;
    let at=0;
    const spans=p.spans?.flatMap(s=>{
      const from=at;at+=s.text.length;
      return at<=start || from>=end?[]:[{...s,text:s.text.slice(Math.max(0,start-from),end-from)}];
    });
    return {run,gap,spans};
  });
}
export function tableCells(run:FlowRun,bilingual=true) {
  const translated=bilingual?run.translation?.split('\t'):undefined;
  const original=run.original.split('\t');
  return original.map((source,i)=>{
    const cell=run.cells?.[i];
    const color=cell?.color && /^#[\da-f]{6}$/i.test(cell.color)?cell.color:undefined;
    return {source,cell,color,translation:translated?.length===original.length && translated[i]!==source?translated[i]:undefined};
  });
}

const section = /^(?:abstract|key\s*words?|index terms|introduction|background|related work|methods?|results?|discussion|conclusions?|references|bibliography|acknowledg(?:e)?ments?|appendix(?:\s+[A-Z])?|摘要|关键词|引言|绪论|结论|参考文献|附录|致谢)\s*[:：.]?$/i;
const numbered = /^(?:(?:[IVX]{1,7}|[A-Z])\.\s+|(?:[A-Z]\.)?\d{1,2}(?:\.\d{1,2})*\.?\s+(?=\p{L})|第[一二三四五六七八九十百\d]+[章节])/u;
const caption = /^(?:fig(?:ure)?\.?|table|图|表)\s*(?:\d+|[IVX]+\b)/i;
const reference = /^\s*\[(\d{1,4})\]\s+(?=\p{L})/u;
const finished = /[.?!。！？:：；;][\s”’"'）)\]]*$/u;
const dashEnd = /\p{L}[-‐­]$/u;
const clean = (text:string) => joined(text).replace(/ +/g,' ').trim();
const right = ([x,,w]:number[])=>x+w;
const bottom = ([,y,,h]:number[])=>y+h;
function across(a:number[],b:number[]) {
  return Math.min(right(a),right(b))-Math.max(a[0],b[0]);
}
function contains(area:number[],b:number[]) {
  return area[0]<=b[0]+.1 && area[1]<=b[1]+.1 && right(area)>=right(b)-.1 && bottom(area)>=bottom(b)-.1;
}

/** 目录可用普通文字页快速推断，不等待整份 PDF 的绘图指令。 */
export function headingText(block:PdfBlock) {
  const value=clean(block.text);
  if (section.test(value)) return value;
  const label=/^(abstract|key\s*words?|index terms|摘要|关键词)\s*[—–:：-]/i.exec(value);
  if (label) return label[1];
  if (value.length<=100 && numbered.test(value) && !/[.。!?！？,，;；]$/.test(value)) return value;
}

export function referenceNumber(text:string) { return reference.exec(text)?.[1]; }

export function outlineLevel(b:FlowBlock):1|2|3 {
  return b.role==='minorheading' ? 3 : b.role==='subheading' ? 2 : 1;
}

// 导出的篇名是 h1；阅读器的 h1 已留给工具栏中的文档名。
const headingTags=['h1','h2','h3','h4','h5'] as const;
export function flowTextTag(b:FlowBlock,offset:0|1=0) {
  if (b.kind==='title') return headingTags[offset];
  return b.kind==='heading' ? headingTags[offset+outlineLevel(b)] : 'p';
}

export const flowPrefix=/^(?:abstract|key\s*words?|index terms|摘要|内容提要|关键词|索引词)\s*[—–:：-]\s*/i;

/** 目录只使用可见章节，不把正文摘要、关键词和页边附录直接拿来当标题。 */
export function outlineLabel(b:FlowBlock) {
  if (!b.runs.length || b.crop || b.role==='metadata' || b.role==='footnote') return '';
  if (b.role==='abstract') return /^[【〔「［\[]?\s*(abstract|摘要|内容提要)/i.exec(b.runs[0].original.trimStart())?.[1] ?? '摘要';
  if (b.kind!=='heading') return '';
  return flowText(b.runs,false).replace(/^参考文献\s*(?:[（(]references[）)])?[:：]?$/i,'参考文献');
}

/** 英文句间空格不是换行，中文标点后不额外留白。续页断词另行处理。 */
export function flowGap(left:string,right:string,join?:boolean) {
  if (!left || !right || join || /[\s（(“\[]$/.test(left) || /^[\s,.;:!?，。：；！？、）)”\]]/.test(right)) return '';
  return /[\p{Script=Han}。！？、，；：」』】）]$/u.test(left) && /^[\p{Script=Han}（「『【]/u.test(right) ? '' : ' ';
}
export function flowText(runs:FlowRun[],translated:boolean) {
  let out='';
  for (const run of runs) {
    const value=translated ? run.translation ?? run.original : run.original;
    out+=flowGap(out,value,run.join)+value;
  }
  return out;
}

/** 拼接符合续句条件的断行或断页，各片段仍保留自己的页码、句子编号和配对状态。 */
function stitch(left:FlowBlock,right:FlowBlock) {
  if (left.kind!=='body' || right.kind!=='body' || left.crop || right.crop || left.byline || right.byline) return false;
  const a=left.runs.at(-1),b=right.runs[0];
  if (!a || !b || finished.test(a.original) || (a.original.length<5 && !(left.runs.length>1 && /^(A|An|The)$/i.test(a.original)))) return false;
  const han=/[\p{Script=Han}，、]$/u.test(a.original) && /^\p{Script=Han}/u.test(b.original);
  const mathStart=left.page===right.page && b.expressions?.[0]?.originalAt===0 && /^[([]/.test(b.original) && a.original.length>10;
  if (!han && !mathStart && !/^\p{Ll}/u.test(b.original)) return false;
  if (dashEnd.test(a.original)) {
    a.original=a.original.slice(0,-1);
    b.join=true;
  }
  if (left.page===right.page) left.box=union(left.box,right.box);
  left.runs.push(...right.runs);
  return true;
}
export function mayContinue(block?:FlowBlock) {
  const tail=block?.runs.at(-1);
  return block?.kind==='body' && block.role!=='metadata' && block.role!=='footnote' && !block.byline && !block.crop && bottom(block.box)>=63 && !!tail && !finished.test(tail.original);
}
export function joinFlowPages(left:FlowBlock[],right:FlowBlock[]) {
  const last=left.at(-1),first=right[0];
  // 完整译段挂在首行，这类段落整段留在本页。
  if (!last || !first || first.runs[0]?.mark?.paragraph || first.role==='metadata' || first.role==='footnote' || last.page+1!==first.page || !mayContinue(last) || first.box[1]>28 ||
      (first.runs.length===1 && (right.length===1 || right[1].kind==='formula'))) return false;
  // 只把续句移入上一页；下一句已属独立原句时留在本页。
  const continuation={...first,runs:first.runs.slice(0,1)};
  if (!stitch(last,continuation)) return false;
  first.runs.shift();
  if (!first.runs.length) right.shift();
  else first.box=first.runs.reduce((b,r)=>r.box?union(b,r.box):b,first.runs[0].box ?? first.box);
  return true;
}

function kindOf(page:number,block:PdfBlock,typical:number):FlowKind {
  const text=clean(block.text), line=block.lines[0];
  const size=(line?.em || line?.box[3] || 0)/typical;
  if (caption.test(text) && !block.text.includes('\t') && text.length<850) return 'caption';
  if (reference.test(text)) return 'reference';
  if (block.text.includes('\t')) return 'table';
  if (block.box[3]>block.box[2]*2 && block.box[2]<5) return 'body';
  if (page===1 && block.box[1]<28 && size>1.32 && text.length<360 && !section.test(text)) return 'title';
  if (headingText(block)===text || text.length<94 && !finished.test(text) && (size>1.23 || line?.bold && block.lines.length===1 && size>.94)) return 'heading';
  return 'body';
}

// 先核对原式的确切字形范围，再把同一裁片用于原句和译句中的占位；保留可复制的文字。
function inlineMath(data:PdfPage,block:PdfBlock,span:{start:number;end:number},run:FlowRun,regions:ReturnType<typeof expressionRegions>) {
  if (!regions.length || !block.math?.length || run.original.length>4000) return;
  const math=block.math.filter(m=>m.start>=span.start && m.end<=span.end);
  const result:InlineExpression[]=[];
  const closing=new Map<InlineExpression,string>();
  const translated=new Map<number,number>();
  let offset=0;
  for (const token of (run.mark?.translation ?? '').matchAll(/\{\{(\d+)\}\}/g)) {
    const i=Number(token[1])-1;
    if (!math[i]) continue;
    translated.set(i,token.index!+offset);
    offset+=math[i].end-math[i].start-token[0].length;
  }
  for (const [i,m] of math.entries()) {
    const text=block.text.slice(m.start,m.end);
    const region=regions.find(r=>r.start===m.start);
    if (!region || !text || text.length>100) continue;
    const originalAt=clean(block.text.slice(span.start,m.start)+'#').length-1;
    if (run.original.slice(originalAt,originalAt+text.length)!==text) continue;
    const {box,base,em}=region;
    const aspect=box[2]*data.width/(box[3]*data.height);
    if (!(aspect>=.18 && aspect<=18)) continue;
    const heightEm=em ? box[3]/em : 1.22;
    const descentEm=em && base!=null ? (bottom(box)-base)/em : .24;
    if (heightEm>1.8 || descentEm<0 || descentEm>.55) continue;
    const expr={text,originalAt,translatedAt:translated.get(i),box,aspect,heightEm,descentEm};
    result.push(expr);
    if (region.close) closing.set(expr,region.close);
  }
  // 如果右括号随下标并入原式，两边的文字也一起收拢，不让括号换行或重复绘制。
  for (const [expr,close] of closing) {
    for (const side of ['original','translation'] as const) {
      const key=side==='original' ? 'originalAt' : 'translatedAt';
      const value=run[side],at=expr[key];
      if (!value || at==null || !value.startsWith(expr.text,at)) continue;
      const end=at+expr.text.length;
      const rest=value.slice(end),after=rest.trimStart();
      const count=after.startsWith(close) ? rest.length-after.length+1 : 0;
      run[side]=value.slice(0,end)+close+rest.slice(count);
      for (const next of result) {
        const pos=next[key];
        if (pos!=null && pos>=end) next[key]=pos+1-count;
      }
    }
    expr.text+=close;
  }
  if (result.length) run.expressions=result;
}

/** 复用原段、原句，不以译文里的标点数反推对应关系。 */
function paragraphs(data:PdfPage,block:PdfBlock,marks:PdfMark[],kind:FlowKind,regions:ReturnType<typeof expressionRegions>=[]) {
  const {page}=data;
  const result:FlowBlock[]=[];
  const whole=marks.find(m=>m.translation && !m.sentence);
  const markBySentence=new Map(marks.filter(m=>m.translation && m.sentence).map(m=>[m.sentence,m]));
  const highlight=marks.find(m=>m.highlight && !m.sentence)?.highlight;
  const parts=sentenceTargets(block);
  const multi=whole || !parts.length || kind==='table' || kind==='formula' || (kind==='heading' || kind==='title') && !markBySentence.size;
  const segments=multi ? [{id:undefined,text:block.text,start:0,end:block.text.length,reliable:parts.length===1 && parts[0].reliable}] : parts;
  let line=0,pos=0,length=0;
  for (const part of segments) {
    const mark=whole ?? (part.id ? markBySentence.get(part.id) : undefined);
    const original=clean(part.text),translation=mark && readableTranslation(mark,block);
    const sentence=part.id ?? (part.reliable ? parts[0].id : undefined);
    const paired=!!(part.reliable && mark && singleSentence(mark.translation!.replace(/\{\{\d+\}\}/g,'式')));
    const tint=marks.find(m=>m.highlight && m.sentence===sentence)?.highlight ?? highlight;
    while (line+1<block.lines.length && pos+block.lines[line].text.length<part.start) pos+=block.lines[line++].text.length+1;
    const start=block.lines[line],prefix=block.text.slice(pos,part.start);
    const indent=line>0 && start && !prefix.trim() && start.box[0]-block.box[0]>Math.max(.65,start.box[3]*.45);
    let box=start?.box ?? block.box;
    while (line+1<block.lines.length && pos+block.lines[line].text.length<part.end) {
      pos+=block.lines[line++].text.length+1;
      box=union(box,block.lines[line].box);
    }
    const run:FlowRun={page,box,block:block.id,sentence,original,translation,paired,mark,highlight:tint};
    if (kind==='body') inlineMath(data,block,part,run,regions);
    const previous=result.at(-1);
    const split=kind==='body' && (indent || length>=390 || (length>=230 && length+original.length>570) ||
      previous && previous.runs.length>=4 || /^[•▪●]|^\[\d+\]\s/.test(original));
    if (!previous || split) {
      result.push({kind,page,box,runs:[run]});
      length=0;
    } else {
      previous.box=union(previous.box,box);
      previous.runs.push(run);
    }
    length+=original.length;
  }
  return result;
}

// PDF 绘出的矢量图没有独立位图。在图注和上段正文之间确有较大空区时，连同图例取原页裁片。
function figures(data:PdfPage,paragraphs:FlowBlock[]) {
  const boxes=[...(data.images ?? []),...(data.vectorImages ?? [])].filter(b=>b[2]>5 && b[3]>2.6 && b[2]*b[3]<8200);
  for (const group of paragraphs) {
    if (group.kind!=='caption' || !/^(?:fig|图)/i.test(group.runs[0].original)) continue;
    const [x,y,w]=group.box;
    if (boxes.some(b=>Math.abs(y-bottom(b))<9 && across(b,group.box)>0)) continue;
    const before=paragraphs.filter(p=>p!==group && bottom(p.box)<=y+.1 && across(p.box,group.box)>0).sort((a,b)=>bottom(b.box)-bottom(a.box));
    const boundary=before.find(p=>p.kind==='heading' || p.kind==='title' || p.kind==='caption' || flowText(p.runs,false).length>52);
    if (!boundary || y-bottom(boundary.box)<13 || y-bottom(boundary.box)>57) continue;
    const top=bottom(boundary.box)+.6;
    const labels=before.filter(p=>p.box[1]>=top && p.kind!=='reference');
    const frame=labels.reduce((b,p)=>union(b,p.box),[x,top,Math.max(w,Math.min(boundary.box[2],100-x)),y-top-.55]);
    if (!labels.length && y-top<17 || frame[2]<25) continue;
    boxes.push(padded(frame,.25));
  }
  return boxes.filter((box,i)=>!boxes.some((b,j)=>i!==j && contains(b,box) && (j<i || !contains(box,b))));
}

// 窄栏图下的题注与另一栏正文可能按行保存为双格。仅在已识别的图下、两栏及译文格数明确时分开读。
function splitCaption(data:PdfPage,group:FlowBlock) {
  if (group.kind!=='table' || !data.images?.length || group.runs.some(r=>r.original.split('\t').length!==2 || r.translation && r.translation.split('\t').length!==2)) return;
  const side=group.runs[0].original.split('\t').findIndex(text=>caption.test(text));
  if (side<0) return;
  const cells=group.runs.map(r=>data.blocks.find(b=>b.id===r.block)?.lines);
  const first=cells[0]?.[side];
  if (!first || !data.images.some(b=>across(b,first.box)>first.box[2]*.6 && Math.abs(bottom(b)-first.box[1])<4)) return;
  if (cells.some(row=>row?.length!==2 || row[1-side].text.length<12 || Math.abs(row[side].box[0]-first.box[0])>2)) return;
  return [0,1].map((column):FlowBlock=>{
    const runs=group.runs.map((run,i)=>({...run,original:run.original.split('\t')[column],translation:run.translation?.split('\t')[column],box:cells[i]![column].box}));
    return {kind:column===side?'caption':'body',runs,page:data.page,box:runs.slice(1).reduce((b,r)=>union(b,r.box!),runs[0].box!)};
  });
}

/** 同时给精读页与导出使用；不修改输入页、块、坐标、笔记或译文。 */
export function sourceFlow(data:PdfPage,items:PdfMark[]):FlowBlock[] {
  const page=data.page, marks=items.filter(m=>m.page===page);
  const byBlock=new Map<string,PdfMark[]>();
  for (const m of marks) if (m.block) {
    const group=byBlock.get(m.block) ?? [];
    group.push(m);byBlock.set(m.block,group);
  }
  const typical=bodyEm(data);
  const result:FlowBlock[]=[];
  for (const {block:b,marks:related,fragments,display,inline} of mathRows(data,byBlock,typical)) {
    if (!related.length && (bottom(b.box)<7 || b.box[1]>91) && /^\s*[-–—]?\s*\d{1,5}(?:\s*\/\s*\d+)?\s*[-–—]?\s*$/.test(b.text)) continue;
    const kind=display ? 'formula' : inline ? 'body' : kindOf(page,b,typical);
    const regions=kind==='body' ? expressionRegions(data,b,fragments) : [];
    const pieces=paragraphs(data,b,related,kind,regions);
    const last=result.at(-1);
    if (inline && b.text.includes('\t')) {
      for (const piece of pieces) for (const r of piece.runs) {
        r.original=r.original.replace(/\t/g,' ');
        r.translation=r.translation?.replace(/\t/g,' ');
      }
    }
    if (display || (inline && !regions.length)) {
      const runs=pieces.flatMap(p=>p.runs);
      let box=b.box;
      for (const {block:part,marks} of fragments) {
        box=union(box,part.box);
        runs.push(...paragraphs(data,part,marks,'formula').flatMap(p=>p.runs));
      }
      const crop=padded(box,typical*(display ? .13 : .025));
      const widthEm=crop[2]*data.width/(typical*data.height);
      result.push({page,kind:'formula',box,crop,runs,widthEm});
      continue;
    }
    if (last?.kind==='title' && kind!=='title' && !headingText(b) && kind!=='table' && b.text.length<220 && !finished.test(b.text) && pieces.length===1) {
      pieces[0].kind='body';pieces[0].byline=true;
    }
    if (last && pieces.length) {
      const gap=b.box[1]-bottom(last.box);
      const contiguous=gap>=-typical*.4 && gap<typical*1.35;
      if (kind==='title' && last.kind==='title' && contiguous || kind==='table' && last.kind==='table' && contiguous &&
          last.runs[0].original.split('\t').length===pieces[0].runs[0].original.split('\t').length && Math.abs(b.box[0]-last.box[0])<3) {
        last.runs.push(...pieces.shift()!.runs);last.box=union(last.box,b.box);
      } else if ((contiguous || bottom(last.box)>65 && b.box[1]<36 && b.box[0]>right(last.box)) && stitch(last,pieces[0])) pieces.shift();
    }
    result.push(...pieces);
  }
  if (!result.length) result.push({kind:'scan',page,box:[0,0,100,100],crop:[0,0,100,100],runs:[]});
  else {
    for (let i=result.length-1;i>=0;i--) {
      const split=splitCaption(data,result[i]);
      if (split) result.splice(i,1,...split);
    }
    for (const area of figures(data,result)) {
      const runs:FlowRun[]=[];
      // 小图例、表头等已经在原图内，保留译文和锚点；不吞掉与背景图相交的普通正文。
      const labels=result.filter(b=>!b.crop && contains(area,b.box) && b.kind!=='caption' && b.kind!=='heading' && b.kind!=='title' && flowText(b.runs,false).length<65);
      for (const group of labels) { runs.push(...group.runs);result.splice(result.indexOf(group),1); }
      const nearby=result.findIndex(b=>b.kind==='caption' && across(b.box,area)>0 && b.box[1]>=bottom(area)-.5 && b.box[1]-bottom(area)<10);
      const next=nearby!==-1?nearby:result.findIndex(b=>b.box[1]>=bottom(area)-.3 && across(b.box,area)>0);
      result.splice(next===-1 ? result.length : next,0,{kind:'image',page,box:area,crop:area,runs});
    }
    for (const block of result) if (block.kind==='table') {
      const cells=block.runs[0].original.split('\t').length;
      if (cells>6) block.crop=padded(block.box,.25);
      for (const run of block.runs) if (run.translation && run.translation.split('\t').length!==cells) {
        // 重拆后格数有变，解除整表与单格译文的配对。
        run.mark=undefined;run.translation=undefined;run.paired=false;
      }
    }
  }
  // 没有可靠来源的历史稿只用于主动查找和 TXT 备份，不参与正文排版或跨页拼接。
  const used=new Set(result.flatMap(b=>b.runs.map(r=>r.mark?.id)));
  for (const mark of marks) if (mark.translation && !used.has(mark.id)) {
    const source=data.blocks.find(b=>b.id===mark.block) ?? data.legacyBlocks?.find(b=>b.id===mark.block);
    result.push({page,kind:'extra',box:source?.box ?? mark.box ?? [0,0,100,100],runs:[{
      page,block:mark.block ?? '',sentence:mark.sentence,original:'',translation:readableTranslation(mark,source),mark,
    }]});
  }
  return result;
}
