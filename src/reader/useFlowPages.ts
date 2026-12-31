import { useEffect, useMemo, useReducer } from 'react';
import { detailedPage, type PdfBook, type PdfPage } from '@/core/pdf/document';
import { joinArticlePages } from '@/core/pdf/article';
import { journalPage } from '@/core/pdf/articleJournal';
import { refinedPage, type PageEdits, type Refinement } from '@/core/pdf/refinePlan';
import { flowPage, joinFlowPages } from '@/core/pdf/flow';
import type { FlowBlock, FlowRun } from '@/core/pdf/flowTypes';
import type { PdfMark } from '@/core/pdf/types';

// 论文一次排完整篇。长书的窗口外只用前后两个等比例空段，不为每个页码分配节点或数组项。
const WHOLE=64, RADIUS=7, PARALLEL=3;
export function flowRange(count:number,page:number) {
  const first=count<=WHOLE ? 1 : Math.max(1,page-RADIUS);
  const last=count<=WHOLE ? count : Math.min(count,page+RADIUS);
  // Chromium 的单个布局盒有高度上限，给窗口内的实测页留出余量。
  const estimate=Math.min(1750,16_000_000/count);
  return {first,last,estimate};
}

interface Plan { blocks:FlowBlock[]; aspect:number; marks:PdfMark[]; patch?:PageEdits; journal:boolean; unmatched:FlowRun[] }
export interface FlowSheet { n:number; blocks?:FlowBlock[]; aspect?:number; journal?:boolean; unmatched?:FlowRun[] }
const empty:PdfMark[]=[];
// 从原页核对回来时复用显示计划，不留带逐字坐标的原始 PdfPage。
const saved=new WeakMap<PdfBook,Map<boolean,Map<number,Plan>>>();
function plansFor(book:PdfBook,web:boolean) {
  let modes=saved.get(book);
  if (!modes) saved.set(book,modes=new Map());
  let pages=modes.get(web);
  if (!pages) modes.set(web,pages=new Map());
  return pages;
}
function sameMarks(a:PdfMark[],b:PdfMark[]) {
  // 图层从 IndexedDB 整体读回；另一页写入会改变所有对象的引用。
  return a===b || a.length===b.length && a.every((m,i)=>{
    const r=b[i];
    return m===r || m.id===r.id && m.block===r.block && m.sentence===r.sentence && m.translation===r.translation &&
      m.highlight===r.highlight && m.box?.join()===r.box?.join();
  });
}

// 两种拼接都会改写边界段和 run。只对新出现/确有变动的相邻页试拼一次，不把修改写回单页缓存。
function seams(web:boolean) {
  const join=web?joinArticlePages:joinFlowPages;
  const pairs=new WeakMap<FlowBlock[],WeakMap<FlowBlock[],FlowBlock[][]>>();
  const copy=(blocks:FlowBlock[])=>blocks.map(b=>({...b,runs:b.runs.map(r=>({...r}))}));
  return (left:FlowBlock[],right:FlowBlock[])=>{
    let matches=pairs.get(left);
    if (!matches) pairs.set(left,matches=new WeakMap());
    let pair=matches.get(right);
    if (!pair) {
      const a=copy(left),b=copy(right);
      pair=join(a,b)?[a,b]:[left,right];
      matches.set(right,pair);
    }
    return pair;
  };
}

const original:Refinement=new Map();
export function useFlowPages(book:PdfBook,page:number,items:PdfMark[],web:boolean,edits:Refinement=original) {
  const {first,last,estimate}=flowRange(book.pages,page);
  const range=useMemo(()=>Array.from({length:last-first+1},(_,i)=>i+first),[first,last]);
  const byPage=useMemo(()=>{
    const groups=new Map<number,PdfMark[]>();
    if (!web) for (const m of items) if (m.translation || m.highlight) {
      let group=groups.get(m.page);
      if (!group) groups.set(m.page,group=[]);
      group.push(m);
    }
    return groups;
  },[items,web]);
  const loader=useMemo(()=>({plans:plansFor(book,web),running:new Set<number>(),pump:()=>{},join:seams(web),
    done:undefined as ((n:number,data:PdfPage)=>void)|undefined}),[book,web]);
  const [revision,refresh]=useReducer(n=>n+1,0);
  useEffect(()=>{
    const {plans,running}=loader;
    const priority=range.slice().sort((a,b)=>Math.abs(a-page)-Math.abs(b-page) || b-a);
    for (const n of plans.keys()) if (n<first || n>last) plans.delete(n);
    const queue=priority.filter(n=>{
      const plan=plans.get(n);
      return !plan || plan.patch!==edits.get(n) || !sameMarks(plan.marks,byPage.get(n) ?? empty);
    });
    // 换页只调度余下任务；已发出的读取共享并发上限，不会随快速拖动叠加。
    const pump=()=>{
      for (const n of queue) {
        if (running.size>=PARALLEL) break;
        const marks=byPage.get(n) ?? empty,plan=plans.get(n);
        if (running.has(n) || plan && plan.patch===edits.get(n) && sameMarks(plan.marks,marks)) continue;
        running.add(n);
        void detailedPage(book,n).catch(():PdfPage=>({page:n,width:612,height:792,blocks:[]})).then(data=>{
          // 旧窗口的在途结果只交给仍需要这页的当前队列。
          loader.done?.(n,data);
        }).finally(()=>{
          running.delete(n);
          setTimeout(()=>loader.pump(),0);
        });
      }
    };
    loader.done=(n:number,data:PdfPage)=>{
      if (n<first || n>last) return;
      const marks=byPage.get(n) ?? empty,patch=edits.get(n);
      let blocks:FlowBlock[];
      try { blocks=web?refinedPage(data,patch):flowPage(data,marks,patch); }
      catch {
        // 排版异常时回退到原图，预排队列继续处理后续页面。
        blocks=flowPage({...data,blocks:[],images:[],vectorImages:[]},marks);
      }
      // 未匹配的旧译文单独存放，正文按原顺序跨页衔接。
      const unmatched=blocks.filter(b=>b.kind==='extra').flatMap(b=>b.runs);
      if (unmatched.length) blocks=blocks.filter(b=>b.kind!=='extra');
      plans.set(n,{blocks,unmatched,aspect:data.width/data.height,marks,patch,journal:journalPage(data)});
      refresh();
    };
    loader.pump=pump;pump();
    return ()=>{loader.pump=()=>{};loader.done=undefined;};
  },[book,web,loader,range,first,last,page,byPage,edits]);
  const pages=useMemo(()=>{
    const pages=range.map((n):FlowSheet=>{
      const plan=loader.plans.get(n);
      return {n,blocks:plan?.blocks,aspect:plan?.aspect,journal:plan?.journal,unmatched:plan?.unmatched};
    });
    for (let i=1;i<pages.length;i++) {
      const a=pages[i-1],b=pages[i];
      if (a.blocks && b.blocks) [a.blocks,b.blocks]=loader.join(a.blocks,b.blocks);
    }
    return pages;
  },[loader,range,revision]);
  const ready=pages.length===book.pages && pages.every(({n,blocks})=>blocks && loader.plans.get(n)?.patch===edits.get(n));
  return {pages,estimate,first,last,ready};
}
