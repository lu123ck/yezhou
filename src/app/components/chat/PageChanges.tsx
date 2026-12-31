import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import { changedPage, connectDom, switchDisplay, type ConnectPage, type DisplayTarget, type DomSession } from '@/core/workbench/domSession';
import './PageDisplay.css';
import { describeDom } from '@/core/workbench/dom';
import type { ItemPage, LayerMeta } from '@/core/workbench/layer';
import { groupLabel, type DomCommand } from '@/core/workbench/program';
import { activeScriptId, resolveModel } from '@/shared/settings';
import type { Settings, TabRef } from '@/shared/types';
import { errorMessage } from '@/core/util/async';
import { isRestrictedUrl } from '@/core/util/text';

// 任务的连接由本轮问答持有，菜单只在打开时连接眼前的文档。切页不销毁正在执行的任务。
export function pageControls(settings: Settings, tab: TabRef | null, pages: boolean) {
  const current = resolveModel(settings);
  const scriptId = activeScriptId(settings);
  if (!current || !scriptId) return {};
  const model = { providerId: current.provider.id, modelId: current.model.id };
  const baseUrl = current.provider.baseUrl;
  const display = tab && /^https?:\/\//i.test(tab.url) && !isRestrictedUrl(tab.url)
    ? { tab, model, baseUrl, scriptId } : undefined;
  // 关掉网页读取也能看原文，但不向任务提供连接，也不读取菜单明细。
  if (!pages) return { display };
  const connect: ConnectPage = (target, signal) => connectDom(target, model, baseUrl, scriptId, signal, () => {});
  return { connect, menu: display, display };
}

export type PageControls = ReturnType<typeof pageControls>;
type ControlProps = { controls: PageControls; disabled: boolean };
type Page = NonNullable<PageControls['display']>;
const pageKey = ({ tab, model, baseUrl, scriptId }: Page) =>
  JSON.stringify([tab.windowId, tab.tabId, tab.url, model.providerId, model.modelId, baseUrl, scriptId]);

export function PageDisplay({ controls: { display }, disabled }: ControlProps) {
  return display ? <DisplaySwitch key={pageKey(display)} {...display} disabled={disabled}/> : null;
}

function DisplaySwitch({ tab, model, baseUrl, scriptId, disabled }: Page & { disabled: boolean }) {
  const [target, setTarget] = useState<DisplayTarget>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = useRef<(target: DisplayTarget) => void>(undefined);
  useLayoutEffect(() => {
    let version = 0, action: AbortController | undefined;
    const read = async () => {
      const seq = ++version;
      const next = await changedPage(tab, scriptId, true).catch(() => undefined);
      if (seq === version) setTarget(next);
    };
    function reset() {
      version++; action?.abort(); action = undefined;
      setTarget(undefined); setBusy(false); setFailed(false);
    }
    function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
      if (id !== tab.tabId) return;
      if (change.status === 'loading' || change.url || change.discarded) reset();
      if (change.status === 'complete' || change.url === tab.url) void read();
    }
    function notified(message: { type: string }, sender: chrome.runtime.MessageSender) {
      if (message?.type === 'layers:display' && sender.tab?.id === tab.tabId && sender.frameId === 0) void read();
    }
    toggle.current = async current => {
      if (disabled || action || current.display.busy) return;
      action = new AbortController();
      const { signal } = action;
      setBusy(true); setFailed(false);
      const ok = await switchDisplay(current, model, baseUrl, scriptId, signal).catch(() => false);
      if (signal.aborted) return;
      await read();
      if (signal.aborted) return;
      action = undefined; setBusy(false); setFailed(!ok);
    };
    chrome.tabs.onUpdated.addListener(updated);
    chrome.runtime.onMessage.addListener(notified);
    setBusy(false);
    void read();
    return () => {
      version++; action?.abort(); toggle.current = undefined;
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.runtime.onMessage.removeListener(notified);
    };
  }, [tab.tabId, tab.url, model.providerId, model.modelId, baseUrl, scriptId, disabled]);
  if (!target) return null;
  const { paused } = target.display;
  const hint = paused ? '正在查看原网页，点击显示改动' : '点击查看原网页，保留改动';
  return <button type="button" className="page-display" role="switch" aria-label="显示网页改动" aria-checked={!paused}
    disabled={disabled || busy || target.display.busy} title={failed ? '切换失败' : hint}
    onClick={() => toggle.current?.(target)}>改动<span aria-hidden="true"/></button>;
}

