import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, GripVertical, NotebookPen, Quote } from 'lucide-react';
import { detailedPage, type PdfBook } from '@/core/pdf/document';
import type { PdfFocus, PdfLayer, PdfPatch } from '@/core/pdf/types';
import type { NoteAnchor } from '@/core/pdf/notebook';
import { sentencesFor } from '@/core/pdf/sentences';
import { flowText } from '@/core/pdf/flow';
import { hasChanges } from '@/core/pdf/refinePlan';
import { locationText } from '@/shared/locationText';
import { ReaderControls } from './ReaderControls';
import { FlowReader } from './FlowReader';
import { Contents, useFlowIndex, useTypesetting, type ArticlePages } from './FlowSettings';
import type { Translation } from './useTranslation';
import type { RefinementControl } from './useRefinement';
import { ReaderPage } from './ReaderPage';
import { useSheetScroll } from './useSheetScroll';
import { Notebook, useNotebook } from './Notebook';
import { NoteContext, useNoteWindow } from './NoteWindow';
import { hasCard, type EditCard } from './studyAnchors';
import { ExportDialog } from './ExportDialog';
import './reader.css';
import './article.css';
import './study.css';

export interface ReaderProps {
  book: PdfBook; title: string; page: number; layer: PdfLayer; paused: boolean; focus?: PdfFocus; translation: Translation;
  translationOptions: number;
  editCard?: EditCard;
  refinement: RefinementControl;
  onPage: (page:number)=>void; onToggle: ()=>void; onChange:(patch:PdfPatch)=>void;
  onOriginal: ()=>void; onQuote:(text:string,page:number,block?:string)=>void; onCapture:(page:number)=>void;
}
export type Destination=Omit<PdfFocus,'nonce'> & {mark?:string};
export type SheetMode='original'|'beside'|'replace';
export type Mode=SheetMode|'web'|'flow'|'reading';
export type Zoom=number|'fit'|'auto';

export function Reader(props: ReaderProps) {
  return <BookReader key={props.book.key} {...props}/>;
}

function preferences(key:string) {
  try {
    const {ratio,zoom,original,view,outline}=JSON.parse(localStorage.getItem('pdf-view:'+key)||'{}');
    const mode:Mode|undefined=['web','flow','reading','beside','replace','original'].includes(view)?view:original?'original':undefined;
    return {ratio: Number.isInteger(ratio)&&ratio>=25&&ratio<=75?ratio:50,mode,outline:typeof outline==='boolean'?outline:undefined,
      zoom:(typeof zoom==='number' && zoom>=.25 && zoom<=4 || zoom==='fit' ? zoom:'auto') as Zoom};
  } catch {return {ratio:50,zoom:'auto' as Zoom};}
}

export function selectedPdfText(): NoteAnchor|undefined {
  const sel=document.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return;
  const range=sel.getRangeAt(0);
  const parent=(n:Node)=>n instanceof Element?n:n.parentElement;
  const start=parent(range.startContainer),end=parent(range.endContainer);
  const sheet=start?.closest<HTMLElement>('[data-pdf-sheet], [data-peek-text], [data-flow-text]');
  const run=start?.closest<HTMLElement>('[data-flow-run]');
  const page=Number(run?.dataset.runPage || sheet?.closest<HTMLElement>('[data-pdf-page]')?.dataset.pdfPage);
  if (!sheet || !page || !end || !sheet.contains(end) || start?.closest('.study-inline') || end.closest('.study-inline')) return;
  const equation=start?.closest('.yz-equation,.yz-script');
  // Edge 的 MathML 选区会把每个符号分成一行。段内选词仍沿用浏览器的原选区。
  const quote=equation?.contains(end) ? range.toString().trim() : sel.toString().trim();
  if (!quote) return;
  const source=start?.closest<HTMLElement>('[data-block], [data-linked]');
  const same=source && source.contains(end);
  const first=source?.dataset.block || source?.dataset.linked;
  const last=end.closest<HTMLElement>('[data-block], [data-linked]');
  const block=same || (run && first===(last?.dataset.block || last?.dataset.linked)) ? first:undefined;
  const sentence=same && block?source.dataset.sentence:undefined;
  if (sheet.hasAttribute('data-peek-text')) {
    const box=sheet.dataset.peekBox?.split(',').map(Number);
    return {page,quote,block,sentence,box:box && box[0]>=0 && box[1]>=0 && box[0]+box[2]<=100 && box[1]+box[3]<=100?box:undefined};
  }
  if (sheet.hasAttribute('data-flow-text')) {
    const rect=run && (run.closest('.flow-table')?same:run.closest('[data-web=true]'))?run.dataset.runBox?.split(',').map(Number):undefined;
    if (rect?.length===4 && rect.every(Number.isFinite) && rect[0]>=0 && rect[1]>=0 && rect[2]>0 && rect[3]>0 &&
        rect[0]+rect[2]<=100 && rect[1]+rect[3]<=100) return {page,quote,block,sentence,box:rect};
    return {page,quote,block,sentence};
  }
  const r=range.getBoundingClientRect(),s=sheet.getBoundingClientRect();
  const x=Math.max(0,100*(r.x-s.x)/s.width), y=Math.max(0,100*(r.y-s.y)/s.height);
  const w=Math.min(100-x,100*r.width/s.width),h=Math.min(100-y,100*r.height/s.height);
  const box=sheet.hasAttribute('data-pdf-sheet') && w>0 && h>0 ? [x,y,w,h]:undefined;
  return {page,quote,block,sentence,box};
}

