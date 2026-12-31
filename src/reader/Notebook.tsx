import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, CopyPlus, Pencil, Plus, Quote, Search, Trash2, X } from 'lucide-react';
import type { PdfBook } from '@/core/pdf/document';
import { compactImages } from '@/core/pdf/noteMedia';
import { hasCard, noteAnchor, sameCard, tagOf, tone, type EditCard, type StudyNote } from './studyAnchors';
import { NoteBody } from './NoteBody';
import { NoteEditor, bodyOf, draftFor, labelOf, start, type Draft } from './NoteEditor';
import { NoteIcon, WindowFrame, type NoteWindow } from './NoteWindow';
import { IconButton } from '@/app/components/ui';
import {
  changeNotebook, NOTE_LIMIT, NoteConflict, readNotebook,
  type NoteAnchor, type NoteChange, type PersonalNote,
} from '@/core/pdf/notebook';
import type { PdfMark } from '@/core/pdf/types';
import type { Destination } from './Reader';
import './notebook.css';

type Snapshot = Awaited<ReturnType<typeof readNotebook>>;
type Loaded = Snapshot & { key: string; error?: string };
const message = (error: unknown) => error instanceof Error ? error.message : '本机笔记读写失败。';

export function useNotebook(key: string) {
  const [state, setState] = useState<Loaded>();
  const session = useRef<{ channel?: BroadcastChannel; request: number } | null>(null);
  const accept = useCallback((next: Snapshot) => {
    setState(old => old?.key === key && old.revision > next.revision ? old : { ...next, key });
  }, [key]);
  const reload = useCallback(() => {
    const live = session.current;
    if (!live) return;
    const request = ++live.request;
    void readNotebook(key).then(data => {
      if (session.current === live && request === live.request) accept(data);
    }, error => {
      if (session.current !== live || request !== live.request) return;
      setState(old => ({ ...(old?.key === key ? old : { key, notes: [], revision: -1 }), error: message(error) }));
    });
  }, [key, accept]);
  useEffect(() => {
    const live: NonNullable<typeof session.current> = { request: 0 };
    session.current = live;
    try {
      live.channel = new BroadcastChannel('yezhou-pdf-notes:' + key);
      live.channel.onmessage = reload;
    } catch { /* 无广播时仍可在窗口重新激活时同步。 */ }
    window.addEventListener('focus', reload);
    reload();
    return () => {
      session.current = null;
      live.channel?.close();
      window.removeEventListener('focus', reload);
    };
  }, [key, reload]);
  async function change(input: NoteChange) {
    const live = session.current;
    try {
      const next = await changeNotebook(key, input);
      if (session.current === live && live) {
        accept(next);
        // 笔记已提交，跨页通知只发送重读信号；通知失败时等聚焦后重读。
        try { live.channel?.postMessage(null); } catch { /* 聚焦时重读 */ }
      }
      return next.notes;
    } catch (error) {
      if (session.current === live && error instanceof NoteConflict) reload();
      throw error;
    }
  }
  const current = state?.key === key ? state : undefined;
  return { notes: current?.notes ?? [], loading: !current, error: current?.error, change, reload };
}

type NotebookProps = {
  notebook: ReturnType<typeof useNotebook>;
  book?: PdfBook;
  items: PdfMark[];
  page: number;
  request?: NoteAnchor;
  atPage?: number;
  popup?: NoteWindow;
  editing?: (writing:boolean)=>void;
  editCard?: EditCard;
  quote?: (text:string,page:number,block?:string)=>void;
  close: () => void;
  go: (target: Destination) => void;
};
const batch = 40;
const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');
function destination(n:StudyNote):Destination {
  const {page,block,sentence,box}=n;
  return {page,block,sentence,box,...('group' in n ? {mark:n.id}:{query:n.quote})};
}
function NoteText({note,book}:{note:StudyNote;book?:PdfBook}) {
  const [revealed,reveal]=useState(false);
  const text=bodyOf(note),button='group' in note?note.button:undefined;
  const review=tone(tagOf(note))==='review';
  const split=review?text.trim().indexOf('\n'):-1;
  const answer=split>0?text.trim().slice(split+1).trim():undefined;
  const body=(value:string)=><NoteBody text={value} images={'text' in note?note.images:undefined} book={book}/>;
  return <div data-note-text="" data-note={'group' in note && note.note?note.id:undefined}>
    {('text' in note || note.note) && (answer ? <>
      <div className="study-question">{body(text.trim().slice(0,split))}</div>
      <button data-note-answer="" aria-expanded={revealed} onClick={()=>reveal(!revealed)}>{revealed?'收起答案':'查看答案'}</button>
      {revealed && body(answer)}
    </> : body(text))}
    {button && ('group' in note && note.note ? <details className="study-detail"><summary>{button.label}</summary>
      <div data-button-info={note.id}>{body(button.info)}</div></details> : <div data-button-info={note.id}>
      <strong>{button.label}</strong>
      {review && <button data-note-answer="" aria-expanded={revealed} onClick={()=>reveal(!revealed)}>{revealed?'收起答案':'查看答案'}</button>}
      {(!review || revealed) && body(button.info)}
    </div>)}
  </div>;
}

