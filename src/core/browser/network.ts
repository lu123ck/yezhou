import { SETTINGS_KEY } from '@/shared/settings';
import { isRestrictedUrl } from '@/core/util/text';
import type { TabRef } from '@/shared/types';

export interface RequestSample {
  url: string;
  from: 'timing' | 'live';
  frame: 'main' | 'child';
  crossFrame?: boolean;
  childDocumentId?: string;
  type: string;
  at: number;
  method?: string;
  status?: number;
  mime?: string;
  bytes?: number;
  totalBytes?: number;
  range?: boolean;
  cached?: boolean;
  durationMs?: number;
  firstByteMs?: number;
  error?: string;
  pending?: boolean;
  redirected?: boolean;
  auth?: boolean;
  allowOrigin?: 'match' | 'wildcard' | 'other' | 'not-seen';
}

export interface RequestBatch {
  samples: RequestSample[];
  partial: boolean;
}

// 只读浏览器已经保留的 Resource Timing。状态、大小和方法按实际记录返回。
function recent(expected: string, since: number): RequestBatch | null {
  if (window.top !== window || location.href !== expected) return null;
  const samples: RequestSample[] = [];
  const frames = document.querySelectorAll<HTMLIFrameElement>('iframe,frame');
  let partial = frames.length > 12;
  function collect(win: Window, frame: RequestSample['frame']) {
    const perf = win.performance;
    const rows = perf.getEntriesByType('resource') as PerformanceResourceTiming[];
    const cap = frame === 'main' ? 350 : 80;
    if (rows.length > cap) partial = true;
    for (let i = rows.length - 1; i >= Math.max(0,rows.length-cap); i--) {
      if (samples.length >= 500) { partial = true; return; }
      const row = rows[i];
      const at = Math.round(perf.timeOrigin + row.startTime);
      if (at < since || !/^https?:\/\//i.test(row.name)) continue;
      if (row.name.length > 4096) { partial = true; continue; }
      const type = row.initiatorType;
      const mime = (row as PerformanceResourceTiming & {contentType?:string}).contentType;
      samples.push({url:row.name, frame, from:'timing', type, at, status:row.responseStatus || undefined,
        mime:mime?.slice(0,100), bytes:row.encodedBodySize || undefined,
        durationMs:Math.round(row.duration), firstByteMs:row.responseStart > 0 ? Math.round(row.responseStart-row.startTime) : undefined,
        redirected:row.redirectEnd > 0 || undefined});
    }
  }
  collect(window,'main');
  for (let i=0; i<Math.min(12,frames.length); i++) {
    try {
      const frame = frames[i];
      if (!frame.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) || !frame.clientWidth || !frame.clientHeight) continue;
      const win = frame.contentWindow;
      if (win && win.location.origin === location.origin) collect(win,'child');
      else partial = true;
    } catch { partial = true; }
  }
  return {samples,partial};
}

export async function recentRequests(tab: TabRef, documentId: string, since: number) {
  const [entry] = await chrome.scripting.executeScript({target:{tabId:tab.tabId,documentIds:[documentId]},func:recent,args:[tab.url,since]});
  if (!entry?.result || entry.documentId !== documentId) throw new Error('未获取到原网页的性能记录。');
  return entry.result;
}

export async function checkDocument(tab: TabRef, documentId: string) {
  const [entry] = await chrome.scripting.executeScript({target:{tabId:tab.tabId,documentIds:[documentId]},args:[tab.url],
    func:(expected:string)=>window.top === window && location.href === expected}).catch(()=>[]);
  if (entry?.documentId !== documentId || entry.frameId !== 0 || entry.result !== true) throw new Error('原网页已变化，本次观察结果已失效。');
}

// 只有能在原主文档里核对可见性的同源直接子页，才可进一步检查其文件候选。
export async function visibleChild(tab: TabRef, documentId: string) {
  try {
    const [entry] = await chrome.scripting.executeScript({target:{tabId:tab.tabId,documentIds:[documentId]},args:[tab.url],
      func:(expected:string)=>{
        const el = window.frameElement;
        return !!el && window.parent === window.top && window.parent.location.href === expected && el.localName === 'iframe'
          && !el.closest('form,[contenteditable],[data-yezhou-ignore],[data-yezhou-toolbar]') && el.clientWidth > 0 && el.clientHeight > 0
          && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
      }});
    return entry?.documentId === documentId && entry.frameId > 0 && entry.result === true;
  } catch { return false; }
}

