import type { PdfPage } from './document';
import type { TextPiece } from './geometry';

export const endX = (b:number[])=>b[0]+b[2];
export const endY = (b:number[])=>b[1]+b[3];
export function union(a:number[],b:number[]) {
  const x=Math.min(a[0],b[0]),y=Math.min(a[1],b[1]);
  return [x,y,Math.max(endX(a),endX(b))-x,Math.max(endY(a),endY(b))-y];
}
export function bodyEm(data:PdfPage) {
  const sizes=data.blocks.flatMap(b=>b.lines.filter(l=>l.text.length>=18).map(l=>l.em || l.box[3])).sort((a,b)=>a-b);
  return sizes[Math.floor(sizes.length/2)] || 1.5;
}
export const inside = (b:number[],x:number,y:number,t=.04)=>x>=b[0]-t && x<=endX(b)+t && y>=b[1]-t && y<=endY(b)+t;
export const contains = (a:number[],b:number[],t=.04)=>inside(a,b[0],b[1],t) && inside(a,endX(b),endY(b),t);
export interface Atom {
  id:string; s:string; x:number; r:number; y:number; e:number; face:string;
  math:boolean; bold:boolean; cap?:boolean; piece?:TextPiece;
  /** 行内矩阵的分散字位共用一对已经核实的伸缩括号。 */
  matrix?:number[];
}
export interface Row { parts:Atom[]; y:number; e:number; x:number; r:number }
export interface Region {
  box:number[]; kind:'image'|'table'; algorithm?:boolean; wrap?:number[];
  /** 闭合格线给出真正的单元边界；并排图共享版面带，但各自拥有图框和图题。 */
  grid?:{x:number[];y:number[]}; frame?:boolean; strip?:number[]; caption?:Atom[]; captioned?:boolean;
}
export interface Lane { parts:Atom[]; regions:Region[] }
export function bounds(a:Atom) { return a.matrix ?? [a.x,a.y-.8*a.e,a.r-a.x,a.e*1.06]; }
export function area(parts:Atom[]) { return parts.map(bounds).reduce(union); }
export function plain(parts:Atom[],dx:number) {
  let out='',last:Atom|undefined;
  for (const p of parts) {
    const s=p.s.replace(/[\x00-\x1f�]/g,'');
    if (!s) continue;
    // 有些 TeX 字库把分音符单独绘在首字母上，而非按 Unicode 组合顺序写入。
    if (s==='¨' && last && !last.math && /^[a-z]/i.test(last.s) && p.x>=last.x && p.r<=last.x+dx &&
        Math.abs(p.y-last.y)<last.e*.1 && out.endsWith(last.s)) {
      out=out.slice(0,-last.s.length)+(last.s[0]+'̈').normalize('NFC')+last.s.slice(1);continue;
    }
    if (last && !last.cap && p.x-last.r>dx*.125 && !/^[,.;:!?，。；：）)\]]/.test(s) && !/[(（\[]$/.test(out)) out+=' ';
    out+=s; last=p;
  }
  return out;
}