function BookReader(props: ReaderProps) {
  const {book,page,focus,layer,paused,onPage,onToggle,onChange,onQuote}=props;
  const prefs=useMemo(()=>preferences(book.key),[book.key]);
  const [target,setTarget]=useState<Destination>();
  const [zoom,setZoom]=useState<Zoom>(prefs.zoom);
  const [ratio,setRatio]=useState<number>(prefs.ratio);
  const [view,setView]=useState<Mode|undefined>(prefs.mode);
  const [outline,toggleOutline]=useState<boolean|undefined>(prefs.outline);
  const [activeBlock,setActiveBlock]=useState<string>();
  const [returnTo,setReturn]=useState<{mode:Mode;to:Destination}>();
  const typesetting=useTypesetting();
  const [wide,setWide]=useState(()=>window.innerWidth>=1000);
  useEffect(()=>{
    const media=matchMedia('(min-width: 1000px)');
    const resize=()=>setWide(media.matches);
    media.addEventListener('change',resize);return ()=>media.removeEventListener('change',resize);
  },[]);
  const [selection,setSelection]=useState<NoteAnchor>();
  const toolbar=useRef<HTMLDivElement>(null);
  const [dialog,setDialog]=useState<'notes'|'export'|number>();
  const viewport=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const el=toolbar.current;
    if (!el) return;
    const place=()=>{
      const sel=document.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) return;
      const r=sel.getRangeAt(0).getBoundingClientRect();
      const min=viewport.current?.getBoundingClientRect().top ?? 8;
      const above=r.top-el.offsetHeight-9;
      const y=above>=min ? above:r.bottom+9;
      const x=Math.max(8,Math.min(innerWidth-el.offsetWidth-8,(r.left+r.right-el.offsetWidth)/2));
      Object.assign(el.style,{left:`${x}px`,top:`${Math.max(min,Math.min(y,innerHeight-el.offsetHeight-8))}px`,bottom:'auto',transform:'none'});
    };
    place();window.addEventListener('resize',place);document.addEventListener('scroll',place,true);
    return ()=>{window.removeEventListener('resize',place);document.removeEventListener('scroll',place,true);};
  },[selection,dialog]);
  const notebook=useNotebook(book.key);
  const {popup,controls,editing}=useNoteWindow();
  const openNotes=useCallback((n?:number|NoteAnchor)=>{
    if (n && typeof n==='object') {
      const at=document.activeElement?.getBoundingClientRect() ?? {left:innerWidth/2,right:innerWidth/2,top:innerHeight/3,bottom:innerHeight/3};
      controls.open({anchor:n,ids:[],at,writing:true},true);
    } else setDialog(n ?? 'notes');
  },[controls]);
  const [available,setAvailable]=useState(0);
  const track=useRef<HTMLDivElement>(null);
  const [{natural,aspect},setPaper]=useState({natural:816,aspect:792/612});
  const [height,setHeight]=useState(0);
  const translated=layer.items.some(m=>m.translation);
  const mode:Mode=paused?'original':(view==='replace'||view==='beside') ? (layer.layout==='replace'?'replace':'beside') : view ??
    (translated ? layer.layout==='replace'?'replace':'beside' : layer.items.some(m=>m.figure)?'beside':'original');
  const flow=mode==='web' || mode==='flow' || mode==='reading';
  const [article,setArticle]=useState<ArticlePages>([]);
  const pages=mode==='web'?article:undefined;
  const adjusted=useMemo(()=>Array.from(props.refinement.edits.values()).some(hasChanges),[props.refinement.edits]);
  const index=useFlowIndex(book,flow,article,mode==='web' || adjusted);
  const heading=pages?.[0]?.blocks?.find(b=>b.kind==='title');
  const displayTitle=heading?flowText(heading.runs,false):/^\s*(?:\.pdf)?\s*$/i.test(props.title)?'PDF 文档':props.title;
  const showOutline=outline ?? wide;
  const [floating,setFloating]=useState(false);
  const directory=wide?showOutline:floating;
  const columns=mode==='beside' && available>=646;
  const leaf=columns ? (available-22)/2 : available;
  const scale=typeof zoom==='number'?zoom:Math.max(.01,Math.min(zoom==='fit'?Infinity:1,leaf/natural));
  const width=Math.max(1,Math.floor(natural*scale)*(columns?2:1)+(columns?22:0));
  const theme=paused?'paper':layer.theme;
  const jumping=useRef(false);
  const spread=useSheetScroll({viewport,track,jumping,page,count:book.pages,target,mode,onPage:move,
    width:available?width:0,height,aspect,columns,ratio});
  function choose(value:Mode) {
    setReturn(undefined);setFloating(false);
    setView(value);
    if (value==='beside' || value==='replace') onChange({layout:value});
    if (paused && value!=='original') onToggle();
    if (value===returnTo?.mode && returnTo.to.page===page) setTarget({...returnTo.to});
    else if (value!==mode) setTarget(flow || value==='flow' || value==='reading' || value==='web'?{page}:undefined);
  }
  function go(to:Destination) {
    if (to.page<1 || to.page>book.pages) return;
    setFloating(false);
    const mark=to.mark && layer.items.find(m=>m.id===to.mark);
    const reflow=to.reflow || mark && (mark.style || mark.content) && !(mark.translation || mark.scene || mark.figure);
    if (paused && mark && !reflow && !mark.figure) onToggle();
    if (reflow) {
      if (!flow) choose(translated?'flow':'web');
    } else if (mark && (mark.figure || mark.scene)) choose(mark.figure?'beside':'original');
    else if (to.translated || mark && mark.translation) {
      if (mode==='original' || mode==='web') setView(layer.layout==='replace'?'replace':'beside');
    } else if ((to.query && !to.sentence || to.box && !to.block) && mode==='replace') setView('original');
    else if (to.query && mode==='reading' && !to.sentence) setView('flow');
    setTarget({...to});
    if (to.page!==page) onPage(to.page);
  }
  function locate(to:Destination) {
    const figure=to.mark && layer.items.some(m=>m.id===to.mark && m.figure);
    choose(to.translated?'replace':figure?'beside':'original');
    setReturn({mode,to:to.translated?{page:to.page}:to});setTarget({...to});onPage(to.page);
  }
  function move(n:number) { setTarget(undefined);onPage(n); }
  function directoryToggle() { if (wide) toggleOutline(!showOutline);else setFloating(!floating); }
  useEffect(()=>{
    const save=()=>{
      try { localStorage.setItem('pdf-view:'+book.key,JSON.stringify({ratio,zoom,view:returnTo?.mode ?? view,outline})); } catch { /* 仍可在本次打开时调整。 */ }
    };
    const timer=setTimeout(save,120);
    window.addEventListener('pagehide',save);
    return ()=>{clearTimeout(timer);window.removeEventListener('pagehide',save);};
  },[book,ratio,zoom,view,outline,returnTo]);
  useLayoutEffect(()=>{
    const el=viewport.current!;
    const resize=()=>{
      const css=getComputedStyle(el);
      setAvailable(Math.max(1,el.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)));
      setHeight(el.clientHeight);
    };
    const observer=new ResizeObserver(resize);resize();observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  // 用打开时的纸张设定统一页宽和未读页比例，不随横竖版交替重算整条滚动范围。
  const initialPage=useRef(page);
  useEffect(()=>{
    let live=true;
    void book.page(initialPage.current).then(p=>{
      if (live) setPaper({natural:Math.min(5000,Math.max(110,p.width*96/72)),aspect:p.height/p.width});
    },()=>{});
    return ()=>{live=false;};
  },[book]);
  useEffect(()=>{ if (paused) setTarget(undefined); },[paused]);
  useEffect(()=>{ if (focus) go(focus); },[focus?.nonce]);
  useEffect(()=>{
    function turn(e:KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing || document.querySelector('dialog[open]')) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable], [data-scene], [data-reader-panel], [data-translation-peek], [data-note-window], [role=separator]')) return;
      if (flow && (e.key==='ArrowLeft' || e.key==='ArrowRight') && e.target instanceof Element) {
        const scrollable=e.target.closest('.yz-equation,.yz-inline,.yz-script,.flow-table');
        if (scrollable && scrollable.scrollWidth>scrollable.clientWidth) return;
      }
      if (e.key==='Escape' && floating) {setFloating(false);return;}
      if (!flow && (e.key==='Home' || e.key==='End')) {
        const el=viewport.current!;
        e.preventDefault();el.scrollTop=e.key==='End'?el.scrollHeight:0;return;
      }
      if (flow && (e.key==='PageDown' || e.key==='PageUp')) {
        e.preventDefault();viewport.current?.scrollBy(0,viewport.current.clientHeight*(e.key==='PageDown'?.88:-.88));return;
      }
      const step=e.key==='ArrowRight'||e.key==='PageDown'?1:e.key==='ArrowLeft'||e.key==='PageUp'?-1:0;
      if (step) {e.preventDefault();go({page:page+step});}
    }
    const selected=()=>setSelection(selectedPdfText());
    document.addEventListener('selectionchange',selected);window.addEventListener('keydown',turn);
    return ()=>{document.removeEventListener('selectionchange',selected);window.removeEventListener('keydown',turn);};
  },[page,book,flow,floating,mode]);

  function split(value:number) {setRatio(Math.min(75,Math.max(25,Math.round(value))));}
  function actOnSelection(write:boolean) {
    if (!selection?.quote) return;
    if (write) {
      const sel=document.getSelection();
      const at=sel?.rangeCount?sel.getRangeAt(0).getBoundingClientRect():undefined;
      void anchorForSelection(book,selection).then(anchor=>{
        if (at) controls.open({at,anchor,ids:[],writing:true},true);else openNotes(anchor);
      });
    }
    else onQuote(selection.quote,selection.page,selection.sentence || selection.block);
    document.getSelection()?.removeAllRanges();setSelection(undefined);
  }
  const count=notebook.notes.length+layer.items.filter(hasCard).length;
  return <NoteContext.Provider value={controls}><div className="pdf-reader" lang="zh-CN" data-reader="" data-theme={theme} data-layout={mode} data-paused={paused}>
    <ReaderControls {...props} title={displayTitle} article={pages} mode={mode} choose={choose} zoom={zoom} scale={scale} setZoom={setZoom} go={go}
      outline={directory} toggleOutline={directoryToggle} typesetting={typesetting}
      openNotes={openNotes} notesCount={count} openExport={()=>notebook.error?openNotes():setDialog('export')} busy={notebook.loading || !props.refinement.sheetReady}/>
    {returnTo && !flow && <div className="flow-return"><button onClick={()=>{
      choose(returnTo.mode);setTarget({...returnTo.to});onPage(returnTo.to.page);
    }}><ChevronLeft/>{returnTo.mode==='web'?'返回网页阅读':'返回精读位置'}</button><span>{mode==='replace'?'查看译文':'核对原文'} · 第 {returnTo.to.page} 页</span></div>}
    {mode==='beside' && <div className="pdf-comparison" aria-label="对照分栏">
      <button data-hide="original" onClick={()=>choose('replace')}><ChevronLeft/>收起原文</button>
      {columns && <span>{ratio} : {100-ratio}</span>}
      <button data-hide="translation" onClick={()=>choose('original')}>收起译文<ChevronRight/></button>
    </div>}
    <div className="pdf-workspace">
    {flow && directory && <>
      {!wide && <button className="flow-scrim" aria-label="关闭目录" onClick={directoryToggle}/>}
      <Contents book={book} index={index} page={page} go={go} activeBlock={activeBlock} close={directoryToggle}/>
    </>}
    <main className={`pdf-viewport${flow?' flow-view':''}`} tabIndex={0} ref={viewport} aria-label="连续阅读">
      {flow ? <FlowReader edits={props.refinement.edits} book={book} page={page} items={layer.items} web={mode==='web'} onArticle={setArticle}
        only={mode==='reading'} notes={notebook.notes} index={index}
        viewport={viewport} style={typesetting.style} onPage={move} target={target} openNotes={openNotes} go={go} locate={locate} section={setActiveBlock}/>
        : !!available && <div className="pdf-track" ref={track} style={{width,'--view-height':`${height}px`} as React.CSSProperties}>
        {columns && <div className="pdf-split-anchor"><div tabIndex={0} role="separator" className="pdf-divider" title="拖动调整宽度，双击平分"
          aria-label="原文宽度" aria-valuemin={25} aria-valuemax={75} aria-valuenow={ratio} aria-orientation="vertical"
          style={{left:(width-22)*ratio/100}} onDoubleClick={()=>split(50)}
          onPointerDown={e=>{if (!e.button) {jumping.current=true;e.currentTarget.setPointerCapture(e.pointerId);}}}
          onLostPointerCapture={()=>{jumping.current=false;}}
          onPointerMove={e=>{ if (e.currentTarget.hasPointerCapture(e.pointerId)) split((e.clientX-track.current!.getBoundingClientRect().left-11)*100/(width-22)); }}
          onKeyDown={e=>{ if (e.key==='Enter') split(50);else if (['ArrowLeft','ArrowRight'].includes(e.key)) split(ratio+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?5:1));else return;e.preventDefault(); }}>
          <GripVertical/></div></div>}
        {spread.before>0 && <div aria-hidden="true" style={{height:spread.before}}/>}
        {spread.pages.map(({n,placeholder})=><ReaderPage key={n} page={n} book={book} layer={layer} paused={paused} mode={mode}
          width={width} columns={columns} placeholder={placeholder} ratio={ratio} current={page===n} notes={notebook.notes} openNotes={openNotes} onChange={onChange}
          translating={props.translation.running && props.translation.status?.progress?.page===n}
          target={target?.page===n && page===n?target:undefined}/>)}
        {spread.after>0 && <div aria-hidden="true" style={{height:spread.after}}/>}
      </div>}
    </main>
    </div>
    {selection && !dialog && <div className="pdf-quote" ref={toolbar} onMouseDown={e=>e.preventDefault()}>
      {!popup?.writing && <button data-action="write-note" onClick={()=>actOnSelection(true)}><NotebookPen/>写笔记</button>}
      <button data-action="quote" onClick={()=>actOnSelection(false)}><Quote/>引用到侧栏</button>
    </div>}
    {popup && <Notebook key={popup.key} popup={popup} notebook={notebook} book={book} items={layer.items} page={popup.anchor.page}
      request={popup.writing?popup.anchor:undefined} close={controls.close} go={go} editing={editing} editCard={props.editCard} quote={onQuote}/>}
    {dialog && dialog!=='export' && <Notebook notebook={notebook} book={book} items={layer.items} page={typeof dialog==='number'?dialog:page}
      atPage={typeof dialog==='number'?dialog:undefined} editCard={props.editCard} close={()=>setDialog(undefined)} go={go}/>}
    {dialog==='export' && <ExportDialog edits={props.refinement.edits} book={book} title={props.title} page={page} items={layer.items} notes={notebook.notes}
      mode={mode} close={()=>setDialog(undefined)}/>}
  </div></NoteContext.Provider>;
}

export async function anchorForSelection(book:PdfBook, anchor:NoteAnchor) {
  if (anchor.block && !anchor.sentence && anchor.quote) {
    const data=await detailedPage(book,anchor.page).catch(()=>undefined);
    const block=data?.blocks.find(b=>b.id===anchor.block) ?? data?.legacyBlocks?.find(b=>b.id===anchor.block);
    const text=locationText(anchor.quote);
    if (block && text) {
      const candidates=sentencesFor(block).filter(s=>s.reliable && locationText(s.text).includes(text));
      if (candidates.length===1) return {...anchor,sentence:candidates[0].id};
    }
  }
  return anchor;
}