export function PageChanges({ controls, disabled }: ControlProps) {
  const { menu } = controls;
  const [pageId, setPageId] = useState<string>();
  const [records, setRecords] = useState<LayerMeta[]>([]);
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  // 管理本机记录不需要网页权限，也不建立脚本连接。
  useEffect(() => {
    function updated(message: { type: string }) { if (message?.type === 'layers:updated') refresh(); }
    chrome.runtime.onMessage.addListener(updated);
    return () => chrome.runtime.onMessage.removeListener(updated);
  }, []);
  useEffect(() => {
    let current = true;
    void chrome.runtime.sendMessage({ type: 'layers:list' }).then((list: LayerMeta[]) => {
      if (current && Array.isArray(list)) setRecords(list);
    }).catch(() => {});
    return () => { current = false; };
  }, [version]);
  return <>
    {menu && !disabled && <DocumentChanges key={pageKey(menu)}
      {...menu} records={records} onPage={setPageId}/>}
    {!!records.length && <SavedPages records={records} pageId={pageId} disabled={disabled} refresh={removed => {
      if (removed) setRecords(list => list.filter(r => r.id !== removed.id || r.revision !== removed.revision));
      refresh();
    }}/>}
  </>;
}

const pageSize = 10;
const lastOffset = (count: number) => Math.floor(Math.max(0, count - 1) / pageSize) * pageSize;
function Pager({ offset, count, next, move }: { offset: number; count: number; next?: number | null; move: (offset: number) => void }) {
  const following = next === undefined ? (offset < lastOffset(count) ? offset + pageSize : null) : next;
  if (!offset && following === null) return null;
  return <div className="split change-pager">
    <button type="button" className="ghost" disabled={!offset} onClick={() => move(offset - pageSize)}>上一页</button>
    <small role="status">{offset / pageSize + 1} / {Math.ceil(count / pageSize)}</small>
    <button type="button" className="ghost" disabled={following === null} onClick={() => following !== null && move(following)}>下一页</button>
  </div>;
}

