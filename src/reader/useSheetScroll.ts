import { useEffectEvent, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import type { Destination, Mode } from './Reader';

// 未读页只占高度。已读页的实际高度还包括横版纸张、批注等，不需要保存画布。
export class SheetHeights {
  private readonly measured=new Map<number,number>();
  private readonly slot:number;
  constructor(readonly count:number,readonly estimate:number) {
    // 极长文档的窗口外按比例压缩，避开 Chromium 的单盒高度上限。
    this.slot=Math.min(estimate,16_000_000/count);
  }
  measure(n:number,height:number) {
    if (this.slot!==this.estimate || height<=0) return;
    if (Math.abs(height-this.estimate)<.01) this.measured.delete(n);
    else this.measured.set(n,height);
  }
  height(n:number) { return this.measured.get(n) ?? this.estimate; }
  before(n:number) {
    let y=(n-1)*this.slot;
    for (const [page,height] of this.measured) if (page<n) y+=height-this.slot;
    return y;
  }
  // 在空段内拖动可跨过任意多页，不逐页推进，也不读取经过的页。
  locate(y:number) {
    let lo=1,hi=this.count;
    while (lo<hi) {
      const mid=Math.ceil((lo+hi)/2);
      if (this.before(mid)<=y) lo=mid;else hi=mid-1;
    }
    return {n:lo,offset:(y-this.before(lo))/this.slot*this.estimate};
  }
}

interface Options {
  viewport:RefObject<HTMLElement|null>; track:RefObject<HTMLDivElement|null>; jumping:RefObject<boolean>;
  page:number; count:number; target?:Destination; mode:Mode; onPage:(n:number)=>void;
  width:number; height:number; aspect:number; columns:boolean; ratio:number;
}
interface Anchor { n:number; offset:number; height:number; scroll:number; end:boolean }

export function useSheetScroll({viewport,track,jumping,page,count,target,mode,onPage,width,height,aspect,columns,ratio}:Options) {
  const dual=mode==='beside',stacked=dual && !columns;
  const paper=columns?(width-22)*Math.max(ratio,100-ratio)/100:width;
  // 页顶留白、页码及未译提示只用于首帧估算；真实 DOM 尺寸随后接管。
  const estimate=Math.max(1,paper*aspect*(stacked?2:1)+(stacked?12:0)+(dual?3:14)+41+(mode==='original'?0:44));
  const sizes=useMemo(()=>new SheetHeights(count,estimate),[count,estimate,width,mode,columns]);
  const visible=Math.min(10,Math.max(1,Math.ceil(height/estimate)));
  const first=Math.max(1,page-visible),last=Math.min(count,page+visible);
  const range=useMemo(()=>{
    const tail=Math.max(0,height-sizes.height(count));
    return {before:sizes.before(first),after:last===count?0:sizes.before(count+1)-sizes.before(last+1)+tail,
      pages:Array.from({length:last-first+1},(_,i)=>({n:first+i,placeholder:sizes.height(first+i)}))};
  },[first,last,sizes,count,height]);
  const anchor=useRef<Anchor|undefined>(undefined);
  const request=useRef<Destination|undefined>(undefined);
  const move=useEffectEvent(onPage);
  useLayoutEffect(()=>{
    const view=viewport.current,rack=track.current;
    if (!rack || !view) {anchor.current=undefined;request.current=undefined;return;}
    const list=Array.from(rack.querySelectorAll<HTMLElement>('[data-reader-page]'));
    const here=list[page-first];
    const bounds=(el:HTMLElement)=>({top:el.offsetTop,height:el.getBoundingClientRect().height});
    function measure() {
      for (const [i,el] of list.entries()) if (!el.hasAttribute('aria-busy')) sizes.measure(first+i,bounds(el).height);
    }
    const bottom=()=>view.scrollTop>0 && view.scrollHeight-view.clientHeight-view.scrollTop<1.5;
    const remember=()=>{
      const {top,height}=bounds(here);
      anchor.current={n:page,scroll:view.scrollTop,offset:view.scrollTop-top,height,end:bottom()};
    };
    let timer:number|undefined;
    const commit=()=>{
      window.clearTimeout(timer);timer=undefined;
      const n=anchor.current?.n;
      if (n && n!==page) move(n);
    };
    const scroll=()=>{
      if (jumping.current || document.querySelector('dialog[open]')) return;
      const y=view.scrollTop,end=bottom(),probe=y+Math.min(sizes.estimate*.4,view.clientHeight*.32);
      let n=first,offset=0,h=sizes.estimate;
      const front=list[0].offsetTop,back=list.at(-1)!.offsetTop+list.at(-1)!.offsetHeight;
      if (end) n=count;
      else if (!y) n=1;
      else if (probe<front || probe>=back) {
        const pos=sizes.locate(probe<front?probe:sizes.before(last+1)+probe-back);
        n=pos.n;offset=pos.offset-(probe-y);h=sizes.height(n);
      } else {
        for (const el of list) if (el.offsetTop<=probe) n=Number(el.dataset.readerPage);
      }
      const item=list[n-first];
      if (item) {offset=y-item.offsetTop;h=bounds(item).height;}
      anchor.current={n,offset,height:h,scroll:y,end};
      // 窗口内的滚轮翻页立即跟随。跨过整个窗口的拖动先让原生滑块走，合并同一
      // 小段时间内的落点，避免每次 mousemove 都拆换画布、改变滚动轨道。
      if (item) commit();
      else timer ??= window.setTimeout(commit,60);
    };
    // 页码、目录和搜索触发显式跳转；滚轮和滑块换页时保留页内偏移。
    const restore=(old:Anchor)=>{
      const {top,height}=bounds(here);
      const offset=old.offset>0 && old.height>0?old.offset*height/old.height:old.offset;
      const y=old.end?view.scrollHeight-view.clientHeight:top+offset;
      if (Math.abs(view.scrollTop-y)>.5) view.scrollTop=y;
    };
    // 页面变矮时，浏览器会将滚动位置限制在新的范围内。
    // 异步画布可能先于 scroll 事件完成，超出自动修正的位移以滑块新位置为准。
    const sync=()=>{
      measure();
      const old=anchor.current;
      if (!old || target && target!==request.current) view.scrollTop=here.offsetTop;
      else if (Math.abs(view.scrollTop-Math.min(old.scroll,view.scrollHeight-view.clientHeight))>1.5) {scroll();return;}
      else if (old.n===page) restore(old);
      else {timer ??= window.setTimeout(commit,60);return;}
      remember();
    };
    sync();request.current=target;
    const observer=new ResizeObserver(sync);
    for (const el of list) observer.observe(el);
    observer.observe(view);
    view.addEventListener('scroll',scroll,{passive:true});
    view.addEventListener('scrollend',commit);
    return ()=>{
      window.clearTimeout(timer);observer.disconnect();
      view.removeEventListener('scroll',scroll);view.removeEventListener('scrollend',commit);
    };
  },[viewport,track,jumping,page,target,range,first,last,sizes,count]);
  return range;
}
