import { contrastRatio } from '@/core/workbench/contrast';
import type { PdfPage } from './document';
import type { PdfLine } from './geometry';
import type { FlowBlock,FlowRun,TableCell } from './flowTypes';
import { area,endX,endY,inside,plain,rowsOf,type Atom,type Region } from './articleLayout';
import { ruledText } from './ruledText';

export function regionAtoms(parts:Atom[],box:number[]) {
  return parts.filter(p=>inside(box,(p.x+p.r)/2,p.y-p.e*.34,.1));
}

// 同一原段号内也可能重复数字，必须是同一位置的一整格。
export function matchesCell(cell:TableCell,line:PdfLine) {
  const [x,y,w,h]=line.box,b=cell.box;
  return Math.abs(x-b[0])<.2 && Math.abs(x+w-endX(b))<.2 && Math.abs(y+h/2-b[1]-b[3]/2)<Math.min(h,b[3])*.5 &&
    line.text.replace(/\s/g,'')===cell.original.replace(/\s/g,'');
}

interface Rule { at:number; from:number; to:number; cells:number }

// 期刊常逐格绘制边框，合并表头和跨行单元格会改变各行的线段数。
// 沿同一基线连接相邻端点，恢复完整表线。
function connect(lines:Rule[]) {
  const result:Rule[]=[];
  lines.sort((a,b)=>a.at-b.at);
  for (let i=0;i<lines.length;) {
    const start=i++;
    while (i<lines.length && lines[i].at-lines[start].at<.09) i++;
    let last:Rule|undefined;
    for (const line of lines.slice(start,i).sort((a,b)=>a.from-b.from)) {
      if (!last || line.from>last.to+.22) {
        result.push(line);last=line;
      } else {
        if (Math.abs(line.from-last.to)<.22 && line.to>last.to+.3) last.cells++;
        last.to=Math.max(last.to,line.to);
      }
    }
  }
  return result;
}

export function gridTables(paths:number[][],parts:Atom[],em:number,closed=true):Region[] {
  const across:Rule[]=[],down:Rule[]=[];
  for (const [x,y,w,h] of paths) {
    if (h<.25 && w>=1) across.push({at:y+h/2,from:x,to:x+w,cells:1});
    if (w<.3 && h>=em*.55) down.push({at:x+w/2,from:y,to:y+h,cells:1});
  }
  if (across.length<3 || !down.length) return [];
  const rows=connect(across),columns=connect(down);
  if (rows.length*columns.length>500000) return [];
  // 两张等宽表可能共用左右边界坐标。只连接被同一根竖线穿过的横线。
  const roots=rows.map((_,i)=>i);
  function root(i:number) {
    while (roots[i]!==i) {roots[i]=roots[roots[i]];i=roots[i];}
    return i;
  }
  const crossings=new Map<Rule,number>();
  for (const col of columns) {
    let first=-1;
    for (let i=0;i<rows.length;i++) {
      const row=rows[i];
      if (row.at<col.from-.18 || row.at>col.to+.18 || row.from>col.at+.2 || row.to<col.at-.2) continue;
      if (first<0) first=i;
      else { roots[root(i)]=root(first);crossings.set(col,first); }
    }
  }
  const groups=new Map<number,{rows:Rule[];cols:Rule[]}>();
  for (const [col,i] of crossings) {
    const id=root(i);
    if (!groups.has(id)) groups.set(id,{rows:[],cols:[]});
    groups.get(id)!.cols.push(col);
  }
  rows.forEach((row,i)=>groups.get(root(i))?.rows.push(row));
  const result:Region[]=[];
  for (const {rows,cols} of groups.values()) {
    if (rows.length<3) continue;
    const top=rows[0],bottom=rows.at(-1)!,w=top.to-top.from,h=bottom.at-top.at;
    if (h<em*1.6 || w<12 || Math.abs(top.from-bottom.from)>.4 || Math.abs(top.to-bottom.to)>.4 ||
      rows.some(r=>r.from<top.from-.4 || r.to>top.to+.4) || !rows.some(r=>r.at>top.at+.5*em && r.at<bottom.at-.5*em)) continue;
    const inner=cols.filter(c=>c.at>top.from+1 && c.at<top.to-1 && c.to-c.from>=h*.55);
    if (!inner.length) continue;
    const box=[top.from,top.at,w,h];
    const near=parts.filter(p=>p.x>=top.from-1 && p.r<=top.to+1 && p.y<top.at && top.at-p.y<em*3);
    const caption=rowsOf(near,em).some(r=>/^(?:续?表\s*\d|table\s*(?:\d|[IVX]+\b))/i.test(r.parts.map(p=>p.s).join('')));
    // 没有表题的对照表也可能有完整外框和列线。先核对各边，
    // 使逐格绘制的横线随整表归组，避免三线表识别只取到半张表。
    const vertical=cols.filter(c=>c.from<=top.at+.2 && c.to>=bottom.at-.2 && c.at>=top.from-.2 && c.at<=top.to+.2);
    const frame=closed && vertical.length>=3 && Math.abs(vertical[0].at-top.from)<.22 &&
      Math.abs(vertical.at(-1)!.at-top.to)<.22;
    const mesh=frame && vertical.length===inner.length+2 && vertical.length<=13 &&
      rows.every(r=>Math.abs(r.from-top.from)<.22 && Math.abs(r.to-top.to)<.22) && rows.length<=121;
    // 图里的坐标网格也有交点，但一般没有逐格边线和分布于网格内部的多行文字。
    if (!caption && !frame && (inner.length<2 || rows.filter(r=>r.cells>=3).length<3)) continue;
    const cells=parts.filter(p=>inside(box,(p.x+p.r)/2,p.y-p.e*.32,0));
    const minimum=frame?1:2;
    if (cells.some(p=>p.x<top.from-1 || p.r>top.to+1) || !inner.some(c=>
      cells.filter(p=>p.r<c.at+.2).length>=minimum && cells.filter(p=>p.x>c.at-.2).length>=minimum)) continue;
    const grid=mesh?{x:vertical.map(v=>v.at),y:rows.map(r=>r.at)}:undefined;
    if (frame && !caption) {
      const y=rows.map(r=>r.at);
      // 坐标轴刻度大多位于外框之外。至少需要两行内部文字，排除穿过列线的字。
      // 一旦边界确定，缺字、跨线等只影响可否排成文字，不应导致半张表落回正文。
      const occupied=new Set<number>();
      for (const c of cells) if (!inner.some(v=>v.at>c.x+.12 && v.at<c.r-.12)) occupied.add(y.findIndex(v=>v>c.y-.32*c.e));
      if (occupied.size<2) continue;
    }
    result.push({kind:'table',box,grid,frame});
    if (result.length===128) break;
  }
  return result;
}

