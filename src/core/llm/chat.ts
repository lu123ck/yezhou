// OpenAI 兼容 Chat Completions 客户端：流式输出、工具调用、思考过程、用量统计
import { validContextWindow } from '@/shared/modelContext';
import { parseHeaders, parseJsonObject } from '@/shared/settings';
import type { Provider, Usage } from '@/shared/types';
import { readSse } from './sse';
import { LlmError, describeHttpError, extractErrorDetail } from './errors';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface ApiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ApiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[] | null;
  tool_calls?: ApiToolCall[];
  tool_call_id?: string;
  reasoning_content?: string;
}

export interface ApiTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface StreamCallbacks {
  onReasoning?: (delta: string) => void;
  onText?: (delta: string) => void;
  /** 模型正在生成工具调用（参数还没写完），用于界面提前展示 */
  onToolCallsPreview?: (calls: { id: string; name: string }[]) => void;
}

export interface ChatRequest {
  provider: Provider;
  model: string;
  messages: ApiMessage[];
  tools?: ApiTool[];
  temperature?: number | null;
  maxTokens?: number | null;
  includeUsage?: boolean;
  signal?: AbortSignal;
  callbacks?: StreamCallbacks;
  /** 不使用流式（生成标题等辅助请求） */
  stream?: boolean;
}

export interface ChatResult {
  text: string;
  reasoning: string;
  reasoningField?: 'reasoning_content' | 'reasoning';
  toolCalls: ApiToolCall[];
  finishReason?: string;
  usage?: Usage;
}

export function normalizeBaseUrl(url: string): string {
  let u = (url || '').trim().replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  return u;
}

export function buildHeaders(provider: Provider): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  try {
    Object.assign(headers, parseHeaders(provider.headers));
  } catch {
    /* 设置页面会校验，这里忽略格式错误 */
  }
  return headers;
}

/**
 * 把内容开头的 <think>…</think> 拆成思考过程。
 * 部分模型（如通过某些供应商访问的 DeepSeek-R1、QwQ）会把思考写进正文。
 */
export class ThinkTagSplitter {
  private state: 'start' | 'think' | 'text' = 'start';
  private pending = '';

  feed(delta: string): { reasoning: string; text: string } {
    let reasoning = '';
    let text = '';
    this.pending += delta;
    while (this.pending) {
      if (this.state === 'start') {
        const trimmed = this.pending.replace(/^\s+/, '');
        if (!trimmed) return { reasoning, text };
        if ('<think>'.startsWith(trimmed) && trimmed.length < 7) return { reasoning, text };
        if (trimmed.startsWith('<think>')) {
          this.state = 'think';
          this.pending = trimmed.slice(7);
        } else {
          this.state = 'text';
        }
        continue;
      }
      if (this.state === 'think') {
        const end = this.pending.indexOf('</think>');
        if (end === -1) {
          // 保留可能是半个结束标签的尾巴
          const keep = partialSuffix(this.pending, '</think>');
          reasoning += this.pending.slice(0, this.pending.length - keep);
          this.pending = this.pending.slice(this.pending.length - keep);
          return { reasoning, text };
        }
        reasoning += this.pending.slice(0, end);
        this.pending = this.pending.slice(end + 8).replace(/^\s+/, '');
        this.state = 'text';
        continue;
      }
      text += this.pending;
      this.pending = '';
    }
    return { reasoning, text };
  }

  flush(): { reasoning: string; text: string } {
    const rest = this.pending;
    this.pending = '';
    if (this.state === 'think') return { reasoning: rest, text: '' };
    return { reasoning: '', text: rest };
  }
}

function partialSuffix(text: string, tag: string): number {
  for (let len = Math.min(tag.length - 1, text.length); len > 0; len--) {
    if (tag.startsWith(text.slice(text.length - len))) return len;
  }
  return 0;
}

interface ToolCallAcc {
  id: string;
  name: string;
  args: string;
}

/** 累积流式返回的 tool_calls 片段，兼容各家不太一致的分片方式 */
export class ToolCallAccumulator {
  private calls = new Map<string, ToolCallAcc>();
  private order: string[] = [];
  private lastKey: string | null = null;

