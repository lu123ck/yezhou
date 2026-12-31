import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { TranslationLinks, TranslationPeek } from './TranslationPeek';
import { NotePin } from './NoteWindow';
import { hasCard, inPage, leftMargin, noteAnchor, noteSpots } from './studyAnchors';
import { detailedPage, type PdfBook, type PdfPage } from '@/core/pdf/document';
import type { PdfLayer, PdfMark, PdfPatch } from '@/core/pdf/types';
import type { NoteAnchor, PersonalNote } from '@/core/pdf/notebook';
import { makePlan, sentenceRange, textBoxes, type Unplaced } from '@/core/pdf/typography';
import { joined, sentencesFor } from '@/core/pdf/sentences';
import { sheetFigures } from '@/core/pdf/sheetGeometry';
import { locationText } from '@/shared/locationText';
import type { Destination, SheetMode } from './Reader';
import { PageCanvas, rect, TextLines, TranslationLines } from './PageCanvas';
import { PageScene } from './PageScene';
import { FigureAdjust } from './FigureAdjust';

type Props = {
  book: PdfBook; page: number; layer: PdfLayer; mode: SheetMode; target?: Destination;
  notes:PersonalNote[]; openNotes:(target:number|NoteAnchor)=>void; onChange:(patch:PdfPatch)=>void; paused:boolean;
  width:number; ratio:number; columns:boolean; current:boolean; translating:boolean; placeholder:number;
};

function focusOn(data:PdfPage,items:PdfMark[],target:Destination) {
  const mark=items.find(m=>m.id===target.mark);
  const query=target.query && locationText(target.query);
  const blockId=target.block ?? mark?.block;
  const block=blockId ? data.blocks.find(b=>b.id===blockId) ?? data.legacyBlocks?.find(b=>b.id===blockId) : query ? data.blocks.find(b=>locationText(b.text).includes(query)) : undefined;
  const box=mark?.figure?.destination ?? target.box ?? mark?.box;
  if (block) {
    const explicit=target.sentence ?? mark?.sentence;
    const sentence=explicit ? sentenceRange(block,explicit) : undefined;
    const candidates=query && !explicit ? sentencesFor(block).filter(s=>locationText(s.text).includes(query)):[];
    const range=sentence ?? (candidates.length===1?candidates[0]:undefined);
    const boxes=range?.reliable?textBoxes(block,range):[];
    return {block:block.id,boxes:boxes.length ? boxes : box ? [box] : [],sentence:range?.id,at:boxes[0] ?? box ?? block.box};
  }
  return {boxes:box?[box]:[],at:box};
}

