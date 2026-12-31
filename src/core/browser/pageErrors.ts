import { isHttpUrl, isRestrictedUrl } from '@/core/util/text';
import type { TabRef } from '@/shared/types';
import { checkDocument } from './network';

export interface PageFault {
  kind: string;
  /** 同一分类和位置最近一次出现的时间（毫秒）。 */
  at: number;
  count: number;
  line?: number;
  column?: number;
  resource?: string;
}

type Operation = 'start' | 'read' | 'stop';
type Batch = { items: PageFault[]; partial: boolean };

// Chromium 的异常和 Promise 拒绝事件可能只派发到产生它们的世界。只观察安装后浏览器交付的事件，
// 不读取控制台或历史。此函数由 executeScript 单独序列化；不传入标签地址、文档编号或扩展权限。
function listen(scope: string, op: Operation, ms: number): Batch | null {
  if (window.top !== window) return null;
  const key = Symbol.for('yezhou.pageErrors.v1');
  // 只挂不可变的读取入口，不把 scope、可写缓存或控制器放在页面上。
  type Registry = readonly (typeof snapshot)[];
  const slot = Object.getOwnPropertyDescriptor(window,key);
  const sessions: Registry = slot?.value ?? [];
  if (slot && (slot.enumerable || slot.writable || !slot.configurable || !Array.isArray(sessions)
    || !Object.isFrozen(sessions) || !sessions.length || sessions.length > 4)) return null;
  for (const existing of sessions) {
    // 过滤被替换的入口，侧栏独立校验返回值。
    if (typeof existing !== 'function' || Function.prototype.toString.call(existing) !== Function.prototype.toString.call(snapshot)) return null;
    const result = existing(scope,op);
    if (result !== undefined) return result;
  }
  if (op === 'stop') return {items:[],partial:true};
  if (op !== 'start' || sessions.length >= 4) return null;
  function save(active: Registry) {
    if (active.length) Object.defineProperty(window,key,{value:Object.freeze(active),configurable:true});
    else Reflect.deleteProperty(window,key);
  }

  const items: PageFault[] = [];
  const start = Date.now(), clock = performance.now();
  const capture = new AbortController(), lifetime = new AbortController();
  let partial = false, muteTimer = 0, expiryTimer = 0;
  function mute() {
    if (capture.signal.aborted) return;
    capture.abort();
    window.clearTimeout(muteTimer);
  }
  function release() {
    if (lifetime.signal.aborted) return;
    mute();
    lifetime.abort();
    window.clearTimeout(expiryTimer);
    items.length = 0;
    const active: Registry | undefined = Object.getOwnPropertyDescriptor(window,key)?.value;
    if (Array.isArray(active) && active.includes(snapshot)) save(active.filter(fn=>fn !== snapshot));
  }
  // 后台标签的计时器可能被延迟；每次事件和读取也要核对截止时间。重复 start 不续期。
  function alive(now: number) {
    const elapsed = Math.max(now - start,performance.now() - clock);
    if (now < start || elapsed >= 45_000) { release(); return false; }
    if (elapsed >= ms) mute();
    return !lifetime.signal.aborted;
  }
  function snapshot(id: string, action: Operation): Batch | null | undefined {
    if (id !== scope) return undefined;
    if (!alive(Date.now())) return null;
    const result = {items:items.map(item=>({...item})),partial};
    if (action === 'stop') release();
    return result;
  }
  function position(value: number) {
    return Number.isSafeInteger(value) && value > 0 && value <= 10_000_000 ? value : undefined;
  }
  function record(event: Event) {
    try {
      const at = Date.now();
      if (event.isTrusted && alive(at) && !capture.signal.aborted) collect(event,at);
    } catch { partial = true; } // 不让被改写的事件属性使观察器自身抛出页面错误。
  }
  function collect(event: Event, at: number) {
    let kind: string, resource: string | undefined, line: number | undefined, column: number | undefined;
    if (event.type === 'unhandledrejection') {
      kind = 'unhandledrejection'; // 不访问 reason 或 promise。
    } else if (event.target instanceof Element) {
      kind = 'resource';
      const tag = event.target.localName;
      resource = ['script','link','img','audio','video','source','track','iframe','object','embed'].includes(tag) ? tag : 'other';
    } else if (event instanceof ErrorEvent) {
      kind = 'Error';
      line = position(event.lineno);
      column = position(event.colno);
      // 不读取异常的 name、message、stack，也不对任意抛出值做字符串转换。
      try {
        const error: unknown = event.error;
        // 支持原生品牌检查时先排除代理，不触发抛出值自定义的 getPrototypeOf。
        const isError = (Error as ErrorConstructor & {isError?:(value:unknown)=>boolean}).isError;
        if (error && typeof error === 'object' && (!isError || isError(error))) {
          switch (Object.getPrototypeOf(error)) {
            case TypeError.prototype: kind = 'TypeError'; break;
            case ReferenceError.prototype: kind = 'ReferenceError'; break;
            case SyntaxError.prototype: kind = 'SyntaxError'; break;
            case RangeError.prototype: kind = 'RangeError'; break;
            case URIError.prototype: kind = 'URIError'; break;
            case EvalError.prototype: kind = 'EvalError'; break;
            case AggregateError.prototype: kind = 'AggregateError'; break;
          }
        }
      } catch { /* 不可辨认的异常只计入 Error。 */ }
    } else return;
    const row = items.find(item=>item.kind === kind && item.resource === resource && item.line === line && item.column === column);
    if (row) {
      row.at = at;
      if (row.count < 1000) row.count++; else partial = true;
    } else if (items.length < 32) {
      const item: PageFault = {kind,at,count:1};
      if (line !== undefined) item.line = line;
      if (column !== undefined) item.column = column;
      if (resource !== undefined) item.resource = resource;
      items.push(item);
    } else partial = true;
  }
  try {
    save([...sessions,snapshot]);
    const options = {capture:true,passive:true,signal:capture.signal};
    window.addEventListener('error',record,options);
    window.addEventListener('unhandledrejection',record,options);
    const cleanup = {capture:true,passive:true,signal:lifetime.signal};
    window.addEventListener('pagehide',release,cleanup);
    const navigation = (window as Window & {navigation?:EventTarget}).navigation;
    navigation?.addEventListener('currententrychange',release,cleanup);
    muteTimer = window.setTimeout(mute,ms);
    expiryTimer = window.setTimeout(release,45_000);
    return {items:[],partial:false};
  } catch { release(); return null; }
}