export function textAtoms(data:PdfPage,legacy=false) {
  const fx=100/data.width, fy=100/data.height;
  const parts:Atom[]=[], side:Atom[]=[];
  for (const b of data.blocks) for (const line of b.lines) {
    for (const p of line.pieces ?? []) {
      const s=(!legacy && p.mathText || line.text.slice(p.start,p.end)).replace(/[ﬀ-ﬆ]/gu,c=>c.normalize('NFKC')).trim();
      if (!s || !p.em || p.clipped) continue;
      const face=p.face ?? '';
      (p.horizontal?parts:side).push({id:b.id,s,face,piece:p,x:p.x*fx,r:(p.x+p.advance)*fx,y:p.y*fy,e:p.em*fy,
        bold:face?/bold|SFBX|CMBX|[-+]bd\b|[-+]Medi(?:Ital)?$/i.test(face):!!line.bold,
        math:!!p.math || /(?:^|\+)(?:MTMI|MTSY)|Math/i.test(face) || /^[\u{1d400}-\u{1d7ff}∑∫√≥≤≈≠∈∉∏∞∂∥∇∗∅→]+$/u.test(s)});
    }
  }
  // 文献页和图例可能比正文更密；用有足够长度的正文串的字号校正中位数。
  const sizes=parts.filter(p=>!p.math && p.s.length>=24).map(p=>p.e).sort((a,b)=>a-b);
  const em=sizes.length>=8?sizes[Math.floor(sizes.length*.68)]:bodyEm(data);
  // Times 正文配 Computer Modern 数学时，直立体函数、缩写和粗体向量也属于公式。
  // 若该字库同时用于长篇正文（如默认 LaTeX article），仍按行和位置判断。
  const proseFonts=new Set(parts.filter(p=>p.s.length>=20 && /\p{L}{2} +\p{L}{2}/u.test(p.s)).map(p=>p.face));
  if (proseFonts.size && ![...proseFonts].some(face=>/(?:^|\+)CMR\d+$/.test(face)) && parts.some(p=>p.math)) for (const p of parts) {
    if (!proseFonts.has(p.face) && /(?:^|\+)CM(?:R|BX)\d+$/i.test(p.face) && p.e<em*1.15 && p.s.length<=16 &&
      !(p.bold && p.s.length>1) && !/\p{L}{4} +\p{L}{2}/u.test(p.s)) p.math=true;
  }
  return {parts,side,em,dx:em*data.height/data.width};
}

export function rowsOf(parts:Atom[],em:number) {
  const rows:Row[]=[];
  for (const p of parts.slice().sort((a,b)=>a.y-b.y || a.x-b.x)) {
    const prev=rows.at(-1);
    if (!prev || p.y-prev.y>em*.095) rows.push({parts:[p],y:p.y,e:p.e,x:p.x,r:p.r});
    else {
      prev.parts.push(p); prev.x=Math.min(prev.x,p.x); prev.r=Math.max(prev.r,p.r); prev.e=Math.max(prev.e,p.e);
    }
  }
  for (const row of rows) row.parts.sort((a,b)=>a.x-b.x);
  return rows;
}

// 用两侧反复出现的行首、行尾投票。相邻两栏不必同高；大标题和跨栏图题不会参与投票。
export function gutter(parts:Atom[],em:number,dx:number) {
  const lines:Row[]=[];
  for (const row of rowsOf(parts,em)) {
    if (row.e>em*1.6 || row.e<em*.7) continue;
    let start=0;
    for (let i=1;i<=row.parts.length;i++) {
      const a=row.parts[start],b=row.parts[i-1];
      if (i<row.parts.length && row.parts[i].x-b.r<dx*.68) continue;
      const width=b.r-a.x;
      if (width>13) lines.push({...row,x:a.x,r:b.r});
      start=i;
    }
  }
  let best=0, split:number|undefined;
  for (let x=40;x<=60;x+=.25) {
    let left=0,right=0,cross=0;
    for (const l of lines) {
      if (l.x<x && l.r>x) { cross++; continue; }
      if (l.x<32 && l.r<=x && x-l.r<6) left+=1-(x-l.r)/10;
      if (l.r>68 && l.x>=x && l.x-x<6) right+=1-(l.x-x)/10;
    }
    if (Math.min(left,right)<1.45 || (left+right)<cross*.75) continue;
    const score=Math.min(left,right)*2+left+right-cross*.8-Math.abs(x-50)*.04;
    if (score>best) { best=score; split=x; }
  }
  if (split==null) {
    // 数学密集行的空格会把一行割成许多短串。只有多行在页心留出共同的宽空隙，
    // 且空隙两侧都存在连续正文时，才将这条空隙识别为栏沟。
    const pairs=rowsOf(parts,em).filter(row=>row.x<28 && row.r>72 && row.e<em*1.2 &&
      !row.parts.some(p=>p.r>50-dx && p.x<50+dx));
    const crosses=lines.filter(l=>l.x<38 && l.r>62).length;
    // 半页结尾或跨栏图下可能只有几行，且两栏基线错开。
    // 此时按两侧长正文的纵向重叠范围和栏间距判断分栏。
    if (pairs.length<3 && !crosses) {
      const prose=lines.filter(l=>l.r-l.x>24 && l.parts.some(p=>p.x>=l.x && p.r<=l.r && !p.math && /[a-z]{3,} [a-z]{2,}/i.test(p.s)));
      const left=prose.filter(l=>l.x<23 && l.r<=49),right=prose.filter(l=>l.x>=51 && l.r>77);
      if (left.length>=2 && right.length>=2 && Math.min(left.at(-1)!.y,right.at(-1)!.y)-Math.max(left[0].y,right[0].y)>em) {
        const l=Math.max(...left.map(r=>r.r)),r=Math.min(...right.map(r=>r.x));
        if (r-l<dx*7) return (l+r)/2;
      }
    }
    if (pairs.length<3 || crosses>pairs.length/2) return;
    const left=pairs.flatMap(r=>r.parts.filter(p=>p.r<50)),right=pairs.flatMap(r=>r.parts.filter(p=>p.x>50));
    if (![left,right].every(a=>a.filter(p=>!p.math && p.s.length>=12 && p.r-p.x>10).length>=2)) return;
    const l=Math.max(...left.map(p=>p.r)),r=Math.min(...right.map(p=>p.x));
    if (r-l>dx*5) return;
    return (l+r)/2;
  }
  const cut=split;
  const a=lines.filter(l=>l.r<=cut && l.r>cut-6).map(l=>l.r);
  const b=lines.filter(l=>l.x>=cut && l.x<cut+6).map(l=>l.x);
  return (Math.max(...a)+Math.min(...b))/2;
}

