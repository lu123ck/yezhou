import type { PdfPage } from './document';
import type { FlowBlock,FlowRun } from './flowTypes';
import { sourceFlow,headingText,referenceNumber } from './flowBase';
import { padded,union } from './flowMath';
import { area,attachCap,endX,endY,inside,lanes,plain,rowsOf,textAtoms,type Atom,type Lane,type Region } from './articleLayout';
import { figures,unruled } from './articleFigures';
import { regionAtoms,tableRows } from './articleGrid';
import { captionLabel as label } from './articleGraphics';
import { linesAndMath,type Line } from './articleMath';
import { journalHeading,journalLanes,journalLine,journalList,journalNotes,journalPage,journalReference,journalReferences,prepareJournal } from './articleJournal';

const bullet=/^(?:[•▪●◦‣]|[ivx]+\)\s|\d{1,2}\)\s)/i;
const stops=/[.?!。！？:：;；][”’"')）\]]*$/;
const dash=/(\p{L}+)[-‐­]$/u;
function normalizeBreak(a:FlowRun,b:FlowRun,compounds:Set<string>) {
  const first=dash.exec(a.original)?.[1], second=/^\p{L}+/u.exec(b.original)?.[0];
  if (!first || !second) return;
  if (a.expressions?.some(e=>e.originalAt+e.text.length===a.original.length)) { b.join=true; return; }
  // 同页出现过的复合词保留固有连字符；换行产生的软断词不插空格。
  const compound=compounds.has(`${first}-${second}`.toLowerCase()) ||
    /^(?:near|non|multi|cross|well|low|self|zero|fine|real|state|semi|long|short|time|one|two|three|four|five|six|seven|eight|nine|true|false|dual|within)$/i.test(first) ||
    /^(?:based|aware|time|order|dimensional|layer|level|scale|scaled|stage|term|driven|shot|tuning|trained|training|selected|focused|correction|margin|to|of|the)$/i.test(second);
  const sameCase=/^\p{Ll}/u.test(second) && !/^[A-Z]+$/.test(first) || /^[A-Z]{2,}$/.test(first) && /^[A-Z]{2,}$/.test(second);
  if (a.original.endsWith('­') || !compound && sameCase) a.original=a.original.slice(0,-1);
  b.join=true;
}
const plate=(b:FlowBlock)=>b.kind==='caption' || b.kind==='table' || b.kind==='image';
const note=(b:FlowBlock)=>b.role==='metadata' || b.role==='footnote';
function continues(a:FlowBlock,b:FlowBlock) {
  const last=a.runs.at(-1)?.original,first=b.runs[0]?.original;
  return a.kind==='body' && b.kind==='body' && !a.role && !b.role && !a.byline && !b.byline && !a.crop && !b.crop &&
    last && first && !stops.test(last) && (/^[\p{Ll}\p{Script=Han}]/u.test(first) ||
      /\p{Script=Han}$/u.test(last) && /^[（(](?:19|20)\d{2}[a-z]?[）)]/.test(first) ||
      /[,，、]$/.test(last) && /\p{Script=Han}/u.test(last) && b.runs[0].expressions?.[0]?.originalAt===0 ||
      /\b(?:the|of|a|and|for|to|in|with)$/i.test(last) && /^[A-Z]{2}/.test(first));
}
export function joinArticlePages(left:FlowBlock[],right:FlowBlock[]) {
  const a=left.findLast(b=>!note(b)),index=right.findIndex(b=>!plate(b)),b=right[index];
  if (!a || !b || a.page+1!==b.page || endY(a.box)<65 || (index===0 && b.box[1]>26) || !continues(a,b)) return false;
  // 只移交续句，跳过置顶图表。剩余内容和每行真实页码仍是下一页的跳转锚点。
  const finish=b.runs.findIndex(r=>stops.test(r.original));
  const count=finish<0?b.runs.length:finish+1;
  // 独立式紧随整段引导句时，两者一起留在页首图表之后。
  if (count===b.runs.length && right.find((x,i)=>i>index && !note(x))?.kind==='formula') return false;
  if (count===b.runs.length && right.every(r=>r===b || note(r))) return false;
  const last={...a.runs.at(-1)!},first={...b.runs[0]};
  if (/\p{Script=Han}$/u.test(last.original) && /^\((?:19|20)\d{2}[a-z]?\)/.test(first.original)) first.join=true;
  normalizeBreak(last,first,new Set());
  a.runs=[...a.runs.slice(0,-1),last,first,...b.runs.slice(1,count)];
  if (count===b.runs.length) right.splice(index,1);
  else {
    b.runs=b.runs.slice(count);
    b.box=b.runs.map(r=>r.box ?? b.box).reduce(union);
  }
  return true;
}

function paragraphs(lines:Line[],images:FlowBlock[],data:PdfPage,em:number,dx:number,compounds:Set<string>,journal=false) {
  const result:FlowBlock[]=[];
  const edge=Math.max(...lines.map(l=>l.row.r));
  const left=Math.min(...lines.map(l=>l.row.x));
  const numbered=journal?journalReferences(lines.map(l=>l.row),dx):undefined;
  const summary=journal && data.page>1 && numbered?.size?lines.find(l=>/^abstract\s*[:：]/i.test(l.run.original))?.row:undefined;
  let previous:Line|undefined;
  const position=(entry:Line|FlowBlock)=>'row' in entry?entry.row.y-entry.row.e*.32:entry.kind==='formula'?entry.box[1]+entry.box[3]/2:entry.box[1];
  const ordered=[...lines,...images].sort((a,b)=>position(a)-position(b) ||
    ('row' in a?a.row.x:a.box[0])-('row' in b?b.row.x:b.box[0]));
  let footnote=false;
  for (const entry of ordered) {
    if (!('row' in entry)) { result.push(entry); previous=undefined; continue; }
    const {row,run}=entry,box=run.box!;
    if (journal && !run.expressions) {
      run.original=journalLine(run.original);
      if (summary && !/\p{Script=Han}/u.test(run.original)) run.original=run.original.replace(/，\s*/g,', ').replace(/．/g,'.').replace(/＆/g,'&').trim();
    }
    const s=run.original;
    const prev=previous?.row, last=result.at(-1), prior=previous?.run.original ?? '';
    const gap=prev?(row.y-prev.y)/Math.max(prev.e,row.e):Infinity;
    const b:FlowBlock={kind:'body',page:data.page,box,runs:[run]};
    const locator={id:run.block,box,text:s,lines:[]};
    const abstract=/^(?:abstract|摘要|内容提要)\s*[—–:：-]/i.test(s),keywords=/^(?:key\s*words?|index terms|关键词)\s*[—–:：-]/i.test(s);
    const drop=row.parts[0].cap;
    if (/^(?:received\s+\d|manuscript (?:received|submitted)|\*?corresponding author)/i.test(s) && row.y>30 && row.e<em*.99) footnote=true;
    if (footnote && row.e>em*1.03) footnote=false;
    if (row.y>75 && row.e<em*.97 && /^\d*\s*(?:https?:\/\/|www\.)/i.test(s)) footnote=true;
    const continuation=prev && gap<1.4 && !stops.test(prior) && !row.parts.some(p=>p.bold) && /^appendix\s+[A-Z]\.$/i.test(s);
    const heading=!continuation && headingText(locator) || gap>1.45 && /^(?:\d+|[A-Z])\s+[A-Z][A-Z\s’'\-]{5,}\??$/.test(s);
    const section=journal && !run.expressions && journalHeading(row,s,em,dx,gap,left,edge);
    if (journal && row.y>50 && row.e<em*.95 && (/^[*＊]?\s*(?:收稿日期|基金项目|作者简介|通信作者|通讯作者)\s*[:：]/.test(s) ||
        /^[①-⑳*＊]/.test(s) && data.paths?.some(([x,y,w,h])=>w>dx*5 && w<40 && h<.25 && x<=row.x && x+w>row.x && y<row.y && row.y-y<em*3))) footnote=true;
    if (footnote) b.role='footnote';
    else if (numbered?.has(row)) b.kind='reference';
    else if (section) {
      b.kind='heading';run.original=section.text;b.role=section.role;
    }
    else if (journal && /^[\[［]\s*\d{1,4}\s*[\]］]\s*\p{L}/u.test(s)) b.kind='reference';
    else if (journal && /^(?:中图分类号|文献标识码|文章编号|责任编辑|作者简介|DOI|JEL)\s*[:：]/i.test(s)) b.role='metadata';
    else if (journal && last?.role==='metadata' && /^作者简介/.test(last.runs[0].original) && gap<2 && row.x>last.box[0]+dx) b.role='metadata';
    else if (abstract) b.role='abstract';
    else if (keywords) {
      b.role='keywords';
      if (journal && !run.expressions) run.original=journalList(row,dx) ?? s;
    }
    else if (summary && row.y<summary.y && row.e>summary.e*1.15 && (last?.kind==='reference' || last?.role==='translatedTitle')) b.role='translatedTitle';
    else if (summary && row.y<summary.y && (last?.role==='translatedTitle' || last?.byline)) b.byline=true;
    else if (journal && data.page===1 && last?.kind==='title' && prev && row.y<34 && row.e<prev.e*.88 && gap<4 &&
        !run.expressions && /^[\p{Script=Han}·\s]{2,40}$/u.test(s) && Math.abs(row.x+row.r-prev.x-prev.r)<dx*4) {
      b.byline=true;run.original=journalList(row,dx) ?? s;
    }
    else if (/^listing\s*\d+[.:]/i.test(s) || label.test(s) && (row.e<em*.98 || last?.kind==='image' ||
      journal && /^续?表/.test(s) && !/[。！？]$/.test(s) && images.some(t=>t.kind==='table' && t.box[1]>row.y && t.box[1]-row.y<3*em && row.x>=t.box[0]-dx && row.r<=endX(t.box)+dx) ||
      /^(?:fig(?:ure)?\.?|table)\s*(?:\d+|[IVX]+)(?:[.:：]|$)/i.test(s) && (gap>1.5 || last?.crop))) b.kind='caption';
    else if (referenceNumber(s) && /^\[\d+\]\s+\p{Lu}/u.test(s) || /^\d+\.\s+\p{Lu}[^,]{0,24},\s+[A-Z]\./u.test(s)) b.kind='reference';
    else if (data.page===1 && row.y<30 && row.e>em*1.44 && !heading && !drop) b.kind='title';
    else if (data.page===1 && row.y<28 && (last?.kind==='title' || last?.byline) && !heading && gap<2.8) b.byline=true;
    else if (!last && images.some(b=>b.structure==='grid' && b.box[1]>row.y && b.box[1]-row.y<4*em) &&
      row.parts.every(p=>p.bold) && /^\d+\s+\p{Lu}/u.test(s) && row.e>em*1.08) b.kind='heading';
    else if (heading && !(last?.kind==='reference' && gap<1.45) && (!/^\d/.test(s) || /^(?:\d+\.)*\d+\.?\s+\p{Lu}/u.test(s) && (gap>1.4 || row.parts.some(p=>p.bold))) ||
        !drop && row.e>em*1.22 && s.length<95 && /^\p{Lu}/u.test(s) && !stops.test(s) && !run.expressions && (row.parts.some(p=>p.bold) || gap>1.4)) {
      b.kind='heading';
      if (/^(?:[A-Z]\.|\d+\.\d)/.test(s) && !/^[IVX]+\.\s+[A-Z ]+$/.test(s)) b.role='subheading';
    }
    if (last && prev) {
      const same=gap<1.6 && Math.abs(row.e-prev.e)<em*.23;
      const indent=row.x-prev.x>dx*.52 && !prev.parts[0].cap && !bullet.test(prior);
      const newLine=bullet.test(s) || drop || /^(?:(?:remark|theorem|assumption|lemma|definition|proof|corollary|proposition)\s*\d*[:.])/i.test(s);
      const short=edge-prev.r>dx*1.8 && prev.r+dx<row.r && stops.test(prior);
      const wrap=dash.test(prior) || !(indent && !/^\p{Ll}/u.test(s)) && !short;
      const body=b.kind==='body' && !b.role && !b.byline;
      const join=last.kind==='title' && b.kind==='title' && gap<1.7 || last.byline && b.byline && same ||
        (last.role==='translatedTitle' && b.role===last.role && gap<1.8) ||
        (last.role==='metadata' && b.role===last.role && /^作者简介/.test(last.runs[0].original) && row.x>last.box[0]+dx && gap<2) ||
        (last.kind==='reference' && body && (gap<1.5 || journal && gap<2.05 && row.e<=prev.e*1.1 &&
          (row.x>=last.box[0]+dx*.55 || /^\d+[.．]/.test(last.runs[0].original) && row.x<=last.box[0]+dx*.3))) ||
        (last.kind==='caption' && body && same && !newLine && (!stops.test(prior) || edge-prev.r<dx && row.e<=prev.e*1.065)) ||
        (last.kind==='heading' && body && gap<1.38 && row.parts.every(p=>p.bold) && prev.parts.some(p=>p.bold) &&
          Math.abs(row.e-prev.e)<.1*em && !stops.test(prior) && !stops.test(s)) ||
        (last.kind==='heading' && body && gap<1.24 && (prev.e>em*1.15 && row.e>em*1.12 ||
          last.role==='subheading' && /ital|oblique/i.test(prev.parts[0].face) && row.parts[0].face===prev.parts[0].face &&
          Math.abs(row.x-prev.x)<dx*.4 && !stops.test(prior) && !stops.test(s))) ||
        (last.kind==='body' && !last.byline && last.role!=='translatedTitle' && (body || b.role==='footnote' && last.role==='footnote') && !newLine &&
          (same && wrap || journal && last.role==='abstract' && gap<1.9 && !indent && Math.abs(row.e-prev.e)<em*.12 ||
            gap<2.55 && dash.test(prior) && /^\p{Ll}/u.test(s) ||
            gap<1.95 && !stops.test(prior) && !indent && !!(run.expressions || previous?.run.expressions) ||
            journal && body && !indent && gap<2.25 && !stops.test(prior) && edge-prev.r<dx*1.25 && /\p{Script=Han}/u.test(s)));
      if (join && !(b.role==='footnote' && last.role!=='footnote')) {
        normalizeBreak(last.runs.at(-1)!,run,compounds);
        last.runs.push(run); last.box=union(last.box,box); previous=entry; continue;
      }
    }
    result.push(b); previous=entry;
  }
  return result;
}

function take(parts:Atom[],regions:Region[],data:PdfPage,em:number,side:Atom[]) {
  const images:FlowBlock[]=[],used=new Set<Atom>();
  for (const region of regions) {
    const {box,kind,algorithm,caption}=region;
    const captured=regionAtoms(parts,box);
    for (const p of captured) used.add(p);
    for (const p of caption ?? []) used.add(p);
    const grid=kind==='table' && !algorithm && (!region.frame || region.grid)?tableRows(data,box,captured,side,region.grid):undefined;
    const runs=grid ?? [{page:data.page,block:captured[0]?.id ?? '',box,original:captured.map(a=>a.s).join(' ').replace(/[\x00-\x1f]/g,'')}];
    // 带附表的窄图若强制撑满整行，图例和题注会相隔一整屏。按原件字号统一缩放。
    const widthEm=caption?Math.max(23,box[2]*data.width/(em*data.height)*1.42):
      kind==='image' && box[2]<24?box[2]*data.width/(em*data.height)*1.18:undefined;
    const structure=caption?'panel':region.frame?'grid':undefined;
    const x=region.grid?.x;
    const columns=grid?.[0].cells[0].paragraphs && x?x.slice(1).map((v,j)=>v-x[j]):undefined;
    images.push({page:data.page,box,kind,role:algorithm?'algorithm':undefined,runs,crop:padded(box,em*.2),widthEm,structure,columns});
  }
  return {images,parts:parts.filter(p=>!used.has(p))};
}
function laneBlocks(lane:Lane,data:PdfPage,em:number,dx:number,compounds:Set<string>,figures:Map<number[],FlowBlock>,journal:boolean,legacy:boolean,side:Atom[]) {
  // 单栏中并排的插图各有图题，按所属插图分别拼接说明。
  const captions=new Map<Region,Atom[]>();
  for (const region of lane.regions) {
    if (region.caption || region.wrap || region.kind!=='image') continue;
    const [x,,w]=region.box, y=endY(region.box);
    const neighbors=lane.regions.filter(r=>r!==region && !r.wrap && r.kind==='image' && Math.abs(endY(r.box)-y)<em*3);
    if (!neighbors.length) continue;
    // 同一基线的两个短题注会共享旧块号，用两幅图之间的空隙分开归属。
    const left=Math.max(x-5,...neighbors.filter(r=>endX(r.box)<=x).map(r=>(endX(r.box)+x)/2));
    const right=Math.min(x+w+5,...neighbors.filter(r=>r.box[0]>=x+w).map(r=>(r.box[0]+x+w)/2));
    const first=lane.parts.find(p=>p.y>y && p.y<y+em*3.5 && p.x>=left && p.x<=x+w && /^(?:fig|图)/i.test(p.s) && label.test(p.s));
    if (!first) continue;
    const group=lane.parts.filter(p=>p.id===first.id && p.y>=first.y-.4 && (p.x+p.r)/2>=left && (p.x+p.r)/2<right);
    if (group.includes(first)) captions.set(region,group);
  }
  if (captions.size>1) {
    const used=new Set(Array.from(captions.values()).flat());
    lane.parts=lane.parts.filter(p=>!used.has(p));
  } else captions.clear();
  attachCap(lane.parts,em,dx);
  const floats=lane.regions.filter(r=>r.wrap);
  const parts=lane.parts.filter(a=>!floats.some(r=>inside(r.wrap!,a.x,a.y-.32*a.e) && (a.y>endY(r.box) || a.x>r.box[0]+r.box[2])));
  const grid=take(parts,unruled(parts,em,dx),data,em,side);
  const {lines,display}=linesAndMath(data,grid.parts,em,dx,journal,legacy);
  const local=lane.regions.filter(r=>!r.wrap).map(r=>figures.get(r.box)!);
  const out=paragraphs(lines,[...local,...grid.images,...display],data,em,dx,compounds,journal);
  for (const region of lane.regions) if (region.caption) captions.set(region,region.caption);
  // 以图带为单位排列，原图各自的 y 坐标仍用于裁片、定位和翻译避让。
  for (const strip of new Set(lane.regions.map(r=>r.strip))) if (strip) {
    const pictures=lane.regions.filter(r=>r.strip===strip).map(r=>figures.get(r.box)!);
    const positions=pictures.map(p=>out.indexOf(p)).sort((a,b)=>a-b);
    positions.forEach((at,i)=>{out[at]=pictures[i];});
  }
  for (const [region,group] of captions) {
    const index=out.indexOf(figures.get(region.box)!);
    const {lines}=linesAndMath(data,group,em,dx,false,legacy,!!region.caption);
    if (index<0 || !lines.length) continue;
    const runs=lines.map(l=>l.run);
    for (let i=1;i<runs.length;i++) normalizeBreak(runs[i-1],runs[i],compounds);
    out.splice(index+1,0,{kind:'caption',page:data.page,box:area(group),runs});
  }
  for (const r of floats) {
    const cap=lane.parts.filter(a=>inside(r.wrap!,a.x,a.y-.32*a.e) && a.x<r.box[0]+r.box[2]+.3 && a.y>endY(r.box));
    const idx=out.findIndex(b=>b.box[1]>endY(r.wrap!));
    const rows=linesAndMath(data,cap,em,dx,false,legacy);
    out.splice(idx<0?out.length:idx,0,figures.get(r.box)!,...paragraphs(rows.lines,rows.display,data,em,dx,compounds));
  }
  return out;
}

// 候选行版本：3 为字形修正前，4 为照片分栏修正前，5 为独立图带和闭合表格修正前。
export const articleVersion=6;
export type ArticleVersion=3|4|5|typeof articleVersion;
/** 原文网页只生成显示计划，不改写持久化段号或借用旧句的译文。 */
export function articlePage(data:PdfPage,version:ArticleVersion=articleVersion,insets=version>=5):FlowBlock[] {
  const legacy=version===3;
  const {parts:atoms,side,em,dx}=textAtoms(data,legacy);
  if (!atoms.length || data.blocks.some(b=>!b.lines.length || b.lines.some(l=>!l.pieces?.length))) return sourceFlow(data,[]);
  const journal=journalPage(data)?prepareJournal(data,atoms,em,dx):undefined;
  const parts=journal?.parts ?? atoms;
  if (journal) data=journal.data;
  // 版心上沿的独立小字行与下方长横线同时出现，优先认作运行页眉。
  const rule=!journal && data.page>1 && data.paths?.find(([x,y,w,h])=>h<em*.15 && y<10 && w>55 &&
    parts.some(p=>p.y<y && y-p.y<em && p.x>=x-.2 && p.r<x+w+.2 && p.e<=em*1.03 && p.s.length>=12) &&
    !parts.some(p=>p.y<y && p.e>em*1.08));
  const header=rule?parts.filter(p=>p.y<rule[1]):[];
  const body=rule?parts.filter(p=>p.y>=rule[1]):parts;
  const regions=figures(data,body,em,!!journal,version>=6);
  if (side.length>parts.length && !regions.length) return sourceFlow(data,[]);
  const {images,parts:remaining}=take(body,regions,data,em,side);
  // 外侧页眉的独立数字与物理页码相符、且与下方正文隔开时，识别为书籍页码。
  const folio=version>=6 && remaining.find(p=>p.y<7 && p.s===String(data.page) && !p.bold && p.e<=em &&
    (p.r<21 || p.x>79) && !remaining.some(q=>q!==p && q.y<p.y+1.9*em));
  const marginal=new Set(remaining.filter(p=>p===folio || p.y>96 || p.y<5.3 && (p.e<em*.95 || p.y<3.8 && p.e<=em*1.1 || /^\d+$/.test(p.s)) ||
    p.y>91 && (p.r-p.x>65 && p.e<em*.94 || /^\d{1,5}$/.test(p.s) && p.x>47 && p.r<53)));
  const content=remaining.filter(p=>!marginal.has(p));
  const compounds=new Set(content.flatMap(p=>p.s.toLowerCase().match(/\p{L}+-\p{L}+/gu) ?? []));
  const result:FlowBlock[]=[],notes:FlowBlock[]=[];
  const byBox=new Map(images.map(b=>[b.box,b]));
  const columns=journal?journalLanes(content,regions,em,dx,journal.continuation):lanes(content,regions,em,dx,undefined,insets);
  for (const lane of columns) {
    const blocks=laneBlocks(lane,data,em,dx,compounds,byBox,!!journal,legacy,side);
    const prev=result.at(-1);
    if (journal) for (const run of journalNotes(blocks,journal.continuation,prev) ?? []) {
      normalizeBreak(prev!.runs.at(-1)!,run,compounds); prev!.runs.push(run);
    }
    const immediate=blocks[0];
    if (prev?.kind==='caption' && immediate?.kind==='body' && immediate.runs[0].block===prev.runs.at(-1)?.block &&
        Math.abs(immediate.box[1]-endY(prev.box))<em) {
      normalizeBreak(prev.runs.at(-1)!,immediate.runs[0],compounds);
      prev.runs.push(...immediate.runs); prev.box=union(prev.box,immediate.box); blocks.shift();
    }
    const at=blocks.findIndex(b=>!plate(b)),first=blocks[at];
    const columnWrap=journal && prev && first && prev.box[0]+prev.box[2]<first.box[0] &&
      first.box[1]<endY(prev.box) && endX(prev.runs.at(-1)?.box ?? prev.box)>endX(prev.box)-dx*1.25 &&
      (prev.runs.at(-1)?.box?.[2] ?? 0)>dx*12;
    if (prev && first && continues(prev,first) && (columnWrap || endY(prev.box)>64 && (at>0 || first.box[1]<28) || dash.test(prev.runs.at(-1)!.original))) {
      normalizeBreak(prev.runs.at(-1)!,first.runs[0],compounds);
      prev.runs.push(...first.runs); blocks.splice(at,1);
    }
    for (const b of blocks) {
      if (b.role==='footnote') notes.push(b);
      else result.push(b);
    }
  }
  for (const p of journal?.marginal ?? header) marginal.add(p);
  for (const row of rowsOf([...marginal],em)) {
    const box=area(row.parts),original=plain(row.parts,dx);
    if (/^\d+$/.test(original) || journal && /^([■□◆◇●•·＊*-])\1{7,}$/.test(original.replace(/\s/g,''))) continue;
    notes.push({kind:'body',role:'metadata',page:data.page,box,runs:[{block:row.parts[0].id,page:data.page,box,original}]});
  }
  if (!result.length) return sourceFlow(data,[]);
  if (journal) for (const [i,b] of result.entries()) {
    if (b.kind==='reference') journalReference(b);
    // 作者照片通常在摘要一侧，不是论文的第一幅图。保留在篇首附注中。
    const abstract=result[i+1];
    if (data.page===1 && b.kind==='image' && b.box[2]<18 && result[i-1]?.byline &&
        abstract?.role==='abstract' && endX(b.box)<abstract.box[0] && Math.abs(b.box[1]-abstract.box[1])<em*2) b.role='metadata';
    if (b.crop && (b.kind==='table' && b.crop[2]<48 || b.kind==='image' && b.crop[2]<34 && !b.widthEm)) b.widthEm=b.crop[2]/dx;
  }
  // 紧排时图框留白会压到相邻文字。上沿只撤掉附加的留白，下沿不重画图题的上半行。
  for (const [i,b] of result.entries()) {
    if ((b.kind!=='image' && b.kind!=='table') || !b.crop) continue;
    const prev=result[i-1],next=result[i+1];
    if (prev && !prev.crop && endY(prev.box)>b.crop[1] && endY(prev.box)<b.box[1]+em*.3 &&
        prev.box[0]<endX(b.box) && endX(prev.box)>b.box[0]) {
      b.crop[3]-=b.box[1]-b.crop[1];b.crop[1]=b.box[1];
    }
    if (next?.kind==='caption' && next.box[1]>b.box[1]+b.box[3]*.9 && next.box[0]<endX(b.box) && endX(next.box)>b.box[0]) {
      b.crop[3]=Math.min(b.crop[3],next.box[1]+em*.07-b.crop[1]);
    }
  }
  // 伸缩符号和末栏长式的裁片以实际页眉、页脚为界，出版信息留在框外。
  if (marginal.size) for (const {crop,kind} of result) {
    if (!crop || kind!=='formula') continue;
    const bottom=endY(crop);
    for (const p of marginal) {
      if (p.x>=crop[0]+crop[2] || p.r<=crop[0]) continue;
      if (p.y>crop[1] && p.y-p.e>crop[1]) crop[3]=Math.min(crop[3],p.y-p.e-crop[1]);
      else if (p.y<crop[1] && p.y+p.e*.4>crop[1] && p.y+p.e*.4<bottom) {
        crop[1]=p.y+p.e*.4; crop[3]=bottom-crop[1];
      }
    }
  }
  const blocks=[...result,...notes].filter(b=>b.crop || b.runs.some(r=>r.original));
  if (!journal) return blocks;
  const extra=blocks.filter(note);
  // 独立页眉不在跨页句子或式子中间插入一个空的附注入口。原文始终能在原页核对。
  if (data.page>1 && blocks.length>extra.length && extra.every(b=>b.role==='metadata' && endY(b.box)<15 && /\d+\s*$/.test(b.runs[0]?.original))) extra.length=0;
  return [...blocks.filter(b=>!note(b)),...extra];
}
