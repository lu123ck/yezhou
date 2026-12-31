// MCP 连接管理：按需连接已启用的服务器、缓存工具列表、把 MCP 工具映射成模型可调用的函数
import type { McpServerConfig } from '@/shared/types';
import { parseHeaders } from '@/shared/settings';
import { errorMessage } from '@/core/util/async';
import { McpClient, type McpCallResult, type McpServerInfo, type McpTool } from './client';

export type McpState = 'idle' | 'connecting' | 'ready' | 'error';

export interface McpServerStatus {
  state: McpState;
  error?: string;
  tools: McpTool[];
  info?: McpServerInfo;
  updatedAt: number;
}

export interface McpToolBinding {
  apiName: string;
  server: McpServerConfig;
  tool: McpTool;
}

function configKey(c: McpServerConfig): string {
  return JSON.stringify([c.url.trim(), c.transport, c.headers.trim()]);
}

function slug(s: string): string {
  return s.normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'server';
}

function shortHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36).slice(0, 5);
}

/** 生成符合 OpenAI 函数名规则（^[a-zA-Z0-9_-]{1,64}$）的工具名 */
export function toApiName(server: McpServerConfig, toolName: string): string {
  const base = `mcp_${slug(server.name).slice(0, 16)}_${toolName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  if (base.length <= 64) return base;
  return `${base.slice(0, 57)}_${shortHash(server.id + toolName)}`;
}

/** 清理 MCP 工具的输入 schema，去掉部分服务商不认的字段 */
export function cleanSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  const s: Record<string, unknown> = schema && typeof schema === 'object' ? { ...schema } : {};
  delete s.$schema;
  delete s.$id;
  if (s.type !== 'object') s.type = 'object';
  if (!s.properties || typeof s.properties !== 'object') s.properties = {};
  return s;
}

class McpManager {
  private clients = new Map<string, { key: string; client: McpClient }>();
  private status = new Map<string, McpServerStatus>();
  private connecting = new Map<string, Promise<McpServerStatus>>();
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  getStatus(id: string): McpServerStatus {
    return this.status.get(id) ?? { state: 'idle', tools: [], updatedAt: 0 };
  }

  private setStatus(id: string, s: McpServerStatus) {
    this.status.set(id, s);
    this.emit();
  }

  /** 连接服务器并拉取工具列表；配置变化时自动重连 */
  async ensure(server: McpServerConfig, force = false, signal?: AbortSignal): Promise<McpServerStatus> {
    signal?.throwIfAborted();
    const key = configKey(server);
    const existing = this.clients.get(server.id);
    const current = this.status.get(server.id);
    if (!force && existing && existing.key === key && current?.state === 'ready') return current;
    const inflight = this.connecting.get(server.id);
    if (inflight && !force) return inflight;

    const task = (async (): Promise<McpServerStatus> => {
      if (existing) {
        await existing.client.close();
        this.clients.delete(server.id);
      }
      this.setStatus(server.id, { state: 'connecting', tools: current?.tools ?? [], updatedAt: Date.now() });
      let headers: Record<string, string> = {};
      try {
        headers = parseHeaders(server.headers);
      } catch (err) {
        const s: McpServerStatus = { state: 'error', error: `请求头格式错误：${errorMessage(err)}`, tools: [], updatedAt: Date.now() };
        this.setStatus(server.id, s);
        return s;
      }
      const client = new McpClient({ url: server.url.trim(), transport: server.transport, headers, timeoutMs: (server.timeoutSec || 60) * 1000 });
      try {
        const info = await client.connect(signal);
        const tools = await client.listTools(signal);
        this.clients.set(server.id, { key, client });
        const s: McpServerStatus = { state: 'ready', tools, info, updatedAt: Date.now() };
        this.setStatus(server.id, s);
        return s;
      } catch (err) {
        await client.close();
        const s: McpServerStatus = { state: 'error', error: errorMessage(err), tools: [], updatedAt: Date.now() };
        this.setStatus(server.id, s);
        return s;
      }
    })().finally(() => this.connecting.delete(server.id));
    this.connecting.set(server.id, task);
    return task;
  }

  /** 收集所有已启用服务器的工具；连接失败的服务器会被跳过，不影响对话 */
  async bindings(servers: McpServerConfig[], signal?: AbortSignal): Promise<{ tools: McpToolBinding[]; failures: { name: string; error: string }[] }> {
    const enabled = servers.filter((s) => s.enabled && s.url.trim());
    const results = await Promise.all(enabled.map((s) => this.ensure(s, false, signal)));
    return this.mapBindings(enabled, results);
  }

  /** 草稿只读配置仍匹配的现有连接。未连接的工具到发送时才发现。 */
  cachedBindings(servers: McpServerConfig[]) {
    const enabled = servers.filter(s => s.enabled && s.url.trim() && this.clients.get(s.id)?.key === configKey(s));
    return this.mapBindings(enabled, enabled.map(s => this.getStatus(s.id))).tools;
  }

  private mapBindings(enabled: McpServerConfig[], results: McpServerStatus[]) {
    const tools: McpToolBinding[] = [];
    const failures: { name: string; error: string }[] = [];
    const used = new Set<string>();
    enabled.forEach((server, i) => {
      const st = results[i];
      if (st.state !== 'ready') {
        failures.push({ name: server.name, error: st.error || '连接失败' });
        return;
      }
      for (const tool of st.tools) {
        if (server.disabledTools.includes(tool.name)) continue;
        let apiName = toApiName(server, tool.name);
        let suffix = 1;
        const original = apiName;
        while (used.has(apiName)) apiName = `${original.slice(0, 54)}_${suffix++}`;
        used.add(apiName);
        tools.push({ apiName, server, tool });
      }
    });
    return { tools, failures };
  }

  async call(server: McpServerConfig, toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    let entry = this.clients.get(server.id);
    if (!entry || entry.key !== configKey(server)) {
      const st = await this.ensure(server);
      if (st.state !== 'ready') throw new Error(st.error || 'MCP 服务器未连接');
      entry = this.clients.get(server.id);
    }
    if (!entry) throw new Error('MCP 服务器未连接');
    // 外部操作可能已生效，调用只发送一次。
    signal?.throwIfAborted();
    return entry.client.callTool(toolName, args, signal, (server.timeoutSec || 60) * 1000);
  }

  /** 设置页的“测试连接”：使用独立连接，不影响正在使用的连接 */
  async test(server: McpServerConfig): Promise<{ info: McpServerInfo; tools: McpTool[] }> {
    const client = new McpClient({ url: server.url.trim(), transport: server.transport, headers: parseHeaders(server.headers), timeoutMs: 30000 });
    try {
      const info = await client.connect();
      const tools = await client.listTools();
      return { info, tools };
    } finally {
      await client.close();
    }
  }

  async disconnect(id: string) {
    const entry = this.clients.get(id);
    this.clients.delete(id);
    this.status.delete(id);
    await entry?.client.close();
    this.emit();
  }

  /** 删除设置里已不存在的服务器连接 */
  prune(servers: McpServerConfig[]) {
    const ids = new Set(servers.filter(s => s.enabled).map((s) => s.id));
    for (const id of Array.from(this.clients.keys())) if (!ids.has(id)) this.disconnect(id);
  }
}

export const mcpManager = new McpManager();