// 小图占据栏首或栏尾时，两侧文字之间的空隙包含了整张图。用图旁连续正文
// 补足该栏的边缘，栏沟取图外且避开通栏图题的窄缝。
function insetGutter(parts:Atom[],regions:Region[],em:number,dx:number) {
  for (const {box,kind,wrap,algorithm} of regions) {
    const left=box[0],right=endX(box);
    if (kind!=='image' || wrap || algorithm || box[3]<3*em || box[2]<2*dx || box[2]>22 || right<40 || left>60) continue;
    const band=parts.filter(p=>p.y-.3*p.e>box[1] && p.y-.3*p.e<endY(box) && p.e>=em*.72 && p.e<=em*1.25);
    const rows=rowsOf(band,em);
    const prose=(a:Atom[])=>a.length && a.at(-1)!.r-a[0].x>12 && a.some(p=>!p.math && /\p{L}{3}/u.test(p.s));
    const before=rows.map(r=>r.parts.filter(p=>p.r<=left)).filter(prose);
    const after=rows.map(r=>r.parts.filter(p=>p.x>=right)).filter(prose);
    if (before.length<3 || after.length<3) continue;
    for (const edge of [left,right]) {
      const ends=edge===left?before.map(a=>a.at(-1)!.r):after.map(a=>a[0].x);
      const near=ends.filter(v=>Math.abs(v-edge)<dx*4);
      if (near.length<3) continue;
      const other=edge===left?Math.max(...near):Math.min(...near),cut=(edge+other)/2;
      if (cut<40 || cut>60 || Math.abs(edge-other)<dx*.6 || band.some(p=>p.x<cut && p.r>cut)) continue;
      const adjacent=edge===left?after.filter(a=>a[0].x-right<dx*3):before.filter(a=>left-a.at(-1)!.r<dx*3);
      if (adjacent.length>=3) return cut;
    }
  }
}