type Expanded = { name: string; offset: number; page?: ItemPage; failed?: boolean };
type DocumentProps = NonNullable<PageControls['menu']> & { records: LayerMeta[]; onPage: (id?: string) => void };
function DocumentChanges({ tab, model, baseUrl, scriptId, records, onPage }: DocumentProps) {
  const [live, setLive] = useState<{ session: DomSession; signal: AbortSignal }>();
  const [expanded, setExpanded] = useState<Expanded>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const check = useRef<() => void>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let connected = false, checking = false;
    check.current = async () => {
      if (connected || checking || signal.aborted) return;
      checking = true;
      try {
        const target = await changedPage(tab, scriptId).catch(() => undefined);
        if (signal.aborted || !target || target.display.busy) return;
        await connectDom(target, model, baseUrl, scriptId, signal, session => {
          if (signal.aborted) return;
          connected = !!session?.active;
          setLive(session ? { session, signal } : undefined);
          onPage(session?.memory?.pageId);
          setError('');
          setExpanded(view => {
            const group = view && session?.groups.find(g => g.name === view.name);
            return group && view ? { name: view.name, offset: Math.min(view.offset, lastOffset(group.count)) } : undefined;
          });
        }, true);
      } catch { if (!signal.aborted) setError('本页改动加载失败。'); }
      finally { checking = false; }
    };
    function notified(message: { type: string }, sender: chrome.runtime.MessageSender) {
      if (message?.type === 'layers:display' && sender.tab?.id === tab.tabId && sender.frameId === 0) check.current?.();
    }
    chrome.runtime.onMessage.addListener(notified);
    check.current();
    return () => { controller.abort(); onPage(undefined); chrome.runtime.onMessage.removeListener(notified); };
  }, [tab.tabId, tab.url, model.providerId, model.modelId, baseUrl, scriptId, onPage]);
  useEffect(() => {
    // 目录通知可能早于网页恢复；已有连接由会话主动更新，不重连。
    if (!records.some(record => record.site === new URL(tab.url).host)) return;
    const timer = window.setTimeout(() => check.current?.(), 300);
    return () => clearTimeout(timer);
  }, [records, tab.url]);

  // 会话一次只收一条请求，返回的明细只更新发起请求时展开的那一页。
  useEffect(() => {
    if (!live?.session.details || !expanded || expanded.page || expanded.failed || busy) return;
    setBusy(true);
    function finish(page?: ItemPage) {
      if (live!.signal.aborted) return;
      setExpanded(view => view === expanded ? { ...expanded!, page, failed: !page } : view);
      setBusy(false);
    }
    void live.session.details(expanded.name, expanded.offset, live.signal).then(finish, () => finish());
  }, [live, expanded, busy]);
  async function change(action: DomCommand) {
    if (!live?.session.active || busy) return;
    setBusy(true); setError('');
    try { await live.session.change([action], live.signal); }
    catch (err) { if (!live.signal.aborted) setError(errorMessage(err)); }
    finally { if (!live.signal.aborted) setBusy(false); }
  }
  const session = live?.session;
  if (!session?.active || (!session.groups.length && !session.rules.length)) {
    const reason = error || session?.memory?.warning;
    return reason ? <small role="alert" className="error">{reason}</small> : null;
  }
  const { memory } = session;
  const theme = session.rules.find(rule => rule.op === 'theme');
  const selectors = new Map<string, string[]>();
  for (const rule of session.rules) {
    if (rule.op === 'theme') continue;
    const list = selectors.get(rule.selector) ?? [];
    list.push(describeDom(rule));
    selectors.set(rule.selector, list);
  }
  return <section className="page-changes" aria-label="本页改动">
    <details onToggle={e => { if (!e.currentTarget.open) setExpanded(undefined); }}>
      <summary>
        <span>本页改动（{session.groups.length + selectors.size + Number(!!theme)}）<ChevronDown size={15}/></span>
        {memory && <small>{!memory.saved ? '仅本次显示' : memory.temporary ? '部分改动仅本次显示' : '已保存在本机'}{memory.site && '，含网站样式'}</small>}
      </summary>
      {theme && <div className="change-group">
        <div className="grow"><small>{describeDom(theme)}</small></div>
        <button className="ghost" type="button" aria-label="撤销整页阅读主题" disabled={busy}
          onClick={() => change({ op: 'untheme', selector: 'html' })}>撤销</button>
      </div>}
      {session.groups.map(group => {
        const name = group.name;
        const view = expanded?.name === name ? expanded : undefined;
        const label = <span className="grow"><strong dir="auto">{name}</strong><small>{groupLabel(group)}</small></span>;
        const move = (offset: number) => setExpanded({ name, offset });
        return <div className="change-group" key={`group:${name}`}>
          {session.details ? <button type="button" className="line change-toggle" aria-expanded={!!view} disabled={busy}
            onClick={() => view ? setExpanded(undefined) : move(0)}>{label}<ChevronDown size={15}/></button> : label}
          <button className="ghost" type="button" aria-label={`撤销 ${name}`} disabled={busy}
            onClick={() => change({ op: 'remove', name })}>撤销</button>
          {view && <div className="change-items" aria-busy={busy}>
            {view.failed && <div className="split"><small role="alert">明细加载失败</small>
              <button type="button" className="ghost" onClick={() => move(view.offset)}>重试</button></div>}
            {view.page?.items.map((item, index) => {
              const number = view.offset + index + 1;
              return <div className="line change-item" key={item.id}>
                <small className="grow" title={item.label}>{number}. {item.pending && <b>待重试：</b>}<bdi>{item.label}</bdi></small>
                <button type="button" className="ghost" disabled={busy} aria-label={`撤销第 ${number} 项：${item.label}`}
                  onClick={() => change({ op: 'remove', name, item: item.id })}>撤销</button>
              </div>;
            })}
            {view.page && <Pager offset={view.offset} count={group.count} next={view.page.next} move={move}/>}
          </div>}
        </div>;
      })}
      {Array.from(selectors, ([selector, list]) => <div className="change-group" key={selector}>
        <div className="grow">{list.map((description, i) => <small key={i}>{description}</small>)}</div>
        <button type="button" className="ghost" aria-label={`还原规则 ${selector}`} disabled={busy}
          onClick={() => change({ op: 'restore', selector })}>还原</button>
      </div>)}
    </details>
    <div className="change-actions">
      <button type="button" className="ghost" disabled={busy} onClick={() => change({ op: 'restore' })}><RotateCcw/>还原本页</button>
    </div>
    {!!memory?.pending && <small role="status">还有 {memory.pending} 处待匹配，网页更新时自动重试。</small>}
    {memory?.warning && <small role="status" className="error">{memory.warning}</small>}
    {error && <small role="alert" className="error">{error}</small>}
  </section>;
}

