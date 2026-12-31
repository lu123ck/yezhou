import { useLayoutEffect, useRef, type RefObject } from 'react';
import { X } from 'lucide-react';
import type { PdfPage } from '@/core/pdf/document';
import { intersects, type PagePlan, type Unplaced } from '@/core/pdf/typography';
import { rect } from './PageCanvas';

const key=(m:Unplaced)=>`${m.id}:${m.cell ?? ''}`;

// 虚线只标实际原字位。页边有空位时再放「译」，不抢占同一行的其他单元格或正文。
export function TranslationLinks({plan,data,width,height,active,open}:{plan:PagePlan;data:PdfPage;width:number;height:number;
  active?:Unplaced;open:(item:Unplaced)=>void}) {
  const reserved=[...data.images ?? [],...data.vectorImages ?? [],...data.displayMath ?? [],...data.blocks.flatMap(b=>b.lines.map(l=>l.box)),
    ...plan.pieces.map(p=>p.box),...plan.figures.map(m=>m.figure!.destination)];
  return plan.overflow.map(item=>{
    const [first]=item.boxes;
    if (!item.original || !first) return null;
    let label=-1,after=false;
    place: for (const [i,[x,y,w,h]] of item.boxes.entries()) {
      for (const right of [false,true]) {
        const tag=[right?x+w+400/width:x-2200/width,y+h/2-900/height,1800/width,1800/height];
        if (tag[0]<=0 || tag[0]+tag[2]>=100 || tag[1]<=0 || tag[1]+tag[3]>=100 || reserved.some(b=>intersects(b,tag,0))) continue;
        reserved.push(tag);label=i;after=right;break place;
      }
    }
    const title=`查看译文：${item.original.slice(0,60)}`;
    return <span className="pdf-translation-link" key={key(item)} data-open={active===item || undefined}>
      {item.boxes.map((box,i)=><button key={i} type="button" tabIndex={i?-1:0} data-view-translation={!i?key(item):undefined}
        aria-label={title} title={title} aria-haspopup="dialog" aria-expanded={active===item} style={rect(box)}
        onClick={()=>open(item)}>{i===label && <b aria-hidden="true" data-after={after || undefined}>译</b>}</button>)}
    </span>;
  });
}

export function TranslationPeek({item,root,close}:{item:Unplaced;root:RefObject<HTMLDivElement|null>;close:()=>void}) {
  const panel=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const el=panel.current!,page=root.current!,view=page.closest<HTMLElement>('.pdf-viewport')!;
    const anchor=page.querySelector<HTMLElement>('.pdf-translation-link[data-open] [data-view-translation]');
    function place() {
      const w=el.offsetWidth,h=el.offsetHeight,top=Math.max(8,view.getBoundingClientRect().top+6);
      const r=anchor?.getBoundingClientRect();
      const x=r?(r.left+r.right)/2:innerWidth/2;
      let y=(top+innerHeight-h)/2;
      if (r) {
        const last=anchor?.parentElement?.lastElementChild?.getBoundingClientRect() ?? r;
        if (last.bottom+h+20<innerHeight) y=last.bottom+10;
        else if (r.top-h-10>=top) y=r.top-h-10;
        else y=r.bottom+10;
      }
      el.style.left=`${Math.max(8,Math.min(x-w/2,innerWidth-w-8))}px`;
      el.style.top=`${Math.max(8,Math.min(Math.max(top,y),innerHeight-h-8))}px`;
    }
    function outside(e:Event) {
      if (e.target instanceof Element && !el.contains(e.target) && !e.target.closest('.pdf-quote')) close();
    }
    function escape(e:KeyboardEvent) {
      if (e.key==='Escape' && !document.querySelector('dialog[open]')) {
        e.preventDefault();close();anchor?.focus({preventScroll:true});
      }
    }
    place();el.focus({preventScroll:true});
    const observer=new ResizeObserver(place);observer.observe(el);observer.observe(view);
    if (anchor) observer.observe(anchor);
    function scroll() {
      const r=(anchor?.parentElement?.lastElementChild ?? page).getBoundingClientRect();
      const first=(anchor ?? page).getBoundingClientRect();
      if (r.bottom<view.getBoundingClientRect().top || first.top>innerHeight) close();
      else place();
    }
    document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',escape);
    view.addEventListener('scroll',scroll);
    return ()=>{
      observer.disconnect();view.removeEventListener('scroll',scroll);
      document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape);
    };
  },[item,root,close]);
  return <div ref={panel} className="pdf-translation-peek" data-translation-peek="" role="dialog" tabIndex={-1}
    aria-label={item.original?'原译对照':'已保存的译文'}>
    <header><strong>第 {item.page} 页 · {item.original?'原译对照':'已保存的译文'}</strong>
      <button className="icon-button" aria-label="关闭译文" onClick={close}><X/></button></header>
    <div className="pdf-peek-text" data-peek-text="" data-peek-box={item.boxes[0]?.join(',')}
      data-linked={item.original?item.block:undefined} data-sentence={item.original?item.sentence:undefined}>
      {item.original?<><small>原文</small><p dir="auto" data-peek-source="">{item.original}</p></>:
        <p className="pdf-peek-hint">这条译文未匹配到原文，只保存在「改动列表」中。</p>}
      <small>译文</small><p dir="auto" data-mark={item.id} data-translation={item.id}>{item.translation}</p>
    </div>
  </div>;
}
