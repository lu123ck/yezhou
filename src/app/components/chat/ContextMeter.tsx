import { Fragment, useEffect, useMemo, useReducer, useState } from 'react';
import { ChevronDown, Settings2 } from 'lucide-react';
import { Modal } from '../ui';
import { modelContext } from '@/shared/modelContext';
import { resolveModel, sameModel } from '@/shared/settings';
import type { ChatMessage, ContextUsage, ConversationDigest, Settings, TabRef } from '@/shared/types';
import { manualDigest } from '@/core/agent/digest';
import { previewContext } from '@/core/agent/run';
import { receiptPages, refreshRequest, toolScope } from '@/core/agent/receipts';
import { listTabs, toTabRef } from '@/core/browser/tabs';
import { identifyPdf, pdfAddress, readerId } from '@/core/pdf/address';
import { askReader, readerChannel } from '@/core/pdf/session';
import { SourceStore } from '@/core/content/sources';
import { mcpManager } from '@/core/mcp/manager';
import type { StoredDocument } from '@/core/storage/db';
import type { Draft, Switches } from './Composer';
import './contextMeter.css';

export interface ContextControls {
  conversationId: string;
  messages: ChatMessage[];
  documents: ReadonlyMap<string, StoredDocument>;
  setDigest: (value: ConversationDigest | null) => Promise<void>;
}
interface Props extends ContextControls {
  settings: Settings;
  tab: TabRef | null;
  draft: Draft;
  options: Switches;
  sending: boolean;
  disabled: boolean;
  configure: () => void;
}
const sources = { manual: '手动设置', provider: '接口返回', estimate: '型号估算' };
const rows = [['system','系统与偏好'],['tools','工具说明'],['history','历史对话'],['input','本次问题'],['materials','网页、引用与附件'],['steps','本轮工具执行记录']] as const;
const format = (n: number) => n.toLocaleString('zh-CN');
function ratio(usage: ContextUsage) {
  const n = (usage.reported ?? usage.used) / usage.window * 100;
  return n > 0 && n < 1 ? '<1%' : `${Math.round(n)}%`;
}

// 输入文字不触发标签查询。仅核对本分支实际读过、且仍为当前或 @ 目标的文档。
function usePageVersions({ settings, conversationId, messages, draft, options, tab, sending }: Props, opened: number) {
  const pages = options.pages && !!resolveModel(settings)?.model.tools;
  const fresh = refreshRequest(draft.input);
  // 打开面板也触发一次核对（后台暂停定时探测），相同标签元数据的无关更新无需重查。
  const target = useMemo(() => sending ? undefined : { settings, conversationId, messages, pages, fresh, tab, mentions: draft.mentions },
    [settings, conversationId, messages, pages, fresh, sending, tab?.tabId, tab?.windowId, tab?.url, tab?.title, tab?.pdf, draft.mentions, opened]);
  const [snapshot,setSnapshot] = useState<{ target: typeof target; scope?: string; tabs: TabRef[]; windowTabs?: TabRef[]; stamps: Map<number,string|undefined>;
    pdfViews: Map<number,{page:number;paused:boolean}> }>();
  useEffect(() => {
    if (!target) { setSnapshot(undefined); return; }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let revision = 0;
    async function start() {
      const scope = await toolScope(settings,conversationId).catch(() => undefined);
      if (signal.aborted) return;
      const prior = pages && !fresh ? receiptPages(messages,scope) : new Map<number,string>();
      const store = new SourceStore(() => settings,scope);
      const mentions = pages ? await Promise.all(draft.mentions.filter(t => t.tabId !== tab?.tabId).map(identifyPdf)) : [];
      if (signal.aborted) return;
      for (const ref of pages && tab ? [tab,...mentions] : mentions) {
        const id = readerId(ref.url);
        if (!id) continue;
        const channel = readerChannel(id);
        channel.onmessage = ({data}) => { if (data?.changed) void refresh(); };
        signal.addEventListener('abort',()=>channel.close(),{once:true});
      }
      async function refresh() {
        const seq = ++revision;
        clearTimeout(timer);
        const windowTabs = pages && (prior.size || mentions.length || !tab || !/^https?:/i.test(tab.url))
          ? await listTabs().then(all => all.filter(t => t.id != null && (/^https?:/i.test(t.url || '') || pdfAddress(t.url))).map(toTabRef)).catch(() => undefined) : undefined;
        if (signal.aborted || seq !== revision) return;
        const tabs = pages && tab ? [tab] : [];
        for (const t of mentions) tabs.push(t.pdf != null ? t : windowTabs?.find(x => x.tabId === t.tabId && x.url === t.url) ?? t);
        const pdfViews = new Map<number,{page:number;paused:boolean}>();
        await Promise.all(tabs.filter(t=>readerId(t.url)).map(async t=>{
          const status = await askReader(t,'status',undefined,signal).catch(()=>undefined);
          if (status) pdfViews.set(t.tabId,{page:status.page,paused:status.paused});
        }));
        if (signal.aborted || seq !== revision) return;
        const checks = tabs.filter(t => prior.has(t.tabId));
        let previous: Map<number,string|undefined> | undefined;
        async function check() {
          const stamps = new Map<number,string|undefined>();
          await Promise.all(checks.map(async t => stamps.set(t.tabId,await store.currentStamp(t,signal).catch(() => undefined))));
          if (signal.aborted || seq !== revision) return;
          if (!previous || checks.some(t => previous!.get(t.tabId) !== stamps.get(t.tabId))) {
            setSnapshot({ target, scope, tabs, windowTabs, stamps, pdfViews });
            previous = stamps;
          }
          // 已失效的版本不会自行变回有效。页面切换、重载、重新可见时会重新核对。
          if (!document.hidden && checks.some(t => stamps.get(t.tabId))) timer = setTimeout(check, 3000);
        }
        await check();
      }
      const changed = (id:number) => { if (prior.has(id) || mentions.some(t => t.tabId === id)) void refresh(); };
      const updated = (id:number, change:chrome.tabs.OnUpdatedInfo) => {
        if (change.url || change.status === 'complete' || change.discarded != null || change.title) changed(id);
      };
      if (prior.size || mentions.length) {
        chrome.tabs.onRemoved.addListener(changed);
        chrome.tabs.onAttached.addListener(changed);
        chrome.tabs.onDetached.addListener(changed);
        chrome.tabs.onUpdated.addListener(updated);
        signal.addEventListener('abort', () => {
          chrome.tabs.onRemoved.removeListener(changed);
          chrome.tabs.onAttached.removeListener(changed);
          chrome.tabs.onDetached.removeListener(changed);
          chrome.tabs.onUpdated.removeListener(updated);
        });
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) clearTimeout(timer); else void refresh();
        }, { signal });
      }
      await refresh();
    }
    void start();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [target]);
  return target && snapshot?.target === target ? snapshot : undefined;
}