  push(delta: { index?: number; id?: string; function?: { name?: string; arguments?: string } }): void {
    let key: string;
    if (typeof delta.index === 'number') key = `i${delta.index}`;
    else if (delta.id) key = this.findById(delta.id) ?? `id:${delta.id}`;
    else key = this.lastKey ?? 'i0';

    let entry = this.calls.get(key);
    if (!entry) {
      entry = { id: delta.id || '', name: '', args: '' };
      this.calls.set(key, entry);
      this.order.push(key);
    }
    this.lastKey = key;
    if (delta.id) entry.id = delta.id;
    const name = delta.function?.name;
    if (name) {
      if (!entry.name || name.startsWith(entry.name)) entry.name = name;
      else if (!entry.name.endsWith(name)) entry.name += name;
    }
    const args = delta.function?.arguments;
    if (typeof args === 'string' && args) {
      if (entry.args && args.length > entry.args.length && args.startsWith(entry.args)) entry.args = args;
      else entry.args += args;
    } else if (args && typeof args === 'object') {
      entry.args = JSON.stringify(args);
    }
  }

  private findById(id: string): string | null {
    for (const [k, v] of this.calls) if (v.id === id) return k;
    return null;
  }

  preview(): { id: string; name: string }[] {
    return this.order.map((k) => this.calls.get(k)!).filter((c) => c.name).map((c) => ({ id: c.id, name: c.name }));
  }

  result(): ApiToolCall[] {
    return this.order
      .map((k) => this.calls.get(k)!)
      .filter((c) => c.name)
      .map((c, i) => ({
        id: c.id || `call_${Date.now().toString(36)}_${i}`,
        type: 'function' as const,
        function: { name: c.name, arguments: c.args.trim() || '{}' },
      }));
  }
}

function readUsage(u: Record<string, unknown> | undefined | null): Usage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
  const completion = Number(u.completion_tokens ?? u.output_tokens ?? 0);
  const total = Number(u.total_tokens ?? prompt + completion);
  if (!prompt && !completion && !total) return undefined;
  return { prompt, completion, total };
}

function buildBody(req: ChatRequest, dropped: Set<string>): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages,
    stream: req.stream !== false,
  };
  if (req.tools?.length) {
    body.tools = req.tools;
    if (!dropped.has('tool_choice')) body.tool_choice = 'auto';
  }
  if (req.temperature != null && !dropped.has('temperature')) body.temperature = req.temperature;
  if (req.stream !== false && req.includeUsage && !dropped.has('stream_options')) {
    body.stream_options = { include_usage: true };
  }
  try {
    for (const [key, value] of Object.entries(parseJsonObject(req.provider.extraBody))) {
      if (key === 'max_completion_tokens' || key === 'max_tokens') {
        if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) body[key] = value;
      } else if (!['model', 'messages', 'stream', 'tools', 'tool_choice', '__proto__'].includes(key) && !dropped.has(key)) body[key] = value;
    }
  } catch {
    /* 设置页面会校验 */
  }
  // 输出上限与本地预算使用相同的优先级，按兼容接口选一个参数发送。
  const max = body.max_completion_tokens ?? body.max_tokens ?? req.maxTokens;
  if (max != null) {
    if (body.max_completion_tokens != null || dropped.has('max_tokens')) {
      delete body.max_tokens;
      body.max_completion_tokens = max;
    } else body.max_tokens = max;
  }
  return body;
}

export async function chatCompletion(req: ChatRequest): Promise<ChatResult> {
  const dropped = new Set<string>();
  // 个别服务商不接受某些可选参数，自动去掉后重试（最多 3 次）
  for (let attempt = 0; ; attempt++) {
    try {
      return await chatOnce(req, dropped);
    } catch (err) {
      if (err instanceof LlmError && !err.contextTooLong && attempt < 3) {
        const param = err.unsupportedParam;
        if (param && !dropped.has(param)) {
          dropped.add(param);
          continue;
        }
      }
      throw err;
    }
  }
}

