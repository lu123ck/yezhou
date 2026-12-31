// 精简版 MCP 客户端：支持 Streamable HTTP（2025-03-26 起）与旧版 HTTP+SSE（2024-11-05）两种传输方式
import { readSse } from '@/core/llm/sse';
import { combineSignals } from '@/core/util/async';

declare const __APP_VERSION__: string;

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
}

export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name?: string; description?: string; mimeType?: string }
  | { type: 'resource'; resource: { uri: string; mimeType?: string; text?: string; blob?: string } };

export interface McpCallResult {
  content: McpContent[];
  isError?: boolean;
  structuredContent?: unknown;
}

export interface McpServerInfo {
  name: string;
  version?: string;
  title?: string;
  protocolVersion: string;
  instructions?: string;
  transport: 'streamable-http' | 'sse';
}

interface JsonRpcMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: any;
  error?: { code: number; message: string; data?: unknown };
}

export class McpError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'McpError';
    this.status = status;
  }
}

class SessionExpired extends McpError {}

function httpError(status: number, body: string, authHeader?: string | null): McpError {
  const detail = body ? `：${body.slice(0, 200)}` : '';
  if (status === 401 || status === 403) {
    const oauth = authHeader && /bearer|oauth|resource_metadata/i.test(authHeader);
    return new McpError(
      oauth
        ? `服务器要求授权（${status}）。页舟支持 Authorization 请求头和带令牌的服务地址。`
        : `没有访问权限（${status}）${detail}`,
      status,
    );
  }
  if (status === 404) return new McpError(`地址不存在（404）${detail}`, status);
  return new McpError(`服务器返回错误（HTTP ${status}）${detail}`, status);
}

/** 对服务器发来的请求给出最小回应（我们没有声明 roots / sampling 等能力） */
function answerServerRequest(msg: JsonRpcMessage): JsonRpcMessage {
  if (msg.method === 'ping') return { jsonrpc: '2.0', id: msg.id, result: {} };
  if (msg.method === 'roots/list') return { jsonrpc: '2.0', id: msg.id, result: { roots: [] } };
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `客户端不支持 ${msg.method}` } };
}

interface Transport {
  readonly kind: 'streamable-http' | 'sse';
  start(signal?: AbortSignal): Promise<void>;
  request(msg: JsonRpcMessage, signal: AbortSignal): Promise<JsonRpcMessage>;
  notify(msg: JsonRpcMessage): Promise<void>;
  setProtocolVersion(v: string): void;
  close(): Promise<void>;
}

// ---------------- Streamable HTTP ----------------

class StreamableHttpTransport implements Transport {
  readonly kind = 'streamable-http' as const;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;

  constructor(private url: string, private headers: Record<string, string>) {}

  async start() {}

  setProtocolVersion(v: string) {
    this.protocolVersion = v;
  }

  private buildHeaders(): Record<string, string> {
    const h: Record<string, string> = {
      ...this.headers,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion) h['MCP-Protocol-Version'] = this.protocolVersion;
    return h;
  }

  private async post(body: JsonRpcMessage, signal?: AbortSignal): Promise<Response> {
    let resp: Response;
    try {
      resp = await fetch(this.url, { redirect: 'error', credentials: 'omit', method: 'POST', headers: this.buildHeaders(), body: JSON.stringify(body), signal });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || (err as Error)?.name === 'TimeoutError') throw err;
      throw new McpError(`连接 MCP 服务器失败：${(err as Error)?.message || err}`);
    }
    const sid = resp.headers.get('mcp-session-id');
    if (sid && resp.ok && body.method === 'initialize') this.sessionId = sid;
    if (resp.status === 404 && this.sessionId && body.method !== 'initialize') {
      this.sessionId = null;
      throw new SessionExpired('会话已过期');
    }
    if (!resp.ok && resp.status !== 202) {
      const text = await resp.text().catch(() => '');
      throw httpError(resp.status, text, resp.headers.get('www-authenticate'));
    }
    return resp;
  }

  async request(msg: JsonRpcMessage, signal: AbortSignal): Promise<JsonRpcMessage> {
    const resp = await this.post(msg, signal);
    if (resp.status === 202) throw new McpError('服务器没有返回结果（202）');
    const type = resp.headers.get('content-type') || '';
    if (type.includes('text/event-stream') && resp.body) {
      for await (const ev of readSse(resp.body, signal)) {
        if (!ev.data.trim()) continue;
        let data: JsonRpcMessage | JsonRpcMessage[];
        try {
          data = JSON.parse(ev.data);
        } catch {
          continue;
        }
        for (const m of Array.isArray(data) ? data : [data]) {
          if (m.id === msg.id && (m.result !== undefined || m.error)) return m;
          if (m.method && m.id != null) this.post(answerServerRequest(m)).catch(() => {});
        }
      }
      throw new McpError('服务器关闭了连接，但没有返回结果');
    }
    const text = await resp.text();
    let data: JsonRpcMessage | JsonRpcMessage[];
    try {
      data = JSON.parse(text);
    } catch {
      throw new McpError(`服务器返回的不是 JSON-RPC 数据：${text.slice(0, 120)}`);
    }
    const list = Array.isArray(data) ? data : [data];
    const hit = list.find((m) => m.id === msg.id && (m.error || m.result !== undefined));
    if (!hit) throw new McpError('未收到与请求匹配的 JSON-RPC 响应。');
    return hit;
  }

  async notify(msg: JsonRpcMessage) {
    const resp = await this.post(msg, AbortSignal.timeout(15000));
    await resp.body?.cancel().catch(() => {});
  }

  async close() {
    if (!this.sessionId) return;
    const headers = this.buildHeaders();
    this.sessionId = null;
    await fetch(this.url, { redirect: 'error', credentials: 'omit', method: 'DELETE', signal: AbortSignal.timeout(3000), headers }).catch(() => {});
  }
}

