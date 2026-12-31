import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Download, X } from 'lucide-react';
import { Brand } from '@/app/components/ui';
import { getDocument } from '@/core/storage/db';
import { fetchResource } from '@/core/browser/fetch';
import { fileAccess, pageAccess } from '@/core/browser/pageAccess';
import { toTabRef } from '@/core/browser/tabs';
import { errorMessage } from '@/core/util/async';
import { loadSettings } from '@/shared/settings';
import { selectionQuote } from '@/shared/selection';
import type { PendingAction } from '@/shared/types';
import { readLocalPdf, checkLocalAccess } from '@/core/pdf/source';
import { openPdf, type PdfBook } from '@/core/pdf/document';
import { readPdfLayer, changePdfLayer } from '@/core/pdf/layers';
import { readerTicket, ticketName, initialData, readerChannel, changesChannel, notifyPdf, type ReaderTicket, type ReaderState } from '@/core/pdf/session';
import type { PdfFocus, PdfLayer, PdfPatch } from '@/core/pdf/types';
import { Reader, selectedPdfText } from './Reader';
import { NoteConflict } from '@/core/pdf/notebook';
import { sameCard, type EditCard } from './studyAnchors';
import { useTranslation } from './useTranslation';
import { useRefinement } from './useRefinement';
import './entry.css';
import './refinement.css';

interface Opened {ticket:ReaderTicket;book:PdfBook;data:Blob;layer:PdfLayer;page:number}
const root = createRoot(document.getElementById('root')!);
const progressKey = (key:string) => 'pdf-progress:'+key;

async function load(ticket:ReaderTicket, retry:boolean):Promise<Opened> {
  if (ticket.original?.startsWith('file:')) await checkLocalAccess();
  let data = retry ? undefined : await initialData(ticket);
  if (!data) {
    if (ticket.attachment) data = (await getDocument(ticket.attachment))?.pdf;
    else if (ticket.original?.startsWith('file:')) data = await readLocalPdf(ticket.original);
    else if (ticket.original && /^https?:/.test(ticket.original)) {
      // 重载后缺少在线 PDF 原件时，只有用户点击「重新读取」才会再次下载。
      if (!retry) throw new Error('本机未保留这份在线 PDF。点「重新读取」将以未登录方式从原网站获取副本。');
      const url = new URL(ticket.original);
      if ((await loadSettings()).tools.disabled.includes('fetch_url') || (pageAccess(url.href).network === 'never' && fileAccess(url,true) !== 'auto')) {
        throw new Error('请点「返回原文件」，或在侧栏用回形针添加 PDF。');
      }
      url.hash = '';
      const file = await fetchResource(url.href,{page:true});
      data = new Blob([file.data],{type:'application/pdf'});
    }
  }
  if (!data) throw new Error('未找到 PDF 原件。');
  const book = await openPdf(await data.arrayBuffer());
  try {
    if (book.key !== ticket.key) throw new Error('PDF 原件内容已更新。');
    const layer = await readPdfLayer(book.key);
    let progress = 0;
    try { progress = Number(localStorage.getItem(progressKey(book.key))); } catch { /* 无本地存储也可阅读。 */ }
    const candidate = ticket.page || progress;
    const page = Number.isSafeInteger(candidate) && candidate>0 && candidate<=book.pages ? candidate : 1;
    return {book,layer,data,ticket,page};
  } catch (err) { book.close(); throw err; }
}

