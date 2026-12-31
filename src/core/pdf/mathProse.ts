import type { PdfPage } from './document';
import type { PdfLine, TextPiece } from './geometry';
import { textAtoms, gutter } from './articleLayout';
import { figureLabel, intersects, originalSheet, sheetAlgorithms } from './sheetGeometry';

// 双栏数学密排时，一个旧段可能横跨整页，既含算法、分式，又含另一栏正文。
// 只在有字形证据的正文中留排字位。旧段号、笔记、式号和数学字库里的字形都不变。
export interface ProsePart { text:string; box:number[]; em:number; bold:boolean; column:number }
const cache=new WeakMap<PdfPage,Map<string,ProsePart[]>>();
const family=(face:string)=>face.replace(/^[A-Z]{6}\+/,'').replace(/[-,]?(?:regular|regu|italic|ital|bold|medi|roman|mt)+$/i,'');
const words=/[a-zA-Z]{2,}\s+[a-zA-Z]{2,}|\p{Script=Han}{4}/u;
export function mathProse(page:PdfPage) {
  page=originalSheet(page);
  const known=cache.get(page);
  if (known) return known;
  const result=new Map<string,ProsePart[]>();cache.set(page,result);
  const mixed=page.blocks.filter(b=>b.math?.length && b.text.includes('\t'));
  if (mixed.length<4 || page.blocks.length>1400) return result;
  const {parts,em:estimate}=textAtoms(page);
  if (!parts.length || parts.length>12000) return result;
  // 全页由短语、脚标组成时，没有长行供正文行高估计；取有连续单词的字形字号。
  const samples=parts.filter(p=>!p.math && words.test(p.s));
  const em=samples.length>=8 && !page.blocks.some(b=>b.lines.some(l=>l.text.length>=18))
    ? samples.map(p=>p.e).sort((a,b)=>a-b)[Math.floor(samples.length*.68)] : estimate;
  const split=gutter(parts,em,em*page.height/page.width) ?? 0;
  if (!split || mixed.filter(b=>b.box[0]<split && b.box[0]+b.box[2]>split).length<4) return result;
  if (!sheetAlgorithms(page).length && mixed.length<12) return result;
  const faces=new Set(parts.filter(p=>!p.math && p.e>=em*.9 && words.test(p.s)).map(p=>family(p.face)).filter(Boolean));
  if (!faces.size) return result;
  const sx=100/page.width,sy=100/page.height;
  const ink:{p:TextPiece;box:number[]}[]=[];
  for (const b of page.blocks) for (const l of b.lines) for (const p of l.pieces ?? []) {
    if (!p.horizontal || p.clipped) continue;
    ink.push({p,box:[p.x*sx,(p.y-p.em*.76)*sy,p.advance*sx,p.em*.97*sy]});
  }
  for (const b of page.blocks) {
    if (b.lines.some(l=>!l.pieces?.length)) continue;
    if (!b.math?.length && (!b.text.includes('\t') || b.box[0]>=split || b.box[0]+b.box[2]<=split)) continue;
    const runs:ProsePart[]=[];
    let group:{p:TextPiece;line:PdfLine;value:string}[]=[];
    function flush() {
      if (!group.length) return;
      const current=group;group=[];
      const text=current.map(a=>a.value).join(' ').replace(/\s+([,.;:])/g,'$1');
      if (!/\p{L}{2}|\p{Script=Han}/u.test(text)) return;
      const first=current[0].p,last=current.at(-1)!.p;
      const x=first.x*sx,r=(last.x+last.advance)*sx,e=first.em*sy,y=first.y*sy-e*.83;
      if (x<0 || r>100 || y<0 || y+e*1.07>100 || r<=x || x<split && r>split) return;
      const box=[x,y,r-x,e*1.07];
      // 与其他文字、脚标或绘图路径相交的区域跳过排字。
      const own=new Set(current.map(q=>q.p));
      if (ink.some(o=>!own.has(o.p) && intersects(o.box,box,e*.1)) ||
          page.paths?.some(([a,t,w,h])=>a<r && a+w>x && t<y+e && t+h>y+.05*e)) return;
      const bold=!!current[0].line.bold;
      runs.push({text,box,em:e,bold,column:x<split?0:1});
    }
    for (const line of b.lines) {
      if (!line.glyphs?.length || figureLabel(page,line)) {flush();continue;}
      for (const p of line.pieces!) {
        const value=line.text.slice(p.start,p.end).trim();
        if (!p.horizontal || p.clipped || p.math || !p.face || !faces.has(family(p.face)) ||
            p.em*sy<em*.86 || !value || /^\(\d+[a-z]?\)$/i.test(value) ||
            !line.glyphs.some(g=>g.start>=p.start && g.end<=p.end)) {flush();continue;}
        const prev=group.at(-1)?.p;
        if (prev && (Math.abs(p.y-prev.y)>p.em*.09 || Math.abs(p.em-prev.em)>p.em*.1 ||
            p.x<prev.x+prev.advance-.1 || p.x>prev.x+prev.advance+prev.em*1.85 ||
            (p.x*sx<split)!==(prev.x*sx<split))) flush();
        group.push({p,line,value});
      }
    }
    flush();
    // 无正文的数学残片也记录为空，避免下标缩写、log 和 max 被送去翻译。
    result.set(b.id,runs.sort((a,b)=>a.column-b.column ||
      (Math.abs(a.box[1]-b.box[1])<em*.12?a.box[0]-b.box[0]:a.box[1]-b.box[1])));
  }
  return result;
}