// 不申请请求头、请求体、extraHeaders 或阻断权限。响应头立即归约为几个固定字段。
function responseInfo(row: RequestSample, event: chrome.webRequest.OnResponseStartedDetails) {
  const headers = event.responseHeaders || [];
  const field = (name: string) => headers.find(h => h.name.toLowerCase() === name)?.value?.trim();
  const mime = field('content-type')?.split(';',1)[0].toLowerCase().trim();
  const size = field('content-length');
  const range = field('content-range');
  const total = range && /^bytes \d+-\d+\/(\d+)$/i.exec(range)?.[1];
  row.status = event.statusCode || undefined;
  row.cached = event.fromCache;
  row.range = !!range || event.statusCode === 206;
  row.auth = headers.some(h => h.name.toLowerCase() === 'www-authenticate');
  if (mime) row.mime = mime.slice(0,100);
  if (size && /^\d{1,15}$/.test(size)) row.bytes = Number(size);
  const encoding = field('content-encoding')?.toLowerCase();
  if (!encoding || encoding === 'identity') {
    if (total && Number.isSafeInteger(+total)) row.totalBytes = +total;
    else if (row.type === 'media' && row.status === 200 && !row.range && row.bytes) row.totalBytes = row.bytes;
  }
  if (event.type === 'xmlhttprequest' && event.initiator && event.initiator !== new URL(event.url).origin) {
    const origin = field('access-control-allow-origin');
    row.allowOrigin = !origin ? 'not-seen' : origin === '*' ? 'wildcard' : origin === event.initiator ? 'match' : 'other';
  }
}

type RequestEvent = chrome.webRequest.OnBeforeRequestDetails;
export const sampleLimit = 500;

