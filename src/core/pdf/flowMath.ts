import type { PdfBlock, PdfPage } from './document';
import type { PdfLine } from './geometry';
import type { PdfMark } from './types';
import { readableTranslation, textBoxes } from './typography';
import { bodyEm, union } from './articleLayout';
export { bodyEm, union };

const right = ([x,,w]:number[])=>x+w;
const bottom = ([,y,,h]:number[])=>y+h;
const overlap = (a:number[],b:number[])=>Math.min(right(a),right(b))-Math.max(a[0],b[0]);
const operator = /[=∑∫√≥≤≈≠∈∉∏∥]/;
const equationNumber = /^\s*\((?:[A-Z]\.)?\d{1,4}(?:[.\-]\d+)*[a-z]?\)\s*$/i;
const numbersOnly = (b:PdfBlock)=>b.lines.length>0 && b.lines.every(l=>equationNumber.test(l.text));

export function padded([x,y,w,h]:number[],pad:number) {
  const left=Math.max(0,x-pad),top=Math.max(0,y-pad);
  return [left,top,Math.min(100,x+w+pad)-left,Math.min(100,y+h+pad)-top];
}

// 数学字体可以占一句话的大半。去除公式后仍含正文的短句按正文处理。
export function formulaBlock(block:PdfBlock) {
  const {text,lines,math}=block;
  if (math?.length) {
    const words=[];
    let from=0;
    for (const m of math) {
      words.push(text.slice(from,m.start));from=m.end;
    }
    words.push(text.slice(from));
    if (words.some(w=>/[a-z]{2,}\s+[a-z]{2,}|\p{Script=Han}{2}/iu.test(w)) ||
        words.length===2 && words.every(w=>/[a-z]{2,}/i.test(w))) return false;
  }
  if (lines.length && lines.every(l=>l.display || equationNumber.test(l.text)) && lines.some(l=>l.display)) return true;
  return text.length<140 && !/\p{L}{4}|\p{Script=Han}{3}|[a-z]{2,}\s+[a-z]{2,}/iu.test(text) && operator.test(text);
}

interface RowPart { block:PdfBlock; marks:PdfMark[] }
interface MathRow extends RowPart {
  fragments:RowPart[];
  display:boolean;
  inline:boolean;
}

// 同一高度可能既有左栏公式的下标，又有右栏表格的一行。这里只拆视图，原段号和已存编号不变。
function splitRow(row:MathRow,at:number) {
  const {block,marks}=row;
  const cells=block.lines;
  const cut=cells.slice(0,at).reduce((pos,l)=>pos+l.text.length+1,0);
  const before=block.math?.filter(m=>m.end<cut).length ?? 0;
  function slice(start:number,end:number,offset:number):MathRow {
    const lines=cells.slice(start,end),text=lines.map(l=>l.text).join('\t');
    const math=block.math?.filter(m=>m.start>=offset && m.end<=offset+text.length).map(m=>({start:m.start-offset,end:m.end-offset}));
    const box=lines.slice(1).reduce((area,l)=>union(area,l.box),lines[0].box);
    const part={...block,text,lines,box,math};
    const local=marks.map(m=>{
      if (!m.translation) return m;
      const values=m.translation.split('\t');
      if (values.length!==cells.length) return {...m,translation:undefined};
      const translation=values.slice(start,end).join('\t').replace(/\{\{(\d+)\}\}/g,(_,n)=>`{{${Number(n)-(offset?before:0)}}}`);
      const local={...m,translation};
      // 各格独立比对。与原文相同的片段（如下标）保留原样，跳过译文排版。
      return readableTranslation(local,part)===text ? {...m,translation:undefined} : local;
    });
    return {block:part,marks:local,display:formulaBlock(part),fragments:[],inline:false};
  }
  return [slice(0,at,0),slice(at,cells.length,cut)];
}

function separateColumns(rows:MathRow[]) {
  if (!rows.some(r=>r.block.math?.length && (r.display || r.block.text.includes('\t')))) return rows;
  const lines=rows.flatMap(r=>r.block.lines).filter(l=>l.text.length>=20 && !l.display && l.box[2]>22 && l.box[2]<48);
  const left=lines.filter(l=>l.box[0]<24 && right(l.box)<54),rightSide=lines.filter(l=>l.box[0]>45 && l.box[0]<62);
  if (left.length<3 || rightSide.length<3) return rows;
  const edge=Math.min(...rightSide.map(l=>l.box[0]));
  const end=Math.max(...left.map(l=>right(l.box)));
  if (edge-end<.5 || edge-end>8 || !left.slice(0,24).some(l=>rightSide.some(r=>Math.abs(l.box[1]-r.box[1])<1.8))) return rows;
  const gutter=(edge+end)/2;
  const result:MathRow[]=[],column:MathRow[]=[];
  for (const row of rows) {
    const {block:b}=row;
    if (b.box[0]>=gutter) column.push(row);
    else if (right(b.box)<=gutter) result.push(row);
    else {
      const at=b.lines.findIndex(l=>l.box[0]>=gutter);
      if (at>0 && b.text.includes('\t') && b.lines.slice(0,at).every(l=>right(l.box)<=gutter) && b.lines.slice(at).every(l=>l.box[0]>=gutter)) {
        const [l,r]=splitRow(row,at);result.push(l);column.push(r);
      } else { result.push(...column,row);column.length=0; }
    }
  }
  return result.concat(column);
}