// MAIN 的返回值完全不可信。只重建允许的枚举和有界整数，不透传对象或额外字段。
function project(batch: Batch | null | undefined): Batch {
  if (!batch) throw new Error();
  const {items:rows,partial} = batch;
  if (!Array.isArray(rows) || rows.length > 32 || typeof partial !== 'boolean') throw new Error();
  const kinds = ['Error','TypeError','ReferenceError','SyntaxError','RangeError','URIError','EvalError','AggregateError','resource','unhandledrejection'];
  const tags = ['script','link','img','audio','video','source','track','iframe','object','embed','other'];
  const now = Date.now();
  const items: PageFault[] = [];
  for (const {kind,at,count,line,column,resource} of rows) {
    if (!kinds.includes(kind) || !Number.isSafeInteger(at) || at < now - 45_000 || at > now + 1000
      || !Number.isSafeInteger(count) || count < 1 || count > 1000) throw new Error();
    const item: PageFault = {kind,at,count};
    if (kind === 'resource') {
      if (!resource || !tags.includes(resource)) throw new Error();
      item.resource = resource;
    } else if (kind !== 'unhandledrejection') {
      for (const pos of [line,column]) {
        if (pos !== undefined && (!Number.isSafeInteger(pos) || pos <= 0 || pos > 10_000_000)) throw new Error();
      }
      if (line !== undefined) item.line = line;
      if (column !== undefined) item.column = column;
    }
    items.push(item);
  }
  return {items,partial};
}

export async function pageErrors(tab: TabRef, documentId: string, scope: string, op: Operation, signal: AbortSignal, ms = 20_000): Promise<Batch> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(tab.tabId) || tab.tabId < 0 || !documentId || !isHttpUrl(tab.url) || isRestrictedUrl(tab.url)
    || typeof scope !== 'string' || !scope || scope.length > 128 || !['start','read','stop'].includes(op)
    || (op === 'start' && (!Number.isFinite(ms) || ms < 1))) throw new Error('仅支持在指定的普通网页上短时观察异常。');
  try {
    // 原地址只交给隔离世界；MAIN 执行前后都核对同一主文档，防止同文档跳转串页。
    await checkDocument(tab,documentId);
    signal.throwIfAborted();
    const duration = op === 'start' ? Math.min(20_000,Math.floor(ms)) : 0;
    const [entry] = await chrome.scripting.executeScript({target:{tabId:tab.tabId,documentIds:[documentId]},world:'MAIN',
      func:listen,args:[scope,op,duration]});
    signal.throwIfAborted();
    if (entry?.documentId !== documentId || entry.frameId !== 0) throw new Error();
    await checkDocument(tab,documentId);
    signal.throwIfAborted();
    return project(entry.result);
  } catch {
    signal.throwIfAborted();
    throw new Error('未获取到页面异常摘要。');
  }
}
