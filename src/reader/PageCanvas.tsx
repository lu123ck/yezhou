import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { PdfBlock, PdfBook, PdfPage } from '@/core/pdf/document';
import { face, headingFace, type PagePlan } from '@/core/pdf/typography';
import { compose, highlightRegions } from '@/core/pdf/composition';

export function rect([x,y,w,h]:number[]):CSSProperties {
  return {left:`${x}%`,top:`${y}%`,width:`${w}%`,height:`${h}%`};
}

// 重绘期间显示上一帧，每个任务在独立画布上绘制。
export const PageCanvas = memo(function PageCanvas({ book, data, width, plan, translated }: {
  book:PdfBook; data:PdfPage; width:number; plan:PagePlan; translated:boolean;
}) {
  const holder=useRef<HTMLDivElement>(null);
  const [state,setState]=useState<'drawing'|'ready'|'error'>('drawing');
  const [attempt,setAttempt]=useState(0);
  // 拖动分栏只做 CSS 缩放；宽度跨过一个分辨率档再重绘。
  const pixels=Math.max(1440,Math.ceil(width*Math.min(2,window.devicePixelRatio||1)/160)*160);
  useEffect(()=>{
    const life=new AbortController();
    setState('drawing');
    const timer=setTimeout(()=>{
      void compose(book,data,plan,translated,pixels,life.signal).then(canvas=>{
        if (life.signal.aborted) return;
        canvas.dataset.pdfCanvas=String(data.page);
        canvas.setAttribute('aria-label',`${translated?'译文':'原文'}，第 ${data.page} 页`);
        holder.current?.replaceChildren(canvas);
        setState('ready');
      },()=>{ if (!life.signal.aborted) setState('error'); });
    },holder.current?.childElementCount ? 85 : 0);
    return ()=>{clearTimeout(timer);life.abort();};
  },[book,data,pixels,plan,translated,attempt]);
  return <>
    <div ref={holder} className="pdf-bitmap" data-render={state} aria-busy={state==='drawing'}/>
    {state==='error' && <div className="pdf-render-error" role="alert">本页渲染失败。<button onClick={()=>setAttempt(n=>n+1)}>重新加载</button></div>}
    {highlightRegions(plan,translated).map(({mark,box},i)=><div className="pdf-highlight" key={`${mark.id}:${i}`}
      data-highlight={mark.id} data-mark={mark.id} style={{...rect(box),backgroundColor:mark.highlight}} aria-hidden="true"/>)}
  </>;
});

let measure:CanvasRenderingContext2D|undefined;
function letterStyle(text:string,width:number,height:number,heading=false) {
  const family=heading?headingFace:face;
  const ruler=measure ??=document.createElement('canvas').getContext('2d')!;
  ruler.font=`${heading?'bold ':''}32px ${family}`;
  const length=Math.max(.1,ruler.measureText(text).width);
  return {fontFamily:family,fontWeight:heading?700:400,transform:`scale(${width/length},${height/32})`};
}

// 透明选择层与颜色层分开。悬停使用字形边界做命中测试，不依赖替代字体的字宽。
export const TextLines=memo(function TextLines({block,width,height,focused}: {block:PdfBlock;width:number;height:number;focused:boolean}) {
  const positions=useMemo(()=>block.lines.map(({text,bold,box:[x,y,w,h]})=>{
    const px=w*width/100,py=h*height/100;
    const vertical=py>px*1.6;
    return {left:`${x}%`,top:`${y}%`,writingMode:vertical?'vertical-rl':'horizontal-tb',
      ...letterStyle(text,vertical?py:px,vertical?px:py,bold)} satisfies CSSProperties;
  }),[block,width,height]);
  return <div className="pdf-block" data-block={block.id} data-active={focused||undefined}>
    {block.lines.map(({text},i)=><span key={i} data-line={i} dir="auto" style={positions[i]}>{text}</span>)}
  </div>;
});

export const TranslationLines=memo(function TranslationLines({plan,width,height}: {plan:PagePlan;width:number;height:number}) {
  const spans=useMemo(()=>{
    const linked=new Map(plan.pairs.map(pair=>[pair.mark,pair.id]));
    const byMark=new Map<string,PagePlan['pieces']>();
    for (const piece of plan.pieces) {
      let group=byMark.get(piece.mark.id);
      if (!group) byMark.set(piece.mark.id,group=[]);
      group.push(piece);
    }
    return Array.from(byMark,([id,lines])=>{
      const {mark}=lines[0];
      return <div className="pdf-replacement" key={id} data-mark={id} data-linked={mark.block} data-sentence={mark.sentence ?? linked.get(mark)} data-translation={id}>
        {lines.map(({text,box:[x,y,w,h],bold},i)=><span data-line={i} key={i} dir="auto"
          style={{left:`${x}%`,top:`${y}%`,...letterStyle(text,w*width/100,h*height/100,bold)}}>{text}</span>)}
      </div>;
    });
  },[plan,width,height]);
  return <>{spans}</>;
});
