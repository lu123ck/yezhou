import type { BackgroundInk, PdfBlock, PdfPage } from './document';
import type { PdfLine } from './geometry';
import { sentencesFor, singleSentence, type PdfSentence } from './sentences';
import type { PdfMark } from './types';
import { crossesRule, equationLine, intersects, openingHeading, separatedPage, sheetFigures, sheetFrames, paragraphSpace, type Frame } from './sheetGeometry';
import type { PrintedMark, SheetAlign } from './sheetTypes';
import { mathProse } from './mathProse';
import { placeParagraphs } from './paragraphFit';

export interface Piece {
  mark: PdfMark; text: string; box: number[]; size: number; bold: boolean; cell?:number;
  /** 随同译段移动的行内式，字形只从原件画布取。 */
  formula?:number[];
}
/** 只随本页显示计划生成，不改写已保存的译稿。没有可靠出处时不挂到纸面。 */
export interface Unplaced extends PdfMark {
  translation:string; original?:string; boxes:number[][]; cell?:number;
}
export function unplaced(mark:PdfMark,translation=mark.translation!,original?:string,boxes:number[][]=[],cell?:number):Unplaced {
  return {...mark,translation:translation.replace(/\{\{\d+\}\}/g,'〔原式〕'),original,boxes,cell};
}
export interface PagePlan {
  pairs: { id: string; mark: PdfMark; boxes: number[][] }[];
  pieces: Piece[];
  clear: number[][];
  overflow: Unplaced[];
  highlights: { mark: PdfMark; box: number[] }[];
  figures: PdfMark[];
  ink?:BackgroundInk;
}
interface Span { start: number; end: number }
interface Slot { box: number[]; bold: boolean; em: number; align:SheetAlign; anchor?:number[] }
interface RangePart { line: PdfLine; start: number; end: number }
export { intersects };
const inside = ([x,y,w,h]:number[], [a,b,c,d]:number[]) => x>=a-.08 && x+w<=a+c+.08 && y>=b-.08 && y+h<=b+d+.08;

export function checkFigure(data: PdfPage, figure: NonNullable<PdfMark['figure']>) {
  const {source,destination}=figure;
  for (const block of data.blocks) for (const {box} of block.lines) {
    if (inside(box,source)) continue;
    if (intersects(source,box,.08)) return '原图选框边缘与文字相交。';
    if (intersects(destination,box,.08)) return '目标选框与正文重叠。';
  }
  for (const box of data.images ?? []) {
    if (box[2]*box[3]>8200 || inside(box,source)) continue;
    if (intersects(box,destination,.08) && !inside(source,box)) return '目标选框与其他插图重叠。';
  }
}

function portions(block:PdfBlock, {start,end}:Span) {
  const parts:RangePart[]=[];
  let pos=0;
  for (const line of block.lines) {
    const from=Math.max(0,start-pos),to=Math.min(line.text.length,end-pos);
    if (from<to && line.text.slice(from,to).trim()) parts.push({line,start:from,end:to});
    pos+=line.text.length+1;
    if (pos>=end) break;
  }
  return parts;
}

// 按字形生成行内高亮框。任一行缺字、字序逆转或仅命中部分连字时，返回空框列表。
function lineBox({line,start,end}:RangePart) {
  if (!line.glyphs?.length || line.baseline===undefined || !line.em) return;
  const glyphs=line.glyphs.filter(g=>g.end>start && g.start<end);
  const first=glyphs[0], last=glyphs.at(-1);
  if (!first || !last || first.start<start || last.end>end || glyphs.some((g,i)=>i>0 && g.left<glyphs[i-1].left)) return;
  const y=Math.max(0,line.baseline-line.em*.83);
  const right=Math.min(100,last.right);
  if (right<=first.left || y>=100) return;
  return [first.left,y,right-first.left,Math.min(line.em*1.07,100-y)];
}
export function textBoxes(block: PdfBlock, span: Span) {
  const boxes:number[][]=[];
  for (const part of portions(block,span)) {
    const box=lineBox(part);
    if (!box) return [];
    boxes.push(box);
  }
  return boxes;
}
export function sentenceRange(block:PdfBlock, id?:string) {
  return id ? sentencesFor(block).find(s=>s.id===id) : undefined;
}
function maths(block:PdfBlock, span:Span) {
  return (block.math ?? []).filter(m=>m.start>=span.start && m.end<=span.end);
}
export function readableTranslation(mark:PdfMark, block?:PdfBlock) {
  const value=mark.translation ?? '';
  if (mark.paragraph || !block?.math?.length || !value.includes('{{')) return value;
  const span=mark.sentence?sentenceRange(block,mark.sentence):{start:0,end:block.text.length};
  if (!span) return value;
  const formulas=maths(block,span);
  return value.replace(/\{\{(\d+)\}\}/g,(code,n)=>{
    const m=formulas[Number(n)-1];
    return m ? block.text.slice(m.start,m.end) : code;
  });
}

