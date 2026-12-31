import { checkActive, checkTab, runDocumentExtractor } from '@/core/browser/tabs';
import type { ModelRef, TabRef } from '@/shared/types';
import { activeScriptId, loadSettings, resolveModel } from '@/shared/settings';
import { sectionId } from '@/inject/pageAddress';
import { isRestrictedUrl } from '@/core/util/text';
import type { DomReply, DomRule } from './dom';
import type { DomCommand, DomGroup, LayoutReply, FigureView, PageQuery, QueryResult } from './program';
import type { ItemPage, PageMemory, SaveScope } from './layer';

export interface DomTarget { tab: TabRef; documentId: string; selection?: string; pinFigures?: boolean }
export type ConnectPage = (target: DomTarget, signal: AbortSignal) => Promise<DomSession | undefined>;

// 提问时固定文档和选区。宿主用随机编号定位，模型收到查询结果。
export async function pinDomTarget(tab: TabRef, selection: boolean, signal: AbortSignal): Promise<DomTarget> {
  await checkTab(tab, signal);
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId }, args: [tab.url, selection],
    func: (expected: string, capture: boolean) => {
      if (location.href !== expected || window.top !== window || !document.documentElement) return null;
      return { selection: capture ? globalThis.__yezhouAnchors?.pin() : undefined };
    },
  });
  if (!entry?.result || !entry.documentId) throw new Error('网页已跳转或访问失败。');
  const target = { tab, documentId: entry.documentId, selection: entry.result.selection };
  if (signal.aborted) {
    releaseDomTarget(target);
    signal.throwIfAborted();
  }
  return target;
}
export function releaseDomTarget(target: DomTarget) {
  if (!target.selection) return;
  void chrome.scripting.executeScript({
    target: { tabId: target.tab.tabId, documentIds: [target.documentId] }, args: [target.selection],
    func: (id: string) => globalThis.__yezhouAnchors?.release(id),
  }).catch(() => {}); // 文档关闭时，锚点随之销毁。
}

export interface DomSession {
  tab: TabRef;
  model: ModelRef;
  baseUrl: string;
  readonly active: boolean;
  readonly scriptId: string;
  documentId: string;
  rules: DomRule[];
  groups: DomGroup[];
  figures?: FigureView;
  query: (scope: string, query: PageQuery, signal: AbortSignal) => Promise<QueryResult>;
  release: (scope: string) => void;
  memory?: PageMemory;
  details?: (name: string, offset: number, signal: AbortSignal) => Promise<ItemPage>;
  change: (actions: DomCommand[], signal: AbortSignal, scope?: string, save?: SaveScope) => Promise<DomReply & LayoutReply>;
  close: () => void;
}

type Reply = { type: 'ready'; rules: DomRule[]; groups: DomGroup[]; memory?: PageMemory; figures?: FigureView }
  | { type: 'done'; groups: DomGroup[]; memory?: PageMemory } & DomReply & LayoutReply
  | { type: 'rows'; result: QueryResult } | { type: 'details'; result: ItemPage };

export interface DisplayState { token: string; paused: boolean; busy: boolean }
export interface DisplayTarget extends DomTarget { display: DisplayState }

declare const __BUILD_ID__: string;

// 正常打开侧栏只问已有桥接器。扩展重载不会重跑常驻脚本；缺失时让原文档走一次
// 同样的本机目录探测，只有命中且授权仍匹配才加载展示引擎。不建立 Port 或提取正文。
export async function changedPage(tab: TabRef, scriptId: string, displayOnly = false) {
  if (!scriptId || !/^https?:\/\//i.test(tab.url) || isRestrictedUrl(tab.url)) return;
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId }, args: [tab.url, scriptId, displayOnly, __BUILD_ID__, sectionId(new URL(tab.url).hash), tab.windowId],
    func: async (expected: string, id: string, display: boolean, build: string, section: string, windowId?: number) => {
      const current = () => location.href === expected && window.top === window && document.visibilityState === 'visible';
      if (!current()) return;
      const g = globalThis as any;
      if (!g.__yezhouReading?.() && document.contentType === 'text/html' && document.readyState !== 'loading') {
        const ready = g.__AISP__?.build === build && !!g.__AISP__.alive?.();
        const result = await chrome.runtime.sendMessage({ type: 'layers:probe', href: expected, scriptId: id, windowId,
          section: !!section && !!document.getElementById(section), ready });
        if (result?.scriptId !== id || !current() || g.__AISP__?.build !== build || !g.__AISP__.alive?.()) return;
        if (!g.__yezhouReading?.()) await g.__AISP__.restore(expected, id);
      }
      if (current()) return g.__AISP__?.hasChanges?.(id, display);
    },
  });
  const display = entry?.result as DisplayState | undefined;
  if (display?.token && entry.documentId) return { tab, documentId: entry.documentId, display };
}

async function checkGrant(model: ModelRef, baseUrl: string, scriptId: string, query?: PageQuery) {
  const latest = await loadSettings();
  const current = resolveModel(latest);
  if (!scriptId || activeScriptId(latest) !== scriptId || current?.provider.id !== model.providerId || current.provider.baseUrl !== baseUrl
    || current.model.id !== model.modelId) throw new Error('运行 JavaScript 的设置或主模型已变化。');
  if (query && (latest.tools.disabled.includes('read_content') || ('figure' in query && latest.tools.disabled.includes('list_images')) || (latest.tools.disabled.includes('get_selection') &&
    ('selection' in query || ('items' in query && query.selections))))) throw new Error('网页阅读设置已变化。');
  return latest.tools.disabled;
}