function usePreview(props: Props, opened: number) {
  const { settings, options, draft, conversationId, messages, documents } = props;
  const snapshot = usePageVersions(props,opened);
  const [version, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => options.mcp && settings.mcp.servers.some(s => s.enabled) ? mcpManager.subscribe(refresh) : undefined, [settings,options.mcp]);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewContext>>>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    setFailure('');
    if (!snapshot) { setPreview(undefined); return; }
    let active = true;
    const { tabs, target, scope, stamps, windowTabs } = snapshot;
    const activeTabId = target?.pages ? target.tab?.tabId : undefined;
    const question: ChatMessage = { id:'draft', role:'user', createdAt:0, text:draft.input.trim() || (draft.attachments.length ? '请分析附件内容。' : ''),
      contextTabs:tabs, activeTabId, mentionedCurrent:draft.mentions.some(t => t.tabId === activeTabId),
      attachments:draft.attachments, quotes:draft.quotes, pageText:draft.page?.snapshot };
    void previewContext({ settings, ...options, conversationId, messages:[...messages,question], documents, scope, stamps, windowTabs, pdfViews:snapshot.pdfViews })
      .then(plan => { if (active) setPreview(plan); }, error => {
        if (active) { setPreview(undefined); setFailure(error instanceof Error ? error.message : '输入估算失败。'); }
      });
    return () => { active = false; };
  }, [snapshot, settings, options, conversationId, messages, draft, documents, version]);
  return { preview:snapshot ? preview : undefined, failure };
}