export const face = '"Times New Roman", "Microsoft YaHei", "PingFang SC", sans-serif';
export const headingFace = 'Arial, "Microsoft YaHei", "PingFang SC", sans-serif';
export function font(size:number,bold:boolean) { return `${bold?'bold ':''}${size}px ${bold?headingFace:face}`; }
let ruler:CanvasRenderingContext2D | undefined;
const noStart=/^[，。！？：；、）》】’”.,;:!?)%\]]/;
const noEnd=/[（《【‘“(\[]$/;

// 引文、括号、百分数和短英文词随行移动。整行都放不下的长词才按字素拆分。
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'});
function cut(text:string,n:number,used:number) {
  if (n>=text.length) return n;
  const word=/[\p{Script=Latin}\d’'-]/u;
  let i=n;
  if (word.test(text[i]) && word.test(text[i-1])) {
    while (i && word.test(text[i-1])) i--;
    if (!i && !used) i=n;
  }
  const nearby=text.slice(Math.max(0,i-28),i);
  const open=/\[[\d,;\s–-]*$|[+-]?\d+[.,]\d*$/u.exec(nearby);
  if (open && (open[0][0]==='[' || /\d/.test(text[i]))) i-=open[0].length;
  while (i && (noStart.test(text[i]) || noEnd.test(text[i-1]))) {
    i--;
    if (word.test(text[i])) while (i && word.test(text[i-1])) i--;
    const citation=/\[[\d,;\s–-]*$/.exec(text.slice(Math.max(0,i-28),i));
    if (citation) i-=citation[0].length;
  }
  if (!i && !used) i=n;
  if (i && (/[\ud800-\udbff]/.test(text[i-1]) || /[\p{M}‍]/u.test(text[i-1]+text[i]))) {
    const part=graphemes.segment(text).containing(i);
    if (part && part.index<i) i=part.index;
  }
  return i;
}

// 先按整行量字，所有句片排完后一起对齐；保留每个句子的独立选区和命中框。
function flow(page:PdfPage, slots:Slot[], words:{mark:PdfMark;value:string}[], factor:number) {
  const context=ruler ??= document.createElement('canvas').getContext('2d')!;
  const result:Piece[]=[];
  let index=0, used=0, start=0;
  function finishLine() {
    const {box,align,anchor=box}=slots[index++];
    // 指定对齐时以原段左右边为准，外扩的空白只用于容纳长译文。
    const offset=anchor[0]-box[0]+(anchor[2]-used)*(align==='center'?.5:align==='right'?1:0);
    const dx=Math.max(0,Math.min(box[2]-used,offset));
    for (;start<result.length;start++) result[start].box[0]+=dx;
    used=0;
  }
  for (const {mark,value} of words) {
    let text=value.trim().replace(/\s+/g,' ');
    while (text) {
      if (index>=slots.length) return;
      const {box:[x,y,w,h],em,bold}=slots[index];
      const size=em*page.height/100*factor;
      // 在固定的高分辨率下量字，避开系统最小字体限制。
      context.font=font(64,bold);
      const width=(s:string)=>context.measureText(s).width/64*size*100/page.width;
      const gap=used && /[a-z0-9][.!?]?[”’"']?$/i.test(result.at(-1)?.text ?? '') && /^[A-Za-z0-9]/.test(text) ? width(' '):0;
      const available=w-used-gap;
      let n=0,advance=0;
      for (const c of text) {
        const next=advance+width(c);
        if (next>available*1.025) break;
        advance=next;n+=c.length;
      }
      if (n) n=cut(text,n,used);
      const line=text.slice(0,n).trimEnd();
      if (!line) { finishLine();continue; }
      const actual=width(line), length=Math.min(available,actual);
      if (actual<=0 || length<=0 || length/actual<.91) return;
      result.push({mark,text:line,box:[x+used+gap,y,length,h],size,bold});
      text=text.slice(n).trimStart();
      used+=gap+length;
      if (text) finishLine();
    }
  }
  if (used) finishLine();
  return result;
}

interface Unit { mark:PrintedMark; span:Span }
interface Layout { blocked:Set<PdfLine>; typical:number; frames:Map<PdfLine,Frame>; obstacles:number[][] }
type Fit=Pick<PagePlan,'pieces'|'clear'|'overflow'>;

// 只在同栏、全译、字号一致且整个矩形无其他墨迹的段内匀行；不平移后续段或相邻栏。
function uniform(page:PdfPage,block:PdfBlock,slots:Slot[],layout:Layout) {
  if (slots.length<2 || slots.length!==block.lines.length || block.math?.length || slots.length>180 || layout.obstacles.length>6000) return false;
  const first=slots[0],last=slots.at(-1)!;
  const [x,y,w]=first.box;
  if (slots.some((s,i)=>s.bold!==first.bold || Math.abs(s.em-first.em)>first.em*.04 || s.align!==first.align ||
    Math.abs(s.box[0]-x)>.12 || Math.abs(s.box[2]-w)>.12 || i && s.box[1]<=slots[i-1].box[1])) return false;
  const region=[x,y,w,last.box[1]+last.box[3]-y];
  return !layout.obstacles.some(([a,b,c,d])=>a<x+w && a+c>x && b<y+region[3] && b+d>y) &&
    !page.blocks.some(b=>b!==block && intersects(b.box,region,.04));
}
function rows(slots:Slot[],count:number,factor:number) {
  const first=slots[0],[x,y,w,h]=first.box,last=slots.at(-1)!;
  const extent=last.box[1]-y;
  const step=count>1 ? Math.min(extent/(count-1),first.em*1.62):0;
  if (count>1 && step<first.em*factor*1.16) return;
  const top=y+(extent-step*(count-1))*(first.align==='center'?.5:0);
  return Array.from({length:count},(_,i)=>({...first,box:[x,top+i*step,w,h]}));
}
function arrange(page:PdfPage,slots:Slot[],words:{mark:PdfMark;value:string}[],even:boolean,cell?:Frame,space?:ReturnType<typeof paragraphSpace>) {
  for (const factor of [1,.95,.9,.85,.80,.76]) {
    const result=flow(page,slots,words,factor);
    if (!even && result) return result;
    if (!result && cell?.cell && cell.top!==undefined && cell.bottom!==undefined && slots.length===1) {
      const first=slots[0],[x,,w,h]=first.box;
      const step=first.em*1.2*factor;
      for (const count of [2,3]) {
        const height=step*(count-1)+h;
        if (height>cell.bottom-cell.top) break;
        const top=(cell.bottom+cell.top-height)/2;
        const extra=Array.from({length:count},(_,i)=>({...first,box:[x,top+i*step,w,h]}));
        const lines=flow(page,extra,words,factor);
        if (lines) return lines;
      }
    }
    if (!result && space) {
      const {left,right,top,bottom,start,stop}=space;
      const first=slots[0],h=first.em*factor*1.07;
      const step=first.em*factor*1.2;
      const limit=Math.min(slots.length+5,Math.floor((bottom-top-h)/step)+1);
      for (let count=slots.length+1;count<=limit;count++) {
        const leading=Math.min((bottom-top-h)/(count-1),step*1.1);
        const extent=leading*(count-1)+h;
        const y=Math.max(top,Math.min(bottom-extent,(start+stop-extent)/2));
        const extra=Array.from({length:count},(_,i)=>{
          const x=i?left:first.box[0];
          return {...first,box:[x,y+leading*i,right-x,h]};
        });
        const more=flow(page,extra,words,factor);
        if (more) return more;
      }
    }
    if (!even) continue;
    if (result) {
      const count=new Set(result.map(p=>p.box[1])).size;
      if (count<slots.length) {
        const spaced=rows(slots,count,factor);
        if (spaced) return flow(page,spaced,words,factor) ?? result;
      }
      return result;
    }
    // 译入语更长时，在第一行至最后一行之间尝试多排若干行，再考虑缩小字号。
    const extra=rows(slots,slots.length+1,factor);
    if (extra) {
      const more=flow(page,extra,words,factor);
      if (more) return more;
    }
  }
}

function fit(page:PdfPage,block:PdfBlock,units:Unit[],layout:Layout,headingLine=false):Fit|undefined {
  const {blocked,typical,frames}=layout;
  if (units[0].mark.prose) {
    const mark=units[0].mark,values=mark.translation!.split('\t'),parts=mathProse(page).get(block.id);
    if (units.length!==1 || !parts?.length || values.length!==parts.length) return;
    const clear:number[][]=[],pieces:Piece[]=[],overflow:Unplaced[]=[];
    for (const [i,{text,box,em,bold}] of parts.entries()) {
      const value=values[i];
      if (value===text) continue;
      // 复合行本身可能被标为 display。文字与式之间的交叠已按实际字形检查过。
      const hit=layout.obstacles.some(r=>!page.displayMath?.includes(r) && intersects(box,r,.035));
      const placed=hit?undefined:arrange(page,[{box,em,bold,align:'left'}],[{mark,value}],false);
      if (!placed?.length) {overflow.push(unplaced(mark,value,text,[box],i));continue;}
      clear.push(box);
      for (const piece of placed) pieces.push({...piece,cell:i});
    }
    return {clear,pieces,overflow};
  }
  if (block.text.includes('\t')) {
    // 表格单元格，或同高但分属正文和图题的两行。只接受保留分隔符的整行，逐格排版。
    const mark=units[0].mark, cells=mark.translation!.split('\t');
    if (units.length!==1 || mark.sentence || cells.length!==block.lines.length) return;
    const clear:number[][]=[],pieces:Piece[]=[],overflow:Unplaced[]=[];
    let pos=0, formula=0;
    for (const [i,line] of block.lines.entries()) {
      const span={start:pos,end:pos+line.text.length};
      const math=maths(block,span).map(m=>({start:m.start-pos,end:m.end-pos}));
      const cell=cells[i].trim();
      pos=span.end+1;
      const text=cell.replace(/\{\{(\d+)\}\}/g,(_,num)=>`{{${Number(num)-formula}}}`);
      formula+=math.length;
      if (text===line.text || text==='{{1}}' && math.length===1 && math[0].start===0 && math[0].end===line.text.length) continue;
      if (!text || !line.text.trim() || line.text.includes('\t')) return;
      const target={...block,text:line.text,lines:[line],math};
      const numeric=/^[\s\d.,+−%‰*＊()（）-]+$/.test(line.text);
      const sub=numeric?undefined:fit(page,target,[{mark:{...mark,translation:text},span:{start:0,end:line.text.length}}],layout);
      if (!sub) {
        const value=readableTranslation({...mark,translation:text},target);
        overflow.push(unplaced(mark,value,line.text,[line.box],i));continue;
      }
      for (const box of sub.clear) clear.push(box);
      for (const piece of sub.pieces) pieces.push({...piece,mark,cell:i});
    }
    return {clear,pieces,overflow};
  }
  const title=units[0].span.start===0?openingHeading(block):undefined;
  const split=title && units[0].mark.translation!.match(/^([^\n]+)\n([^\n]+)$/);
  if (title && split && units[0].span.end>title.text.length+1) {
    const first=units[0],offset=title.text.length+1;
    const heading={...block,text:title.text,lines:[title],box:title.box};
    const body={...block,text:block.text.slice(offset),lines:block.lines.slice(1)};
    const head=fit(page,heading,[{mark:{...first.mark,translation:split[1]},span:{start:0,end:title.text.length}}],layout,true);
    const rest=fit(page,body,units.map(({mark,span},i)=>({mark:i?mark:{...mark,translation:split[2]},
      span:{start:Math.max(0,span.start-offset),end:span.end-offset}})),layout);
    if (head && rest) {
      for (const p of head.pieces) p.mark=first.mark;
      for (const p of rest.pieces) if (p.mark.id===first.mark.id) p.mark=first.mark;
      return {pieces:[...head.pieces,...rest.pieces],clear:[...head.clear,...rest.clear],overflow:[]};
    }
  }
  const slots:Slot[]=[],words:{mark:PdfMark;value:string}[]=[];
  let from=units[0].span.start;
  const clear:number[][]=[],pieces:Piece[]=[];
  const all=from===0 && units.at(-1)!.span.end===block.text.length && !block.math?.length;
  const align=all ? units.find(u=>u.mark.printAlign)?.mark.printAlign:undefined;
  function finish(end:number,beforeFormula=false) {
    for (const part of portions(block,{start:from,end})) {
      const {line}=part;
      if (line.display || blocked.has(line)) return false;
      const box=lineBox(part);
      if (!box || !line.em || line.em<.05) return false;
      if (line.glyphs?.some(g=>g.math && g.start<part.end && g.end>part.start)) return false;
      clear.push(box);
      const frame=all ? frames.get(line):undefined;
      const available=frame?[frame.left,box[1],frame.right-frame.left,box[3]]:box;
      slots.push({box:available,em:line.em,bold:headingLine || !!line.bold || line.em>typical*1.32,
        align:frame ? !frame.cell && align || frame.align:'left',anchor:align && frame && !frame.cell?block.box:undefined});
    }
    if (words.length && !slots.length || slots.length && !words.length) return false;
    if (slots.length) {
      const space=all && page.blocks.includes(block)?paragraphSpace(page,block,frames,layout.obstacles):undefined;
      const result=arrange(page,slots,words,all && uniform(page,block,slots,layout),all?frames.get(block.lines[0]):undefined,space);
      if (!result) return false;
      // 若数学符号在行中，保留其前方短语靠近原式，避免文字先排到上一行而让本行左侧空掉。
      if (beforeFormula && slots.length>1 && result.length && block.text[end-1]!=='\n') {
        const tail=slots.at(-1)!.box, last=result.at(-1)!;
        if (tail[1]>last.box[1] && last.box[2]<=tail[2] && last.text.length<=22) {
          last.box=[tail[0]+tail[2]-last.box[2],tail[1],last.box[2],tail[3]];
        }
      }
      for (const piece of result) pieces.push(piece);
    }
    words.length=slots.length=0;
    return true;
  }
  for (const {mark,span} of units) {
    let text=mark.translation!;
    for (const [i,m] of maths(block,span).entries()) {
      const placeholder=`{{${i+1}}}`, original=block.text.slice(m.start,m.end);
      const token=text.includes(placeholder)?placeholder:original;
      const at=text.indexOf(token);
      if (at<0 || text.indexOf(token,at+token.length)!==-1) return;
      if (at && text.slice(0,at).trim()) words.push({mark,value:text.slice(0,at)});
      if (!finish(m.start,true)) return;
      from=m.end; text=text.slice(at+token.length);
    }
    if (/\{\{\d+\}\}/.test(text)) return;
    if (text.trim()) words.push({mark,value:text});
  }
  if (!finish(units.at(-1)!.span.end) || !pieces.length) return;
  return {pieces,clear,overflow:[]};
}

function obstacles(page:PdfPage,figures:PdfMark[]) {
  const result=new Set<PdfLine>();
  const lines=page.blocks.flatMap(b=>b.lines).sort((a,b)=>a.box[1]-b.box[1]);
  const images=[...(page.images ?? []),...sheetFigures(page),...figures.flatMap(m=>[m.figure!.source,m.figure!.destination])];
  for (const [i,line] of lines.entries()) {
    const box=line.box;
    if (equationLine(line) || page.paths && crossesRule(line,page.paths) || images.some(im=>intersects(im,box,.04))) result.add(line);
    for (let j=i+1;j<lines.length && lines[j].box[1]<box[1]+box[3];j++) {
      if (j-i>256) { result.add(line); break; }
      const other=lines[j];
      if (intersects(box,other.box,Math.min(box[3],other.box[3])*.28)) {result.add(line);result.add(other);}
    }
  }
  return result;
}

export function makePlan(page:PdfPage, marks:PdfMark[]):PagePlan {
  const plan:PagePlan={pieces:[],clear:[],overflow:[],pairs:[],highlights:[],figures:[]};
  const byBlock=new Map<string,PdfMark[]>();
  const paragraphs:PrintedMark[]=[];
  const ids=new Set(page.blocks.map(b=>b.id));
  for (const mark of marks) {
    if (mark.page!==page.page) continue;
    if (mark.figure) { plan.figures.push(mark);continue; }
    if (mark.paragraph) {paragraphs.push(mark);continue;}
    if (mark.block && ids.has(mark.block)) {
      if (!byBlock.has(mark.block)) byBlock.set(mark.block,[]);
      byBlock.get(mark.block)!.push(mark);
    } else {
      if (mark.translation) plan.overflow.push(unplaced(mark));
      if (mark.highlight && !mark.block) plan.highlights.push({mark,box:mark.box ?? [0,0,100,100]});
    }
  }
  if (!byBlock.size) {
    if (paragraphs.length) placeParagraphs(page,paragraphs,plan);
    return plan;
  }
  const translated=marks.some(m=>m.translation && m.page===page.page);
  if (translated) page=separatedPage(page,marks);
  const lines=page.blocks.flatMap(b=>b.lines);
  const heights=lines.filter(l=>l.text.length>24).map(l=>l.em ?? l.box[3]).sort((a,b)=>a-b);
  const typical=heights[Math.floor(heights.length/2)] || lines[0]?.box[3] || 1;
  const blocked=obstacles(page,plan.figures);
  const frames=translated?sheetFrames(page,plan.figures,typical):new Map<PdfLine,Frame>();
  const layout={blocked,typical,frames,obstacles:[...page.paths ?? [],...page.images ?? [],...sheetFigures(page),...page.forms ?? [],...page.displayMath ?? [],
    ...plan.figures.flatMap(m=>[m.figure!.source,m.figure!.destination])]};
  for (const block of page.blocks) {
    const items=byBlock.get(block.id);
    if (!items) continue;
    const sentences=sentencesFor(block);
    const index=new Map(sentences.map(s=>[s.id,s]));
    const whole={start:0,end:block.text.length};
    const batch:Unit[]=[];
    for (const mark of items) {
      const sentence:PdfSentence|undefined=mark.sentence ? index.get(mark.sentence) : sentences.length===1 ? sentences[0] : undefined;
      const span=mark.sentence ? sentence : whole;
      if (!span) {if (mark.translation) plan.overflow.push(unplaced(mark));continue;}
      const boxes=textBoxes(block,span);
      if (mark.highlight) for (const box of boxes.length || mark.sentence ? boxes : block.lines.map(l=>l.box)) plan.highlights.push({mark,box});
      if (!mark.translation) continue;
      if (!mark.prose && sentence?.reliable && boxes.length && !portions(block,span).some(p=>blocked.has(p.line) || p.line.display) &&
          singleSentence(mark.translation.replace(/\{\{\d+\}\}/g,'式'))) {
        plan.pairs.push({mark,id:sentence.id,boxes});
      }
      batch.push({mark,span});
    }
    batch.sort((a,b)=>a.span.start-b.span.start);
    function place(units:Unit[]) {
      const fitted=fit(page,block,units,layout);
      if (fitted) {
        for (const m of fitted.overflow) plan.overflow.push(m);
        for (const b of fitted.clear) plan.clear.push(b);
        for (const t of fitted.pieces) plan.pieces.push(t);
      } else if (units.length===1) {
        const {mark,span}=units[0];
        if (mark.prose || block.text.includes('\t')) plan.overflow.push(unplaced(mark));
        else {
          const boxes=textBoxes(block,span);
          // 缺少精确字位时，只为覆盖完整原行的条目使用行框；其余句子跳过定位。
          const parts=portions(block,span);
          if (!boxes.length && parts.every(({line,start,end})=>!line.text.slice(0,start).trim() && !line.text.slice(end).trim())) {
            for (const {line} of parts) boxes.push(line.box);
          }
          const original=sentenceRange(block,mark.sentence)?.text ?? block.text;
          plan.overflow.push(unplaced(mark,readableTranslation(mark,block),original,boxes));
        }
      } else {
        const mid=units.length>>>1;
        place(units.slice(0,mid));place(units.slice(mid));
      }
    }
    // 只在已经译完的连续区间内借用相邻空间，不移动未翻译的句子或跨过公式。
    for (let i=0;i<batch.length;) {
      const start=i++;
      while (i<batch.length && !block.text.slice(batch[i-1].span.end,batch[i].span.start).trim()) {
        const gap=block.text.slice(batch[i-1].span.end,batch[i].span.start);
        if (gap.includes('\n')) {
          const a=portions(block,batch[i-1].span).at(-1)?.line,b=portions(block,batch[i].span)[0]?.line;
          if (!a || !b || Math.abs(a.box[0]-b.box[0])>2 || b.box[1]-a.box[1]>a.box[3]*1.8 || a.bold!==b.bold) break;
        }
        i++;
      }
      place(batch.slice(start,i));
    }
  }
  if (paragraphs.length) placeParagraphs(page,paragraphs,plan);
  return plan;
}
