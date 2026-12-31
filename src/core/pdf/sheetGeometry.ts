import type { PdfBlock, PdfPage } from './document';
import type { PdfLine,TextPiece } from './geometry';
import type { PdfMark } from './types';
import type { SheetAlign } from './sheetTypes';
import { figures } from './articleFigures';
import { textAtoms,type Region } from './articleLayout';
import { matchesCell,regionAtoms,tableRows } from './articleGrid';

export const intersects = ([x,y,w,h]: number[], [a,b,c,d]: number[], epsilon=.01) =>
  Math.min(x+w,a+c)-Math.max(x,a)>epsilon && Math.min(y+h,b+d)-Math.max(y,b)>epsilon;

// 与网页阅读共用整图边界，但表格仍逐格翻译。图例和邻栏正文可能共用段号，按物理行判断。
const drawings=new WeakMap<PdfPage,number[][]>();
const algorithms=new WeakMap<PdfPage,number[][]>();
const tables=new WeakMap<PdfPage,Region[]>();
const captionOwners=new WeakMap<PdfPage,Map<TextPiece,Region>>();
// 重拆窄格会丢掉该格的原始 pieces；数学正文的字形证据始终取自未拆分页。
const originals=new WeakMap<PdfPage,PdfPage>();
export function originalSheet(page:PdfPage) {return originals.get(page) ?? page;}
export function sheetAlgorithms(page:PdfPage) {
  sheetFigures(page);
  return algorithms.get(page) ?? [];
}
export function sheetFigures(page:PdfPage) {
  const cached=drawings.get(page);
  if (cached) return cached;
  const areas=[...page.vectorImages ?? []];
  if ((page.forms?.length || (page.paths?.length ?? 0)>=3 || (page.images?.length ?? 0)>1) &&
      page.blocks.reduce((n,b)=>n+b.lines.length,0)<=1400) {
    const {parts,em}=textAtoms(page),boxes:number[][]=[],grids:Region[]=[];
    const owners=new Map<TextPiece,Region>();
    if (parts.length) for (const r of figures(page,parts,em)) {
      if (r.algorithm) boxes.push(r.box);
      else if (r.kind==='table') grids.push(r);
      for (const p of r.caption ?? []) if (p.piece) owners.set(p.piece,r);
      if ((r.kind==='image' || r.algorithm) && !areas.includes(r.box) && !page.images?.includes(r.box)) areas.push(r.box);
    }
    algorithms.set(page,boxes);
    if (owners.size) captionOwners.set(page,owners);
    if (grids.length) tables.set(page,grids);
  }
  drawings.set(page,areas);
  return areas;
}
export function figureLabel(page:PdfPage,line:PdfLine) {
  return sheetFigures(page).some(box=>intersects(box,line.box,.04));
}

// 容器限定译文排字范围，原文清除区另按字形确定。坐标均为原页百分比。
export interface Frame { left:number; right:number; align:SheetAlign; cell?:boolean; top?:number; bottom?:number }
const end=([x,,w]:number[])=>x+w;
const mid=(box:number[])=>box[0]+box[2]/2;
const near=(x:number,y:number,d:number)=>Math.abs(x-y)<d;
const cells=(b:PdfBlock)=>b.text.includes('\t');
const spread=(a:number[])=>Math.max(...a)-Math.min(...a);
const caption=/^(?:(?:fig(?:ure)?\.?|table)\s*(?:[A-Z]?\d|[IVX]+\b)|续?[图表]\s*[一二三四五六七八九十\d])/iu;

// 多行标题和题注仍可整体对齐，不把同宽的普通正文都当成居中标题。
export function alignable(block:PdfBlock) {
  return block.lines.length<=2 || block.lines.length<=12 && (block.lines.every(l=>l.bold) || caption.test(block.text));
}

