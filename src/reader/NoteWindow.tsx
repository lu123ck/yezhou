import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { BookOpen, CircleHelp, GripHorizontal, Lightbulb, MessageSquareText, Minus, NotebookPen, Pin, Plus, Sigma, X } from 'lucide-react';
import { IconButton } from '@/app/components/ui';
import type { NoteAnchor } from '@/core/pdf/notebook';
import { tagOf, tone, type StudyNote } from './studyAnchors';

export interface Point {left:number;right:number;top:number;bottom:number}
export interface NoteTarget {anchor:NoteAnchor;ids:string[];at:Point;trigger?:HTMLElement;writing?:boolean;quotes?:Map<string,string>}
export interface NoteWindow extends NoteTarget {fixed:boolean;key:number}
interface Launch {
  open:(target:NoteTarget,fixed:boolean)=>void;
  leave:()=>void;
  keep:()=>void;
  fix:()=>void;
  close:()=>void;
}
export const NoteContext=createContext<Launch|undefined>(undefined);

// 悬停只预览；移向卡片时跨过页边空隙不会闪退。固定后继续翻页也不换内容。
export function useNoteWindow() {
  const [popup,set]=useState<NoteWindow>();
  const timer=useRef<number>(0),key=useRef(0);
  const controls=useMemo<Launch>(()=>{
    const keep=()=>clearTimeout(timer.current);
    const fix=()=>{keep();set(p=>p && !p.fixed?{...p,fixed:true}:p);};
    const close=()=>{keep();set(undefined);};
    return {keep,fix,close,
      leave() {keep();timer.current=window.setTimeout(()=>set(p=>p?.fixed?p:undefined),300);},
      open(target,fixed) {
        keep();
        const show=()=>{
          if (!fixed && !target.trigger?.isConnected) return;
          const next={...target,fixed,key:++key.current};
          set(p=>{
            if (p?.writing || p?.fixed && !fixed) return p;
            if (p && p.trigger && p.trigger===target.trigger && !target.writing && p.ids.join()===target.ids.join()) return fixed ? {...p,fixed:true}:p;
            return next;
          });
        };
        if (fixed) show();else timer.current=window.setTimeout(show,190);
      },
    };
  },[]);
  const editing=useCallback((writing:boolean)=>set(p=>p && p.writing!==writing?{...p,writing,fixed:true}:p),[]);
  useEffect(()=>controls.keep,[controls]);
  useLayoutEffect(()=>{
    const el=popup?.trigger;
    if (!el) return;
    el.setAttribute('aria-expanded','true');
    return ()=>el.setAttribute('aria-expanded','false');
  },[popup?.trigger]);
  return {popup,controls,editing};
}

export function NoteIcon({tag}:{tag:string}) {
  const Type=({key:Lightbulb,math:Sigma,question:CircleHelp,review:BookOpen,note:MessageSquareText})[tone(tag)];
  return <Type/>;
}

export function NotePin({notes,anchor,style,flow,add,left,quotes,reportButton=true,onWrite}:{notes:StudyNote[];anchor:NoteAnchor;style?:CSSProperties;
  flow?:boolean;add?:boolean;left?:boolean;quotes?:Map<string,string>;reportButton?:boolean;onWrite?:(anchor:NoteAnchor)=>void}) {
  const controls=useContext(NoteContext);
  const tag=notes.length?tagOf(notes[0]):'笔记';
  const button=notes.find(n=>'group' in n && n.button);
  const label=button && 'group' in button && notes.length===1 ? button.button!.label:undefined;
  const text=notes.length ? label || `查看${notes.length>1?`${notes.length} 条`:''}${tag}` : anchor.block || anchor.box?'给此段写笔记':'给本页写笔记';
  function open(trigger:HTMLButtonElement,fixed:boolean) {
    if (!controls) {onWrite?.(anchor);return;}
    controls.open({at:trigger.getBoundingClientRect(),trigger,anchor,quotes,ids:notes.map(m=>m.id),writing:!notes.length},fixed);
  }
  return <button type="button" className={`study-pin${flow?'':' pdf-note-pin'}`} data-flow-note={flow?'':undefined} data-noted={notes.length || undefined}
    data-note-pin={notes[0]?.id} data-note-add={add?'':undefined} data-left={left || undefined} data-tone={tone(tag)} style={style}
    data-pdf-button={reportButton ? button?.id:undefined} title={notes.length?undefined:text} aria-label={`${text} · 第 ${anchor.page} 页`} aria-haspopup="dialog" aria-expanded={false}
    onPointerEnter={e=>{if (notes.length && e.pointerType==='mouse' && !e.buttons) open(e.currentTarget,false);}}
    onPointerLeave={e=>{if (notes.length && e.pointerType==='mouse') controls?.leave();}}
    onClick={e=>{e.stopPropagation();open(e.currentTarget,true);}}>
    {notes.length?<NoteIcon tag={tag}/>:add?<Plus/>:<NotebookPen/>}
    {notes.length>1 && <sup>{notes.length}</sup>}
  </button>;
}

const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
export function placeWindow(at:Point,w:number,h:number,width:number,height:number,bar:number,leftFirst=false) {
  const gap=10,left=at.left-w-gap,right=at.right+gap;
  const x=leftFirst && left>=8 ? left : right+w<=width-8 ? right : left>=8 ? left : (at.left+at.right-w)/2;
  const beside=x>=at.right || x+w<=at.left;
  const y=beside ? at.top-14 : at.bottom+h+gap<=height-8 ? at.bottom+gap : at.top-h-gap>=bar ? at.top-h-gap : height-h-10;
  return {x:clamp(x,8,width-w-8),y:clamp(y,Math.min(bar,height-h-8),height-h-8)};
}