function fragment(b:PdfBlock) {
  return b.text.length<110 && !/[a-z]{4}|\p{Script=Han}{2}/iu.test(b.text) &&
    (!!b.math?.length || b.lines.every(l=>l.text.length<=3));
}

// 找到承载这些小字的物理行。按基线距离选择，不假设上标总是排在主行之后。
function lineDistance(line:PdfLine,b:PdfBlock,height:number) {
  if (line.baseline==null || !line.em || !b.lines.some(l=>l.pieces?.length)) {
    const overlapY=Math.min(bottom(line.box),bottom(b.box))-Math.max(line.box[1],b.box[1]);
    return overlapY>0 ? Math.abs(line.box[1]-b.box[1]) : Infinity;
  }
  let d=0;
  for (const l of b.lines) for (const p of l.pieces ?? []) d=Math.max(d,Math.abs(p.y*100/height-line.baseline));
  return d<=line.em*.62 ? d : Infinity;
}

/** 两步独立处理：先找正文行里的浮动符号，再把分子、分母、求和上下限和式号合回原式。 */
export function mathRows(data:PdfPage,byBlock:Map<string,PdfMark[]>=new Map(),typical=bodyEm(data)) {
  const rows=separateColumns(data.blocks.map(block=>({block,marks:byBlock.get(block.id) ?? [],
    fragments:[],display:formulaBlock(block),inline:false})));
  const attached=new Set<MathRow>();
  for (const [i,row] of rows.entries()) {
    const b=row.block;
    if (b.box[3]>typical*1.65 || !fragment(b) || numbersOnly(b) || b.lines.length>32) continue;
    let nearest:MathRow|undefined, distance=Infinity;
    for (const target of rows.slice(Math.max(i-3,0),i+4)) {
      const host=target.block;
      if (target===row || target.display || attached.has(target) || !host.math?.length || fragment(host) ||
        overlap(host.box,b.box)<=0 || host.lines.length>200 || host.box[1]>bottom(b.box) || bottom(host.box)<b.box[1]) continue;
      if (host.text.includes('\t') && (!operator.test(host.text) || host.lines.length>4)) continue;
      if (!operator.test(host.text) && !host.math.some(m=>m.end-m.start>1) && !b.math?.length) continue;
      for (const l of host.lines) {
        if (overlap(l.box,b.box)<=0 && !host.text.includes('\t')) continue;
        const d=lineDistance(l,b,data.height);
        if (d<distance) { distance=d;nearest=target; }
      }
    }
    if (nearest) {
      nearest.fragments.push({block:b,marks:row.marks});nearest.inline=true;attached.add(row);
    }
  }
  const result:MathRow[]=[];
  let area:number[]|undefined,numbered=false;
  for (const row of rows) {
    if (attached.has(row)) continue;
    const b=row.block,last=result.at(-1);
    const label=b.lines.some(l=>equationNumber.test(l.text));
    if (area && last && !row.inline && !last.inline && (row.display || last.display) &&
        (row.display || fragment(b) || numbersOnly(b)) && (last.display || fragment(last.block) || numbersOnly(last.block))) {
      const gap=Math.max(b.box[1]-bottom(area),area[1]-bottom(b.box));
      const horizontal=overlap(area,b.box);
      const touching=gap<typical*.09 && horizontal>-typical;
      const aligned=(numbersOnly(b) || numbersOnly(last.block)) && gap<0 && horizontal>-32;
      const combined=union(area,b.box);
      if ((touching || aligned) && !(numbered && label) && combined[3]<typical*10) {
        area=combined;numbered ||= label;
        last.fragments.push({block:b,marks:row.marks});last.display=true;
        continue;
      }
    }
    result.push(row);area=b.box;numbered=label;
  }
  return result;
}

interface Span {start:number;end:number}
interface Region extends Span {box:number[];base?:number;em?:number;min:number;max:number;close?:string;}

