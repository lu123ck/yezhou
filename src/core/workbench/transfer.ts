import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { publicResource } from '@/core/browser/publicUrl';
import { fileAccess } from '@/core/browser/pageAccess';
import { abortError } from '@/core/util/async';
import { IMPORT_LIMIT, MB } from './protocol';

export { publicResource };

const MEMORY_LIMIT = 8 * MB;
const TEMP = 'yezhou-workbench-transfer';
const spaceError = '本机暂存空间不足或不可用。';
const notFile = '该地址返回了网页或播放清单。';
const incomplete = '文件长度校验失败。';
class TransferError extends Error {}
export class FileResponseError extends TransferError {
  constructor(readonly status:number) { super(`工作文件下载失败（HTTP ${status}）。`); }
}

type Options = { limit: number; signal: AbortSignal; check: () => Promise<void>; attachment?: boolean };
const timeoutError = () => new DOMException('工作文件下载超时。', 'TimeoutError');

// 为 check、存储和自定义响应流单独监听中止事件，等待结束后移除监听。
async function wait<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  let stop!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
  });
  try {
    const result = await Promise.race([cancelled, task]);
    signal.throwIfAborted();
    return result;
  } finally { signal.removeEventListener('abort', stop); }
}

function monitor({ signal: caller, check }: Options) {
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort(caller.reason?.name === 'TimeoutError' ? timeoutError() : abortError());
  if (caller.aborted) stop(); else caller.addEventListener('abort', stop, { once: true });
  const timeout = () => controller.abort(timeoutError());
  const deadline = setTimeout(timeout, 15 * 60_000);
  let idle: ReturnType<typeof setTimeout>;
  function resetIdle() { clearTimeout(idle); idle = setTimeout(timeout, 30_000); }
  resetIdle();
  let pending: Promise<void> | undefined;
  function verify() {
    return pending ??= Promise.resolve().then(() => { if (!signal.aborted) return check(); })
      .catch(() => controller.abort(new TransferError('页面、模型或授权状态已变化，下载已停止。')))
      .finally(() => { pending = undefined; });
  }
  const poll = setInterval(verify, 1000);
  return {
    signal, resetIdle,
    async checkpoint(last = false) {
      signal.throwIfAborted();
      if (last) {
        clearInterval(poll);
        if (pending) await wait(pending, signal); // 尾检在文件完成后重新启动。
      }
      await wait(verify(), signal);
    },
    close() {
      clearTimeout(deadline); clearTimeout(idle); clearInterval(poll);
      caller.removeEventListener('abort', stop);
      controller.abort();
    },
  };
}

interface TemporaryDB extends DBSchema {
  chunks: { key: [string, number]; value: Blob };
}
type Stage = { db: IDBPDatabase<TemporaryDB>; id: string; available: number };
const range = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

async function staged(limit: number, signal: AbortSignal, run: (stage?: Stage) => Promise<Blob>) {
  const locks = globalThis.navigator?.locks;
  if (limit < MB || !globalThis.indexedDB || !locks) return run();
  const id = crypto.randomUUID();
  return locks.request(`${TEMP}:${id}`, { signal }, async () => {
    const opening = openDB<TemporaryDB>(TEMP, 1, { upgrade(db) { db.createObjectStore('chunks'); } });
    let db: IDBPDatabase<TemporaryDB>;
    try { db = await wait(opening, signal); } catch (error) {
      void opening.then(connection => connection.close(), () => {});
      throw error;
    }
    try {
      // 异常退出会释放 Web Lock。只回收能立即取得锁的旧任务，不按时间猜测其他窗口是否还在写。
      const keys = await wait(db.getAllKeys('chunks'), signal);
      for (const owner of new Set(keys.map(([owner]) => owner))) {
        await wait(locks.request(`${TEMP}:${owner}`, { ifAvailable: true }, lock =>
          lock ? db.delete('chunks', range(owner)) : undefined), signal);
      }
      const estimate = navigator.storage?.estimate?.().catch(() => undefined);
      const { quota, usage }: StorageEstimate = await wait(estimate ?? Promise.resolve(undefined), signal) ?? {};
      // 按实际大小估算，为会话库另存 Blob 留一份空间，写入时再校验配额。
      const available = quota == null || usage == null ? Infinity : Math.max(0, (quota - usage) / 2);
      return await run({ id, db, available });
    } finally {
      // 即使 signal 已停止也先排入删除事务。连接关闭会等待已排队的事务完成。
      try { await wait(db.delete('chunks', range(id)), signal); } finally { db.close(); }
    }
  });
}

function destination(limit: number, signal: AbortSignal, stage?: Stage) {
  const buffer = new Uint8Array(Math.min(limit, MB));
  const memory: Blob[] = [];
  let size = 0, used = 0, count = 0;
  function requireSpace(bytes: number) {
    if (size + bytes > limit) throw new TransferError('工作文件超过下载大小上限。');
    if (size + bytes > (stage?.available ?? MEMORY_LIMIT)) throw new TransferError(spaceError);
  }
  return {
    requireSpace,
    async append(bytes: Uint8Array) {
      requireSpace(bytes.byteLength);
      size += bytes.byteLength;
      for (let offset = 0; offset < bytes.byteLength;) {
        const n = Math.min(buffer.length - used, bytes.byteLength - offset);
        buffer.set(bytes.subarray(offset, offset + n), used);
        used += n; offset += n;
        if (used < buffer.length) continue;
        const block = new Blob([buffer]);
        if (stage) await wait(stage.db.put('chunks', block, [stage.id, count]), signal);
        else memory.push(block);
        count++; used = 0;
      }
    },
    async finish() {
      // 取回的是有序的原生 Blob 引用，不读取各块的 ArrayBuffer，也不返回依赖临时路径的 File。
      const parts = stage && count ? await wait(stage.db.getAll('chunks', range(stage.id)), signal) : memory;
      const file = new Blob([...parts, buffer.subarray(0, used)], { type: 'application/octet-stream' });
      if (parts.length !== count || file.size !== size) throw new TransferError(incomplete);
      return file;
    },
  };
}

