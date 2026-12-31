import type { PdfPage } from './document';
import { area,bounds,contains,endX,endY,gutter,rowsOf,union,type Atom,type Region } from './articleLayout';
import { formInk } from './geometry';

export const captionLabel=/^(?:fig(?:ure)?\.?|图|table|续?表)\s*(?:[A-Z]?\d+(?:[-.]\d+)*|[IVX]+)(?:\([a-z]\))?(?:[.:：、\s]|\p{Script=Han}|$)/iu;
const other=/^(?:algorithm|listing|算法)\s*(?:\d+|[IVX]+)(?:[.:：\s]|$)/i;
const bottom=(p:{y:number;e:number})=>p.y+p.e*.26;
const text=(p:Atom)=>!p.math && /(?:\p{L}{3,} .+ |\p{Script=Han}{6})/u.test(p.s);

// 图例可以很长；只有连续的正文宽行或整栏正文，才把背景框排除在插图之外。
export function coversProse(parts:Atom[],box:number[],em:number) {
  let wide=0,columns=0;
  for (const p of parts) {
    if (p.y<box[1] || p.y>endY(box) || p.x<box[0]-.4 || p.r>endX(box)+.4 || p.e<em*.88 || !text(p)) continue;
    if (p.r-p.x>box[2]*.7 && ++wide>=3) return true;
    if (p.e>em*.94 && p.r-p.x>box[2]*.34 && (p.s.length>=40 || /\p{Script=Han}{15}/u.test(p.s)) && ++columns>=6) return true;
  }
  return false;
}

// 题号、标点和说明可能来自不同字体，甚至和邻栏混在同一旧文字块里。
function captions(parts:Atom[],em:number,dx:number) {
  const result:{x:number;r:number;y:number;e:number;table:boolean}[]=[];
  for (const row of rowsOf(parts,em)) {
    const a=row.parts;
    for (let i=0;i<a.length;i++) {
      const p=a[i];
      if (!/^(?:fig|图|table|表)/i.test(p.s) || i && p.x-a[i-1].r<dx*.72) continue;
      let j=i;
      while (j+1<a.length && a[j+1].x-a[j].r<dx*1.45 && !captionLabel.test(a[j+1].s)) j++;
      if (captionLabel.test(p.s) || captionLabel.test(a.slice(i,Math.min(j+1,i+4)).map(t=>t.s).join(''))) {
        result.push({x:p.x,r:a[j].r,y:p.y,e:p.e,table:/^(?:table|表)/i.test(p.s)});
        if (result.length===64) return result;
      }
      i=j;
    }
  }
  return result;
}

// 按投影距离聚合有框或无框的绘图带。先纵向分离上下图，再按需沿栏缝切开。
function bands(boxes:number[][],axis:0|1,gap:number) {
  const groups:number[][][]=[];
  let edge=-Infinity;
  for (const b of boxes.slice().sort((a,b)=>a[axis]-b[axis])) {
    if (b[axis]>edge+gap) groups.push([]);
    groups.at(-1)!.push(b);
    edge=Math.max(edge,b[axis]+b[axis+2]);
  }
  return groups;
}