type SavedProps = { records: LayerMeta[]; pageId?: string; disabled: boolean; refresh: (removed?: LayerMeta) => void };
function SavedPages({ records, pageId, disabled, refresh }: SavedProps) {
  const [start, setStart] = useState(0);
  const [selected, setSelected] = useState<LayerMeta>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const offset = Math.min(start, lastOffset(records.length));
  const move = (value: number) => { setSelected(undefined); setError(''); setStart(value); };
  async function remove(record: LayerMeta) {
    if (busy || disabled) return;
    setBusy(true); setError('');
    try {
      const { id, revision } = record;
      const result = await chrome.runtime.sendMessage({ type: 'layers:delete', id, revision });
      if (!result?.ok) setError('删除失败。');
      refresh(result?.ok ? record : undefined);
    } catch { setError('删除结果待确认。'); }
    finally { setSelected(undefined); setBusy(false); }
  }
  return <details className="saved-pages" onToggle={e => { if (!e.currentTarget.open) move(0); }}>
    <summary><span>已保存的网页</span>（{records.length}）<ChevronDown size={15}/></summary>
    {records.slice(offset, offset + pageSize).map(record => {
      const { id, revision, site, count } = record;
      const name = record.title.replace(/https?:\/\/\S+|\?\S+=\S*/gi, '').trim() || site;
      const wholeSite = record.scope === 'site';
      const scope = wholeSite ? '整个网站' : !count ? '仅此页停用网站样式' : id === pageId ? '当前页' : '仅此页';
      const confirming = selected?.id === id && selected.revision === revision;
      return <div key={id} className="saved-entry">
        <div className="line">
          <div className="grow"><strong dir="auto">{name}</strong><small><bdi dir="ltr">{site}</bdi> · {scope}</small></div>
          <button type="button" className="ghost" disabled={busy || disabled} aria-label={confirming ? '取消' : `删除 ${name}（${!wholeSite && !count ? '网站样式例外' : scope}）`}
            onClick={() => { setError(''); setSelected(confirming ? undefined : record); }}>{confirming ? '取消' : '删除'}</button>
        </div>
        {confirming && <div className="line saved-confirm">
          <small className="grow">{wholeSite ? '删除整个网站的阅读样式？' : count ? '删除此页保存的全部改动？' : '删除后，此页将重新使用网站样式。'}</small>
          <button type="button" className="danger" disabled={busy || disabled} onClick={() => remove(record)}>确认删除</button>
        </div>}
      </div>;
    })}
    {error && <small role="alert" className="error">{error}</small>}
    <Pager offset={offset} count={records.length} move={move}/>
  </details>;
}
