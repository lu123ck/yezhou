import { useEffect, useMemo, useRef, useState } from 'react';
import type { PdfPage } from '@/core/pdf/document';
import type { PdfMark, PdfPatch } from '@/core/pdf/types';
import { checkFigure, intersects } from '@/core/pdf/typography';
import { rect } from './PageCanvas';

const round = (x:number)=>Math.round(x*10000)/10000;
const clamp = (x:number,limit:number)=>Math.max(0,Math.min(limit,x));
function position(x:number,y:number,w:number,h:number) {
  const width=Math.min(100,round(w)),height=Math.min(100,round(h));
  return [clamp(round(x),100-width),clamp(round(y),100-height),width,height];
}
interface Region {source:number[];destination:number[];name:string;mark?:PdfMark}
function regions(data:PdfPage,figures:PdfMark[]) {
  const result:Region[]=figures.map(mark=>({...mark.figure!,mark,name:'调整区域'}));
  for (const [name,boxes] of [['插图',data.images],['公式',data.displayMath]] as const) {
    for (const box of boxes ?? []) {
      if (box[2]*box[3]>7800 || box[2]<5 || box[3]<.7 || result.some(r=>intersects(r.source,box))) continue;
      const margin=name==='公式' ? .17 : 0;
      const source=position(box[0]-margin,box[1]-margin,box[2]+margin*2,box[3]+margin*2);
      if (!checkFigure(data,{source,destination:source})) result.push({source,destination:source,name});
    }
  }
  return result;
}

/** 选中才显示排版工具。拖动只改变预览轮廓，点应用一次写入，原文侧从不移动。 */
export function FigureAdjust({data,figures,onChange,onNote}:{data:PdfPage;figures:PdfMark[];onChange:(patch:PdfPatch)=>void;onNote:(source:number[])=>void}) {
  const options=useMemo(()=>regions(data,figures),[data,figures]);
  const [edit,setEdit]=useState<{region:Region;to:number[]}>();
  const drag=useRef<{x:number;y:number;start:number[]}|undefined>(undefined);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{setEdit(undefined);drag.current=undefined;},[options]);
  useEffect(()=>{
    if (!edit) return;
    function outside(e:Event) { if (!root.current?.contains(e.target as Node)) setEdit(undefined); }
    function escape(e:KeyboardEvent) { if (e.key==='Escape') setEdit(undefined); }
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[!!edit]);
  if (!options.length) return null;
  const problem=edit && (checkFigure(data,{source:edit.region.source,destination:edit.to}) ||
    (figures.some(m=>m!==edit.region.mark && intersects(m.figure!.destination,edit.to))?'请避开其他已调整区域。':''));
  function resize(amount:number) {
    if (!edit) return;
    const {region,to:[x,y,w,h]}=edit;
    const scale=Math.max(.4,Math.min(2,100/region.source[2],100/region.source[3],w/region.source[2]+amount));
    const dw=scale*region.source[2],dh=scale*region.source[3];
    setEdit({region,to:position(x+(w-dw)/2,y+(h-dh)/2,dw,dh)});
  }
  function save(reset=false) {
    if (!edit || problem && !reset) return;
    const {region:{mark,source},to}=edit;
    if (reset && mark) onChange({remove:{group:mark.group,id:mark.id}});
    else if (!reset) onChange({group:mark?.group ?? '图文排版',items:[{page:data.page,...(mark&&{id:mark.id}),figure:{source,destination:to}}]});
    setEdit(undefined);
  }
  return <div className="pdf-adjust" ref={root}>
    {options.map((region,i)=>{
      const active=edit?.region===region,to=active?edit.to:region.destination;
      return <button key={i} type="button" className="pdf-object" data-figure={i} data-selected={active||undefined} data-invalid={active && !!problem||undefined}
        title={`调整${region.name}的位置和大小`} aria-label={`调整${region.name} ${i+1}`} style={rect(to)}
        onPointerDown={e=>{
          if (e.button!==0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={x:e.clientX,y:e.clientY,start:to};setEdit({region,to});
        }} onPointerMove={e=>{
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const {width,height}=root.current!.getBoundingClientRect();
          const {x,y,start:[a,b,w,h]}=drag.current;
          setEdit({region,to:position(a+100*(e.clientX-x)/width,b+100*(e.clientY-y)/height,w,h)});
        }} onLostPointerCapture={()=>{drag.current=undefined;}}
        onClick={e=>{ if (!e.detail) setEdit({region,to}); }}
        onKeyDown={e=>{
          if (!['ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          const amount=e.shiftKey?1:.2;
          const dx=e.key==='ArrowRight'?amount:e.key==='ArrowLeft'?-amount:0;
          const dy=e.key==='ArrowDown'?amount:e.key==='ArrowUp'?-amount:0;
          setEdit({region,to:position(to[0]+dx,to[1]+dy,to[2],to[3])});
        }}/>;
    })}
    {edit && <div className="pdf-object-bar" style={edit.to[1]>55?{bottom:`${100-edit.to[1]+.4}%`}:{top:`${Math.min(78,edit.to[1]+edit.to[3]+.4)}%`}}>
      <button aria-label="缩小元素" onClick={()=>resize(-.05)}>−</button>
      <span>{Math.round(edit.to[2]/edit.region.source[2]*100)}%</span>
      <button aria-label="放大元素" onClick={()=>resize(.05)}>＋</button>
      <button data-figure-note="" onClick={()=>{onNote(edit.region.source);setEdit(undefined);}}>写笔记</button>
      {edit.region.mark && <button data-figure-reset="" onClick={()=>save(true)}>复原</button>}
      <button onClick={()=>setEdit(undefined)}>取消</button>
      <button data-figure-apply="" disabled={!!problem || edit.to.every((v,i)=>v===edit.region.destination[i])} onClick={()=>save()}>应用</button>
      {problem && <small role="alert">{problem}</small>}
    </div>}
  </div>;
}