// 图带独立于正文分栏。按图题和原生图框建立对应关系，
// 再在各自栏内找附表与题注续行。
export function figurePanels(data:PdfPage,parts:Atom[],em:number):Region[] {
  const dx=em*data.height/data.width;
  const forms=data.forms ?? data.vectorImages ?? [];
  const frames=[...forms,...(data.images ?? []).filter(b=>b[2]>dx*4 && b[3]>em*3 && !forms.some(f=>contains(f,b,.3)))];
  if (!frames.length) return [];
  const rotated=data.blocks.flatMap(b=>b.lines.filter(l=>l.pieces?.length===1 && !l.pieces[0].horizontal).map(l=>l.box));
  const labels=captions(parts,em,dx).filter(c=>!c.table).sort((a,b)=>a.y-b.y);
  const result:Region[]=[],claimed=new Set<number[]>();
  for (let i=0;i<labels.length;) {
    const start=i++;
    while (i<labels.length && labels[i].y-labels[start].y<em*3) i++;
    const group=labels.slice(start,i).sort((a,b)=>a.x-b.x);
    if (group.some((c,j)=>j && c.x<=group[j-1].r)) continue;
    const candidates:Region[]=[],taken:number[][]=[];
    for (const [j,c] of group.entries()) {
      const l=j?(group[j-1].r+c.x)/2:group.length>1?0:Math.max(0,c.x-dx*2);
      const r=j+1<group.length?(c.r+group[j+1].x)/2:group.length>1?100:Math.min(100,c.r+dx*2);
      const limit=c.y-.88*c.e;
      const local=frames.filter(f=>{
        const b=formInk.get(f) ?? f;
        return !claimed.has(f) && b[0]>=l-.15 && endX(b)<=r+.15 && endY(b)<=limit+.2 && limit-endY(b)<em*14 &&
          b[0]<c.r && endX(b)>c.x;
      }).sort((a,b)=>endY(formInk.get(b) ?? b)-endY(formInk.get(a) ?? a));
      if (!local.length) break;
      // 只有题注明确落在白色画板内时才用有效笔画纠正单图；其余单题组图交给原有逻辑。
      if (group.length===1 && !(local.length===1 && formInk.has(local[0]) && endY(local[0])>c.y)) break;
      const nearest=formInk.get(local[0]) ?? local[0];
      const siblings=local.filter(f=>{
        const b=formInk.get(f) ?? f;
        return Math.min(endY(b),endY(nearest))-Math.max(b[1],nearest[1])>Math.min(b[3],nearest[3])*.55;
      });
      let box=siblings.map(f=>formInk.get(f) ?? f).reduce(union);
      if (box[2]<dx*4 || box[3]<em*2.5 || coversProse(parts,box,em)) break;
      // 按有效笔画收紧白色画板时，另计垂直轴名等旋转文字的范围。
      for (const b of rotated) if (b[0]>=l-.1 && endX(b)<=r+.1 && siblings.some(f=>contains(f,b,.25)) &&
        b[1]>=box[1]-em && endY(b)<=Math.min(limit,endY(box)+em)) box=union(box,b);
      const within=(p:Atom)=>p.x>=l-.1 && p.r<=r+.1;
      const between=parts.filter(p=>within(p) && p.y-p.e*.32>endY(box) && p.y<limit);
      if (between.some(p=>captionLabel.test(p.s) || other.test(p.s) || text(p) && p.e>=em*.94 && p.r-p.x>box[2]*.65)) break;
      // 附表的底边随行数变化。只沿本图所在栏内、图与题注之间的横线扩展。
      const rules=(data.paths ?? []).filter(b=>b[0]>=l-.1 && endX(b)<=r+.1 && b[1]>=endY(box)-.15 && endY(b)<=limit);
      const across=rules.filter(b=>b[2]>=box[2]*.6 && b[3]<.25);
      if (across.length>=2) box=across.reduce(union,box);
      if (limit-endY(box)>em*3.5) break;
      for (const p of between) box=union(box,bounds(p));
      const rows=rowsOf(parts.filter(p=>within(p) && p.y>=c.y-.12*c.e && p.y<c.y+12*em),em);
      const first=rows[0];
      if (!first || Math.abs(first.y-c.y)>.12*c.e || Math.abs(first.x-c.x)>dx*.5) break;
      const caption=first.parts.slice();
      let prev=first;
      for (const row of rows.slice(1)) {
        if (row.y-prev.y>c.e*1.48 || row.y-prev.y<c.e*.65 || Math.abs(row.e-c.e)>.18*c.e ||
            row.x<c.x-dx*.5 || row.x>c.x+dx*1.6 || captionLabel.test(row.parts[0].s) ||
            /[.!?。！？]$/.test(prev.parts.at(-1)!.s) && prev.r<c.r-dx) break;
        caption.push(...row.parts);prev=row;
      }
      if (endY(box)>c.y-c.e*.62 || candidates.some(p=>endX(p.box)>=box[0]-.4*em)) break;
      candidates.push({kind:'image',box,caption});taken.push(...siblings);
    }
    if (candidates.length!==group.length) continue;
    // 双栏各有插图时，先按顺序排完左栏的图，再排右栏的图。
    if (group.length===2 && taken.length===2) {
      const split=gutter(parts.filter(p=>p.y>labels[start].y && text(p)),em,dx);
      if (split && endX(taken[0])<split && taken[1][0]>split && group[0].r<split && group[1].x>split &&
          taken.every((f,j)=>endY(f)<group[j].y-group[j].e*.7)) continue;
    }
    const strip=candidates.map(p=>union(p.box,area(p.caption!))).reduce(union);
    const bottom=Math.min(...candidates.map(b=>endY(b.box)));
    if (candidates.some(p=>p.box[1]>=bottom)) continue;
    for (const b of taken) claimed.add(b);
    for (const p of candidates) result.push({...p,strip});
  }
  return result;
}