// 同列的上下标可能来自别的逻辑段，甚至与正文相邻。只认紧跟唯一宿主的小字；
// 不用 PDF 字流顺序猜读法，也不把上下叠放的 p、th 拼成普通单词。
function cellOf(parts:Atom[],y:number,e:number,dx:number):TableCell|undefined {
  const base=parts.filter(p=>Math.abs(p.y-y)<e*.095);
  if (!base.length || base.some((p,i)=>p.e<e*.8 || i && p.x<base[i-1].r-dx*.12)) return;
  let right=parts[0].r;
  for (const p of parts) {
    if (p.x-right>dx*.7) return;
    right=Math.max(right,p.r);
  }
  const cell:TableCell={block:base[0].id,box:area(parts),original:plain(base,dx)};
  if (base.every(p=>p.bold)) cell.bold=true;
  const color=base[0].piece?.color;
  if (color && base.every(p=>p.piece?.color===color)) {
    const rgb=parseInt(color.slice(1),16),r=rgb>>16,g=rgb>>8&255,b=rgb&255;
    if (Math.max(r,g,b)-Math.min(r,g,b)>28 && contrastRatio([r,g,b],[255,255,255])>=4.5) cell.color=color;
  }
  if (base.length===parts.length) return cell;
  const small=parts.filter(p=>!base.includes(p));
  if (small.length>2 || small.some(p=>p.e>=e*.8 || p.e<e*.44 || !/^[\p{L}\d*＊]+$/u.test(p.s))) return;
  const host=base.findLastIndex(p=>p.r<=small[0].x+dx*.08);
  if (host<0 || !/[\p{L}\d]$/u.test(base[host].s) || small.some(p=>Math.abs(p.x-base[host].r)>dx*.23 || base[host+1] && p.r>base[host+1].x+dx*.08)) return;
  const sub=small.find(p=>p.y>y+e*.1)?.s ?? '',sup=small.find(p=>p.y<y-e*.2)?.s ?? '';
  if (Number(!!sub)+Number(!!sup)!==small.length) return;
  const before=plain(base.slice(0,host+1),dx),tail=plain(base.slice(host+1),dx);
  const after=tail && base[host+1].x-Math.max(...small.map(p=>p.r))>dx*.125 && !/^[,.;:!?，。；：）)\]]/.test(tail)?' '+tail:tail;
  cell.script={before,sub,sup,after};
  cell.original=before+(sub?'_'+sub:'')+(sup?'^'+sup:'')+after;
  return cell;
}

/** 只在已识别的表区内找贯穿所有行的空白带。每行各列都要有正文基线，
 * 空格、跨行表头、图形或难以辨认的字形一律保留原表，不补值、不丢行。 */