// 紧排期刊的编号标题有时与正文属于同一个旧句号。只拆本次翻译的工作单元，不改原件锚点。
export function openingHeading(block:PdfBlock) {
  if (block.lines.length<2 || block.math?.length || cells(block)) return;
  const [line,next]=block.lines;
  if (line.text.length>96 || line.box[2]>block.box[2]*.9 || next.box[1]<=line.box[1] ||
      /[。；，：！？,;!?]$/.test(line.text) || !block.text.startsWith(line.text+'\n')) return;
  const value=line.text.normalize('NFKC').replace(/\s+/g,'');
  if (/^(?:\([一二三四五六七八九十百]+\)|[一二三四五六七八九十百]+、|第[一二三四五六七八九十百\d]+[章节])\p{L}/u.test(value) ||
      line.bold && !next.bold && /^(?:\d+(?:\.\d+)*[.、]?|[IVX]+\.)\p{L}/u.test(value)) return line;
}

// 期刊常用正文的拉丁字体排回归式，结合变量、关系符和运算符识别整行公式。
export function equationLine(line:PdfLine) {
  const text=line.text.normalize('NFKC');
  return !!line.display || /^\s*[A-Za-zα-ωΑ-Ω][\wα-ωΑ-Ω(),.'{}^\s]{0,40}\s*[=≈≤≥]\s*[^。；:：;!?]*$/u.test(text) &&
    !/\p{Script=Han}|[A-Za-z]{3,}\s+[a-z]{3,}/u.test(text) && /[+*/−-]|[α-ωΑ-Ω]/u.test(text);
}

// 文字层有时把相邻窄格合成一行。仅当竖线穿过字间空隙、并与横线相接才恢复分格。
// 保留原 block.id。旧译文格数与分格结果匹配时才逐格排字。
function crosses([x,y,w,h]:number[]) {
  return ([l,t,c,d]:number[])=>c<.25 && d>h*.65 && l>x+.08 && l+c<x+w-.08 && t<y+h*.5 && t+d>y+h*.5;
}
export function crossesRule(line:PdfLine,paths:number[][]) {return paths.some(crosses(line.box));}
export function separatedPage(page:PdfPage,marks:PdfMark[]):PdfPage {
  const paths=page.paths ?? [];
  if (originals.has(page) || page.blocks.reduce((count,b)=>count+b.lines.length,0)>1400) return page;
  sheetFigures(page);
  const owners=captionOwners.get(page);
  if (!owners && !paths.some(p=>p[2]<.25)) return page;
  const saved=new Set(marks.filter(m=>m.page===page.page && m.sentence && m.translation).map(m=>m.block));
  let changed=false;
  const blocks=page.blocks.map(b=>{
    if (b.math?.length || saved.has(b.id) || b.lines.length>64 || b.lines.length>1 && !cells(b)) return b;
    const lines:PdfLine[]=[];
    for (const line of b.lines) {
      const glyphs=line.glyphs;
      if (!glyphs?.length || line.display || !line.em || figureLabel(page,line)) {lines.push(line);continue;}
      const cuts=new Set<number>();
      // 多图题有时存成横贯整页的一条文字行。只在相邻片段各有独立所属图、
      // 且边界落在字形之间时切开；旧整行译稿格数不符时保留原文。
      if (owners && line.pieces && line.pieces.length<=128) for (let k=1;k<line.pieces.length;k++) {
        const prev=owners.get(line.pieces[k-1]),next=owners.get(line.pieces[k]);
        if (!prev || !next || prev===next || prev.strip!==next.strip) continue;
        const start=line.pieces[k].start,i=glyphs.findIndex(g=>g.start>=start);
        if (i<1 || glyphs[i-1].right>glyphs[i].left-.08) return b;
        cuts.add(i);
      }
      const rules=paths.filter(crosses(line.box));
      if (rules.length>48) return b;
      for (const [x,y,w,h] of rules) {
        const i=glyphs.findIndex(g=>g.left>=x+w-.02);
        if (i<1 || glyphs[i-1].right>x+.02 || !paths.some(([l,t,c,d])=>d<.25 && c>1 && l<=x+.12 && l+c>=x-.12 &&
          (near(t,y,.15) || near(t,y+h,.15)))) return b;
        cuts.add(i);
      }
      if (!cuts.size) {lines.push(line);continue;}
      let from=0;
      for (const to of [...cuts,glyphs.length].sort((a,b)=>a-b)) {
        const first=glyphs[from],last=glyphs[to-1],start=first.start;
        if (last.right<=first.left || !line.text.slice(start,last.end).trim()) return b;
        lines.push({...line,pieces:undefined,text:line.text.slice(start,last.end),
          box:[first.left,line.box[1],last.right-first.left,line.box[3]],
          glyphs:glyphs.slice(from,to).map(g=>({...g,start:g.start-start,end:g.end-start}))});
        from=to;
      }
    }
    if (lines.length===b.lines.length) return b;
    const text=lines.map(l=>l.text).join('\t');
    if (text.replace(/\s/g,'')!==b.text.replace(/\s/g,'')) return b;
    changed=true;
    return {...b,lines,text};
  });
  if (!changed) return page;
  const result={...page,blocks};
  originals.set(result,originalSheet(page));
  drawings.set(result,sheetFigures(page));
  algorithms.set(result,sheetAlgorithms(page));
  return result;
}

// 三线表、无框表：只用邻近且列数相同的行。列间留白平分，末列不超出表线或由列距推断的余量。
function tableFrames(rows:Pick<PdfBlock,'lines'|'box'>[],frames:Map<PdfLine,Frame>,paths:number[][],dx:number,border?:number[]) {
  if (rows.length<2) return;
  const first=rows[0],last=rows.at(-1)!, cols=first.lines.map((_,i)=>rows.map(r=>r.lines[i].box));
  const left=cols.map(c=>Math.min(...c.map(b=>b[0]))),right=cols.map(c=>Math.max(...c.map(end)));
  if (cols.some((c,i)=>i && left[i]<right[i-1]+dx*.35 ||
    Math.min(spread(c.map(b=>b[0])),spread(c.map(mid)),spread(c.map(end)))>dx*.75)) return;
  const top=first.box[1], bottom=last.box[1]+last.box[3], em=first.box[3];
  const edge=border ?? paths.filter(([x,y,w,h])=>x<=left[0] && x+w>=right.at(-1)! &&
    y<=top && top-y<em*2.6 && (h<.3 || y+h>=bottom && y+h-bottom<em*2.6))
    .sort((a,b)=>a[2]-b[2])[0];
  const pad=dx*.24;
  for (const [i,col] of cols.entries()) {
    const l=i ? (left[i]+right[i-1])/2+pad : edge ? edge[0]+pad:left[i];
    const r=i+1<cols.length ? (left[i+1]+right[i])/2-pad : edge ? end(edge)-pad : right[i]+Math.min(dx*3,(left[i]-right[i-1])*.45);
    const centers=col.map(mid),cx=(Math.max(...centers)+Math.min(...centers))/2;
    const align=spread(centers)<dx*.28 && spread(col.map(b=>b[0]))>dx*.3 ? 'center' :
      spread(col.map(end))<dx*.28 && spread(col.map(b=>b[0]))>dx*.3 ? 'right':'left';
    for (const [j,box] of col.entries()) {
      const frame:Frame=align==='center'?{left:Math.max(l,2*cx-r),right:Math.min(r,2*cx-l),align}:
        {left:align==='right'?l:box[0],right:align==='right'?end(box):r,align};
      frames.set(rows[j].lines[i],{...frame,cell:true});
    }
  }
}

// 同高的图例会使每条旧记录的格数不同，甚至让末列借到图外留白。
// 与网页共用表区及实际列序；只给能一一对应的原始文字行重新分配写字范围。
function gridFrames(page:PdfPage,frames:Map<PdfLine,Frame>,dx:number) {
  const source=originalSheet(page),regions=tables.get(source);
  if (!regions) return;
  const {parts,side}=textAtoms(source),blocks=new Map(page.blocks.map(b=>[b.id,b]));
  for (const region of regions) {
    const {box}=region;
    if (region.frame) continue; // 完整格线由下方 sheetFrames 直接约束，不再按行间留白猜列宽。
    const grid=tableRows(source,box,regionAtoms(parts,box),side);
    if (!grid) continue;
    const rows:Pick<PdfBlock,'lines'|'box'>[]=[];
    const body=grid.filter(r=>!r.colSpan);
    for (const row of body) {
      const lines:PdfLine[]=[];
      for (const cell of row.cells) {
        const b=blocks.get(cell.block);
        if (!b || b.math?.length || !cells(b) || b.lines.some(equationLine)) break;
        const hits=b.lines.filter(l=>matchesCell(cell,l));
        if (hits.length!==1) break;
        lines.push(hits[0]);
      }
      if (lines.length===row.cells.length) rows.push({lines,box:row.box});
    }
    if (rows.length===body.length) tableFrames(rows,frames,[],dx,box);
  }
}

function columns(blocks:PdfBlock[],dx:number,typical:number) {
  const bands:{left:number;right:number;top:number;bottom:number;count:number}[]=[];
  for (const b of blocks) {
    if (cells(b) || b.lines.length<2 || b.box[2]<dx*9 || b.math?.length ||
      b.lines.some(l=>l.bold || l.display || (l.em ?? 0)>typical*1.22)) continue;
    const [x,y,w,h]=b.box;
    const band=bands.find(a=>near(x,a.left,dx*.8) && near(x+w,a.right,Math.max(dx*4,w*.2)) &&
      a.bottom>y-typical*10 && a.top<y+h+typical*10);
    if (band) {
      band.right=Math.max(band.right,x+w);band.bottom=Math.max(y+h,band.bottom);
      band.top=Math.min(y,band.top);band.count++;
    } else bands.push({left:x,right:x+w,top:y,bottom:y+h,count:1});
  }
  // 单栏期刊的跨栏表或插图会将前后正文分成两个区段。相同的左右边界仍可为题注、表注、文献提供版心。
  for (const band of bands) if (band.count===1 && bands.some(other=>other!==band && near(other.left,band.left,dx*.6) &&
    near(other.right,band.right,dx*1.8))) band.count++;
  return bands;
}

export function sheetFrames(page:PdfPage,figures:PdfMark[],typical:number) {
  const frames=new Map<PdfLine,Frame>();
  const lines=page.blocks.flatMap(b=>b.lines),paths=page.paths ?? [];
  const dx=typical*page.height/page.width;
  // 密集图纸上不凭局部留白外扩，也不作大规模两两比较。
  if (lines.length>1400 || dx<=0 || !Number.isFinite(dx)) return frames;
  const bands=columns(page.blocks,dx,typical);
  const spans=paths.filter(([,,w,h])=>w>dx*12 && h<.3);
  const solids=[...page.images ?? [],...sheetFigures(page),...page.forms ?? [],...page.displayMath ?? [],
    ...figures.flatMap(f=>[f.figure!.source,f.figure!.destination])];
  const lanes=new Map<PdfLine,(typeof bands)[number]>();
  for (const block of page.blocks) {
    if (cells(block)) continue;
    const [x,y,w,h]=block.box;
    const lane=bands.find(a=>a.count>1 && a.left<=x+dx*.5 && a.right>=x+w-dx*.5 &&
      a.top<y+h+typical*6 && a.bottom>y-typical*6);
    if (lane) for (const line of block.lines) lanes.set(line,lane);
  }
  const rows=page.blocks.filter(b=>cells(b) && b.lines.length>1);
  for (let i=0;i<rows.length;) {
    const start=i++;
    while (i<rows.length && rows[i].lines.length===rows[start].lines.length) {
      const prev=rows[i-1],b=rows[i],dy=b.box[1]-prev.box[1];
      if (dy<prev.box[3]*.7 || dy>Math.max(b.box[3],prev.box[3])*3.2 || !near(b.box[0],prev.box[0],dx*3)) break;
      i++;
    }
    tableFrames(rows.slice(start,i),frames,paths,dx);
  }
  gridFrames(page,frames,dx);
  for (const b of page.blocks) {
    if (!b.lines.length || b.math?.length || b.lines.some(equationLine)) continue;
    const [x,,w]=b.box,center=mid(b.box);
    const band=lanes.get(b.lines[0]);
    const guided=caption.test(b.text) || b.lines.some(line=>(line.em ?? 0)>typical*1.3);
    const guide=guided?spans.filter(r=>r[0]<=x && end(r)>=x+w && Math.abs(r[1]-b.box[1])<typical*5 &&
      Math.abs(mid(r)-center)<dx*1.5).sort((a,b)=>a[2]-b[2])[0]:undefined;
    const axis=guide?mid(guide):band?(band.left+band.right)/2:50;
    const isolated=alignable(b) && b.lines.every(l=>near(mid(l.box),center,dx*.7));
    const centered=isolated && near(axis,center,dx*.86) &&
      (b.lines[0].bold || (b.lines[0].em ?? 0)>typical*1.08 || caption.test(b.text) || w<dx*18 && !band);
    const short=isolated && (centered || b.lines[0].bold || caption.test(b.text) || (b.lines[0].em ?? 0)>typical*1.1);
    for (const line of b.lines) {
      const box=line.box,[a,t,c,d]=box;
      let frame=frames.get(line);
      const midY=t+d/2,pad=dx*.2;
      let left=0,right=100;
      let vl=-1,vr=101;
      function limit(rect:number[],gap:number) {
        const [l,top,,height]=rect,r=end(rect);
        if (top>t+d*1.05 || top+height<t-d*.05) return;
        if (l>=a+c-.02) right=Math.min(right,l-gap);
        else if (r<=a+.02) left=Math.max(left,r+gap);
        else if (top<t+d*.85 && top+height>t+d*.15) {left=Math.max(left,a);right=Math.min(right,a+c);}
      }
      for (const other of lines) if (other!==line) {
        const [ox,oy,ow,oh]=other.box;
        if (oy>=t+d*1.05 || oy+oh<=t-d*.05) continue;
        // 相邻两行可能同时翻译，各自最多占一半空隙。
        const neighbor=lanes.get(other);
        if (band && neighbor && (neighbor.left>band.right+pad || neighbor.right<band.left-pad)) continue;
        const gap=Math.min(ox>=a+c?ox-a-c:a-ox-ow,dx*20);
        limit(other.box,Math.max(pad,gap/2+pad/2));
      }
      for (const solid of solids) limit(solid,pad);
      for (const p of paths) {
        const [px,py,pw,ph]=p;
        if (py>t+d*1.05 || py+ph<t-d*.05) continue;
        if (pw<.3 && py<=midY && py+ph>=midY) {
          if (px+pw<=a+.02) vl=Math.max(vl,px+pw);
          if (px>=a+c-.02) vr=Math.min(vr,px);
        }
        // 大路径可能是一整个表格或底色，不把它当作列间可用的空白。
        if (px<=a && end(p)>=a+c && py<=t && py+ph>=t+d) {
          left=Math.max(left,px+pad);right=Math.min(right,end(p)-pad);continue;
        }
        limit(p,pad);
      }
      // 很多期刊只画内部竖线。用同一格上下两条分段横线的共同端点补出缺失外沿。
      if ((vl>=0)!==(vr<=100)) {
        const edges=paths.filter(([x,y,w,h])=>h<.25 && x<=a+.05 && x+w>=a+c-.05 && Math.abs(y-midY)<d*3 &&
          (vl<0?near(x+w,vr,.12):near(x,vl,.12)));
        const edge=edges.find(e=>e[1]<t && edges.some(f=>f[1]>t+d && near(e[0],f[0],.12) && near(end(e),end(f),.12)));
        if (edge) {vl=edge[0];vr=end(edge);}
      }
      if (vl>=0 && vr<=100) {
        const align=near(mid(box),(vl+vr)/2,dx*.3)?'center':a-vl>dx && vr-a-c<dx*.5?'right':'left';
        frame={left:align==='left'?a:vl+pad,right:align==='right'?a+c:vr-pad,align,cell:true};
        // 只在四边已确认、无其他行/图形的格内加行，不跨过合并表头的短线或下一行。
        let top=-1,bottom=101;
        for (const [x,y,w,h] of paths) if (h<.3 && x<=vl+.1 && x+w>=vr-.1) {
          if (y+h<=t) top=Math.max(top,y+h);
          if (y>=t+d) bottom=Math.min(bottom,y);
        }
        const overlap=([x,y,w,h]:number[])=>x<vr-.06 && x+w>vl+.06 && y<bottom-.06 && y+h>top+.06;
        if (top>=0 && bottom<=100 && bottom-top>d*2.35 && bottom-top<d*5 &&
          !lines.some(o=>o!==line && overlap(o.box)) && !solids.some(overlap) && !paths.some(overlap)) {
          frame.top=top+d*.16;frame.bottom=bottom-d*.16;
        }
      } else if (!frame && !cells(b)) {
        const margin=short ? Math.min(dx*7,Math.max(0,Math.min(x,100-x-w)-dx*2)):0;
        const l=centered?(guide?.[0] ?? band?.left ?? x-margin):a;
        const r=centered?(guide?end(guide):band?.right ?? x+w+margin):
          band && near(band.left,x,dx*2) ? band.right : Math.min(band?.right ?? 100,b.lines.length>1 ? x+w : x+w+margin);
        frame={left:l,right:r,align:centered?'center':'left'};
      }
      if (!frame) continue;
      const lo=Math.min(a,Math.max(left,frame.left)),hi=Math.max(a+c,Math.min(right,frame.right));
      frames.set(line,{...frame,left:lo,right:hi});
    }
  }
  return frames;
}

// 在上下相邻对象之间各分一半空白，给两侧都留出字肩；不假设下一段也能移动。
// 看其他行的可写范围而非仅看原字宽，避免两个错开的短段同时扩进同一块空白。
export function paragraphSpace(page:PdfPage,block:PdfBlock,frames:Map<PdfLine,Frame>,obstacles:number[][]) {
  if (!frames.size || block.lines.length>140 || cells(block) || block.math?.length || obstacles.length>6000) return;
  const first=block.lines[0],last=block.lines.at(-1)!;
  const em=first.em!,f=frames.get(first),g=frames.get(last);
  if (!f || !g || f.cell || g.cell || !em || first.baseline===undefined || last.baseline===undefined) return;
  const left=Math.min(f.left,g.left),right=Math.max(f.right,g.right),dx=em*page.height/page.width;
  if (right-left<dx*7 || f.left<g.left-.1 || f.left>g.left+dx*3 || block.lines.some((line,i)=>{
    const a=frames.get(line);
    return !a || a.cell || line.display || a.align!==f.align || !line.em || Math.abs(line.em-em)>.04*em ||
      Math.abs(a.right-right)>.2 || i && (Math.abs(a.left-left)>.2 || line.box[1]<=block.lines[i-1].box[1]);
  })) return;
  const start=first.baseline-em*.83,stop=last.baseline+em*.24;
  let above=Math.min(start,em*1.6),below=Math.min(100-stop,em*1.6);
  function restrict(x:number,y:number,r:number,bottom:number) {
    if (x>=right || r<=left) return true;
    if (bottom<=start+.01) above=Math.min(above,Math.max(0,(start-bottom)*.5-em*.2));
    else if (y>=stop-.01) below=Math.min(below,Math.max(0,(y-stop)*.5-em*.2));
    else return false;
    return true;
  }
  for (const [x,y,w,h] of obstacles) if (!restrict(x,y,x+w,y+h)) return;
  for (const b of page.blocks) if (b!==block) for (const line of b.lines) {
    const frame=frames.get(line),[x,y,w,h]=line.box;
    if (!restrict(frame?.left ?? x,y,frame?.right ?? x+w,y+h)) return;
  }
  if (above<0 || below<0) return;
  return {left,right,top:start-above,bottom:stop+below,start,stop};
}