// 下标占了本行文字流里的“空格”，右括号常常被 PDF.js 拆进下一格。只合并紧邻、同基线的闭合符号。
function splitClosing(block:PdfBlock,span:Span) {
  if (block.text[span.end]!=='\t') return;
  const close=block.text[span.end+1];
  const open=close===')' ? '(' : close===']' ? '[' : close==='}' ? '{' : '';
  if (!open) return;
  const prefix=block.text.slice(span.start,span.end);
  if (prefix.split(open).length<=prefix.split(close).length) return;
  let offset=0;
  for (const [i,line] of block.lines.entries()) {
    offset+=line.text.length+1;
    if (offset!==span.end+1) continue;
    const next=block.lines[i+1],p=next?.pieces?.[0];
    if (line.baseline!=null && next?.baseline!=null && line.em && Math.abs(line.baseline-next.baseline)<line.em*.1 &&
        p?.horizontal && p.start===0 && p.end===1 && next.text[0]===close && p.x-(line.pieces?.at(-1)?.x ?? 0)<p.em*3) return {close,p};
  }
}

// 数学字体的上下边界常常是整个字库的高度，而非这个符号的墨迹。用实际基线限定裁片。
export function expressionRegions(data:PdfPage,block:PdfBlock,fragments:RowPart[]) {
  if (!block.math?.length || block.math.length>150 || block.lines.length>200) return [];
  const result:Region[]=[];
  const sx=100/data.width,sy=100/data.height;
  let pos=0;
  for (const line of block.lines) {
    const from=pos;pos+=line.text.length+1;
    for (const m of block.math) {
      if (m.start<from || m.end>=pos) continue;
      const pieces=line.pieces?.filter(p=>p.start+from>=m.start && p.end+from<=m.end);
      if (!pieces?.length || !line.em || line.baseline==null || !pieces.every(p=>p.horizontal)) {
        const boxes=textBoxes(block,m);
        if (boxes.length===1) result.push({...m,box:padded(boxes[0],.065),min:boxes[0][0],max:right(boxes[0])});
        continue;
      }
      const base=line.baseline,em=line.em;
      const x=Math.min(...pieces.map(p=>p.x))*sx,end=Math.max(...pieces.map(p=>p.x+p.advance))*sx;
      const top=Math.min(base-em*.84,...pieces.map(p=>(p.y-p.em*.64)*sy));
      const low=Math.max(base+em*.25,...pieces.map(p=>(p.y+p.em*.12)*sy));
      const min=line.pieces!.filter(p=>p.end+from<=m.start).at(-1);
      const max=line.pieces!.find(p=>p.start+from>=m.end);
      const box=[x,top,end-x,low-top];
      result.push({...m,box,base,em,min:min?(min.x+min.advance)*sx:block.box[0],max:max?max.x*sx:right(block.box)});
    }
  }
  for (const {block:b} of fragments) for (const line of b.lines) {
    if (!line.pieces?.length) return [];
    for (const p of line.pieces) {
      const x=p.x*sx,end=(p.x+p.advance)*sx,y=p.y*sy;
      let target:Region|undefined,best=Infinity;
      for (const r of result) {
        if (r.base==null || !r.em || Math.abs(r.base-y)>.62*r.em || x<r.min-.08 || end>r.max+.08) continue;
        const gap=Math.max(0,r.box[0]-end,x-right(r.box));
        if (gap>2.4*r.em*data.height/data.width) continue;
        const score=gap+Math.abs(r.base-y);
        if (score<best) { best=score;target=r; }
      }
      if (!target) return [];
      const base=target.base!,em=target.em!;
      const high=Math.max(base-1.04*em,y-p.em*sy*.76),low=Math.min(base+.34*em,y+p.em*sy*.15);
      target.box=union(target.box,[x,high,end-x,low-high]);
    }
  }
  if (fragments.length) for (let i=result.length-1;i>=0;i--) {
    const r=result[i],closing=splitClosing(block,r);
    if (!closing || closing.p.x*sx-right(r.box)>.4*(r.em ?? 0)*sx/sy) continue;
    r.close=closing.close;
    r.box[2]=(closing.p.x+closing.p.advance)*sx-r.box[0];
    if (result[i+1]?.start===r.end+1 && result[i+1].end===r.end+2) result.splice(i+1,1);
  }
  for (const r of result) if (r.em) {
    const [x,y,w,h]=r.box, pad=r.em*.045*data.height/data.width;
    const left=Math.max(0,x-Math.min(pad,Math.max(0,x-r.min)*.5));
    const end=Math.min(100,x+w+Math.min(pad,Math.max(0,r.max-x-w)*.5));
    r.box=[left,Math.max(0,y),end-left,Math.min(100,y+h)-Math.max(0,y)];
  }
  return result;
}