export function tableRows(data:PdfPage,box:number[],parts:Atom[],side:Atom[],grid?:Region['grid']) {
  if (parts.length<(grid?4:6) || parts.length>2400 || parts.some(p=>!(p.r>p.x) || p.x<box[0]-.3 || p.r>endX(box)+.3 ||
      /[\p{Cc}\p{Co}�∑∫√]/u.test(p.s)) || side.some(p=>inside(box,p.x,p.y))) return;
  const overlaps=(b:number[])=>b[0]<endX(box) && endX(b)>box[0] && b[1]<endY(box) && endY(b)>box[1];
  if (data.images?.some(overlaps) || (data.forms ?? data.vectorImages)?.some(overlaps)) return;
  const e=parts.map(p=>p.e).sort((a,b)=>a-b)[parts.length>>1],dx=e*data.height/data.width;
  if (!(e>0 && dx>0)) return;
  if (grid) return ruledText(data,parts,grid,e,dx,cellOf);
  const rows=rowsOf(parts.filter(p=>p.e>=e*.8),e);
  if (rows.length<3 || rows.length>120 || rows.some((r,i)=>r.e>e*1.25 || i && r.y-rows[i-1].y<e*.8)) return;
  for (const p of parts) if (p.e<e*.8) {
    const hits=rows.filter(r=>p.y-r.y>=-r.e*.62 && p.y-r.y<=r.e*.46);
    if (hits.length!==1) return;
    hits[0].parts.push(p);
  }
  const first=rows[0];
  // 顶行只有一个居中标题且下方有通栏分隔线时，用其余行确定列边界。
  const title=rows.length>=4 && first.parts.length===1 && /\p{L}/u.test(first.parts[0].s) &&
    Math.abs(first.x+first.r-box[0]-endX(box))<dx && data.paths?.some(([x,y,w,h])=>h<.25 &&
      Math.abs(x-box[0])<.3 && Math.abs(w-box[2])<.3 && y>first.y && y<rows[1].y);
  const ordered=(title?rows.slice(1).flatMap(r=>r.parts):parts.slice()).sort((a,b)=>a.x-b.x),cuts:number[]=[];
  let right=ordered[0].r;
  for (const p of ordered) {
    if (p.x-right>dx*.78) cuts.push((right+p.x)/2);
    right=Math.max(right,p.r);
  }
  if (!cuts.length || cuts.length>=12) return;
  // 表内路径仅含行列之间的格线时才转为文本表；含分数线、图标或色块时保留原图。
  for (const b of data.paths ?? []) {
    if (!overlaps(b)) continue;
    const [x,y,w,h]=b;
    if (h<.25 && !rows.some(r=>y+h/2>r.y-r.e*.68 && y+h/2<r.y+r.e*.1)) continue;
    if (w<.3 && !parts.some(p=>x+w/2>p.x+.06 && x+w/2<p.r-.06)) continue;
    return;
  }
  const runs:(FlowRun & {cells:TableCell[];box:number[]})[]=[];
  for (const row of rows) {
    const colSpan=title && row===first?cuts.length+1:undefined;
    const groups:Atom[][]=Array.from({length:colSpan?1:cuts.length+1},()=>[]);
    let column=0;
    for (const p of row.parts.sort((a,b)=>a.x-b.x)) {
      while (!colSpan && column<cuts.length && p.x>cuts[column]) column++;
      groups[column].push(p);
    }
    const cells:TableCell[]=[];
    for (const group of groups) {
      const cell=cellOf(group,row.y,row.e,dx);
      if (!cell) return;
      cells.push(cell);
    }
    runs.push({page:data.page,block:cells[0].block,box:area(row.parts),original:cells.map(c=>c.original).join('\t'),cells,colSpan});
  }
  return runs;
}

// 并排表的右表有时略高，按 y 排序会变成「右表、左表、左题、右题」。
// 只在各表下方各有一条独占的表题时配对；不修改精排候选行和旧段的编号。
export function parallelTables(blocks:FlowBlock[]) {
  const table=(b?:FlowBlock)=>b?.kind==='table' && b.role!=='algorithm';
  const center=(b:FlowBlock)=>b.box[0]+b.box[2]/2;
  for (let i=0;i<blocks.length-3;i++) {
    if (!table(blocks[i]) || table(blocks[i-1]) || !table(blocks[i+1])) continue;
    let j=i+2;
    while (table(blocks[j])) j++;
    const tables=blocks.slice(i,j).sort((a,b)=>a.box[0]-b.box[0]),captions=blocks.slice(j,j+tables.length);
    if (captions.length!==tables.length || !captions.every(b=>b.kind==='caption' && /^(?:table\b|续?表)/i.test(b.runs[0]?.original))) continue;
    captions.sort((a,b)=>center(a)-center(b));
    if (!tables.every((t,k)=>{
      const cap=captions[k],gap=cap.box[1]-endY(t.box);
      return (!k || endX(tables[k-1].box)<t.box[0] && endX(captions[k-1].box)<cap.box[0]) &&
        Math.max(t.box[1],tables[0].box[1])<Math.min(endY(t.box),endY(tables[0].box)) &&
        gap>=-.25 && gap<Math.max(1,cap.box[3])*3 && center(cap)>=t.box[0] && center(cap)<=endX(t.box);
    })) continue;
    blocks.splice(i,2*tables.length,...tables.flatMap((t,k)=>[t,captions[k]]));
    i+=2*tables.length-1;
  }
  return blocks;
}
