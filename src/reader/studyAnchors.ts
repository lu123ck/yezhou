import type { NoteAnchor, PersonalNote } from '@/core/pdf/notebook';
import type { PdfMark } from '@/core/pdf/types';
import type { PdfPage } from '@/core/pdf/document';
import type { FlowBlock } from '@/core/pdf/flowTypes';
import type { FlowSheet } from './useFlowPages';
import { sentenceRange, textBoxes } from '@/core/pdf/typography';
import { joined } from '@/core/pdf/sentences';

export type StudyNote=PersonalNote|PdfMark;
export const hasCard=(m:PdfMark)=>!!(m.note || m.button);
export const sameCard=(left:PdfMark,right:PdfMark)=>left.id===right.id && left.group===right.group && left.page===right.page &&
  left.note===right.note && left.tag===right.tag && left.button?.label===right.button?.label && left.button?.info===right.button?.info;
export type EditCard=(mark:PdfMark,changes:Pick<PdfMark,'note'|'tag'|'button'>)=>Promise<void>;
export function noteAnchor(m:StudyNote):NoteAnchor {
  const {page,block,sentence,box}=m;
  return {page,block,sentence,box,quote:'quote' in m ? m.quote : undefined};
}
export const tagOf=(n:StudyNote)=>n.tag || ('group' in n ? n.button && !n.note?'讲解':'批注' : '笔记');
export function tone(tag:string) {
  if (/疑|问|讲解/.test(tag)) return 'question';
  if (/重点|要点|考试/.test(tag)) return 'key';
  if (/公式|推导/.test(tag)) return 'math';
  if (/复习/.test(tag)) return 'review';
  return 'note';
}
export function inPage(box?:number[]) {
  if (!box || box.length!==4 || !box.every(Number.isFinite)) return;
  const [x,y,w,h]=box,l=Math.max(0,x),t=Math.max(0,y),r=Math.min(100,x+w),b=Math.min(100,y+h);
  if (r>l && b>t) return [l,t,Math.min(100-l,r-l),Math.min(100-t,b-t)];
}
export const leftMargin=(box?:number[])=>!!box && box[0]+box[2]<=53 && box[0]+box[2]/2<39;
export type NoteSpot={top:number;left:boolean;notes:StudyNote[];region?:number[];quote?:string;quotes:Map<string,string>};

// 距离过近的页签共用一个入口，每条批注仍指向自己的原段、原句或选区。
export function noteSpots(data:PdfPage,notes:StudyNote[],height:number) {
  const blocks=new Map([...(data.legacyBlocks ?? []),...data.blocks].map(b=>[b.id,b]));
  const dots=notes.filter(n=>n.page===data.page).map(note=>{
    const block=note.block?blocks.get(note.block):undefined;
    const sentence=block && sentenceRange(block,note.sentence);
    const piece=block && sentence && sentence.reliable ? textBoxes(block,sentence)[0]:undefined;
    const region=note.box ?? piece ?? (!note.sentence ? block?.box:undefined);
    const top=Math.max(3,Math.min(height-28,(region?.[1] ?? block?.box[1] ?? 1)*height/100));
    return {note,top,region,left:leftMargin(block?.box ?? region),quote:sentence?.text ?? (block && !note.sentence?joined(block.text):undefined)};
  }).sort((a,b)=>a.top-b.top);
  const groups:NoteSpot[]=[],sides=new Map<boolean,NoteSpot>();
  for (const {note,top,region,quote,left} of dots) {
    let spot=sides.get(left);
    if (!spot || top-spot.top>=28) {
      spot={top,left,region,quote,notes:[],quotes:new Map()};
      groups.push(spot);sides.set(left,spot);
    }
    spot.notes.push(note);
    if (quote) spot.quotes.set(note.id,quote);
  }
  return groups;
}

export interface StudyGroup {notes:StudyNote[]; edits:PdfMark[]}
interface Candidate {block:FlowBlock;box:number[];sentence?:string}
function score(a:number[],b:number[]) {
  const [x,y,w,h]=a,[l,t,r,s]=b;
  const area=Math.max(0,Math.min(x+w,l+r)-Math.max(x,l))*Math.max(0,Math.min(y+h,t+s)-Math.max(y,t));
  return area/(w*h+r*s-area || 1);
}

// 每个重排段收集原始的定位信息。单个原段可能拆成两栏、表格或跨页的续句，优先句号和实际范围。
export function flowAnchors(pages:FlowSheet[],notes:PersonalNote[],items:PdfMark[]) {
  const map=new Map<FlowBlock,StudyGroup>(),fallback=new Map<number,StudyNote[]>();
  const pageEdits=new Map<number,PdfMark[]>();
  const all:StudyNote[]=[...notes,...items.filter(m=>hasCard(m) || m.style || m.content)];
  if (!all.length) return {map,fallback,pageEdits};
  const byPage=new Map<number,Candidate[]>(),byBlock=new Map<string,Candidate[]>();
  function add<K>(index:Map<K,Candidate[]>,key:K,value:Candidate) {
    if (!index.has(key)) index.set(key,[]);
    index.get(key)!.push(value);
  }
  for (const page of pages) for (const block of page.blocks ?? []) {
    add(byPage,block.page,{block,box:block.box});
    for (const r of block.runs) {
      const value={block,box:r.box ?? block.box,sentence:r.sentence};
      if (r.block) add(byBlock,r.block,value);
      if (r.page && r.page!==block.page) add(byPage,r.page,value);
      for (const c of r.cells ?? []) {
        if (c.block) add(byBlock,c.block,{block,box:c.box});
        for (const p of c.paragraphs ?? []) {
          add(byBlock,p.block,{block,box:p.box});
          for (const part of p.paired ?? []) if (part.sentence) add(byBlock,p.block,{block,box:part.box ?? p.box,sentence:part.sentence});
        }
      }
    }
  }
  for (const item of all) {
    if (!item.block && !item.box && 'group' in item && (item.style || item.content)) {
      if (!pageEdits.has(item.page)) pageEdits.set(item.page,[]);
      pageEdits.get(item.page)!.push(item);
    }
    const source=item.block?byBlock.get(item.block):item.box?byPage.get(item.page):undefined;
    const exact=item.sentence?source?.filter(c=>c.sentence===item.sentence):undefined;
    const candidates=exact?.length ? exact : source;
    let best:Candidate|undefined,rank=0;
    for (const target of candidates ?? []) {
      const quality=item.box ? score(item.box,target.box):1;
      if (quality>rank) {best=target;rank=quality;}
    }
    const hit=best ?? (item.block?candidates?.[0]:undefined);
    const card='text' in item || hasCard(item);
    if (!hit) {
      if (!card) continue;
      if (!fallback.has(item.page)) fallback.set(item.page,[]);
      fallback.get(item.page)!.push(item);
      continue;
    }
    const entry=map.get(hit.block) ?? {notes:[],edits:[]} as StudyGroup;
    if (card) entry.notes.push(item);
    // 旧笔记缺少句子定位时在段旁打开，句级改动只应用于精确匹配的句子。
    if ('group' in item && (item.style || item.content) && (!item.sentence || exact?.length)) entry.edits.push(item);
    map.set(hit.block,entry);
  }
  return {map,fallback,pageEdits};
}
