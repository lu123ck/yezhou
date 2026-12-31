import { area,plain,rowsOf,type Atom,type Region,type Row } from './articleLayout';
import type { PdfPage } from './document';
import type { CellParagraph,FlowRun,TableCell } from './flowTypes';
import { joined } from './sentences';

// 各格的行距、折行和段数可能不同，按格独立恢复段落。
function paragraph(rows:Row[],dx:number):CellParagraph {
  const parts=rows.flatMap(r=>r.parts);
  const original=joined(rows.map(r=>plain(r.parts,dx)).join('\n'));
  const spans:NonNullable<CellParagraph['spans']>=[];
  let at=0;
  for (const p of parts) {
    while (original[at]===' ') at++;
    if (!original.startsWith(p.s,at)) break;
    const bold=p.bold,italic=/italic|oblique|[-+]it(?:al)?\b/i.test(p.face),last=spans.at(-1);
    const text=(at && original[at-1]===' '?' ':'')+p.s;
    if (last && last.bold===bold && last.italic===italic) last.text+=text;
    else spans.push({text,bold,italic});
    at+=p.s.length;
  }
  const styled=at===original.length && spans.some(s=>s.bold || s.italic);
  return {block:parts[0].id,box:area(parts),original,spans:styled?spans:undefined};
}

type SimpleCell=(parts:Atom[],y:number,e:number,dx:number)=>TableCell|undefined;
export function ruledText(data:PdfPage,parts:Atom[],{x,y}:NonNullable<Region['grid']>,e:number,dx:number,simple:SimpleCell) {
  // 文本表仅含已核实的格线。遇到图标、分数线或嵌套结构时保留原图。
  for (const [l,t,w,h] of data.paths ?? []) {
    if (l+w<=x[0] || l>=x.at(-1)! || t+h<=y[0] || t>=y.at(-1)!) continue;
    if (w<.3 && x.some(v=>Math.abs(l+w/2-v)<.1) || h<.25 && y.some(v=>Math.abs(t+h/2-v)<.1)) continue;
    return;
  }
  const grid=y.slice(1).map(()=>x.slice(1).map(():Atom[]=>[]));
  for (const p of parts) {
    const i=y.findIndex(v=>v>p.y-.32*p.e)-1,j=x.findIndex(v=>v>(p.x+p.r)/2)-1;
    if (i<0 || j<0 || p.x<x[j]-.12 || p.r>x[j+1]+.12 || p.y-.62*p.e<y[i]-.1 || p.y+.1*p.e>y[i+1]+.1) return;
    grid[i][j].push(p);
  }
  if (grid.some(row=>row.some(a=>!a.length))) return;
  if (x.some((v,i)=>i && v-x[i-1]<dx*1.2)) return;
  const long=grid.some(row=>row.some(a=>rowsOf(a.filter(p=>p.e>=e*.8),e).length>1 ||
    a.some(p=>p.s.length>28 || /italic|oblique/i.test(p.face))));
  const runs:(FlowRun & {cells:TableCell[];box:number[];colSpan?:number})[]=[];
  for (const row of grid) {
    const cells:TableCell[]=[];
    for (const group of row) {
      const rows=rowsOf(group,e);
      if (!long) {
        const base=rowsOf(group.filter(p=>p.e>=e*.8),e);
        if (base.length!==1) return;
        const cell=simple(group.sort((a,b)=>a.x-b.x),base[0].y,base[0].e,dx);
        if (!cell) return;
        cells.push(cell);continue;
      }
      if (group.some(p=>p.math || p.e<e*.78 || p.e>e*1.35)) return;
      const groups:Row[][]=[];
      for (const r of rows) {
        const last=groups.at(-1)?.at(-1);
        if (last && r.y-last.y<e*.78 || r.parts.some((p,k)=>k && p.x<r.parts[k-1].r-dx*.12)) return;
        if (!last || r.y-last.y>e*1.65 || last.parts[0].id!==r.parts[0].id) groups.push([]);
        groups.at(-1)!.push(r);
      }
      const paragraphs=groups.map(g=>paragraph(g,dx));
      cells.push({block:paragraphs[0].block,box:area(group),original:paragraphs.map(p=>p.original).join('\n'),paragraphs});
    }
    runs.push({page:data.page,block:cells[0].block,box:area(row.flat()),original:cells.map(c=>c.original).join('\t'),cells});
  }
  return runs;
}