async function chatOnce(req: ChatRequest, dropped: Set<string>): Promise<ChatResult> {
  const url = `${normalizeBaseUrl(req.provider.baseUrl)}/chat/completions`;
  let resp: Response;
  try {
    resp = await fetch(url, { redirect: 'error', credentials: 'omit',
      method: 'POST',
      headers: buildHeaders(req.provider),
      body: JSON.stringify(buildBody(req, dropped)),
      signal: req.signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    if ((err as Error)?.name === 'TimeoutError') throw new LlmError('服务商响应超时。');
    throw new LlmError(`连接服务商失败（${url}）：${(err as Error)?.message || err}。`);
  }

  if (!resp.ok) {
    const raw = await resp.text().catch(() => '');
    const { message, code } = extractErrorDetail(raw);
    throw new LlmError(describeHttpError(resp.status, message), resp.status, raw, code);
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!resp.body || contentType.includes('application/json') || (req.stream === false && !contentType.includes('event-stream'))) {
    return parseNonStream(await resp.text(), req.callbacks);
  }
  return parseStream(resp.body, req);
}

function readAssistantText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const part of content) {
    if ((part?.type === 'text' || part?.type === 'output_text') && typeof part.text === 'string') {
      text += part.text;
    }
  }
  return text;
}

function parseNonStream(raw: string, cb?: StreamCallbacks): ChatResult {
  let json: any;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new LlmError('服务商返回的 JSON 格式有误', 200, raw);
  }
  if (json.error) {
    const { message, code } = extractErrorDetail(raw);
    throw new LlmError(message || '服务商返回错误', 200, raw, code);
  }
  const choice = json.choices?.[0];
  const msg = choice?.message ?? {};
  const splitter = new ThinkTagSplitter();
  const fromTags = splitter.feed(readAssistantText(msg.content));
  const tail = splitter.flush();
  const reasoningField = msg.reasoning_content ? 'reasoning_content' : msg.reasoning ? 'reasoning' : undefined;
  const reasoning = (msg.reasoning_content ?? msg.reasoning ?? '') + fromTags.reasoning + tail.reasoning;
  const text = fromTags.text + tail.text;
  if (reasoning) cb?.onReasoning?.(reasoning);
  if (text) cb?.onText?.(text);
  const acc = new ToolCallAccumulator();
  (msg.tool_calls ?? []).forEach((tc: any, i: number) => acc.push({ index: i, id: tc.id, function: tc.function }));
  return splitOrphanThink({
    text,
    reasoning,
    reasoningField,
    toolCalls: acc.result(),
    finishReason: choice?.finish_reason,
    usage: readUsage(json.usage),
  });
}

async function parseStream(body: ReadableStream<Uint8Array>, req: ChatRequest): Promise<ChatResult> {
  const cb = req.callbacks;
  const splitter = new ThinkTagSplitter();
  const acc = new ToolCallAccumulator();
  let text = '';
  let reasoning = '';
  let reasoningField: ChatResult['reasoningField'];
  let finishReason: string | undefined;
  let usage: Usage | undefined;
  let previewCount = 0;
  let sawAnyChunk = false;

  const handleChunk = (json: any) => {
    sawAnyChunk = true;
    if (json.error) {
      const raw = JSON.stringify(json);
      const { message, code } = extractErrorDetail(raw);
      throw new LlmError(message || '服务商在输出过程中返回了错误', 200, raw, code);
    }
    const u = readUsage(json.usage);
    if (u) usage = u;
    const choice = json.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta ?? choice.message ?? {};

    const r = delta.reasoning_content ?? delta.reasoning;
    if (typeof r === 'string' && r) {
      reasoningField = reasoningField ?? (delta.reasoning_content != null ? 'reasoning_content' : 'reasoning');
      reasoning += r;
      cb?.onReasoning?.(r);
    }
    const content = readAssistantText(delta.content);
    if (content) {
      const parts = splitter.feed(content);
      if (parts.reasoning) {
        reasoning += parts.reasoning;
        cb?.onReasoning?.(parts.reasoning);
      }
      if (parts.text) {
        text += parts.text;
        cb?.onText?.(parts.text);
      }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) acc.push(tc);
      const preview = acc.preview();
      if (preview.length !== previewCount) {
        previewCount = preview.length;
        cb?.onToolCallsPreview?.(preview);
      }
    }
  };

  for await (const ev of readSse(body, req.signal)) {
    const data = ev.data.trim();
    if (data === '[DONE]') break;
    if (!data) continue;
    try {
      handleChunk(JSON.parse(data));
    } catch (err) {
      if (err instanceof LlmError) throw err;
      // 有的服务商不按规范用空行分隔事件，逐行再试一次
      for (const line of data.split('\n')) {
        const t = line.replace(/^data:\s*/, '').trim();
        if (!t || t === '[DONE]') continue;
        try {
          handleChunk(JSON.parse(t));
        } catch (inner) {
          if (inner instanceof LlmError) throw inner;
        }
      }
    }
  }

  const tail = splitter.flush();
  if (tail.reasoning) {
    reasoning += tail.reasoning;
    cb?.onReasoning?.(tail.reasoning);
  }
  if (tail.text) {
    text += tail.text;
    cb?.onText?.(tail.text);
  }
  if (!sawAnyChunk) throw new LlmError('未收到有效的流式响应');

  return splitOrphanThink({ text, reasoning, reasoningField, toolCalls: acc.result(), finishReason, usage });
}

