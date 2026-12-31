import { useEffect, useMemo, useRef, useState } from 'react';
import type { PdfBook } from '@/core/pdf/document';
import type { FlowBlock } from '@/core/pdf/flowTypes';
import { outlineLabel, outlineLevel, headingText, referenceNumber } from '@/core/pdf/flowBase';
import type { Destination } from './Reader';
import { ChevronLeft } from 'lucide-react';

export interface Typography {
  originalSize:number; translationSize:number; leading:number; measure:number; serif:boolean;
}
export const defaults:Typography={originalSize:18,translationSize:17,leading:1.8,measure:720,serif:true};
const prefsKey='pdf-typesetting';
const sliders=[['originalSize','原文字号',14,28,1],['translationSize','译文字号',14,28,1],['leading','行距',1.4,2.4,.1],['measure','正文宽度',540,960,20]] as const;
export function useTypesetting() {
  const [style,setStyle]=useState(()=>{
    const next={...defaults};
    try {
      const raw=JSON.parse(localStorage.getItem(prefsKey) ?? '{}');
      for (const [name,,min,max] of sliders) if (Number.isFinite(raw[name]) && raw[name]>=min && raw[name]<=max) next[name]=raw[name];
      next.serif=raw.serif!==false;
    } catch { /* 默认排版。 */ }
    return next;
  });
  useEffect(()=>{try { localStorage.setItem(prefsKey,JSON.stringify(style)); } catch { /* 只在本次生效。 */ }},[style]);
  return {style,setStyle};
}
export function TypeControls({style,setStyle,web}:ReturnType<typeof useTypesetting> & {web?:boolean}) {
  return <div className="flow-adjust">
    <div className="flow-faces" role="group" aria-label="正文字体">
      <button aria-pressed={style.serif} onClick={()=>setStyle({...style,serif:true})}>书刊体</button>
      <button aria-pressed={!style.serif} onClick={()=>setStyle({...style,serif:false})}>无衬线</button>
    </div>
    {sliders.filter(([key])=>!web || key!=='translationSize').map(([field,name,min,max,step])=><label key={field}>{name}
      <input type="range" data-font={field} aria-label={name} min={min} max={max} step={step} value={style[field]}
        onChange={e=>setStyle({...style,[field]:e.target.valueAsNumber})}/>
      <output>{field==='leading'?style[field].toFixed(1):style[field]}</output>
    </label>)}
    <button data-font-reset="" onClick={()=>setStyle(defaults)}>恢复默认排版</button>
  </div>;
}

interface Heading extends Destination {title:string; level?:1|2|3}
export interface FlowIndex { entries:Heading[]; citations:Map<string,Destination> }
export type ArticlePages={n:number;blocks?:FlowBlock[]}[];
const empty:FlowIndex={entries:[],citations:new Map()};

export function articleIndex(pages:ArticlePages,native:Heading[]) {
  const entries:Heading[]=[],citations=new Map<string,Destination>();
  for (const {blocks} of pages) for (const b of blocks ?? []) {
    if (b.crop || !b.runs.length || b.role==='metadata' || b.role==='footnote') continue;
    const first=b.runs[0],to={page:first.page ?? b.page,block:first.block,box:first.box ?? b.box};
    const title=outlineLabel(b);
    if (title && entries.length<300) entries.push({title,...to,level:outlineLevel(b)});
    if (b.kind==='reference' && citations.size<2500) {
      const num=referenceNumber(first.original);
      if (num && !citations.has(num)) citations.set(num,{...to,query:`[${num}]`});
    }
  }
  if (entries.length && native.length) {
    const replaced=new Set(entries.map(e=>e.page));
    for (const e of native) if (!replaced.has(e.page)) entries.push(e);
    entries.sort((a,b)=>a.page-b.page);
  }
  return {entries:entries.length?entries:native,citations};
}