export function ContextMeter(props: Props) {
  const { settings, messages, setDigest, sending, disabled, configure } = props;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const selected = resolveModel(settings)!;
  const model = modelContext(selected.model);
  const last = messages.at(-1);
  const latest = sameModel(last?.model, { providerId: selected.provider.id, modelId: selected.model.id }) ? last?.context : undefined;
  const [opened, recheck] = useReducer(n => n + 1, 0);
  const { preview, failure } = usePreview(props,opened);
  const usage = sending ? last?.status === 'streaming' ? latest : undefined : preview?.usage;
  const digest = preview?.digest;
  const used = usage?.reported ?? usage?.used ?? 0;
  const { window, percent } = usage ?? model;
  const fraction = Math.min(1,used / window);
  const high = usage && used >= Math.min(window - usage.reserve, window * percent / 100);
  const label = sending ? usage?.reported ? '本次请求 · 接口输入' : '本次请求 · 输入估算' : '下一问 · 输入估算';
  const pending = failure || (sending ? '正在准备本次请求…' : '正在估算下一问…');
  const title = usage ? `${label} ${format(used)} / ${format(window)} Token，${percent}% 开始压缩` : pending;
  async function compact(restore = false) {
    if (busy || disabled || sending || !preview) return;
    const digest = restore ? null : manualDigest(messages, window, preview.materials);
    if (digest === undefined) { setNotice('历史消息较短，保留原文更省空间。'); return; }
    setBusy(true);
    try {
      await setDigest(digest);
      setNotice(restore ? '已恢复原文。下次发送时仍会按需压缩。' : `已在本机压缩前 ${digest?.count} 条消息，保留原文。`);
    } catch (err) { setNotice(err instanceof Error && err.message.startsWith('会话已变化') ? err.message : '本地摘要保存失败。'); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" className={`context-meter${high ? ' high' : ''}`} title={title} aria-label="上下文用量" aria-description={title} aria-haspopup="dialog"
      onClick={() => { setNotice(''); if (!sending && messages.length && settings.useHistory && props.options.pages) recheck(); setOpen(true); }}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5"/>
        <circle cx="10" cy="10" r="7.5" pathLength="100" strokeDasharray={`${fraction * 100} 100`} transform="rotate(-90 10 10)"/></svg>
      <span>{usage ? ratio(usage) : failure ? '—' : '…'}</span>
    </button>
    {open && <Modal title="上下文用量" close={() => setOpen(false)}>
      <section className="usage-panel">
        <div className="split"><small className="truncate" title={selected.model.id}>{selected.model.id}</small>
          <button type="button" className="ghost" disabled={sending || busy || disabled} onClick={() => { setOpen(false); configure(); }}><Settings2/>调整窗口</button></div>
        {usage ? <>
          <div className="split usage-label"><strong>{label}</strong><small>窗口：{sources[model.source]}</small></div>
          <div className="usage-total"><strong>{ratio(usage)}</strong><span>{format(used)} / {format(window)} Token</span></div>
          <div className="usage-track" title={title} aria-hidden="true"><i style={{width:`${fraction*100}%`}}/><b style={{left:`${percent}%`}}/></div>
          <dl>{rows.map(([id,name]) => id === 'steps' && !sending ? null : <Fragment key={id}>
            <div><dt>{name}</dt><dd>{format(usage[id])}</dd></div>
            {id === 'history' && !!usage.priorTools && <div className="usage-part"><dt>含工具资料</dt><dd>{format(usage.priorTools)}</dd></div>}
          </Fragment>)}</dl>
          {preview?.error ? <small className="error">{preview.error}</small> : <>
            {!!usage.summarized && <small>{sending ? '已压缩' : '按压缩后计入'}前 {usage.summarized} 条历史消息。</small>}
            {preview?.deferred && <small>附件将按需分段读取。</small>}
            <small>各项用量由本机估算。达到 {percent}% 时自动压缩，也可能提前压缩，为回答预留 {format(usage.reserve)} Token。</small>
          </>}
        </> : <small role="status">{pending}</small>}
        {!sending && latest && <small className="usage-last">上次请求输入：{latest.reported ? '' : '约 '}{format(latest.reported ?? latest.used)} Token（{latest.reported ? '接口返回' : '本地估算'}）。
          <span>本地估算：工具说明 {format(latest.tools)}、工具记录 {format(latest.steps)}{latest.priorTools ? `、历史工具资料 ${format(latest.priorTools)}` : ''} Token{latest.compacted ? `，已折叠 ${latest.compacted} 轮` : ''}。</span></small>}
        {!settings.useHistory ? <small className="usage-last">已关闭「带入对话历史」，工具记录只用于当前任务。</small> : <>
          {digest && <details className="disclosure"><summary>历史摘录 · {digest.count} 条<ChevronDown size={15}/></summary>
            <button type="button" className="ghost restore-context" disabled={busy || disabled || sending} onClick={() => compact(true)}>恢复原文上下文</button>
            <div className="digest-text" dir="auto">{digest.text}</div></details>}
          <button type="button" className="secondary" disabled={busy || disabled || sending || !preview || last?.status !== 'done'} onClick={() => compact()}>立即压缩上下文</button>
          <small role="status">{notice || (sending ? '任务结束后可手动压缩。' : '本机提取要点，保留原消息，无需调用模型。')}</small>
        </>}
      </section>
    </Modal>}
  </>;
}