// ---------------- 旧版 HTTP + SSE ----------------

class SseTransport implements Transport {
  readonly kind = 'sse' as const;
  private endpoint: string | null = null;
  private controller = new AbortController();
  private pending = new Map<string, { resolve: (m: JsonRpcMessage) => void; reject: (e: Error) => void }>();
  private closed = false;

  constructor(private url: string, private headers: Record<string, string>) {}

  setProtocolVersion() {}

  async start(signal?: AbortSignal) {
    let resp: Response;
    // 初始化后移除调用方的取消监听，保留连接自己的关闭信号。
    const startSignal = this.controller.signal;
    const cancel = () => this.controller.abort(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    const dispose = () => signal?.removeEventListener('abort', cancel);
    try {
      resp = await fetch(this.url, { redirect: 'error', credentials: 'omit', headers: { ...this.headers, Accept: 'text/event-stream' }, signal: startSignal });
    } catch (err) {
      dispose();
      if ((err as Error)?.name === 'AbortError') throw err;
      throw new McpError(`连接 MCP 服务器失败：${(err as Error)?.message || err}`);
    }
    if (!resp.ok || !resp.body) {
      dispose();
      const text = await resp.text().catch(() => '');
      throw httpError(resp.status, text, resp.headers.get('www-authenticate'));
    }
    const body = resp.body;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new McpError('等待 SSE endpoint 事件超时。')), 15000);
      (async () => {
        try {
          for await (const ev of readSse(body, startSignal)) {
            if (ev.event === 'endpoint') {
              const endpoint = new URL(ev.data.trim(), this.url);
              if (endpoint.origin !== new URL(this.url).origin || endpoint.username || endpoint.password) throw new McpError('SSE 地址与服务器不同源或含登录信息，已阻止转发授权信息。');
              this.endpoint = endpoint.href;
              clearTimeout(timer);
              resolve();
            } else if (ev.event === 'message' || !ev.event) {
              this.dispatch(ev.data);
            }
          }
        } catch (err) {
          clearTimeout(timer);
          reject(err);
        } finally {
          this.closed = true;
          clearTimeout(timer);
          const err = new McpError('与 MCP 服务器的连接已断开');
          if (!this.endpoint) reject(err);
          this.failAll(err);
        }
      })();
    }).finally(dispose);
  }

  private dispatch(raw: string) {
    let data: JsonRpcMessage | JsonRpcMessage[];
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    for (const m of Array.isArray(data) ? data : [data]) {
      if (m.method && m.id != null) {
        this.send(answerServerRequest(m)).catch(() => {});
        continue;
      }
      if (m.id == null) continue;
      const waiter = this.pending.get(String(m.id));
      if (waiter) {
        this.pending.delete(String(m.id));
        waiter.resolve(m);
      }
    }
  }

  private failAll(err: Error) {
    for (const w of this.pending.values()) w.reject(err);
    this.pending.clear();
  }

  private async send(msg: JsonRpcMessage, signal = AbortSignal.timeout(15000)) {
    if (!this.endpoint) throw new McpError('尚未连接');
    const resp = await fetch(this.endpoint, { redirect: 'error', credentials: 'omit', signal,
      method: 'POST',
      headers: { ...this.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
    });
    if (!resp.ok && resp.status !== 202) {
      const text = await resp.text().catch(() => '');
      throw httpError(resp.status, text, resp.headers.get('www-authenticate'));
    }
    await resp.body?.cancel().catch(() => {});
  }

  request(msg: JsonRpcMessage, signal: AbortSignal): Promise<JsonRpcMessage> {
    if (this.closed) return Promise.reject(new SessionExpired('连接已关闭'));
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const key = String(msg.id);
      const onAbort = () => {
        this.pending.delete(key);
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('已取消', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(key, {
        resolve: (m) => {
          signal.removeEventListener('abort', onAbort);
          resolve(m);
        },
        reject: (e) => {
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      });
      this.send(msg, signal).catch((err) => {
        this.pending.delete(key);
        signal.removeEventListener('abort', onAbort);
        reject(err);
      });
    });
  }

  async notify(msg: JsonRpcMessage) {
    await this.send(msg);
  }

  async close() {
    this.closed = true;
    this.controller.abort();
    this.failAll(new McpError('连接已关闭'));
  }
}

// ---------------- 客户端 ----------------

export interface McpClientOptions {
  url: string;
  transport: 'auto' | 'streamable-http' | 'sse';
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export class McpClient {
  private transport: Transport | null = null;
  private nextId = 1;
  info: McpServerInfo | null = null;

  constructor(private opts: McpClientOptions) {}

  get connected() {
    return !!this.info;
  }

  async connect(signal?: AbortSignal): Promise<McpServerInfo> {
    const headers = this.opts.headers || {};
    const order: ('streamable-http' | 'sse')[] =
      this.opts.transport === 'auto'
        ? /\/sse\/?(\?|$)/i.test(this.opts.url)
          ? ['sse', 'streamable-http']
          : ['streamable-http', 'sse']
        : [this.opts.transport];
    const errors: unknown[] = [];
    for (const kind of order) {
      const transport = kind === 'sse' ? new SseTransport(this.opts.url, headers) : new StreamableHttpTransport(this.opts.url, headers);
      try {
        const { signal: s, dispose } = combineSignals([signal], 20000);
        try {
          await transport.start(s);
          this.transport = transport;
          this.info = await this.initialize(s);
        } finally {
          dispose();
        }
        return this.info;
      } catch (err) {
        errors.push(err);
        this.transport = null;
        await transport.close().catch(() => {});
        if ((err as Error)?.name === 'AbortError') throw err;
        // 鉴权错误换传输方式也没用
        if (err instanceof McpError && (err.status === 401 || err.status === 403)) throw err;
      }
    }
    // 第一种方式返回 400/404/405/406 通常说明传输方式不对，此时报告后一种的错误更有参考价值
    const first = errors[0];
    const mismatch = first instanceof McpError && [400, 404, 405, 406].includes(first.status ?? 0);
    const err = mismatch ? errors[errors.length - 1] : first;
    throw err instanceof Error ? err : new McpError(String(err));
  }

  private async initialize(signal: AbortSignal): Promise<McpServerInfo> {
    const res = await this.rawRequest(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'ai-sidepanel-assistant', title: 'AI 侧边栏助手', version: __APP_VERSION__ },
      },
      signal,
    );
    const version = String(res?.protocolVersion || '');
    if (!MCP_SUPPORTED_VERSIONS.includes(version)) throw new McpError(`MCP 协议版本不兼容，服务器返回：${version || '未指定'}`);
    this.transport!.setProtocolVersion(version);
    await this.transport!.notify({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return {
      name: res?.serverInfo?.name || '未命名服务',
      title: res?.serverInfo?.title,
      version: res?.serverInfo?.version,
      protocolVersion: version,
      instructions: typeof res?.instructions === 'string' ? res.instructions : undefined,
      transport: this.transport!.kind,
    };
  }

  private async rawRequest(method: string, params: unknown, signal: AbortSignal): Promise<any> {
    if (!this.transport) throw new McpError('尚未连接');
    const msg: JsonRpcMessage = { jsonrpc: '2.0', id: this.nextId++, method, params };
    const resp = await this.transport.request(msg, signal);
    if (resp.error) throw new McpError(`${resp.error.message || '调用失败'}${resp.error.code ? `（${resp.error.code}）` : ''}`);
    return resp.result;
  }

  /** 发送请求；会话过期时自动重新初始化一次 */
  async request(method: string, params: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<any> {
    if (!this.transport || !this.info) await this.connect(signal);
    const { signal: s, dispose } = combineSignals([signal], timeoutMs ?? this.opts.timeoutMs ?? 60000);
    try {
      return await this.rawRequest(method, params, s);
    } catch (err) {
      if (err instanceof SessionExpired) {
        this.info = null;
        if (method === 'tools/call') throw new McpError('MCP 会话已过期，本次调用结果未知。');
        await this.connect(signal);
        return await this.rawRequest(method, params, s);
      }
      throw err;
    } finally {
      dispose();
    }
  }

  async listTools(signal?: AbortSignal): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {}, signal, 30000);
      for (const t of res?.tools ?? []) if (t?.name) tools.push(t);
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<McpCallResult> {
    const res = await this.request('tools/call', { name, arguments: args }, signal, timeoutMs);
    return { content: Array.isArray(res?.content) ? res.content : [], isError: !!res?.isError, structuredContent: res?.structuredContent };
  }

  async close() {
    const t = this.transport;
    this.transport = null;
    this.info = null;
    await t?.close().catch(() => {});
  }
}
