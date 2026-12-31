import type { PdfPage } from './document';
import { coversProse,figurePanels,graphicRegions } from './articleGraphics';
import { formInk } from './geometry';
import { gridTables } from './articleGrid';
import { area,contains,endX,endY,inside,rowsOf,union,type Atom,type Region,type Row } from './articleLayout';

const position=(a:Atom,b:number[],tol=0)=>inside(b,(a.x+a.r)/2,a.y-a.e*.32,tol);
const prose=(p:Atom)=>p.s.length>30 && /\p{L}{3,} .+ /u.test(p.s);
function ruled(paths:number[][],parts:Atom[],em:number,journal:boolean) {
  const groups:number[][][]=[];
  for (const b of paths.filter(b=>b[2]>=12 && b[3]<=.24 && b[1]>5.2 && endY(b)<97).sort((a,b)=>a[1]-b[1])) {
    const group=groups.find(g=>Math.abs(g[0][0]-b[0])<.28 && Math.abs(endX(g[0])-endX(b))<.28);
    if (!group) groups.push([b]);
    else if (b[1]-group.at(-1)![1]>.22) group.push(b);
  }
  const result:Region[]=[];
  for (const group of groups) {
    if (group.length<3) continue;
    // 同栏可能有几张同宽表格。正文、图题或新表题是比行间距更强的分界证据。
    let from=0,algorithm=false;
    for (let i=1;i<=group.length;i++) {
      const first=group[from],last=group[i-1];
      if (i===from+1) algorithm=parts.some(p=>p.x>=first[0]-.3 && p.x<endX(first) && p.y>=first[1]-.15 &&
        p.y<first[1]+2.1*em && /^(?:algorithm\b|算法)/i.test(p.s));
      if (i<group.length) {
        const gap=group[i][1]-last[1];
        if (gap<2.3*em && !(journal && i-from>=3) || algorithm && i-from<3) continue;
        const between=parts.filter(p=>p.x>=first[0]-4 && p.x<endX(first) && p.y>last[1] && p.y<group[i][1]);
        // 中文表题的“表”、序号、说明常分属三种字体；仅采信靠近下一条顶线的独立题注。
        const caption=journal && rowsOf(between.filter(p=>group[i][1]-p.y<em*3),em)
          .some(r=>/^表\s*\d/.test(r.parts.map(p=>p.s).join('')));
        if (!caption && gap<35*em && !algorithm && !between.some(p=>/^(?:(?:fig(?:ure)?\.?|table)\s*(?:\d|[IVX]+\b)|[图表]\s*\d)/i.test(p.s)) &&
            between.filter(p=>prose(p) && p.r-p.x>first[2]*.76).length<2) continue;
      }
      if (i-from>=3 && last[1]-first[1]>em*1.45) {
        const box=union(first,last);
        // 两行以上连续正文横穿候选区域时，排除普通表格候选。
        const through=parts.filter(p=>prose(p) && p.y>box[1] && p.y<endY(box) && p.x<box[0]-em && p.r>endX(box)+em);
        if (algorithm || through.length<2) result.push({box,kind:'table',algorithm});
      }
      from=i;
    }
  }
  return result;
}

