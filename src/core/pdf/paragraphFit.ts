import type { PdfPage } from './document';
import type { PrintedMark } from './sheetTypes';
import { paragraphFor, paragraphText, matchesParagraph, backgroundInk, type Paragraph } from './paragraphs';
import { endX, endY } from './articleLayout';
import { intersects, sheetFigures, originalSheet } from './sheetGeometry';
import { font, unplaced, type PagePlan, type Piece } from './typography';

// 段落内以字、单词和不可拆的原式为单位换行；每行高度由实际字形决定。
interface Word { text:string; width:number; height:number; source?:number[]; space:boolean }
interface Line { words:{word:Word; x:number}[]; width:number; height:number }
const units=/\{\{\d+\}\}|\s+|[A-Za-z0-9]+(?:[.·:/’'_-][A-Za-z0-9]+)*%?|\P{M}\p{M}*|./gu;
const closing=/^[，。？！；：、）》」』】,.;:!?%）)\]]/u;
const opening=/^[（《「『【(\[]/u;
let ruler:CanvasRenderingContext2D|undefined;
function words(page:PdfPage,p:Paragraph,text:string) {
  const ctx=ruler ??=document.createElement('canvas').getContext('2d')!;
  ctx.font=font(64,p.bold);
  const measure=new Map<string,number>(),result:Word[]=[];
  let space=false;
  for (const [part] of text.matchAll(units)) {
    if (!part.trim()) {space=true;continue;}
    const expr=part.startsWith('{{')?p.formulas[Number(part.slice(2,-2))-1]:undefined;
    const source=expr?.box;
    let width=source?.[2] ?? measure.get(part);
    if (width===undefined) {width=ctx.measureText(part).width/64*p.em*page.height/page.width;measure.set(part,width);}
    // 极长的拉丁字串允许在字符间折行；原式、组合字和普通单词不可拆。
    if (!source && width>p.frame[2] && /^[\x21-\x7e]{2,}$/.test(part)) {
      for (const text of part) {
        const w=measure.get(text) ?? ctx.measureText(text).width/64*p.em*page.height/page.width;
        measure.set(text,w);result.push({text,space,width:w,height:p.em});space=false;
      }
      continue;
    }
    result.push({text:expr?.text ?? part,source,space,width,height:source?.[3] ?? p.em});
    space=false;
  }
  return result;
}

function wrap(tokens:Word[],em:number,dx:number,width:number,factor:number,slots?:number[][]) {
  const lines:Line[]=[];
  let at=0;
  while (at<tokens.length) {
    if (slots) {
      if (!slots[lines.length]) return;
      width=slots[lines.length][2];
    }
    const line:Line={words:[],width:0,height:em};
    for (;at<tokens.length;at++) {
      const word=tokens[at],last=line.words.at(-1)?.word;
      const gap=last && !closing.test(word.text) && !opening.test(last.text)
        ? word.space?dx*.24:word.source || last.source?dx*.1:0 : 0;
      const x=line.width+gap;
      if ((x+word.width)*factor>width+.001) {
        if (!last) return;
        let end=line.words.length;
        while (end>0 && (closing.test(tokens[at].text) || opening.test(line.words[end-1].word.text))) {
          end--;at--;
        }
        if (!end) return;
        if (end<line.words.length) {
          line.words.length=end;
          const final=line.words[end-1];line.width=final.x+final.word.width;
          line.height=line.words.reduce((h,v)=>Math.max(h,v.word.height),em);
        }
        break;
      }
      line.words.push({word,x});line.width=x+word.width;line.height=Math.max(line.height,word.height);
    }
    lines.push(line);
  }
  return lines;
}

// 照片旁和照片下各自匀行。只在连续、等宽原行的公共横向范围内增加行距，
// 不提前恢复整栏；较长译稿仍能用足所有原行，无需先缩字。
function spacedRows(p:Paragraph) {
  const slots:number[][]=[];
  for (let i=0;i<p.clear.length;) {
    const start=i++,first=p.clear[start];
    let left=first[0],right=endX(first);
    while (i<p.clear.length) {
      const next=p.clear[i],gap=next[1]-endY(p.clear[i-1]);
      if (gap>p.em*.35 || gap<-.05*p.em || Math.abs(next[0]-first[0])>p.em*.25 || Math.abs(endX(next)-endX(first))>p.em*.25) break;
      left=Math.max(left,next[0]);right=Math.min(right,endX(next));i++;
    }
    const height=endY(p.clear[i-1])-first[1],count=Math.ceil(height/(p.em*1.45));
    if (count<2 || count>=i-start) {slots.push(...p.clear.slice(start,i));continue;}
    for (let k=0;k<count;k++) slots.push([left,first[1]+k*(height-p.em)/(count-1),right-left,p.em]);
  }
  return slots;
}

function fit(page:PdfPage,p:Paragraph,mark:PrintedMark,byLine:boolean) {
  const tokens=words(page,p,mark.translation!);
  if (!tokens.length || tokens.length>16000) return;
  const {em,frame:[left,top,width,height]}=p,dx=em*page.height/page.width;
  const align=mark.printAlign ?? (p.kind==='title' || p.bold && width<12 && left>16 && left<40?'center':'left');
  const spacious=byLine && !p.formulas.length?spacedRows(p):undefined;
  const trials=[1,.96,.92,.88,.84,.8,.76].map(scale=>({scale,slots:byLine?p.clear:undefined}));
  if (spacious && spacious.length<p.clear.length) trials.unshift({scale:1,slots:spacious});
  sizes: for (const {scale,slots} of trials) {
    const lines=wrap(tokens,em,dx,width,scale,slots);
    if (!lines) continue;
    const body=lines.reduce((sum,row)=>sum+row.height*scale,0);
    const gaps=lines.length-1;
    const leading=gaps?Math.min((height-body)/gaps,em*.55):0;
    if (body>height+.001 || !slots && gaps && leading<em*scale*.085) continue;
    const pieces:Piece[]=[];
    const spare=height-body-leading*gaps;
    let y=slots?top:top+Math.min(spare*.5,em*.4);
    for (const [i,row] of lines.entries()) {
      const slot=slots?.[i];
      if (slot) {
        const h=row.height*scale;
        y=Math.max(y,slot[1]+(slot[3]-h)/2);
        if (y+h>Math.min(endY(slot),top+height)+.001) continue sizes;
      }
      const start=(slot?.[0] ?? left)+((slot?.[2] ?? width)-row.width*scale)*(align==='center'?.5:align==='right'?1:0);
      let pending:Piece|undefined;
      for (const {word,x} of row.words) {
        const l=start+x*scale,w=word.width*scale,h=word.height*scale;
        if (!word.source && pending) {
          pending.text+=(word.space?' ':'')+word.text;
          pending.box[2]=l+w-pending.box[0];
        } else {
          const piece:Piece={mark,text:word.text,box:[l,y+(row.height*scale-h)/2,w,h],size:em*scale*page.height/100,bold:p.bold};
          if (word.source) piece.formula=word.source;
          pieces.push(piece);pending=word.source?undefined:piece;
        }
      }
      y+=row.height*scale+(slots?em*scale*.06:leading);
    }
    return pieces;
  }
}

export function placeParagraphs(data:PdfPage,marks:PrintedMark[],plan:PagePlan) {
  const page=originalSheet(data),placed:Paragraph[]=[];
  const protectedAreas=[...sheetFigures(page),...page.images ?? [],...plan.figures.flatMap(m=>[m.figure!.source,m.figure!.destination]),
    ...plan.clear,...plan.pieces.map(p=>p.box)];
  for (const mark of marks) {
    const p=paragraphFor(page,mark);
    if (!mark.translation) continue;
    if (!p || p.crossed || !matchesParagraph(p,mark.translation)) {
      plan.overflow.push(unplaced(mark,p?paragraphText(p,mark.translation):mark.translation));continue;
    }
    const {box}=p;
    const near=protectedAreas.filter(b=>intersects(b,box,0));
    const byLine=!!p.wrapped || near.length>0;
    const blocked=p.frame[3]<=0 || placed.some(prior=>intersects(p.frame,prior.frame)) ||
      box[0]<0 || box[1]<0 || endX(box)>100 || endY(box)>100 ||
      near.some(b=>p.clear.some(r=>intersects(b,r,0))) || page.paths?.some(([x,y,w,h])=>
        (h>p.em && w<.2 || h<.2 && w>box[2]*.75) && x<endX(box)-.15 && x+w>box[0]+.15 && y<endY(box)-.16 && y+h>box[1]+.16);
    let target=p;
    if (!blocked && p.frame[2]>box[2]) {
      // 页舟后来移动的图形可能占用原本空白的行尾；校订指定的居中、右对齐仍以原框为准。
      const limit=mark.printAlign && mark.printAlign!=='left'?endX(box):protectedAreas.reduce((r,b)=>
        intersects(b,p.frame,0)?Math.min(r,b[0]-p.em*.25):r,endX(p.frame));
      if (limit<endX(p.frame)) target={...p,frame:[p.frame[0],p.frame[1],Math.max(box[2],limit-box[0]),p.frame[3]]};
    }
    const pieces=!blocked && fit(page,target,mark,byLine);
    if (!pieces || near.some(b=>pieces.some(piece=>intersects(b,piece.box,0)))) {
      plan.overflow.push(unplaced(mark,paragraphText(p,mark.translation),paragraphText(p,p.source),p.clear));continue;
    }
    if (mark.highlight) for (const box of p.clear) plan.highlights.push({box,mark});
    plan.clear.push(...p.clear);plan.pieces.push(...pieces);placed.push(p);
  }
  if (placed.length) plan.ink=backgroundInk(page,placed);
}