function inspectPrefix(bytes: Uint8Array) {
  const start = new TextDecoder().decode(bytes).replace(/\0/g, '').replace(/^�{2}/, '')
    .replace(/<!--[^]*?-->|<\?xml[^>]*>/gi, '').trimStart();
  if (/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(start)) throw new TransferError('文件含私钥标记，导入已停止。');
  if (/^(?:#EXT(?:M3U|INF:|-X-)|\[playlist\]|<!doctype\s+html\b|<(?:[\w.-]+:)?(?:html|head|body|title|meta|script|form|input|mpd|smoothstreamingmedia|playlist)\b)/i.test(start)
    || /^<[^]*?<(?:form|input|html|body)\b/i.test(start) || /^(?:login required|sign in to continue|请先登录|请登录后)/i.test(start)) throw new TransferError(notFile);
}

async function receive(url: string, job: ReturnType<typeof monitor>, output: ReturnType<typeof destination>) {
  const { signal } = job;
  signal.throwIfAborted();
  output.requireSpace(1);
  const response = await wait(fetch(url, { method: 'GET', signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
    referrer: '', referrerPolicy: 'no-referrer' }), signal);
  const reader = response.body?.getReader();
  try {
    const { status, headers } = response;
    if (status !== 200) throw new FileResponseError(status);
    if (response.redirected || (response.url && response.url !== url) || headers.has('content-range')
      || /multipart\/byteranges/i.test(headers.get('content-type') || '')) throw new TransferError('收到重定向或部分文件响应。');
    if (headers.has('www-authenticate')) throw new TransferError('文件响应含身份验证要求。');
    if (/html|mpegurl|m3u8?|dash\+xml|ms-sstr|xspf|scpls/i.test(headers.get('content-type') || '')) throw new TransferError(notFile);
    const length = headers.get('content-length');
    if (length != null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) throw new TransferError(incomplete);
    if (!reader || (length != null && !Number(length))) throw new TransferError('下载的文件或分段为空。');
    if (length != null) output.requireSpace(Number(length));
    // fetch 自动解码压缩响应。仅在未编码时，Content-Length 才能和读取的字节数直接比较。
    const encoded = (headers.get('content-encoding') || 'identity').toLowerCase() !== 'identity';
    const expected = length != null && !encoded ? Number(length) : undefined;
    const prefix = new Uint8Array(8192);
    let size = 0, inspectAt = 32;
    job.resetIdle();
    for (;;) {
      const { done, value } = await wait(reader.read(), signal);
      if (done) break;
      if (!value.byteLength) continue;
      job.resetIdle();
      if (expected != null && size + value.byteLength > expected) throw new TransferError(incomplete);
      if (size < prefix.length) {
        prefix.set(value.subarray(0, prefix.length - size), size);
        if (size + value.byteLength >= inspectAt) {
          inspectPrefix(prefix.subarray(0, size + value.byteLength));
          inspectAt = Math.min(prefix.length, 2 * (size + value.byteLength));
        }
      }
      size += value.byteLength;
      await output.append(value);
    }
    if (!size) throw new TransferError('下载的文件或分段为空。');
    if (size < prefix.length) inspectPrefix(prefix.subarray(0, size));
    if (expected != null && size !== expected) throw new TransferError(incomplete);
  } finally {
    void reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

export async function transfer(urls: URL[], options: Options): Promise<Blob> {
  const { limit } = options;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > IMPORT_LIMIT) throw new TransferError('下载上限须为正整数字节，最多 256 MiB。');
  if (!Array.isArray(urls) || !urls.length || urls.length > 500) throw new TransferError('需提供 1–500 个资源地址。');
  // 在首次 await 前冻结所有地址，后续不再读取调用方可改写的 URL 对象。
  const attachment = !!options.attachment && urls.length===1;
  const sources = Array.from(urls, url => publicResource(url?.href,attachment));
  if (sources[0].protocol==='http:' && fileAccess(sources[0],true)!=='auto') throw new TransferError('HTTP 附件需要不带参数的公开静态链接。');
  if (sources.some(url => url.origin !== sources[0].origin)) throw new TransferError('分段来源不一致。');
  const job = monitor(options);
  try {
    await job.checkpoint();
    const file = await staged(limit, job.signal, async stage => {
      const output = destination(limit, job.signal, stage);
      for (const [index, url] of sources.entries()) {
        if (index) await job.checkpoint();
        await receive(url.href, job, output);
      }
      return output.finish();
    });
    await job.checkpoint(true);
    return file;
  } catch (error) {
    if (job.signal.aborted) throw job.signal.reason;
    if (error instanceof TransferError) throw error;
    const name = (error as Error)?.name;
    if (name === 'QuotaExceededError') throw new TransferError(spaceError);
    if (name === 'AbortError') throw abortError();
    if (name === 'TimeoutError') throw timeoutError();
    throw new TransferError('工作文件下载或暂存失败。');
  } finally { job.close(); }
}