/** 注册成功才交回控制权。读取时复制样本，避免状态与长度在核验过程中被下一个事件改写。 */
export function startRequestWatch(tab: TabRef, documentId: string, ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(tab.tabId) || tab.tabId < 0 || !documentId || isRestrictedUrl(tab.url) || !/^https?:/i.test(tab.url)) {
    throw new Error('观察目标须为普通网页的有效标签页和文档。');
  }
  const web = chrome.webRequest;
  if (!web?.onBeforeRequest || !web.onResponseStarted || !web.onCompleted || !web.onBeforeRedirect || !web.onErrorOccurred) {
    throw new Error('缺少网络观察权限。');
  }
  const filter = {tabId:tab.tabId, urls:['http://*/*','https://*/*']};
  const origin = new URL(tab.url).origin;
  const rows: RequestSample[] = [];
  const active = new Map<string, RequestSample>();
  const redirected = new Set<string>();
  const cancel = new AbortController();
  let partial = false, revision = 0, closed = false;
  if (!Number.isInteger(ms) || ms < 1 || ms > 20000) throw new Error('观察时长为 1–20000 毫秒的整数。');
  const deadline=performance.now()+ms;
  function belongs(e: RequestEvent) {
    if (performance.now()>=deadline) { stop(); return false; }
    if (e.tabId !== tab.tabId || !e.documentId || (e.documentLifecycle && e.documentLifecycle !== 'active')
      || e.type === 'main_frame' || e.type === 'sub_frame' || e.type === 'csp_report' || e.type === 'ping'
      || !/^https?:\/\//i.test(e.url) || (e.initiator && !/^https?:\/\//i.test(e.initiator))) return false;
    if (e.frameId === 0) return e.documentId === documentId;
    return e.frameId > 0 && e.parentFrameId === 0 && e.parentDocumentId === documentId;
  }
  function start(e: RequestEvent): undefined {
    if (!belongs(e)) return;
    if (closed) return;
    if (rows.length >= sampleLimit || e.url.length > 4096) { if (!partial) revision++; partial = true; return; }
    revision++;
    const row: RequestSample = {url:e.url,from:'live',method:e.method,type:e.type,at:Math.round(e.timeStamp),
      frame:e.frameId ? 'child' : 'main',crossFrame:e.frameId !== 0 && e.initiator !== origin,
      childDocumentId:e.frameId && e.initiator === origin ? e.documentId : undefined,
      redirected:redirected.has(e.requestId),pending:true};
    active.set(e.requestId,row);
    rows.push(row);
  }
  function find(e: RequestEvent) {
    const row = active.get(e.requestId);
    if (!closed && row && row.url === e.url && belongs(e)) { revision++; return row; }
  }
  function started(e: chrome.webRequest.OnResponseStartedDetails) {
    const row = find(e);
    if (!row) return;
    row.firstByteMs = Math.max(0,Math.round(e.timeStamp) - row.at);
    responseInfo(row,e);
  }
  function finish(e: chrome.webRequest.OnCompletedDetails | chrome.webRequest.OnBeforeRedirectDetails | chrome.webRequest.OnErrorOccurredDetails) {
    const row = find(e);
    if (!row) return;
    active.delete(e.requestId);
    row.pending = false;
    row.durationMs = Math.max(0,Math.round(e.timeStamp) - row.at);
    row.cached = e.fromCache;
    if ('error' in e) row.error = /^net::ERR_[A-Z_0-9]{1,64}$/.test(e.error) ? e.error : 'network-error';
    else {
      row.status = e.statusCode || undefined;
      if ('redirectUrl' in e) {
        row.redirected = true;
        redirected.add(e.requestId);
      }
    }
  }
  const moved = (id: number) => { if (id === tab.tabId) cancel.abort(); };
  const updated = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
    if (info.status === 'loading' || info.url || info.discarded || info.frozen) moved(id);
  };
  const changed = (items: Record<string,unknown>, area: string) => {
    if (area === 'local' && Object.hasOwn(items,SETTINGS_KEY)) cancel.abort();
  };
  const cleanup: (()=>void)[] = [];
  function listen<T>(event: {removeListener(fn:T):void}, fn:T, add:()=>void) {
    add(); cleanup.push(()=>event.removeListener(fn));
  }
  let resolve!: () => void;
  const done = new Promise<void>(finish => { resolve = finish; });
  const timer = setTimeout(stop, ms);
  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    cancel.signal.removeEventListener('abort', stop);
    for (const remove of cleanup.reverse()) {
      try { remove(); } catch { /* 扩展上下文可能已卸载，仍清理其余订阅。 */ }
    }
    active.clear(); redirected.clear();
    if (signal.aborted || cancel.signal.aborted) rows.length = 0;
    resolve();
  }
  function snapshot(): RequestBatch {
    signal.throwIfAborted();
    if (cancel.signal.aborted) throw new Error('原网页已刷新、跳转、关闭或设置有变，网络观察已停止。');
    return {samples:rows.map(row=>({...row})),partial};
  }
  try {
    signal.addEventListener('abort',stop,{once:true});
    cancel.signal.addEventListener('abort',stop,{once:true});
    listen(chrome.tabs.onUpdated,updated,()=>chrome.tabs.onUpdated.addListener(updated));
    listen(chrome.tabs.onRemoved,moved,()=>chrome.tabs.onRemoved.addListener(moved));
    listen(chrome.tabs.onDetached,moved,()=>chrome.tabs.onDetached.addListener(moved));
    listen(chrome.storage.onChanged,changed,()=>chrome.storage.onChanged.addListener(changed));
    listen(web.onBeforeRequest,start,()=>web.onBeforeRequest.addListener(start,filter));
    listen(web.onResponseStarted,started,()=>web.onResponseStarted.addListener(started,filter,['responseHeaders']));
    listen(web.onBeforeRedirect,finish,()=>web.onBeforeRedirect.addListener(finish,filter));
    listen(web.onCompleted,finish,()=>web.onCompleted.addListener(finish,filter));
    listen(web.onErrorOccurred,finish,()=>web.onErrorOccurred.addListener(finish,filter));
    return { snapshot, stop, done, get running() { return !closed; }, get revision() { return revision; }, get count() { return rows.length; } };
  } catch {
    stop();
    signal.throwIfAborted();
    throw new Error('未能开始观察新请求。');
  }
}

/** 仅在明确要等一段时间（例如用户自己重现问题）时使用。 */
export async function watchRequests(tab: TabRef, documentId: string, ms: number, signal: AbortSignal, ready: () => void): Promise<RequestBatch> {
  const watch = startRequestWatch(tab,documentId,ms,signal);
  try {
    ready();
    await watch.done;
    return watch.snapshot();
  } finally { watch.stop(); }
}
