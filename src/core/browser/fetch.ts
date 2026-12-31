// 模型读取公开资料不携带登录态；服务地址只在用户的设置页指定。
import { combineSignals } from '@/core/util/async';

export function httpUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('HTTP(S) 地址格式无效。'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('仅支持不含用户名和密码的 HTTP(S) 地址。');
  return url;
}

export function serviceUrl(raw: string): URL {
  const url = httpUrl(raw);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('远程服务仅支持 HTTPS，本机的 localhost、127.0.0.1 和 [::1] 也支持 HTTP。');
  }
  return url;
}

export async function readLimited(stream: ReadableStream<Uint8Array>, limit: number): Promise<ArrayBuffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error(`内容超过 ${Math.round(limit / 1048576)} MB 上限。`);
      chunks.push(value.slice());
    }
    return new Blob(chunks).arrayBuffer();
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function fetchResource(raw: string, opts: { signal?: AbortSignal; maxBytes?: number; page?: boolean } = {}) {
  const url = httpUrl(raw);
  const { signal, dispose } = combineSignals([opts.signal], 30000);
  try {
    const resp = await fetch(url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      ...(opts.page && { cache: 'no-store', referrer: '' }) });
    if (opts.page && (resp.status !== 200 || resp.redirected || (resp.url && resp.url !== url.href)
      || resp.headers.has('content-range') || resp.headers.has('www-authenticate'))) {
      await resp.body?.cancel();
      throw new Error('未收到完整的公开页面。');
    }
    if (!resp.ok || !resp.body) throw new Error(`读取失败（HTTP ${resp.status}）。`);
    const limit = opts.maxBytes ?? 24 * 1048576;
    if (Number(resp.headers.get('content-length')) > limit) {
      await resp.body.cancel();
      throw new Error(`文件超过 ${limit / 1048576} MB 上限。`);
    }
    return { data: await readLimited(resp.body, limit), mime: resp.headers.get('content-type') || '', finalUrl: resp.url || raw };
  } finally { dispose(); }
}