/** 有些模型省略了开头的 <think>，只输出结束标签：把结束标签之前的内容归为思考过程 */
function splitOrphanThink(result: ChatResult): ChatResult {
  if (result.reasoning || !result.text.includes('</think>')) return result;
  const idx = result.text.indexOf('</think>');
  return {
    ...result,
    reasoning: result.text.slice(0, idx).replace(/^\s*<think>/, '').trim(),
    text: result.text.slice(idx + 8).replace(/^\s+/, ''),
  };
}

// ---------------- 模型列表 ----------------

export interface RemoteModel {
  id: string;
  ownedBy?: string;
  reportedWindow?: number;
}

export async function fetchModels(provider: Provider, signal?: AbortSignal): Promise<RemoteModel[]> {
  const base = normalizeBaseUrl(provider.baseUrl);
  if (!base) throw new Error('缺少 Base URL');
  const headers = buildHeaders(provider);
  delete headers['Content-Type'];
  let resp: Response;
  try {
    resp = await fetch(`${base}/models`, { headers, signal, redirect: 'error', credentials: 'omit' });
  } catch (err) {
    throw new Error(`连接 ${base} 失败：${(err as Error)?.message || err}`);
  }
  const raw = await resp.text();
  if (!resp.ok) {
    const { message } = extractErrorDetail(raw);
    let hint = describeHttpError(resp.status, message);
    if (resp.status === 404 && !/\/v\d+[a-z]*$/i.test(base)) hint += '。获取模型列表时会在 Base URL 后追加 /models';
    throw new Error(hint);
  }
  let json: any;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('模型列表接口未返回有效的 JSON。');
  }
  if (json?.error) throw new Error(extractErrorDetail(raw).message || '获取模型失败。');
  const list: any[] = Array.isArray(json) ? json : json?.data ?? json?.models ?? json?.result ?? [];
  if (!Array.isArray(list)) throw new Error('模型列表格式不兼容。');
  const models = new Map<string, RemoteModel>();
  for (const m of list) {
    const rawId = typeof m === 'string' ? m : m?.id ?? m?.name ?? m?.model;
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const id = rawId.trim();
    const model: RemoteModel = models.get(id) ?? { id, ownedBy: m.owned_by ?? m.ownedBy };
    // /models 只读取明确的上下文总量。max_tokens 表示输出上限。
    if (model.reportedWindow === undefined) {
      for (const value of [m.context_length, m.context_window, m.contextLength, m.contextWindow,
        m.max_context_length, m.max_context_window, m.max_model_len, m.maxContextLength,
        m.top_provider?.context_length, m.limits?.context_window, m.limits?.context_length,
        m.model_info?.context_window, m.model_info?.context_length]) {
        const tokens = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
        if (validContextWindow(tokens)) { model.reportedWindow = tokens; break; }
      }
    }
    models.set(id, model);
  }
  return Array.from(models.values()).sort((a, b) => a.id.localeCompare(b.id));
}
