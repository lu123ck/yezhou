import { detailedPage, type PdfBook, type PdfPage } from '@/core/pdf/document';
import { font, intersects, makePlan, type PagePlan } from '@/core/pdf/typography';
import type { PrintLine } from './textLayer';
import type { PdfMark } from '@/core/pdf/types';

type Rect = [number,number,number,number];
const canvas = () => document.createElement('canvas');
function px([x,y,w,h]: number[], image:HTMLCanvasElement):Rect {
  const dx=image.width/100,dy=image.height/100;
  const l=Math.max(0,Math.floor(x*dx)),t=Math.max(0,Math.floor(y*dy));
  return [l,t,Math.min(image.width,Math.ceil((x+w)*dx))-l,Math.min(image.height,Math.ceil((y+h)*dy))-t];
}
function moveFigures(image:HTMLCanvasElement, figures:PdfMark[]) {
  if (!figures.length) return;
  const original=canvas(), ctx=image.getContext('2d')!;
  original.width=image.width; original.height=image.height;
  original.getContext('2d')!.drawImage(image,0,0);
  ctx.fillStyle='#fff';
  for (const {figure} of figures) ctx.fillRect(...px(figure!.source,image));
  for (const {figure} of figures) ctx.drawImage(original,...px(figure!.source,original),...px(figure!.destination,image));
  original.width=original.height=0;
}

// 阅读和导出共享底板与量排结果。译文页从完整原图起步，只取无字底板上的正文行内区域，不覆盖整段外框。
export async function compose(book:PdfBook,page:PdfPage,plan:PagePlan,translated:boolean,width:number,signal:AbortSignal) {
  const image=canvas();
  await book.render(page.page,image,{width,signal});
  signal.throwIfAborted();
  const ctx=image.getContext('2d')!;
  if (translated && plan.clear.length) {
    const background=canvas();
    const original=plan.pieces.some(p=>p.formula)?canvas():undefined;
    if (original) {
      original.width=image.width;original.height=image.height;
      original.getContext('2d')!.drawImage(image,0,0);
    }
    try {
      await book.render(page.page,background,{width,signal,backgroundOnly:true,ink:plan.ink});
      signal.throwIfAborted();
      // 字体的实际墨迹可略超出 advance（斜体、引号、衬线）。仅在完整独立行两侧补出字肩。
      const lines=page.blocks.flatMap(b=>b.lines);
      for (const box of plan.clear) {
        let area=box;
        if (!plan.ink && lines.length<=1400) {
          const [x,y,w,h]=box,pad=h*page.height/page.width*.12;
          const wider=[x-pad,y,w+pad*2,h];
          const hits=lines.filter(l=>intersects(wider,l.box,h*.04));
          const line=hits[0];
          if (hits.length===1 && !line.display && line.glyphs && line.glyphs[0]?.left>=x-.001 &&
            line.glyphs.at(-1)!.right<=x+w+.001) area=wider;
        }
        const r=px(area,image);
        ctx.drawImage(background,...r,...r);
      }
    } catch (error) {
      if (original) original.width=original.height=0;
      image.width=image.height=0;
      throw error;
    } finally { background.width=background.height=0; }
    const unit=image.width/page.width;
    ctx.textBaseline='middle';
    for (const piece of plan.pieces) {
      const [x,y,w,h]=piece.box;
      const left=x*image.width/100, mid=(y+h/2)*image.height/100;
      const limit=w*image.width/100, size=piece.size*unit;
      if (piece.formula && original) {
        const [sx,sy,sw,sh]=piece.formula;
        ctx.drawImage(original,sx*image.width/100,sy*image.height/100,sw*image.width/100,sh*image.height/100,
          left,y*image.height/100,limit,h*image.height/100);
        continue;
      }
      ctx.font=font(size,piece.bold);
      ctx.fillStyle=piece.bold?'#11181b':'#172128';
      ctx.fillText(piece.text,left,mid,limit);
    }
    if (original) original.width=original.height=0;
  }
  if (translated && plan.figures.length) moveFigures(image,plan.figures);
  return image;
}

export function highlightRegions(plan:PagePlan, translated:boolean) {
  if (!translated || !plan.highlights.length) return plan.highlights;
  const out:PagePlan['highlights']=[];
  for (const mark of new Set(plan.highlights.map(h=>h.mark))) {
    const targets=plan.pieces.filter(p=>mark.paragraph ? p.mark.id===mark.id : mark.sentence ? p.mark.sentence===mark.sentence : mark.block && p.mark.block===mark.block);
    if (targets.length) for (const {box} of targets) out.push({box,mark});
    else for (const h of plan.highlights) if (h.mark===mark) out.push(h);
  }
  return out;
}

export async function renderSheet(book:PdfBook,page:number,items:PdfMark[],translated:boolean,width:number,signal:AbortSignal) {
  signal.throwIfAborted();
  const needsDetails=items.some(i=>i.page===page && (i.highlight || translated && (i.translation || i.figure)));
  const data=await (needsDetails ? detailedPage(book,page) : book.page(page)).catch(async error=>{
    signal.throwIfAborted();
    if (items.some(m=>m.highlight && m.block)) throw new Error(`第 ${page} 页的高亮定位失败，未导出。`);
    if (!(error instanceof RangeError)) throw error;
    // 即使文字层过大也保留原图。直接读取纸张尺寸，不再发起同一次文字提取。
    const {width,height}=book.paper?await book.paper(page):{width:1,height:1};
    return {page,width,height,blocks:[]};
  });
  signal.throwIfAborted();
  const plan=makePlan(data,translated ? items : items.filter(i=>i.highlight));
  const image=await compose(book,data,plan,translated,width,signal);
  const ctx=image.getContext('2d')!;
  ctx.save();ctx.globalCompositeOperation='multiply';ctx.globalAlpha=.4;
  for (const {mark,box} of highlightRegions(plan,translated)) {
    ctx.fillStyle=mark.highlight!;
    ctx.fillRect(...px(box,image));
  }
  ctx.restore();
  const lines:PrintLine[]=[];
  const add=(text:string,[x,y,w,h]:number[])=>lines.push({text,left:x*image.width/100,top:y*image.height/100,
    width:w*image.width/100,height:h*image.height/100});
  if (translated) for (const piece of plan.pieces) add(piece.text,piece.box);
  for (const block of data.blocks) for (const line of block.lines) {
    if (!line.pieces?.every(p=>p.horizontal) || translated && (plan.clear.some(box=>intersects(line.box,box)) ||
      plan.figures.some(m=>intersects(m.figure!.source,line.box)))) continue;
    add(line.text,line.box);
  }
  const paper=data.width>1 && data.height>1 ? {width:data.width,height:data.height}:undefined;
  return {canvas:image,overflow:translated ? plan.overflow : [],lines,paper};
}