export function WindowFrame({popup,header,children,close,locked,writing}:{popup:NoteWindow;header:ReactNode;children:ReactNode;
  close:()=>void;locked:boolean;writing:boolean}) {
  const controls=useContext(NoteContext)!;
  const root=useRef<HTMLDivElement>(null),manual=useRef<{x:number;y:number}|undefined>(undefined);
  const drag=useRef<{dx:number;dy:number}|undefined>(undefined);
  const [small,minimize]=useState(false);
  useLayoutEffect(()=>{
    if (!popup.fixed || writing || !popup.trigger?.matches(':focus-visible')) return;
    root.current?.querySelector<HTMLElement>('.study-scroll')?.focus({preventScroll:true});
  },[popup.fixed,writing,popup.trigger]);
  function move(x:number,y:number) {
    const el=root.current!;
    const min=el.closest('.pdf-reader')?.querySelector('.pdf-bar')?.getBoundingClientRect().bottom ?? 0;
    const bottom=innerHeight-el.offsetHeight-8;
    const next={x:clamp(x,8,innerWidth-el.offsetWidth-8),y:clamp(y,Math.max(8,Math.min(min+5,bottom)),bottom)};
    el.style.left=`${next.x}px`;el.style.top=`${next.y}px`;
    return next;
  }
  useLayoutEffect(()=>{
    const el=root.current!,view=el.closest('.pdf-reader')!.querySelector('.pdf-viewport')!;
    const bar=()=>Math.max(8,view.getBoundingClientRect().top+6);
    const leftFirst=!!popup.trigger?.closest('.flow-margin,[data-left]');
    function fit() {
      const right=innerWidth-popup.at.right-18,left=popup.at.left-18;
      const room=leftFirst?left:popup.trigger?.closest('.pdf-sheet')?right:Math.max(right,left);
      el.style.setProperty('--study-width',`${room>=308?Math.min(room,385):385}px`);
      el.style.setProperty('--study-room',`${Math.max(145,innerHeight-bar()-9)}px`);
      place();
    }
    function place() {
      const {x,y}=manual.current ?? placeWindow(popup.at,el.offsetWidth,el.offsetHeight,innerWidth,innerHeight,bar(),leftFirst);
      move(x,y);
    }
    function scroll() {if (!popup.fixed) controls.close();}
    const observer=new ResizeObserver(fit);
    observer.observe(el);observer.observe(view);
    window.addEventListener('resize',fit);view.addEventListener('scroll',scroll);
    fit();
    return ()=>{observer.disconnect();window.removeEventListener('resize',fit);view.removeEventListener('scroll',scroll);};
  },[popup.at,popup.fixed,controls]);
  useEffect(()=>{
    function dismiss(e:KeyboardEvent) {
      if (e.key!=='Escape' || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (small && writing) minimize(false);else close();
    }
    function outside(e:PointerEvent) {
      if (!(e.target instanceof Element) || root.current?.contains(e.target) || popup.trigger?.contains(e.target)) return;
      if (!popup.fixed || !writing && e.target.closest('[data-action=notes],[data-action=toggle],[data-action=export],[data-note-add],.pdf-quote')) close();
    }
    document.addEventListener('keydown',dismiss);document.addEventListener('pointerdown',outside,true);
    return ()=>{document.removeEventListener('keydown',dismiss);document.removeEventListener('pointerdown',outside,true);};
  },[popup,close,writing,small]);
  return <div role="dialog" aria-label={writing?'写笔记':'段旁批注'} data-notebook="" data-note-window="" data-pinned={popup.fixed} data-small={small||undefined}
    ref={root} className="study-window" onPointerEnter={controls.keep} onPointerLeave={controls.leave} onPointerDown={e=>{
      if (!(e.target as Element).closest('button')) controls.fix();
    }}
    onFocus={controls.fix} onKeyDown={e=>{if (e.key!=='Escape') e.stopPropagation();}}>
    <div className="notebook-sheet">
      <header className="notebook-bar" data-note-drag="" onPointerDown={e=>{
        if (e.button || (e.target as Element).closest('button,input,select')) return;
        const r=root.current!.getBoundingClientRect();drag.current={dx:e.clientX-r.left,dy:e.clientY-r.top};
        e.currentTarget.setPointerCapture(e.pointerId);e.preventDefault();
      }} onPointerMove={e=>{
        if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        manual.current=move(e.clientX-drag.current.dx,e.clientY-drag.current.dy);
      }} onLostPointerCapture={()=>{drag.current=undefined;}} onDoubleClick={e=>{if (!(e.target as Element).closest('button')) minimize(!small);}}>
        <GripHorizontal className="study-grip"/>{header}
        {!popup.fixed && <IconButton title="固定批注" data-note-fix="" onClick={controls.fix}><Pin/></IconButton>}
        <IconButton title={small?'展开批注':'收起批注'} data-note-mini="" onClick={()=>minimize(!small)}>{small?<Plus/>:<Minus/>}</IconButton>
        <IconButton title="关闭笔记" data-note-close="" disabled={locked} onClick={()=>{minimize(false);close();}}><X/></IconButton>
      </header>
      {children}
    </div>
  </div>;
}