// 仅设置已核对过的当前文档的展示状态。文档内再次核对版本，不把迟到的点击当作新一次反转。
export async function switchDisplay({ tab, display, documentId }: DisplayTarget, model: ModelRef, baseUrl: string,
  scriptId: string, signal: AbortSignal) {
  await checkGrant(model, baseUrl, scriptId);
  await checkActive(tab, signal);
  signal.throwIfAborted();
  return chrome.tabs.sendMessage(tab.tabId, { type: 'layers:preview', expected: tab.url, scriptId,
    token: display.token, paused: !display.paused }, { documentId });
}

/** 一次连接只认一个文档，建立连接和每条指令都检查主模型及开关。 */
export async function connectDom(target: DomTarget, model: ModelRef, baseUrl: string, scriptId: string,
  signal: AbortSignal, update: (s: DomSession | null) => void, menu = false) {
  const { tab } = target;
  const check = menu ? checkActive : checkTab;
  await check(tab, signal);
  await checkGrant(model, baseUrl, scriptId);
  const { documentId, result } = await runDocumentExtractor<{ ok: boolean }>(tab.tabId, 'ping', { expected: tab.url }, target.documentId, signal);
  const disabled = await checkGrant(model, baseUrl, scriptId);
  await check(tab, signal);
  if (!documentId || !result?.ok || target.documentId !== documentId) throw new Error('网页已刷新或原文档连接失败。');
  signal.throwIfAborted();
  const port = chrome.tabs.connect(tab.tabId, { name: 'yezhou:dom', documentId });
  let closed = false;
  let serial = 0;
  let pending: { id: number; type: Reply['type']; resolve: (result: Reply) => void; reject: (e: Error) => void } | undefined;
  let timer = 0;
  const lost = () => new Error('原网页连接已断开，操作未重试。');
  function close() {
    if (closed) return;
    closed = true;
    session.rules = []; session.groups = []; session.figures = undefined;
    clearTimeout(timer);
    pending?.reject(lost()); pending = undefined;
    signal.removeEventListener('abort', close);
    port.disconnect();
    update(null);
  }
  function send<T extends Reply['type']>(message: Record<string, unknown>, type: T) {
    if (closed) throw lost();
    if (pending) throw new Error('上一项页面操作尚未完成。');
    return new Promise<Reply>((resolve, reject) => {
      const id = ++serial;
      pending = { resolve, reject, id, type };
      timer = window.setTimeout(close, type === 'done' ? 45000 : 20000);
      try { port.postMessage({ ...message, id }); } catch { close(); }
    }) as Promise<Extract<Reply, { type: T }>>;
  }
  async function exchange<T extends 'rows' | 'done' | 'details'>(message: Record<string, unknown>, type: T, running: AbortSignal) {
    if (closed) throw lost();
    await checkGrant(model, baseUrl, scriptId, message.query as PageQuery | undefined);
    await check(tab, running);
    running.throwIfAborted();
    const reply = await send(message, type);
    await check(tab, running);
    if (closed) throw lost();
    return reply;
  }
  const session: DomSession = {
    tab, model, baseUrl, documentId, scriptId, rules: [], groups: [], close,
    get active() { return !closed; },
    async query(scope, query, running) {
      const reply = await exchange({ type: 'query', scope, query }, 'rows', running);
      return reply.result;
    },
    release(scope) {
      if (!closed) try { port.postMessage({ type: 'release', scope }); } catch { close(); }
    },
    async details(name, offset, running) {
      return (await exchange({ type: 'details', name, offset }, 'details', running)).result;
    },
    async change(actions, running, scope, save) {
      const reply = await exchange({ type: 'change', actions, scope, save }, 'done', running);
      return { rules: reply.rules, results: reply.results, issues: reply.issues, applied: reply.applied, readingChanges: reply.readingChanges,
        skipped: reply.skipped, contrastFixes: reply.contrastFixes, warning: reply.warning };
    },
  };
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; close(); });
  port.onMessage.addListener(reply => {
    if (closed) return;
    if (reply?.type === 'status') {
      session.groups = reply.groups; session.rules = reply.rules; session.memory = reply.memory;
      update(session); return;
    }
    if (!pending || reply?.id !== pending.id) return;
    const task = pending;
    pending = undefined; clearTimeout(timer);
    if (reply.type === 'error') { task.reject(new Error(reply.error)); return; }
    if (reply.type !== task.type) { task.reject(lost()); close(); return; }
    if (reply.type === 'ready' || reply.type === 'done') {
      session.rules = reply.rules ?? []; session.groups = reply.groups ?? []; session.memory = reply.memory;
      update(session);
    }
    task.resolve(reply);
  });
  signal.addEventListener('abort', close, { once: true });
  try {
    const pin = !menu && target.pinFigures && !disabled.includes('read_content') && !disabled.includes('list_images');
    const ready = await send({ type: 'enable', expected: tab.url, scriptId, menu, pin }, 'ready');
    session.figures = ready.figures;
    return session;
  } catch (err) { close(); throw err; }
}