/** 先切通栏带，再在带内由左至右；按片段而不是旧段框切分，旧段可能跨越两栏。 */
export function lanes(parts:Atom[],regions:Region[],em:number,dx:number,split?:number,insets=true):Lane[] {
  // 环绕图和它的说明可能位于旧栏沟另一侧，先取出再分正文，不让窄图题伪造栏线。
  const wraps=regions.filter(r=>r.wrap);
  const text=wraps.length?parts.filter(p=>!wraps.some(r=>inside(r.wrap!,p.x,p.y-.32*p.e))):parts;
  const x=split ?? gutter(text,em,dx) ?? (insets?insetGutter(text,regions,em,dx):undefined) ?? 0;
  if (!x) return [{parts,regions}];
  const spans:number[][]=[];
  // 通栏标题下面的多列作者、单位属于同一个署名区，不跟随下方的正文分栏。
  const masthead=parts.some(p=>p.e>em*1.45 && p.r-p.x>20 && p.y<18);
  const abstract=parts.find(p=>p.y<40 && /^(?:abstract|摘要)/i.test(p.s));
  if (masthead && abstract) spans.push([0,abstract.y-em]);
  for (const row of rowsOf(parts,em)) {
    if (row.x>=x || row.r<=x) continue;
    if (row.parts.some((p,i)=>p.x<x && (p.r>x || (row.parts[i+1]?.x>=x && row.parts[i+1].x-p.r<dx*.6)) &&
        !(/^\(\d+[a-z]?\)$/i.test(p.s) && (p.x+p.r)/2<x && row.parts[i+1]?.x-p.r>dx*.55))) {
      spans.push([row.y-.44*em,row.y+.44*em]);
    }
  }
  for (const r of regions) {
    const box=r.strip ?? r.box;
    if (box[0]<x && endX(box)>x) spans.push([box[1],endY(box)]);
  }
  // 跨栏题注的尾行可能只占左半栏。只扩展明确横跨栏沟且自身没有混入另一栏的题注。
  const captions=new Map<string,Atom[]>();
  for (const p of parts) {
    const group=captions.get(p.id);
    if (group) group.push(p);
    else if (/^(?:fig(?:ure)?\.?|table|图|表)\s*\d+[.:：]/i.test(p.s)) captions.set(p.id,[p]);
  }
  for (const group of captions.values()) {
    const first=group[0];
    if (first.x<x && first.r>x+3 && group.every(a=>a.y>=first.y-.3 && a.y-first.y<10*em && (a.x<x-5 || a.y===first.y))) {
      spans.push([first.y-.5*em,Math.max(...group.map(p=>p.y))+.4*em]);
    }
  }
  const bands:number[][]=[];
  for (const s of spans.sort((a,b)=>a[0]-b[0])) {
    const prev=bands.at(-1);
    if (prev && (s[0]-prev[1]<em*.6 || prev[1]<24 && s[0]-prev[1]<em*2.45 && !parts.some(p=>p.y>prev[1] && p.y<s[0]))) prev[1]=Math.max(prev[1],s[1]);
    else bands.push(s);
  }
  const result:Lane[]=[];
  function put(y:number,cx:number) {
    let lo=0,hi=bands.length;
    while (lo<hi) { const i=(lo+hi)>>>1; if (bands[i][1]<y) lo=i+1; else hi=i; }
    const n=lo*3+(bands[lo] && y>=bands[lo][0]?2:Number(cx>=x));
    return result[n] ??= {parts:[],regions:[]};
  }
  for (const a of parts) put(a.y,(a.x+a.r)/2).parts.push(a);
  for (const r of regions) {
    const b=r.strip ?? r.box;
    put(b[1]+b[3]/2,b[0]+b[2]/2).regions.push(r);
  }
  return result.filter(Boolean);
}

// 下沉首字的基线常在第二、三行。按墨迹顶端和两行共同缩进归行，行字号取自正文。
export function attachCap(parts:Atom[],em:number,dx:number) {
  const candidates=parts.filter(p=>p.e>em*1.85 && !p.math && /^\p{Lu}$/u.test(p.s));
  if (!candidates.length || candidates.length>8) return;
  for (const p of candidates) {
    const near=parts.filter(a=>a.e<em*1.45 && a.x>=p.r-dx*.35 && a.x<p.r+dx*1.1 &&
      a.y>p.y-p.e*.78 && a.y<=p.y+em*.3 && !a.math && /\p{L}/u.test(a.s)).sort((a,b)=>a.y-b.y);
    if (near.length<2 || near.at(-1)!.y-near[0].y<em*.78) continue;
    p.y=near[0].y; p.e=near[0].e; p.cap=true;
  }
}