// 目录和引用索引只看本机文字层。先列出书签，缺少书签时再按标题补目录，不从头渲染整本书。
export function useFlowIndex(book:PdfBook,active:boolean,article:ArticlePages,preferLayout:boolean) {
  const [index,setIndex]=useState(empty);
  const web=preferLayout || article.some(p=>p.blocks?.some(b=>b.article || b.role==='abstract' ||
    b.kind==='heading' && (outlineLevel(b)>1 || /\p{Script=Han}/u.test(b.runs[0]?.original))));
  useEffect(()=>{
    if (!active) return;
    let live=true;
    async function read() {
      const native=await book.outline().catch(()=>[]);
      const entries:Heading[]=native.slice(0,500),citations=new Map<string,Destination>();
      function send() { if (live) setIndex({entries:entries.slice(),citations:new Map(citations)}); }
      if (entries.length || web) send();
      if (web) return;
      const refs=native.find(e=>/^(references|bibliography|参考文献)/i.test(e.title));
      const limit=Math.min(120,book.pages);
      const pages=new Set(Array.from({length:limit},(_,i)=>i+1));
      if (book.pages>limit) for (let i=refs?.page ?? Math.max(limit+1,book.pages-19);i<=book.pages && pages.size<160;i++) pages.add(i);
      const repeated=new Set<string>();
      let inReferences=false;
      for (const n of pages) {
        if (!live) return;
        const data=await book.page(n).catch(()=>undefined);
        if (!data || !live) continue;
        for (const b of data.blocks) {
          const title=headingText(b);
          if (title && /references|bibliography|参考文献/i.test(title) || refs?.page===n) inReferences=true;
          if (title && native.length) {
            const short=title.replace(/^(?:[IVX]+\.|[A-Z]\.\d*|\d+(?:\.\d+)*)\s+/,'').toLowerCase();
            const match=entries.find(e=>e.page===n && [short,title.toLowerCase()].includes(e.title.trim().toLowerCase()));
            if (match) match.block=b.id;
          } else if (title && entries.length<300 && !repeated.has(title)) {
            entries.push({title,page:n,block:b.id});repeated.add(title);
          }
          if (inReferences && citations.size<2500) for (const line of b.lines) {
            const num=referenceNumber(line.text);
            if (num && !citations.has(num)) citations.set(num,{page:n,block:b.id,query:`[${num}]`});
          }
        }
        if (n===1 || !(n%6)) {send();await new Promise(resolve=>setTimeout(resolve,0));}
      }
      send();
    }
    void read();
    return ()=>{live=false;};
  },[book,active,web]);
  return useMemo(()=>web?articleIndex(article,index.entries):index,[article,index,web]);
}

export function OutlineButton({entry,onClick,current}:{entry:Heading;onClick:()=>void;current?:boolean}) {
  const {title,page,level=1}=entry;
  return <button data-outline-page={page} data-level={level} data-child={level>1 || undefined}
    aria-current={current?'location':undefined} onClick={onClick}><span dir="auto">{title}</span><small>{page}</small></button>;
}

export function Contents({book,page,index,go,close,activeBlock}:{book:PdfBook;page:number;index:FlowIndex;go:(target:Destination)=>void;close:()=>void;activeBlock?:string}) {
  const {entries}=index;
  const current=entries.find(e=>e.page===page && `${e.block}:${e.box?.join(',') ?? ''}`===activeBlock) ?? entries.find(e=>e.page===page && !e.block) ??
    entries.findLast(e=>e.page<page) ?? entries.find(e=>e.page===page);
  const nav=useRef<HTMLElement>(null);
  useEffect(()=>{
    const active=nav.current?.querySelector<HTMLElement>('[aria-current]');
    if (active && !nav.current?.matches(':hover, :focus-within')) active.scrollIntoView({block:'nearest'});
  },[current?.page,current?.block,current?.box]);
  return <nav ref={nav} className="flow-index" aria-label="精读目录">
    <header>目录<button className="icon-button" title="收起目录" aria-label="收起目录" onClick={close}><ChevronLeft/></button></header>
    <div className="flow-entries">
      {entries.length ? entries.map((entry,i)=><OutlineButton key={i} entry={entry} current={current===entry} onClick={()=>go(entry)}/>) :
        <><p>未找到章节标题，可按页跳转。</p><div className="flow-page-grid">{Array.from({length:Math.min(book.pages,100)},(_,i)=>{
          const n=book.pages>100 ? Math.min(book.pages-99,Math.max(1,page-49))+i : i+1;
          return <button key={n} data-outline-page={n} aria-current={page===n?'page':undefined} onClick={()=>go({page:n})}>{n}</button>;
        })}</div></>}
    </div>
    <footer><span>原文第 {page} 页</span><span>共 {book.pages} 页</span></footer>
  </nav>;
}