function ReaderSheet({data,book,layer,paused,width,mode,ratio,columns,target,notes,openNotes,current,onChange,translating}:Props & {data:PdfPage}) {
  const root=useRef<HTMLDivElement>(null);
  const [plane,setPlane]=useState<HTMLDivElement|null>(null);
  const [hover,setHover]=useState<string>();
  const items=useMemo(()=>paused?[]:layer.items.filter(i=>i.page===data.page),[data.page,paused,layer.items]);
  // 写入其他页时 IndexedDB 也会返回全新的对象；本页内容不变就保留画布和当前悬停句。
  const content=useMemo(()=>JSON.stringify(items),[items]);
  const plan=useMemo(()=>makePlan(data,items),[data,content]);
  const [peek,setPeek]=useState<Unplaced>();
  const close=useCallback(()=>setPeek(undefined),[]);
  const activePeek=peek && plan.overflow.includes(peek)?peek:undefined;
  const requested=useMemo(()=>{
    if (!target?.mark) return;
    const query=target.query?.toLowerCase();
    return plan.overflow.find(m=>m.id===target.mark && (!query || m.translation.toLowerCase().replace(/\s+/g,' ').includes(query))) ??
      (!plan.pieces.some(p=>p.mark.id===target.mark)?plan.overflow.find(m=>m.id===target.mark):undefined);
  },[target,plan]);
  const focus=useMemo(()=>{
    if (!target) return;
    if (requested) return {at:requested.boxes[0],boxes:[],block:undefined,sentence:undefined};
    const mark=target.mark && items.find(m=>m.id===target.mark && m.translation);
    if (mark) {
      const query=target.query?.toLowerCase();
      const cell=query?mark.translation!.split('\t').findIndex(s=>s.toLowerCase().includes(query)):-1;
      const at=plan.pieces.find(p=>p.mark.id===mark.id && (cell<0 || p.cell===undefined || p.cell===cell))?.box;
      if (at && (mark.paragraph || mark.prose || mark.translation!.includes('\t'))) {
        return {block:undefined,at,boxes:[],sentence:undefined,cell:cell>=0?cell:undefined};
      }
    }
    return focusOn(data,items,target);
  },[data,items,target,plan,requested]);
  const [flash,setFlash]=useState(false);
  const dual=mode==='beside', showTranslation=mode!=='original';
  const pair=dual && hover ? plan.pairs.find(p=>p.id===hover):undefined;
  const blocks=useMemo(()=>new Map([...(data.legacyBlocks ?? []),...data.blocks].map(b=>[b.id,b])),[data]);
  const [near,setNear]=useState<{anchor:NoteAnchor;top:number;left:boolean;translated:boolean}>();
  const cards=useMemo(()=>[...notes.filter(n=>n.page===data.page),...items.filter(hasCard)],[notes,items,data.page]);
  const pins=useMemo(()=>{
    const prepare=(w:number)=>cards.length?noteSpots(data,cards,w*data.height/data.width):[];
    if (!dual || !columns) {const both=prepare(width);return {source:both,translation:both};}
    return {source:prepare((width-22)*ratio/100),translation:prepare((width-22)*(100-ratio)/100)};
  },[dual,columns,width,ratio,data,cards]);
  const regions=useMemo(()=>[...data.displayMath ?? [],...data.images ?? [],...sheetFigures(data)]
    .filter(box=>box[2]*box[3]<9500).sort((a,b)=>a[2]*a[3]-b[2]*b[3]),[data]);
  useEffect(()=>{setHover(undefined);setNear(undefined);},[mode,plan,width,ratio]);
  useLayoutEffect(()=>{setPeek(showTranslation?requested:undefined);},[target,mode,requested]);
  useLayoutEffect(()=>{
    if (!target || !root.current || !width) { setFlash(false);return; }
    setHover(undefined);setFlash(true);
    const timer=setTimeout(()=>setFlash(false),1800);
    const marker=root.current.querySelector<HTMLElement>('[data-focus-anchor]');
    const frame=requestAnimationFrame(()=>{
      if (!marker) return;
      const viewport=marker.closest<HTMLElement>('.pdf-viewport')!, article=root.current!.closest<HTMLElement>('article')!;
      const dy=marker.getBoundingClientRect().top-viewport.getBoundingClientRect().top;
      viewport.scrollTop=Math.max(article.offsetTop,viewport.scrollTop+dy-viewport.clientHeight*.32);
    });
    return ()=>{clearTimeout(timer);cancelAnimationFrame(frame);};
  },[target,!!width]);
  function hit(e:PointerEvent<HTMLDivElement>,translated:boolean) {
    if (e.buttons && e.pointerType!=='touch' || (e.target as Element).closest('button')) return;
    const r=e.currentTarget.getBoundingClientRect();
    const x=(e.clientX-r.left)*100/r.width,y=(e.clientY-r.top)*100/r.height;
    const under=([l,t,w,h]:number[])=>x>=l && x<l+w && y>=t && y<t+h;
    // 贴在页边，不占用透明字层。鼠标穿过段落与边缘间的留白时保留入口。
    const piece=translated && plan.pieces.find(p=>under(p.box));
    const line=(e.target as Element).closest<HTMLElement>('[data-block]');
    const block=piece ? piece.mark.block && blocks.get(piece.mark.block) :
      (line?.dataset.block?blocks.get(line.dataset.block):undefined) ?? data.blocks.find(b=>under(b.box));
    const box=block ? block.box : piece ? piece.mark.box ?? piece.box : regions.find(under) ?? (!data.blocks.length?[0,0,100,100]:undefined);
    if (box) {
      const top=Math.max(3,Math.min(r.height-28,(piece?piece.box:box)[1]*r.height/100));
      if (top!==near?.top || translated!==near.translated || (block || undefined)?.id!==near.anchor.block ||
          (piece && piece.mark.sentence ? piece.mark.sentence!==near.anchor.sentence : box[0]!==near.anchor.box?.[0])) {
        const anchor={page:data.page,block:block?block.id:undefined,sentence:piece?piece.mark.sentence:undefined,
          box:piece && piece.mark.sentence?undefined:inPage(box),quote:piece?piece.mark.translation:block?joined(block.text):undefined};
        setNear({anchor,top,translated,left:leftMargin(box)});
      }
    }
    if (!dual || !plan.pairs.length) return;
    let id:string|undefined;
    if (translated) {
      if (piece) id=plan.pairs.find(p=>p.mark===piece.mark)?.id;
    } else {
      for (const p of plan.pairs) if (p.boxes.some(under)) {
        if (id) { id=undefined;break; }
        id=p.id;
      }
    }
    // 同帧跨画布移动时，前一画布的 leave 也会入队，因此每次都提交最新命中。
    setHover(id);
  }
  function paper(translated:boolean) {
    const w=dual && columns ? (width-22)*(translated?100-ratio:ratio)/100:width;
    const height=w*data.height/data.width;
    const main=translated ? mode==='replace' : true;
    const spots=translated?pins.translation:pins.source;
    const activeAdd=near?.translated===translated?near:undefined;
    const occupied=activeAdd && spots.some(s=>s.left===activeAdd.left && Math.abs(s.top-activeAdd.top)<28);
    const active=pair ? translated ? plan.pieces.filter(p=>p.mark===pair.mark).map(p=>p.box):pair.boxes : [];
    const focused=flash && !hover && focus && !requested && (translated ? plan.pieces.filter(p=>focus.sentence ?
      p.mark.sentence===focus.sentence || plan.pairs.some(link=>link.id===focus.sentence && link.mark===p.mark) :
      p.mark.id===target?.mark && (!p.mark.block || p.mark.paragraph || 'cell' in focus && p.cell===focus.cell)).map(p=>p.box) : focus.boxes);
    const point=(requested && !columns ? translated : dual&&columns ? translated===(ratio<50) : main) && focus?.at;
    return <div key={translated?'translation':'source'} className="pdf-leaf" style={{width:w,top:columns?`min(0px, calc(100dvh - 120px - ${height}px))`:undefined}}>
      <div className="pdf-sheet" data-pdf-sheet={translated?'translation':'source'} aria-label={translated?'译文':'原文'} style={{height,width:w}}
        onPointerMove={e=>hit(e,translated)} onPointerLeave={e=>{setHover(undefined);if (e.pointerType==='mouse') setNear(undefined);}}
        onPointerDown={e=>{setHover(undefined);if (e.pointerType==='touch') hit(e,translated);}}>
        <PageCanvas book={book} data={data} plan={plan} width={w} translated={translated}/>
        <div className="pdf-lines" data-text-layer="">
          {translated ? <TranslationLines plan={plan} width={w} height={height}/>
            : data.blocks.map(b=><TextLines key={b.id} block={b} width={w} height={height} focused={!!flash && b.id===focus?.block}/>)}
        </div>
        {point && <i data-focus-anchor="" style={{position:'absolute',top:`${point[1]}%`,left:`${point[0]}%`}}/>}
        {focused && focused.map((b,i)=><div className="pdf-focus-box" key={i} data-focus-box="" style={rect(b)}/>)}
        {active.map((box,i)=><div key={i} data-pair-active={pair!.id} className="pdf-pair" style={rect(box)}/>)}
        {translated && !!plan.overflow.length && <TranslationLinks plan={plan} data={data} width={w} height={height} active={activePeek} open={setPeek}/>}
        {main && <div className="pdf-overlay" ref={setPlane}/>}
        {spots.map(s=><NotePin key={s.notes[0].id} notes={s.notes} left={s.left} quotes={s.quotes} style={{top:s.top}}
          reportButton={main} onWrite={openNotes} anchor={noteAnchor(s.notes[0])}/>)}
        {activeAdd && <NotePin add notes={[]} left={activeAdd.left} anchor={activeAdd.anchor}
          style={{top:activeAdd.top,[activeAdd.left?'left':'right']:occupied?34:3}} onWrite={openNotes}/>}
        {translated && current && <FigureAdjust data={data} figures={plan.figures} onChange={onChange}
          onNote={box=>openNotes({page:data.page,box})}/>}
      </div>
    </div>;
  }
  return <div className="pdf-page" ref={root} data-pdf-page={data.page}>
    <div className="pdf-spread" data-columns={dual&&columns} style={{width}}>
      {mode!=='replace' && paper(false)}
      {showTranslation && paper(true)}
    </div>
    {showTranslation && !items.some(i=>i.translation || i.figure) && <p className="pdf-untranslated">
      {!data.blocks.length?'本页未提取到文字，显示原图。':translating?'正在翻译本页，译文将逐批显示。':'本页暂无译文，可在顶部翻译菜单中选「只翻本页」。'}</p>}
    {showTranslation && activePeek && <TranslationPeek root={root} item={activePeek} close={close}/>}
    {items.some(m=>m.scene) && <aside className="pdf-extras" aria-label="本页演示">
      {items.map(mark=>{
        if (!mark.scene) return null;
        const block=mark.block && blocks.get(mark.block);
        const box=mark.box || (block && block.box);
        return <section key={mark.id} className="pdf-entry" data-mark={mark.id}>
          {current && <PageScene scene={mark.scene} id={mark.id} dark={layer.theme==='dark'} plane={plane} position={box?rect(box):undefined}/>}
        </section>;
      })}
    </aside>}
  </div>;
}