export function Notebook({ notebook, book, items, page, request, atPage, popup, editing, editCard, quote, close, go }: NotebookProps) {
  const { notes, loading, error, reload, change } = notebook;
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft,setDraft]=useState<Draft|undefined>(()=>request && start(request));
  const [ids,setIds]=useState(()=>popup?.ids ?? []);
  const [attaching,attach]=useState(false);
  const [selected,select]=useState(ids[0]);
  const panel=useRef<HTMLDivElement>(null);
  const [deleting, setDeleting] = useState<PersonalNote>();
  const [discard, setDiscard] = useState<'list' | 'close'>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error>();
  const [query, setQuery] = useState(atPage ? `第 ${atPage} 页` : '');
  // 保存后直接回到该条，而不是把用户丢在很长的列表顶部。
  const [cursor, setCursor] = useState<number | string>(0);
  const rows=useMemo(()=>{
    const all:StudyNote[]=[...notes,...items.filter(hasCard)];
    if (popup) {
      const byId=new Map(all.map(n=>[n.id,n]));
      return ids.flatMap(id=>byId.get(id) ?? []);
    }
    all.sort((a,b)=>a.page-b.page || ('updated' in b?b.updated:0)-('updated' in a?a.updated:0));
    const needle=normalize(query.trim());
    if (!needle) return all;
    const number=Number(/^第?\s*(\d+)\s*页?$/.exec(needle)?.[1]);
    return all.filter(n=>n.page===number || [tagOf(n),bodyOf(n),...('text' in n?[n.quote]:[n.button?.label,n.button?.info])]
      .some(s=>s && normalize(s).includes(needle)));
  },[notes,items,ids,!!popup,query]);
  const index=typeof cursor==='number'?cursor:Math.floor(rows.findIndex(n=>n.id===cursor)/batch);
  const last=Math.ceil(rows.length/batch)-1;
  const current=Math.max(0,Math.min(index,last));
  const active=Math.max(0,rows.findIndex(n=>n.id===selected));
  const row=rows[active];
  const original=draft?.original || deleting,assistant=draft?.assistant;
  const stale=failure instanceof NoteConflict || (!!original && !loading && !error && !notes.some(n=>n.id===original.id && n.updated===original.updated)) ||
    (!!assistant && !items.some(m=>sameCard(m,assistant)));
  const info=assistant && (draft?.button || !assistant.note)?assistant.button:undefined;
  const dirty=!!draft && (draft.text!==(original?.text ?? info?.info ?? assistant?.note ?? '') || draft.tag!==labelOf(draft) || draft.images.length!==(original?.images?.length ?? 0));
  const limit=info && !stale?2000:NOTE_LIMIT;
  const valid=!!draft?.text.trim() && draft.text.length<=limit;
  const locked=busy || attaching;
  const mode=discard?'discard':deleting?'delete':draft?'write':'list';
  useLayoutEffect(()=>editing?.(!!draft || !!deleting),[editing,!!draft,!!deleting]);

  useLayoutEffect(() => {
    if (popup) return;
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  }, []);
  useLayoutEffect(()=>{
    const el=panel.current ?? dialog.current;
    if (!el || popup && mode==='list') return;
    const selector=mode==='write'?'[data-note-editor]':mode==='list'?'[data-note-search]':'[data-note-cancel]';
    const saved=mode==='list' && typeof cursor==='string' && Array.from(el.querySelectorAll<HTMLElement>('[data-note-locate]')).find(b=>b.dataset.noteLocate===cursor);
    (saved || el.querySelector<HTMLElement>(selector))?.focus();
  },[mode,cursor]);

  function list() {
    setDraft(undefined); setDeleting(undefined); setFailure(undefined); setDiscard(undefined);
  }
  function leave(to:'list'|'close') {
    if (locked) return;
    if (popup && !row) to='close';
    if (dirty) setDiscard(to);
    else if (to==='close') close();
    else list();
  }
  function dismiss() {
    if (discard) setDiscard(undefined);
    else leave(deleting?'list':'close');
  }
  function locate(target:Destination) {close();go(target);}
  async function commit(input:NoteChange) {
    if (locked) return;
    setBusy(true);
    try {
      if (assistant && editCard && !stale && draft && input.kind!=='delete') {
        const content=info?{button:{...info,info:draft.text}}:{note:draft.text};
        await editCard(assistant,{...content,tag:draft.tag.trim() || '笔记'});
        setCursor(assistant.id);setQuery('');
      } else {
        const next=await change(input);
        if (input.kind!=='delete') {
          const id=input.kind==='create'?next.at(-1)!.id:input.id;
          setQuery('');setCursor(id);select(id);
          if (popup && !ids.includes(id)) setIds([...ids,id]);
        } else if (popup && rows.length<=1) close();
      }
      list();
    } catch (err) {
      setFailure(err instanceof Error?err:new Error(message(err)));
    } finally {setBusy(false);}
  }
  function save() {
    if (!draft || !valid || discard || locked || !dirty && !stale) return;
    const {anchor,text,original,tag,images}=draft;
    const value={...compactImages(text,images),tag:tag.trim()==='笔记'?'':tag.trim()};
    if (original && !stale) void commit({kind:'edit',id:original.id,updated:original.updated,...value});
    else void commit({kind:'create',anchor,...value});
  }
  const title=draft?assistant?'编辑页舟批注':original?'编辑笔记':'写笔记':deleting?'删除笔记':'笔记';
  function entry(n:StudyNote) {
    const personal='text' in n?n:undefined,ai='group' in n?n:undefined;
    const tag=tagOf(n),{id,page}=n;
    const excerpt=personal?.quote || popup?.quotes?.get(id) || (popup?.ids[0]===id && !n.sentence && n.block && popup.anchor.block===n.block ? popup.anchor.quote:undefined);
    return <article key={id} role={popup?undefined:'listitem'} data-note-id={id} data-note-source={personal?'personal':'assistant'} data-note-page={page} data-tone={tone(tag)}>
      {!popup && <div className="notebook-line">
        <button data-note-locate={id} onClick={()=>locate(destination(n))} aria-label={`定位到第 ${page} 页`}>第 {page} 页<ArrowUpRight/></button>
        <span>{personal?'我':'页舟'} · {tag}</span>
        {ai && editCard && <IconButton data-note-copy="" title="存为我的笔记" onClick={()=>setDraft(start(noteAnchor(n),n,true))}><CopyPlus/></IconButton>}
        {(personal || editCard) && <IconButton data-note-edit={id} title="编辑笔记" onClick={()=>setDraft(draftFor(n))}><Pencil/></IconButton>}
        {personal && <IconButton data-note-delete={id} title="删除笔记" onClick={()=>setDeleting(personal)}><Trash2/></IconButton>}
      </div>}
      <div className="study-scroll" tabIndex={popup?.fixed?0:undefined}>
        {excerpt && <blockquote data-note-quote="" dir="auto">{excerpt}</blockquote>}
        <NoteText note={n} book={book}/>
        {ai?.note && ai.button && editCard && <button data-note-info-edit="" onClick={()=>setDraft({...draftFor(ai),button:true,text:ai.button!.info})}>编辑讲解</button>}
      </div>
      {popup && <footer className="study-actions">
        <button data-note-locate={id} title="回到原文" onClick={()=>locate(destination(n))}>第 {page} 页<ArrowUpRight/></button>
        {quote && <IconButton title="引用笔记文字到侧栏" onClick={()=>quote(bodyOf(n),page,n.sentence || n.block)}><Quote/></IconButton>}
        {personal && <IconButton data-note-delete={id} title="删除笔记" onClick={()=>setDeleting(personal)}><Trash2/></IconButton>}
        {ai && <IconButton data-note-copy="" title="存为我的笔记" onClick={()=>setDraft(start({...noteAnchor(ai),quote:excerpt || undefined},ai,true))}><CopyPlus/></IconButton>}
        {(personal || editCard) && <button data-note-edit={id} onClick={()=>setDraft(draftFor(n))}><Pencil/>编辑</button>}
        <button data-note-new="" title="在此处再记一条" onClick={()=>setDraft(start({...noteAnchor(n),quote:excerpt || undefined}))}><Plus/>新笔记</button>
      </footer>}
    </article>;
  }

  const content=<>
      {!popup && <p className="notebook-hint">个人笔记只保存在本机。引用并发送后，模型才会收到笔记文字。</p>}
      {error && <p role="alert">{error}<button data-note-retry="" onClick={reload}>重新读取</button></p>}
      {stale && <p role="alert" data-note-conflict="">其他窗口已修改或删除这条笔记。{draft && '已保留草稿，可另存为新笔记。'}</p>}
      {failure && !(failure instanceof NoteConflict) && <p role="alert" data-note-error="">{failure.message}</p>}
      {deleting ? <>
        <p>确定删除第 {deleting.page} 页的这条个人笔记吗？</p>
        <p dir="auto" className="notebook-body">{deleting.text}</p>
        <div className="notebook-buttons">
          <button data-note-cancel="" disabled={busy} onClick={list}>取消</button>
          <button data-note-confirm="" disabled={busy || stale} onClick={() => void commit({ kind: 'delete', id: deleting.id, updated: deleting.updated })}>确认删除</button>
        </div>
      </> : draft ? <>
        <strong className="notebook-page">第 {draft.anchor.page} 页{!draft.anchor.quote && !draft.anchor.block && (draft.anchor.box?' · 图文区域':' · 整页')}</strong>
        <NoteEditor book={book} draft={draft} update={setDraft} pending={attach} locked={locked || !!discard} save={()=>{if (!stale) save();}}/>
        {discard ? <div className="notebook-buttons">
          <span role="alert">放弃未保存的内容？</span>
          <button data-note-cancel="" onClick={() => setDiscard(undefined)}>继续写</button>
          <button data-note-discard="" onClick={discard === 'close' ? close : list}>放弃</button>
        </div> : <div className="notebook-buttons">
          <span role={draft.text.length>limit?'alert':undefined}>{attaching?'正在添加图片…':`${draft.text.length} / ${limit}`}</span>
          <button data-note-cancel="" disabled={locked} onClick={()=>leave('list')}>取消</button>
          <button className="pdf-primary" data-note-save="" title={stale?'另存为新笔记':'保存笔记 (Ctrl + Enter)'} disabled={locked || !valid || (!dirty && !stale)}
            onClick={save}>{busy?'保存中…':stale?'另存为新笔记':assistant?'更新批注':'保存'}</button>
        </div>}
      </> : popup ? row?entry(row):<p className="notebook-hint">此处的笔记已移除。</p> : <>
        <label className="notebook-search"><Search/><input data-note-search="" type="search" autoComplete="off" spellCheck={false}
          aria-label="搜索笔记" placeholder="搜索笔记、选文、类别或页码" value={query} maxLength={256}
          onChange={e => { setCursor(0); setQuery(e.target.value); }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && rows.length) locate(destination(rows[current * batch])); }}/></label>
        <p className="notebook-hint" role="status">{loading ? '正在读取笔记…' : rows.length ? `共 ${rows.length} 条` : query.trim() ? '没有匹配的笔记。'
          : !error && '还没有笔记。选中原文后写笔记，或点「记本页」。'}</p>
        <div key={`${current}:${query}`} className="notebook-list" aria-label="笔记列表" role="list">
          {rows.slice(current*batch,(current+1)*batch).map(entry)}
        </div>
        {last > 0 && <nav className="notebook-buttons" aria-label="笔记列表翻页">
          <IconButton title="上一组笔记" disabled={!current} onClick={() => setCursor(current - 1)}><ChevronLeft/></IconButton>
          {current + 1} / {last + 1}
          <IconButton title="下一组笔记" disabled={current === last} onClick={() => setCursor(current + 1)}><ChevronRight/></IconButton>
        </nav>}
      </>}
    </>;
  if (popup) {
    const tag=draft?.tag || (row?tagOf(row):'笔记');
    const header=<>
      <h2 data-tone={tone(tag)}><NoteIcon tag={tag}/><b>{mode==='list'?tag:title}</b></h2>
      {mode==='list' && row && <small>{'group' in row?'页舟':'我'}</small>}
      {mode==='list' && rows.length>1 && <nav aria-label="此处笔记">
        <IconButton title="上一条" onClick={()=>select(rows.at(active-1)!.id)}><ChevronLeft/></IconButton>{active+1}/{rows.length}
        <IconButton title="下一条" data-note-next="" onClick={()=>select(rows[(active+1)%rows.length].id)}><ChevronRight/></IconButton>
      </nav>}
    </>;
    return <WindowFrame popup={popup} header={header} locked={locked} writing={mode!=='list'} close={dismiss}>
      <div ref={panel} className="study-panel" data-view={mode}>{content}</div>
    </WindowFrame>;
  }
  return <dialog ref={dialog} className="pdf-notebook" data-notebook="" aria-label="笔记" onCancel={e=>{
    e.preventDefault();dismiss();
  }} onClick={e=>{if (e.target===dialog.current && !discard) leave('close');}} onKeyDown={e=>{
    if (mode==='list' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='f' && !e.nativeEvent.isComposing) {
      e.preventDefault();dialog.current?.querySelector<HTMLInputElement>('[data-note-search]')?.select();
    }
  }}>
    <div className="notebook-sheet">
      <header className="notebook-bar">
        <h2>{title}</h2>
        {mode==='list' && <button data-note-new="" onClick={()=>setDraft(start({page}))} aria-label={`为第 ${page} 页写笔记`}><Plus/>记本页</button>}
        <IconButton title="关闭笔记" data-note-close="" disabled={locked} onClick={()=>leave('close')}><X/></IconButton>
      </header>
      {content}
    </div>
  </dialog>;
}