function original(ticket:ReaderTicket,page:number,data?:Blob) {
  if (ticket.original) {
    const url = new URL(ticket.original);
    if (!['https:','http:','file:'].includes(url.protocol)) return;
    if (page && (!url.hash || /^#page=\d+(&|$)/i.test(url.hash))) url.hash = 'page='+page+url.hash.replace(/^#page=\d+/i,'');
    void chrome.tabs.update(ticket.tabId,{url:url.href});
  } else if (data) {
    const a = document.createElement('a');
    a.download = ticket.title.endsWith('.pdf') ? ticket.title : '文档.pdf';
    a.href = URL.createObjectURL(data); a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
}

function Capture({book,page:initial,close}:{book:PdfBook;page:number;close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page,setPage] = useState(initial);
  const [draft,setDraft] = useState(String(initial));
  const [zoom,setZoom] = useState(false);
  const [image,setImage] = useState<{page:number;url?:string}>();
  const current = image?.page === page ? image : undefined;
  useEffect(()=>{
    const el = dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    const canvas = document.createElement('canvas'), life = new AbortController();
    let url = '';
    void book.render(page,canvas,{width:1900,signal:life.signal}).then(()=>canvas.toBlob(blob=>{
      if (life.signal.aborted) return;
      if (blob) url = URL.createObjectURL(blob);
      setImage({page,url});
      canvas.width=canvas.height=0;
    },'image/png')).catch(()=>{ if (!life.signal.aborted) setImage({page}); });
    return ()=>{ life.abort(); if (url) URL.revokeObjectURL(url); };
  },[book,page]);
  function apply() {
    const n = Number(draft);
    if (!Number.isInteger(n) || n < 1 || n > book.pages) { setDraft(String(page)); return; }
    if (n !== page) { setZoom(false); setImage(undefined); setPage(n); }
    setDraft(String(n));
  }
  return <dialog ref={dialog} className="pdf-capture" aria-label="原页截图" onCancel={close} onClick={e=>{ if (e.target === dialog.current) close(); }}>
    <div><header>原图 <label><input aria-label="截图页码" inputMode="numeric" value={draft} onChange={e=>setDraft(e.target.value)}
      onKeyDown={e=>{ if (e.key === 'Enter') e.currentTarget.blur(); }} onFocus={e=>e.target.select()} onBlur={apply}/> / {book.pages}</label>
      <span>仅在本机预览</span>{current?.url && draft === String(page) && <a href={current.url} download={`第${page}页.png`}><Download size={16}/>保存 PNG</a>}
      <button type="button" aria-label="关闭截图" onClick={close}><X size={18}/></button></header>
      {current?.url ? <div className="pdf-preview"><button aria-label={zoom ? '适合窗口' : '放大查看'} onClick={()=>setZoom(!zoom)} aria-pressed={zoom}>
        <img src={current.url} alt={`第 ${page} 页截图`}/></button></div> : <p>{current?'本页截图失败。':'正在渲染原页…'}</p>}
    </div></dialog>;
}

function Reading({file}:{file:Opened}) {
  const {book,ticket,data} = file;
  const [page,setPage] = useState(file.page);
  const [focus,setFocus] = useState(ticket.focus);
  const [paused,setPaused] = useState(false);
  const [layer,setLayer] = useState(file.layer);
  const [pendingLayout,setPendingLayout] = useState<PdfPatch>();
  const [notice,setNotice] = useState('');
  const [capture,setCapture] = useState<number>();
  const [translationOptions,openTranslationOptions] = useState(ticket.translationOptions ? 1 : 0);
  const state = useRef({page,paused,layer});
  state.current.page = page; state.current.paused = paused;
  const queue = useRef(Promise.resolve());
  function update(next:PdfLayer) {
    if (next.revision < state.current.layer.revision) return;
    state.current.layer = next; setLayer(next);
    if (!next.items.length && next.theme === 'paper') setPaused(false);
  }
  // 所有写入共用一个队列，翻译在事务完成后更新保存进度。
  function commit(patch:PdfPatch,check?:()=>Promise<void>) {
    const result = queue.current.then(async()=>{
      // 只在轮到这次切换时判重，点击时上一笔布局可能尚未保存。
      if (patch.layout === state.current.layer.layout && Object.keys(patch).length === 1) return state.current.layer;
      const live = await chrome.tabs.get(ticket.tabId);
      if (live.url !== location.href || live.pendingUrl) throw new Error('阅读页已关闭或跳转。');
      if (live.incognito) throw new Error('隐私窗口不保存 PDF 改动。');
      const next = await changePdfLayer(book,state.current.layer.revision,patch,check);
      update(next); notifyPdf(book.key);
      return next;
    });
    queue.current = result.then(()=>{},()=>readPdfLayer(book.key).then(update).catch(()=>{}));
    return result;
  }
  // 精排后的显示稿可能与原组不同，编辑时只核对、回写卡片字段。
  const editCard:EditCard=async(mark,changes)=>{
    const {group,id,page}=mark;
    await commit({group,items:[{id,page,...changes}]},async()=>{
      if (!state.current.layer.items.some(m=>sameCard(mark,m))) throw new NoteConflict();
    });
  };
  function change(patch:PdfPatch) {
    void commit(patch).catch(error=>setNotice(errorMessage(error)));
    if (patch.layout) {
      // 只预览最后一次选择；该笔保存或失败回读完成后，继续跟随其他标签和页舟的改动。
      setPendingLayout(patch);
      void queue.current.then(()=>setPendingLayout(current=>current===patch ? undefined : current));
    }
  }
  const translation=useTranslation(book,ticket,layer,()=>state.current.layer,commit);
  const refinement=useRefinement(book,ticket,layer,()=>state.current.layer);
  const displayed=!pendingLayout && refinement.printed===layer.items ? layer :
    {...layer,layout:pendingLayout?.layout ?? layer.layout,items:refinement.printed};
  useEffect(()=>{
    const channel = readerChannel(ticket.id), sync = changesChannel(book.key);
    const count = () => state.current.layer.items.length + Number(state.current.layer.theme !== 'paper');
    channel.onmessage = ({data:msg})=>{
      const {request,action} = msg || {};
      if (!request || !['status','selection','toggle','blob','focus','translationOptions'].includes(action)) return;
      if (action === 'translationOptions') openTranslationOptions(n=>n+1);
      if (action === 'blob') { channel.postMessage({reply:request,result:data}); return; }
      if (action === 'toggle') {
        state.current.paused = !state.current.paused;
        setPaused(state.current.paused);
      }
      if (action === 'focus') {
        const target = msg.focus as PdfFocus;
        if (!target || !Number.isInteger(target.page) || target.page<1 || target.page>book.pages) { channel.postMessage({reply:request,error:true}); return; }
        setPage(target.page); setFocus({...target,nonce:performance.now()});
      }
      const current:ReaderState = {page:state.current.page,paused:state.current.paused,count:count()};
      if (action === 'selection') {
        const selection = selectedPdfText();
        if (selection?.quote) {
          current.page = selection.page;
          current.selection = selection.quote.slice(0,12000);
          current.block = selection.block;
          current.sentence = selection.sentence;
        }
      }
      channel.postMessage({reply:request,result:current});
    };
    sync.onmessage = () => { void readPdfLayer(book.key).then(update).catch(err=>setNotice(errorMessage(err))); };
    void readPdfLayer(book.key).then(update).catch(err=>setNotice(errorMessage(err)));
    return ()=>{ channel.close(); sync.close(); };
  },[book,ticket,data]);
  useEffect(()=>{
    const channel = readerChannel(ticket.id); channel.postMessage({changed:true}); channel.close();
  },[ticket,page,paused,layer]);
  useEffect(()=>{
    try { localStorage.setItem(progressKey(book.key),String(page)); } catch { /* 浏览器可能限制持久存储 */ }
    void chrome.storage.session.set({[ticketName(ticket.id)]:{...ticket,page,focus:undefined,translationOptions:undefined}});
  },[ticket,page,book]);
  useEffect(()=>{
    if (!notice) return;
    const id = setTimeout(()=>setNotice(''),4200);
    return ()=>clearTimeout(id);
  },[notice]);
  async function quote(text:string,n:number,block?:string) {
    const tab = await chrome.tabs.get(ticket.tabId);
    if (tab.url!==location.href || !tab.active) return;
    const id = crypto.randomUUID();
    const action:PendingAction = {id,tabId:ticket.tabId,type:'ask',createdAt:Date.now(),
      quote:{id,title:ticket.title,site:`PDF · 第 ${n} 页`,...selectionQuote(text,null,'',false,{before:`第 ${n} 页${block?' · '+block:''}：`,after:''})}};
    await chrome.storage.session.set({['action-'+tab.windowId]:action});
    setNotice('引用已就绪，可在侧栏提问。');
  }
  return <>
    <Reader book={book} title={ticket.title} page={page} layer={displayed} paused={paused} focus={focus} onPage={setPage} translation={translation} translationOptions={translationOptions}
      refinement={refinement} editCard={editCard} onToggle={()=>setPaused(value=>!value)} onChange={change} onCapture={setCapture} onOriginal={()=>original(ticket,page,data)}
      onQuote={(text,n,block)=>{ void chrome.sidePanel.open({tabId:ticket.tabId}).catch(()=>{}); void quote(text,n,block).catch(()=>setNotice('引用未添加到侧栏。')); }}/>
    {notice && <div className="reader-notice" role="status">{notice}</div>}
    {capture && <Capture book={book} page={capture} close={()=>setCapture(undefined)}/>}
  </>;
}

async function start(retry=false) {
  let ticket:ReaderTicket | undefined;
  root.render(<main className="reader-start"><Brand size={36}/><p>正在打开 PDF…</p></main>);
  try {
    const current = await chrome.tabs.getCurrent();
    if (!current) throw new Error('请从 PDF 标签打开阅读器。');
    if (current.incognito) throw new Error('增强阅读会在本机保存阅读进度，请在普通窗口打开。');
    ticket = await readerTicket(toTabRef(current));
    const file = await load(ticket,retry);
    window.addEventListener('pagehide',event=>{ if (!event.persisted) file.book.close(); });
    document.title = `${ticket.title} · 页舟`;
    root.render(<Reading file={file}/>);
  } catch (error) {
    root.render(<main className="reader-start"><Brand size={36}/><p role="alert">{errorMessage(error)}</p>
      {ticket && <button onClick={()=>void start(true)}>重新读取</button>}
      {ticket?.original && <button onClick={()=>original(ticket!,ticket!.page)}>返回原文件</button>}</main>);
  }
}
void start();