/** 一个图题对应一整块原页。图例、轴标、子图题和内嵌表格在文字重排前归图。 */
export function graphicRegions(data:PdfPage,parts:Atom[],em:number,structured=true) {
  const dx=em*data.height/data.width;
  const forms=new Set(data.forms ?? data.vectorImages ?? []);
  const images=new Set((data.images ?? []).filter(b=>b[2]>=3 && b[3]>=1 && b[2]*b[3]>17));
  const paths=(data.paths ?? []).filter(b=>b[2]<94 && b[3]<82 && b[1]>2 && endY(b)<98);
  const ink=[...forms,...images,...paths.filter(b=>b[3]>.2*em)];
  const result:Region[]=[];
  if (!forms.size && !images.size && ink.length<3 && paths.length<4) return result;
  const caps=captions(parts,em,dx);
  const split=caps.length?gutter(parts.filter(p=>text(p) && p.e>=em*.85),em,dx):undefined;
  // 旋转文字的范围取自 PDF 文字矩阵投影后的原行框。
  const rotated=data.blocks.flatMap(b=>b.lines.filter(l=>l.pieces?.length===1 && !l.pieces[0].horizontal).map(l=>l.box));
  const dividers=parts.filter(p=>other.test(p.s));
  const subCaptions=new Set(parts.filter(p=>/^\(?[a-z]\)(?:\s|$)/.test(p.s)).map(p=>p.id));
  const claimed=new Set<number[]>();
  function collect(group:number[][],left:number,right:number,top:number,limit:number,caption:boolean) {
    let box=group.reduce(union);
    const framed=group.some(b=>forms.has(b));
    const tiles=group.filter(b=>images.has(b)).length;
    const shapes=group.filter(b=>b[3]>em*1.2 && b[2]>dx*.14).length;
    const vertical=group.filter(b=>b[3]>em*2.2 && b[2]<dx*.14).length;
    if (!framed && !tiles && (box[2]<dx*5 || box[3]<em*2.8 || group.length<3 ||
        (caption?shapes<2 && !vertical:shapes<4 || group.length<6))) return;
    if (!caption && result.length>=64) return;
    if (tiles===1 && !framed && shapes<2 && group.length<5) return;
    const x=Math.max(left,box[0]-dx*4),r=Math.min(right,endX(box)+dx*4);
    const labels=parts.filter(p=>p.x>=x && p.r<=r && p.y>top && p.y-p.e*.32<limit);
    if (coversProse(labels,box,em)) return;
    if (!caption && !labels.some(p=>/\d/.test(p.s) && p.y>=box[1]-em && p.y<endY(box)+2*em)) return;
    const above=framed || tiles?em*.65:em*2.4;
    const start=box[1],end=endY(box),from=Math.max(top,start-above);
    for (const p of labels) {
      if (p.y<from || p.y>limit || p.y<4) continue;
      if (p.y<start && (p.e>em*1.12 || p.s.includes('@') || /[.!?。]$/.test(p.s) ||
          text(p) && p.r-p.x>box[2]*.62 || start-p.y>em*1.4 && p.e>=em*.95 && !p.bold)) continue;
      if (!caption && p.y>end && (text(p) && (p.e>=em*.94 || p.r-p.x>box[2]*.65) || /[.!?。]$/.test(p.s))) continue;
      box=union(box,bounds(p));
    }
    for (const b of rotated) if (b[0]>=x && endX(b)<=r && b[1]>=from && endY(b)<=limit && b[3]<box[3]+em) box=union(box,b);
    // 包住位于坐标轴外侧的刻度短线、图内分隔线和底部表格的最后一条横线。
    for (const b of paths) if (b[0]>=x && endX(b)<=r && b[1]>=from && endY(b)<=limit &&
        b[1]>=box[1]-.6*em && endY(b)<=endY(box)+em) box=union(box,b);
    if (box[3]>86 || box[2]>96 || box[0]<0 || box[1]<0 || endX(box)>100 || endY(box)>100) return;
    result.push({box,kind:'image',captioned:caption});
    for (const b of group) claimed.add(b);
  }
  // 只有局部横线的表（连排子表、多级表头）也作为整张原图。表题必须紧随其后。
  function grid(left:number,right:number,top:number,limit:number) {
    const horizontal=paths.filter(b=>b[3]<.2 && b[2]>dx*4 && b[1]>top && b[1]<limit && b[0]>=left && endX(b)<=right);
    const vertical=paths.filter(b=>b[2]<.2 && b[3]>em*.4 && b[1]>top && endY(b)<limit && b[0]>=left && endX(b)<=right);
    const strokes=bands(vertical,1,em*2.2).at(-1);
    let box:number[];
    if (strokes && strokes.length>=4) {
      box=strokes.reduce(union);
      const rules=horizontal.filter(b=>b[1]>=box[1]-.65*em && b[1]<=endY(box)+.65*em);
      if (!rules.length) return;
      box=rules.reduce(union,box);
      // 三条贯穿全表的横线已经足够，交给 ruled 按原始顶底线处理。
      if (rules.filter(r=>r[2]>=box[2]-.3).length>=3 && rules.some(r=>r[1]<=box[1]+.2) &&
          rules.some(r=>endY(r)>=endY(box)-.2)) return;
    } else {
      // 首尾横线同宽，中间有跨列的短横线；只有分式横线时不成立。
      const rules=horizontal.sort((a,b)=>a[1]-b[1]);
      if (rules.length<4) return;
      const last=rules.at(-1)!;
      const first=rules.find(b=>Math.abs(b[0]-last[0])<.3 && Math.abs(endX(b)-endX(last))<.3);
      if (!first || !rules.some(b=>b[1]>first[1] && b[1]<last[1] && b[2]<last[2]*.8)) return;
      box=union(first,last);
    }
    if (limit-endY(box)>em*2.5 || box[2]<12 || box[3]<2*em || box[3]>78) return;
    const labels=parts.filter(p=>p.y>=box[1] && p.y<limit && p.x>=box[0]-dx && p.r<=endX(box)+dx);
    if (labels.length<6 || labels.filter(p=>text(p) && p.r-p.x>box[2]*.7).length>1) return;
    for (const p of labels) if (p.y<=endY(box) || subCaptions.has(p.id)) box=union(box,bounds(p));
    if (!result.some(r=>r.kind==='image' && contains(r.box,box))) result.push({box,kind:'table'});
  }
  for (const c of caps) {
    let left=0,right=100;
    const cut=split ?? 50;
    if (split || caps.some(p=>p.y<c.y && (p.x<cut)!==(c.x<cut))) {
      if (c.r<=cut) right=cut;
      else if (c.x>=cut) left=cut;
    }
    // 最近的相邻图题比正文栏沟更可靠。旧行计划仍按原有的遍历顺序回放。
    let before=0,after=100;
    for (const a of caps) if (a!==c && Math.abs(a.y-c.y)<em*3) {
      if (a.r<c.x) before=structured?Math.max(before,(a.r+c.x)/2):(a.r+c.x)/2;
      if (a.x>c.r) after=structured?Math.min(after,(a.x+c.r)/2):(a.x+c.r)/2;
    }
    if (before) left=before;
    if (after<100) right=after;
    // 不收进题注首行的上标或分子，否则包围盒会向下吞掉整行正文。
    const limit=c.y-c.e*.94;
    const across=(p:{x:number;r:number})=>p.x<right && p.r>left;
    let top=0;
    for (const a of [...caps,...dividers]) if (a.y<limit && across(a)) top=Math.max(top,a.y+.25*a.e);
    if (c.table) { grid(left,right,top,limit);continue; }
    const local=ink.filter(b=>!claimed.has(b) && b[0]>=left-dx && endX(b)<=right+dx && b[1]>=top && endY(b)<=limit+.1);
    const group=bands(local,1,em*3.2).at(-1);
    if (!group) continue;
    let box=group.reduce(union);
    if (c.x>endX(box)+dx || c.r<box[0]-dx) continue;
    // 有些图的下半部分只剩数行表格横线。仅沿着同一栏、同一图题内的连续横线向下延伸。
    const rules=paths.filter(b=>b[3]<=.2*em && b[2]>dx*3 && b[0]>=left && endX(b)<=right &&
      b[1]>=endY(box) && endY(b)<limit && b[0]<endX(box) && endX(b)>box[0]);
    for (const b of rules.sort((a,b)=>a[1]-b[1])) {
      // 轴下的刻度和轴名通常占两行，下面还留有到表格的空隙。
      if (b[1]-endY(box)>5*em) break;
      box=union(box,b);group.push(b);
    }
    if (c.y-endY(box)>em*9) continue;
    if (c.r-c.x<35 && box[0]>49 && box[2]<37 && Math.abs(c.x-box[0])<1.5) left=Math.max(left,box[0]-.6);
    let blocked=false;
    for (const p of parts) {
      if (!across(p) || p.y<=top || p.y>=limit || p.e<em*.87 || !text(p) || p.r-p.x<box[2]*.52 || subCaptions.has(p.id)) continue;
      if (p.y<box[1]) top=Math.max(top,bottom(p));
      if (p.y>endY(box)+em*.25) blocked=true;
    }
    if (!blocked) collect(group,left,right,top,limit,true);
  }
  // 题注可能在上方，甚至没有文字层。仅对有二维笔画和数值标注的紧密图群回退，
  // 横向网格能连接同幅图的几列，但横线本身不是图形证据。
  const free=paths.filter(b=>!claimed.has(b) && !result.some(r=>contains(r.box,b,.2)));
  for (const band of bands(free,1,em*4.5)) for (const group of bands(band,0,dx*4)) {
    if (group.length<6) continue;
    const box=group.reduce(union);
    let top=box[1]-em*2.4,limit=endY(box)+em*2.4;
    for (const p of [...caps,...dividers]) {
      if (p.x>=endX(box) || p.r<=box[0] || p.y<=top || p.y>=limit) continue;
      if (p.y<box[1]) top=bottom(p);
      else limit=Math.min(limit,p.y-p.e*.6);
    }
    if (limit>=endY(box)) collect(group,0,100,top,limit,false);
  }
  return result;
}
