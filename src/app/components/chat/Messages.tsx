import { createContext, memo, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { undoCard, undoDraft, watchUndo } from '@/core/drafts/session';
import { readPosition, savePosition } from '@/core/storage/resume';
import { Markdown, MessageBoundary, QuestionText } from './rich/Markdown';
import { ArrowUpRight, AudioLines, Captions, Check, ChevronDown, CircleAlert, Copy, Download, FileText, Film, Globe, Image as ImageIcon, LoaderCircle, Pencil, RotateCcw, Terminal, Wrench } from 'lucide-react';
import type { ChatMessage, Conversation, GeneratedFile, QuestionVersions, ToolCallRecord, UiSettings } from '@/shared/types';
import { QuestionEdit, VersionPicker, type EditControls } from './QuestionEdit';
import { assistantText } from '@/core/agent/run';
import { hostOf } from '@/core/util/text';
import { resourceAddresses } from '@/core/workbench/resourceAddress';
import { configView } from '@/core/forms/view';
import { Brand, IconButton } from '../ui';
import { storedModelLabel } from '@/shared/settings';
import { QuoteList } from './QuoteList';
import { PageTextCard } from './PageTextCard';
import { pdfAttachment } from '@/core/pdf/address';
import { PdfFileLink } from './PdfAccess';

export const ReuseFile = createContext<((file: GeneratedFile) => void) | null>(null);

function FileDownload({ file }: { file: GeneratedFile }) {
  const reuse = useContext(ReuseFile);
  function download() {
    const url = URL.createObjectURL(file.data);
    const a = document.createElement('a');
    a.href = url; a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const size = file.data.size;
  const Icon = /\.(mp4|mov|mkv|m4v|webm|flv|ts|mpe?g|avi|wmv|ogv|3gp|3g2)$/i.test(file.name) ? Film : /\.(wav|mp3|flac|m4[ab]|mka|og[ag]|opus|aac|aiff?|ac3|wma)$/i.test(file.name) ? AudioLines
    : /\.(srt|vtt)$/i.test(file.name) ? Captions : /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name) ? ImageIcon : FileText;
  return <div className="generated-file">
    <span className="tile"><Icon/></span><span className="grow"><strong>{file.name}</strong>
    <small>{size >= 1048576 ? `${(size / 1048576).toFixed(1)} MB` : size >= 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`} · 本地文件</small></span>
    <span className="file-actions">
      {reuse && <button type="button" className="reuse" aria-label={`继续处理 ${file.name}`} onClick={() => reuse(file)}>继续处理</button>}
      <button type="button" className="line download" aria-label={`下载 ${file.name}`} onClick={download}><Download size={15}/>下载</button>
    </span>
  </div>;
}

function ResourceAddress({ title, site, href }: { title:string; site:string; href?:string }) {
  const [feedback,setFeedback] = useState('');
  async function copy() {
    if (!href) return;
    try { await navigator.clipboard.writeText(href); setFeedback('已复制'); }
    catch { setFeedback('请选中地址复制'); }
    setTimeout(()=>setFeedback(''),1800);
  }
  return <div className="resource-address">
    <div className="split"><b>{title}</b>{href && <button type="button" className="line" onClick={copy}>
      {feedback==='已复制' ? <Check size={14}/> : <Copy size={14}/>}<span aria-live="polite">{feedback || '复制地址'}</span>
    </button>}</div>
    {href ? <code dir="ltr">{href.split(/(?<=[?&])/).map((part,i)=><span key={i}>{part}<wbr/></span>)}</code>
      : <small><bdi>{site}</bdi> · 路径和参数已隐藏</small>}
  </div>;
}

function DraftUndo({ ui, busy }: { ui: NonNullable<ToolCallRecord['ui']>; busy: boolean }) {
  const current = useSyncExternalStore(watchUndo, undoCard);
  const [state, setState] = useState('');
  const [pending, setPending] = useState(false);
  async function undo() {
    setPending(true);
    try { await undoDraft(ui); setState('已撤销并核对原稿'); }
    catch (err) { setState(err instanceof Error ? err.message : '撤销结果待确认。'); }
    finally { setPending(false); }
  }
  return <>
    {current === ui && <button className="secondary" type="button" onClick={undo} disabled={busy || pending}>
      <RotateCcw size={14}/>撤销这次修改
    </button>}
    {(pending || state) && <small className="request-note" role="status">{pending ? '正在核对原稿…' : state}</small>}
  </>;
}

function ToolTrace({ record, trail, busy }: { record: ToolCallRecord; trail: UiSettings['trail']; busy: boolean }) {
  const { label, ui, status, args, error, resultText, resultImages } = record;
  const [override, setOverride] = useState<boolean>();
  const working = status === 'running' || status === 'pending';
  const addresses = resourceAddresses(ui);
  const config = configView(ui);
  const showAddresses = ui?.kind === 'list' && !!addresses?.length && (ui.addressOnly || !!ui.note);
  const expired = ui?.kind === 'list' && ui.temporaryAddresses && !addresses;
  const expandable = ui?.kind!=='list' || !ui.addressOnly || !!addresses;
  const open = expandable && (override ?? (trail === 'expanded' || (trail === 'auto' && (working || showAddresses || (!!addresses && !!error)))));
  let detail = '';
  if (ui?.kind === 'page') detail = ui.matches != null ? `${ui.matches} 处匹配` : ui.range ? `${ui.range[0]}–${ui.range[1]} 字符` : ui.total != null ? `${ui.total.toLocaleString()} 字符` : '';
  if (ui?.kind === 'page' && ui.scope) detail = [ui.scope, detail].filter(Boolean).join(' · ');
  if (ui?.kind === 'list') detail = `${ui.count} ${ui.noun}`;
  if (ui?.kind === 'network') detail = ui.started ? '已启动' : `${ui.count} 条请求${ui.failed ? `，${ui.failed} 条异常` : ''}`;
  if (ui?.kind === 'browser') detail = ui.summary;
  if (ui?.kind === 'text') detail = ui.preview;
  if (ui?.kind === 'form' || ui?.kind === 'draft') detail = ui.summary;
  if (ui?.kind === 'workbench') {
    const completed = ui.pages?.filter(p => p.status === 'done').length;
    detail = [ui.detail, ui.pages ? `${completed}/${ui.pages.length} 页完成` : ui.domChanges && `${ui.domChanges} 项页面操作`,
      ui.files.length && `${ui.files.length} 个文件`].filter(Boolean).join(' · ') || '已完成';
  }
  const outcomes = ui?.kind === 'workbench' ? ui.pages : undefined;
  const title = outcomes ? '处理网页' : label === 'PDF 脚本' ? label : record.name === 'run_script' && (ui?.kind === 'form' || ui?.kind === 'text') ? '网页输入'
    : record.name === 'run_ffmpeg' && args && !args.output ? '探测媒体信息'
    : record.name === 'media_text' && args?.mode === 'speech' ? '语音转文字'
    : record.name === 'list_resources' && args?.source ? '检查点播轨道' : label || record.name;
  if (ui?.kind === 'search') detail = `${ui.provider} · ${ui.results.length} 条`;
  if (resultImages?.length) detail = ui?.kind === 'images' && ui.caption ? ui.caption : `${resultImages.length} 张`;
  const recalled = record.name === 'search_history' || record.name === 'read_history';
  if (recalled && status === 'done') detail = '已查阅';
  const warning = error || outcomes?.some(p => p.status !== 'done') || (ui?.kind==='form' && ui.fields.some(f=>f.warning));
  const trace = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (override && open) trace.current?.scrollIntoView({ block: 'nearest' });
  }, [override, open]);
  const observing = working && ui?.kind === 'network' && !!ui.waitMs;
  const network = ui?.kind === 'network';
  const interactive = !observing && expandable;
  const Label = interactive ? 'button' : 'div';
  return <div className={`trace ${warning ? 'failed' : observing ? 'network-active' : ''}`} ref={trace}>
    <Label className="trace-label" aria-expanded={interactive ? open : undefined} onClick={interactive ? () => setOverride(!open) : undefined}>
      {working ? <LoaderCircle className="spin"/> : warning ? <CircleAlert/> : <Check/>}
      <span className="truncate">{title}</span><small className="grow truncate">{observing ? `观察 ${(ui.waitMs ?? 0) / 1000} 秒` : working ? ui?.kind==='form' ? ui.summary : '执行中' : error && !outcomes ? '未完成' : detail}</small>
      {interactive && <ChevronDown className={open ? 'turn' : ''}/>}
    </Label>
    {observing && <div className="network-wait" role="status">{ui.note}</div>}
    {status === 'done' && ui?.kind === 'list' && (expired || ui.note) && <div className="request-note">{expired ? '历史记录未保存地址。' : ui.note}</div>}
    {status === 'done' && network && record.name === 'inspect_resource' && !open && ui.media && <div className="request-note">{ui.note}</div>}
    {status === 'done' && ui?.kind === 'browser' && !open && ui.action && <div className="request-note">{ui.note}</div>}
    {error && !open && (record.name === 'edit_editor' || record.name === 'read_editor') && <div className="error request-note">{error}</div>}
    {ui?.kind === 'draft' && status === 'done' && ui.applied && <DraftUndo ui={ui} busy={busy}/>}
    {open && !observing && <div className="trace-body">
      {addresses?.map((address,i)=><ResourceAddress key={i} {...address}/>)}
      {outcomes && <div className="page-outcomes">
        {outcomes.map((p, i) => <div key={p.tabId}>
          <div className="split">
            <span className="truncate" title={p.title} dir="auto">{outcomes.some((x,j) => x.title === p.title && j !== i) ? `${i + 1}. ` : ''}{p.title}</span>
            <small className={p.status === 'done' ? '' : 'error'}>{p.status === 'done' ? '已完成' : p.status === 'skipped' ? '已跳过' : '未完成'}</small>
          </div>
          {p.detail && <small dir="auto">{p.detail}</small>}
        </div>)}
      </div>}
      {record.name === 'run_script' && typeof args?.code === 'string' && <><b className="line command"><Terminal size={14}/>JavaScript · 隔离执行</b><pre>{args.code}</pre></>}
      {record.name === 'run_ffmpeg' && <b className="line command"><Terminal size={14}/>{args?.output ? 'FFmpeg · 本地转换' : 'FFprobe · 读取媒体信息'}</b>}
      {!addresses && !expired && !(ui?.kind==='list' && ui.addressOnly) && args && Object.keys(args).length > 0 && record.name !== 'run_script' && <pre>{JSON.stringify(args, null, 2)}</pre>}
      {record.name === 'run_script' && args && Object.keys(args).length > 1 && <pre>{JSON.stringify({ ...args, code: undefined }, null, 2)}</pre>}
      {ui?.kind === 'page' && ui.title && <b>{ui.title}</b>}
      {outcomes ? null : error ? <p className="error">{error}</p> : ui?.kind === 'draft' ? <small>{ui.applied ? '10 分钟内可在这里撤销最近一次修改，继续编辑后撤销入口失效。' : '所需片段只发给本轮主模型。工具记录不保存原稿。'}</small> : network || ui?.kind === 'browser' ? <small>{ui.note}</small> : recalled && !working ? <small>调取的片段只供本轮模型使用，原文保留在历史对话中。</small> : ui?.kind === 'text' ? <small>{ui.preview}</small> : ui?.kind === 'form' ? <div className="form-results">
        {ui.fields.map((item, i) => {
          const diff=config?.rows[i];
          return <div className="split" key={i}><span dir="auto">{item.label}</span>
            {diff ? <span className="config-diff">{diff.before && <><bdi>{diff.before}</bdi> → </>}<b dir="auto">{diff.after}</b>{diff.reading && item.status!=='数值' && <bdi> · {item.status}</bdi>}</span>
              : <small className={item.warning ? 'error' : ''}>{item.status}</small>}</div>;
        })}
        {config?.price && <div className="config-total" dir="auto">{config.price}</div>}
        {ui.note && <small>{ui.note}</small>}
      </div> : !addresses && resultText && <pre>{resultText.slice(0, 2200)}{resultText.length > 2200 ? '…' : ''}</pre>}
      {resultImages?.map((url, i) => <a href={url} download={`页舟-${i+1}.jpg`} key={i} title="下载图片"><img src={url} alt={`截图或图片 ${i+1}`}/></a>)}
    </div>}
    {ui?.kind === 'workbench' && (status === 'done' || status === 'error' && !!ui.files.length) && <>
      {(ui.readingChanges || !!ui.contrastFixes) && <small className="contrast-note">
        {ui.readingChanges && `已调整${ui.readingChanges}。`}{!!ui.contrastFixes && `已按底色校正 ${ui.contrastFixes} 处字色。`}
      </small>}
      {ui.warning && <small className="error">{ui.warning}</small>}
      {ui.files.map(file => <FileDownload key={file.name} file={file}/>)}
    </>}
  </div>;
}

function Sources({ message }: { message: ChatMessage }) {
  const items = new Map<string, string>();
  for (const r of message.rounds || []) for (const t of r.toolCalls) {
    if (t.status !== 'done') continue;
    const ui = t.ui;
    if (ui?.kind === 'search') for (const item of ui.results) items.set(item.url, item.title);
    if (ui?.kind === 'page') {
      if (ui.url) items.set(ui.url, ui.title || ui.url);
      for (const ref of ui.references || []) items.set(ref.url, ref.title);
    }
  }
  const links = [...items].filter(([url]) => /^https?:\/\//i.test(url));
  if (!links.length) return null;
  return <details className="sources"><summary><Globe/>查看来源（{links.length}）<ChevronDown/></summary>
    {links.map(([url, title], i) => <a key={url} target="_blank" rel="noreferrer" href={url} title={url}>
      <span>{i+1}</span><div className="grow"><strong className="truncate">{title}</strong><small className="truncate">{hostOf(url)}</small></div><ArrowUpRight/>
    </a>)}
  </details>;
}

interface BubbleProps {
  message: ChatMessage;
  retry?: () => void;
  trail: UiSettings['trail'];
  busy: boolean;
  edit?: EditControls;
  version?: QuestionVersions;
}

const Bubble = memo(function Bubble({ message: m, retry, trail, busy, edit, version }: BubbleProps) {
  const [copied, setCopied] = useState('');
  const editing = !!edit && edit.id === m.id;
  const user = m.role === 'user';
  const streaming = m.status === 'streaming';
  const text = user ? m.text : assistantText(m);
  const last = m.rounds?.at(-1);
  async function copy() {
    try { await navigator.clipboard.writeText(text || ''); setCopied('已复制'); } catch { setCopied('请手动复制'); }
    setTimeout(() => setCopied(''), 1800);
  }
  return <article className={user ? 'message user' : 'message bot'} data-message={m.id}>
    {user ? <>
      {m.pageText && <PageTextCard page={m.pageText}/>}
      {!!m.quotes?.length && <QuoteList quotes={m.quotes}/>}
      {m.contextTabs?.filter(t => t.tabId !== m.activeTabId || m.mentionedCurrent).map(t => <span className="source-tag truncate" key={t.tabId}>@ {t.title}</span>)}
      {m.attachments?.map(a => a.kind === 'image' ? <img key={a.id} className="upload-preview" src={a.dataUrl} alt={a.name}/>
        : a.kind === 'file' && pdfAttachment(a) ? <PdfFileLink key={a.id} id={a.id} name={a.name} disabled={busy}/>
        : <div className="line" key={a.id}><FileText size={14}/><small className="truncate">{a.name}</small></div>)}
      {editing && edit ? <QuestionEdit message={m} edit={edit} busy={busy}/> : <div className="user-text">
        <MessageBoundary text={m.text ?? ''}><QuestionText text={m.text ?? ''}/></MessageBoundary>
      </div>}
    </> : <>
      <div className="byline"><Brand size={22}/><b>页舟</b><small className="truncate" title={storedModelLabel(m.model?.label)}>{storedModelLabel(m.model?.label)}</small></div>
      {m.notes?.map((n, i) => <div className="hint" key={i}>{n}</div>)}
      {m.rounds?.map((r, i) => <div className="round" key={i}>
        {r.text && <Markdown text={r.text} locations={m.status === 'done' ? r.locations : undefined} streaming={streaming && r === last}/>}
        {r.toolCalls.map((record, j) => <ToolTrace key={record.id + j} record={record} trail={trail} busy={busy}/>)}
      </div>)}
      {streaming && !!m.observing && <div className="network-wait" role="status">正在观察 {m.observing} 个网页的请求，本轮结束后自动停止</div>}
      {streaming && !m.observing && !last?.text && !last?.toolCalls.length && <div className="thinking" role="status"><LoaderCircle className="spin"/>{last?.reasoningMs != null ? '正在推理…' : '正在准备回答…'}</div>}
      {m.error && <div className="warning" role="alert">{m.error}</div>}
      {m.status === 'aborted' && <small>已停止生成</small>}
      {!streaming && <Sources message={m}/>}
    </>}
    {!streaming && !editing && <div className="message-buttons">
      {version && edit && <VersionPicker version={version} change={index => edit.switchTo(m.id, index)} disabled={busy || !!edit.id}/>}
      {user && edit && <IconButton title="编辑消息" disabled={busy || !!edit.id} onClick={() => edit.start(m.id)}><Pencil/></IconButton>}
      {text && <IconButton title="复制消息" onClick={copy}>{copied ? <Check/> : <Copy/>}</IconButton>}{copied && <small>{copied}</small>}
      {retry && !busy && <IconButton title="重新生成" onClick={retry}><RotateCcw/></IconButton>}
      {m.usage && <small title={`本次提问累计：输入 ${m.usage.prompt}，输出 ${m.usage.completion}`}>{m.usage.total.toLocaleString()} tokens</small>}
      {m.durationMs != null && !streaming && <small>{(m.durationMs / 1000).toFixed(1)} 秒</small>}
    </div>}
  </article>;
});

function CompareBubble({ message, trail, busy }: { message: ChatMessage; trail: UiSettings['trail']; busy: boolean }) {
  const [index, select] = useState(0);
  const answers = [message, ...(message.alternatives || [])];
  return <section className="compare-bubble">
    <div className="filters" role="group" aria-label="对比回答">{answers.map((a, i) => <button key={a.id} aria-pressed={index === i} onClick={() => select(i)} title={storedModelLabel(a.model?.label)}>
      {a.status === 'streaming' && <LoaderCircle size={13} className="spin"/>}{a.status === 'error' && <CircleAlert size={13}/>}
      {i === 0 ? '主模型' : `对比 ${i}`} · {storedModelLabel(a.model?.label)}
    </button>)}</div>
    <Bubble key={answers[index]?.id} message={answers[index] || message} trail={trail} busy={busy}/>
    <small>{message.status === 'error' || message.status === 'aborted' ? '主模型回答未完成。后续对话只沿用主模型的回答' : '后续对话沿用主模型的回答'}</small>
  </section>;
}

interface MessagesProps {
  messages: ChatMessage[];
  versions?: Conversation['versions'];
  edit: EditControls;
  retry: () => void;
  trail: UiSettings['trail'];
  busy: boolean;
  resumeId?: string;
}

export function Messages({ messages, versions, edit, retry, trail, busy, resumeId }: MessagesProps) {
  const ref = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const previous = useRef<ChatMessage[]>(null);
  const previousEdit = useRef(edit.id);
  const [jump, setJump] = useState(false);
  const follow = () => { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; };
  useLayoutEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(() => {
      // 图表和公式字体可能在最后一个字之后才完成。只跟随原本已在底部的读者。
      if (nearBottom.current && !el.querySelector('.question-edit, .code:focus-within')) follow();
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 55) {
        nearBottom.current = true;
        setJump(false);
      }
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = ref.current!;
    const old = previous.current;
    previous.current = messages;
    // 切回较长的分支时，停留在切换点，避免被后面的消息推到底部。
    if (old && versions && old[old.length - 1]?.id !== messages.at(-1)?.id) {
      const changed = messages.find((m, i) => m.role === 'user' && old[i] && m.id !== old[i].id && versions[m.id]);
      if (changed && messages.at(-1)?.role === 'assistant' && !previousEdit.current) {
        const question = el.querySelector<HTMLElement>(`[data-message="${CSS.escape(changed.id)}"]`);
        question?.scrollIntoView({ block: 'start' });
        question?.querySelector<HTMLButtonElement>('.version-picker button:not(:disabled)')?.focus({ preventScroll: true });
        nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 55;
        setJump(!nearBottom.current);
        return;
      }
    }
    if (!old && resumeId) {
      const saved = readPosition(resumeId);
      if (saved !== null) {
        el.scrollTop = saved;
        nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 55;
        setJump(!nearBottom.current);
      }
    } else if (old?.length !== messages.length) {
      nearBottom.current = true;
      setJump(false);
      if (resumeId) savePosition(resumeId, null);
    }
    if (nearBottom.current) follow();
  }, [messages, versions, resumeId]);
  useLayoutEffect(() => {
    const id = previousEdit.current;
    previousEdit.current = edit.id;
    if (!edit.id && id) ref.current?.querySelector<HTMLButtonElement>(`[data-message="${CSS.escape(id)}"] [aria-label="编辑消息"]`)?.focus();
  }, [edit.id]);
  return <div className="scroll messages" ref={ref} onScroll={e => {
    const el = e.currentTarget;
    nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 55;
    if (resumeId) savePosition(resumeId, nearBottom.current ? null : el.scrollTop);
    setJump(!nearBottom.current);
  }}>
    <div className="inner">{messages.map((m, i) => m.alternatives?.length
      ? <CompareBubble key={m.id} message={m} trail={trail} busy={busy}/>
      : <Bubble key={m.id} message={m} trail={trail} busy={busy} version={versions?.[m.id]} edit={m.role === 'user' ? edit : undefined}
        retry={!edit.id && i === messages.length - 1 && m.role === 'assistant' ? retry : undefined}/>)}
      {busy && messages.at(-1)?.role === 'user' && <div className="thinking"><Wrench/>准备工具…</div>}
    </div>
    {jump && !edit.id && <IconButton title="跳到最新消息" className="jump" onClick={follow}><ChevronDown/></IconButton>}
  </div>;
}