/** Form 里的文字常是坐标轴而不是正文。只有足够的绘制证据才把整个区域视为图。 */
export function figures(data:PdfPage,parts:Atom[],em:number,journal=false,structured=true) {
  const panels=structured?figurePanels(data,parts,em):[];
  if (panels.length) {
    const taken=new Set(panels.flatMap(p=>p.caption ?? []));
    parts=parts.filter(p=>!taken.has(p) && !panels.some(r=>position(p,r.box,.1)));
    const outside=(b:number[])=>!panels.some(r=>contains(r.box,formInk.get(b) ?? b,.25));
    data={...data,forms:(data.forms ?? data.vectorImages)?.filter(outside),images:data.images?.filter(outside),paths:data.paths?.filter(outside)};
  }
  // 分栏和公式识别前先保护完整表格。后续三线表、矢量图识别也不再看到这些格线和格内字。
  let tables=gridTables(data.paths ?? [],parts,em,structured).slice(0,128-panels.length);
  // 无 Form 的矢量图也可能有闭合附表。图题指向更高的绘图区，
  // 且绘图区覆盖整张表时，附表随图保留。
  if (tables.some(t=>t.frame) && parts.some(p=>/^(?:fig|图)/i.test(p.s))) {
    const drawings=graphicRegions(data,parts,em).filter(r=>r.captioned);
    tables=tables.filter(t=>!t.frame || !drawings.some(r=>contains(r.box,t.box,.25) && t.box[1]-r.box[1]>em*2.5));
  }
  if (tables.length) {
    parts=parts.filter(p=>!tables.some(t=>position(p,t.box,.1)));
    data={...data,paths:data.paths?.filter(p=>!tables.some(t=>contains(t.box,p,.3)))};
  }
  const paths=data.paths ?? [];
  const protectedRegions=[...panels,...tables];
  const regions:Region[]=[...protectedRegions];
  const add=(r:Region)=>{
    if (regions.length>=128 || regions.some(a=>contains(a.box,r.box,.45)) || protectedRegions.some(t=>
      Math.min(endX(t.box),endX(r.box))-Math.max(t.box[0],r.box[0])>.4 &&
      Math.min(endY(t.box),endY(r.box))-Math.max(t.box[1],r.box[1])>.4)) return;
    for (let i=regions.length-1;i>=0;i--) if (contains(r.box,regions[i].box,.45)) regions.splice(i,1);
    regions.push(r);
  };
  const listing=parts.filter(p=>/C(MI?TT|ourier)|Mono|Typewriter/i.test(p.face));
  if (listing.length>=10 && parts.some(p=>/^(?:listing\s+\d|代码清单)/i.test(p.s))) {
    const code=area(listing);
    const numbers=parts.filter(p=>/^\d+$/.test(p.s) && p.r<=code[0] && p.x>code[0]-8 && p.y>=code[1] && p.y<=endY(code));
    if (numbers.length>=5) add({kind:'image',algorithm:true,box:union(code,area(numbers))});
  }
  for (const region of graphicRegions(data,parts,em,structured)) add(region);
  for (const box of data.forms ?? data.vectorImages ?? []) {
    if (regions.some(r=>contains(r.box,box,.4))) continue;
    if (coversProse(parts,box,em)) continue;
    add({box,kind:'image'});
  }
  const large=paths.filter(b=>b[2]>=13 && b[3]>=5 && b[3]<72 && b[2]<94).sort((a,b)=>b[2]*b[3]-a[2]*a[3]);
  for (const box of large.slice(0,64)) {
    if (regions.some(r=>contains(r.box,box,.4)) || parts.filter(a=>prose(a) && position(a,box)).length>2) continue;
    if (paths.filter(p=>contains(box,p,.2)).length>=7) add({box,kind:'image'});
  }
  const localRules=paths.filter(p=>!regions.some(r=>contains(r.box,p,.25)) &&
    !(data.page>1 && p[1]<10 && p[2]>55 && p[3]<.2 && data.blocks.some(b=>b.box[1]<p[1] &&
      endY(b.box)<=p[1]+.15 && p[1]-endY(b.box)<em && b.lines.length===1 && b.text.length>12 && b.box[3]<=em*1.05)));
  for (const r of ruled(localRules,parts,em,journal)) add(r);
  const images=(data.images ?? []).filter(b=>b[2]>=3 && b[3]>=2.5 && b[2]*b[3]>17);
  for (const box of images) add({box,kind:'image'});
  // 环绕图无论来自位图、透明组或散落路径，都把窄图题留在同一侧。
  for (const region of regions) {
    if (region.kind!=='image' || region.algorithm || region.caption) continue;
    const [x,y,w,h]=region.box;
    const side=x>49 && w<37 && parts.some(p=>p.y>=y && p.y<y+h && p.x<x-18 && p.r<=x && prose(p)) &&
      parts.some(p=>p.r-p.x>57 && p.y>5 && p.y<95 && prose(p));
    const cap=side && parts.find(p=>Math.abs(p.x-x)<1.5 && p.y>y+h && p.y<y+h+em*3 && /^fig(?:ure)?\.?\s*\d+/i.test(p.s));
    if (cap && cap.r<=x+w+1) {
      const rows=rowsOf(parts.filter(p=>p.x>=x-.5 && p.r<=x+w+.8 && p.y>=cap.y-.1 && p.y<cap.y+em*10),em);
      let bottom=cap.y;
      for (const row of rows) {
        if (row.y-bottom>em*1.55 || row.e>cap.e*1.15) break;
        bottom=row.y;
        if (row.r<x+w-2 && /[。.!?]$/.test(row.parts.at(-1)!.s)) break;
      }
      region.wrap=[x-.5,y,w+1.3,bottom+.25*em-y];
    }
  }
  return regions;
}

// 无框表：必须有多行重复的列锚点。跳过矩阵、正文同高的分式和普通两栏。
function cells(row:Row,dx:number) {
  const groups:Atom[][]=[];
  for (const p of row.parts) {
    const g=groups.at(-1);
    if (g && p.x-g.at(-1)!.r<dx*.86) g.push(p);
    else groups.push([p]);
  }
  return groups;
}
export function unruled(parts:Atom[],em:number,dx:number) {
  const rows=rowsOf(parts,em);
  const grid=rows.map(r=>cells(r,dx));
  const result:Region[]=[];
  for (let i=0;i<rows.length;i++) {
    const head=grid[i];
    if (head.length<2 || head.length>24 || !rows[i].parts.some(p=>/[a-z]{2}|\p{Script=Han}/iu.test(p.s)) ||
        rows[i].parts.some(p=>p.math || prose(p))) continue;
    let hits=1,last=i;
    for (let j=i+1;j<rows.length && rows[j].y-rows[last].y<em*3.1;j++) {
      const row=rows[j],g=grid[j];
      if (row.parts.some(p=>p.math || prose(p)) || row.x<rows[i].x-dx*2.5 || row.r>rows[i].r+dx*4) break;
      if (g.length!==head.length || !g.every((col,k)=>Math.abs(col[0].x-head[k][0].x)<dx*2.4 ||
        Math.abs(col.at(-1)!.r-head[k].at(-1)!.r)<dx*1.5)) continue;
      last=j; hits++;
    }
    if (hits<3 || head.length<3 && !rows.slice(i,last+1).some(r=>r.parts.some(p=>/\d/.test(p.s)))) continue;
    if (rows[last+1] && rows[last+1].y-rows[last].y<em*1.4 && rows[last+1].x>=rows[i].x-.2 &&
        rows[last+1].r<rows[i].r+dx && rows[last+1].r-rows[last+1].x<(rows[i].r-rows[i].x)*.65) last++;
    // 两端对齐的短语可能连续几行恰好对齐。每格都像句子的一部分时保留正文。
    if (grid.slice(i,last+1).every(g=>g.every(col=>col.some(p=>/\p{L}{2,} +\p{L}{2,}/u.test(p.s))))) continue;
    const box=rows.slice(i,last+1).map(r=>[r.x,r.y-r.e*.78,r.r-r.x,r.e*1.06]).reduce(union);
    result.push({kind:'table',box}); i=last;
  }
  return result;
}