export const ReaderPage=memo(function ReaderPage(props:Props) {
  const {book,page}=props;
  const [data,setData]=useState<PdfPage>();
  const [error,setError]=useState(false);
  const [scan,setScan]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const life=new AbortController(), signal=life.signal;
    setError(false);
    async function load() {
      try {
        const value=await detailedPage(book,page);
        if (!signal.aborted) {setData(value);setScan(false);}
      } catch {
        if (signal.aborted) return;
        try {
          const preview=document.createElement('canvas');
          await book.render(page,preview,{width:600,signal});
          if (!signal.aborted) {setData({page,width:preview.width,height:preview.height,blocks:[]});setScan(true);}
        } catch { if (!signal.aborted) setError(true); }
      }
    }
    // 先读落点，预读相邻页的任务在离开窗口时可以直接取消。
    const timer=setTimeout(load,props.current?0:80);
    return ()=>{clearTimeout(timer);life.abort();};
  },[book,page,retry]);
  return <article data-reader-page={page} aria-busy={!data && !error || undefined} aria-label={`第 ${page} 页，共 ${book.pages} 页`}
    style={data?undefined:{height:props.placeholder}}>
    {error || scan ? <div className="pdf-status" role="alert">{error?`第 ${page} 页加载失败。`:'文字加载失败，暂时显示原图。'}<button onClick={()=>setRetry(n=>n+1)}>重试</button></div>:null}
    {data ? <ReaderSheet {...props} data={data}/> : !error && <div className="pdf-wait" role="status">正在读取第 {page} 页…</div>}
    <div className="pdf-folio" aria-hidden="true">{page} / {book.pages}</div>
  </article>;
});
