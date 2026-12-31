import type { McpServerConfig } from '@/shared/types';
import { serviceUrl } from '@/core/browser/fetch';
import { uid } from '@/core/util/id';

export const MAX_CONFIG_SIZE = 1024 * 1024;
export const MCP_EXAMPLE = JSON.stringify({ mcpServers: {
  '知识库': { type: 'streamableHttp', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer YOUR_TOKEN' } },
  '本机服务': { type: 'sse', baseUrl: 'http://localhost:3001/sse' },
} }, null, 2);

export type ImportItem = { name: string; server?: McpServerConfig; error?: string; note?: string };
const reserved = new Set(['__proto__', 'constructor', 'prototype']);
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function checkSize(text: string) {
  if (text.length > MAX_CONFIG_SIZE || new TextEncoder().encode(text).length > MAX_CONFIG_SIZE) throw new Error('配置过大，最多支持 1 MB。');
}
export function formatConfig(text: string) {
  const formatted = JSON.stringify(parse(text), null, 2);
  checkSize(formatted);
  return formatted;
}
function parse(text: string): unknown {
  checkSize(text);
  const source = text.replace(/^﻿/, '');
  if (!source.trim()) throw new Error('请粘贴 JSON 或选择配置文件。');
  try { return JSON.parse(source); }
  catch (err) {
    // 部分 V8 版本只给出错误字符和原文摘要，不直接展示可能带令牌的解析异常。
    const message = (err as Error).message;
    const position = /at position (\d+)/.exec(message);
    const token = /^Unexpected token '(.)'/.exec(message)?.[1];
    const offset = position ? Number(position[1]) : message.startsWith('Unexpected end') ? source.length
      : token && source.indexOf(token) === source.lastIndexOf(token) ? source.indexOf(token) : -1;
    const line = offset >= 0 ? `第 ${source.slice(0, offset).split(/\r\n?|\n/).length} 行附近` : '';
    throw new Error(`JSON 格式错误${line}。检查双引号、括号和末尾多余的逗号。`);
  }
}

export function headerObject(input: unknown): Record<string, string> {
  if (input == null || input === '') return {};
  const value = typeof input === 'string' ? parse(input) : input;
  if (!object(value)) throw new Error('headers 必须是键值对象。');
  const headers: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (reserved.has(key.toLowerCase()) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(key) || typeof val !== 'string' || /[^\t\x20-\x7e\x80-\xff]/.test(val)) throw new Error('请求头名称或值不合法，值必须是浏览器支持的单行字符串。');
    if (/^(cookie2?|host|origin|referer|content-length|connection|transfer-encoding|upgrade|accept-encoding|proxy-.*|sec-.*)$/i.test(key)) throw new Error('配置中含有浏览器保留的请求头。');
    headers[key] = val;
  }
  return headers;
}

function serverName(name: unknown) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120 || reserved.has(name.trim().toLowerCase())) throw new Error('服务名为空、过长或为保留名称。');
  return name.trim();
}
function transport(type: unknown): McpServerConfig['transport'] {
  if (type == null || type === '' || type === 'auto') return 'auto';
  if (typeof type !== 'string') throw new Error('传输方式必须是字符串。');
  const key = type.toLowerCase().replace(/[-_\s]/g, '');
  if (key === 'sse' || key === 'httpsse') return 'sse';
  if (['streamablehttp', 'http', 'streamable'].includes(key)) return 'streamable-http';
  throw new Error('传输方式请选择 HTTP、Streamable HTTP 或 SSE。');
}

export function sameOrigin(a: string, b: string) {
  try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
}

function fromObject(key: string, data: unknown, existing?: McpServerConfig): McpServerConfig {
  if (reserved.has(key.toLowerCase())) throw new Error('服务标识与保留名称冲突。');
  if (!object(data)) throw new Error('每个服务都必须是 JSON 对象。');
  if (data.command || data.type === 'stdio' || data.transport === 'stdio' || (data.args != null && (!Array.isArray(data.args) || data.args.length))) {
    throw new Error('此配置使用本地 stdio 命令，扩展支持 HTTP 和 SSE 地址。');
  }
  if (data.env && (!object(data.env) || Object.keys(data.env).length)) throw new Error('网络服务配置不支持本地环境变量 env。');
  const addresses = [data.url, data.baseUrl, data.baseURL, data.serverUrl].filter(v => v != null && v !== '');
  const address = addresses[0];
  if (typeof address !== 'string' || !address.trim()) throw new Error('缺少 url 或 baseUrl。');
  if (addresses.some(v => v !== address)) throw new Error('同一服务配置了多个不同地址。');
  const headers = headerObject(data.headers);
  if (/\$\{|\{\{|YOUR_TOKEN|<REDACTED>|__REDACTED__/i.test([address, ...Object.values(headers)].join('\n'))) {
    throw new Error('地址或请求头包含未替换的占位符。');
  }
  const url = serviceUrl(address.trim());
  if (address.includes('#')) throw new Error('服务地址含 # 锚点。');
  if (existing?.url.trim() && existing.headers.trim() && Object.keys(headers).length && !sameOrigin(existing.url, url.href)) {
    throw new Error('更换站点时，旧请求头与新地址冲突。');
  }
  // timeoutSec 始终按秒；部分客户端将 timeout 导出为毫秒。
  const raw = data.timeoutSec ?? data.timeoutMs ?? data.timeout ?? existing?.timeoutSec ?? 60;
  const ms = data.timeoutSec == null && (data.timeoutMs != null || (data.timeout != null && Number(raw) >= 1000));
  const timeout = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) / (ms ? 1000 : 1) : NaN;
  if (!Number.isFinite(timeout) || timeout < 5 || timeout > 180) throw new Error('超时时间为 5–180 秒。');
  const disabledTools = data.disabledTools ?? existing?.disabledTools ?? [];
  if (!Array.isArray(disabledTools) || !disabledTools.every(n => typeof n === 'string')) throw new Error('disabledTools 必须是工具名数组。');
  const enabled = data.enabled ?? data.isActive ?? (typeof data.disabled === 'boolean' ? !data.disabled : existing?.enabled ?? false);
  if (typeof enabled !== 'boolean' || (data.disabled != null && typeof data.disabled !== 'boolean')) throw new Error('enabled、isActive 或 disabled 必须为 true 或 false。');
  const name = data.name === '' || data.name == null ? key || url.hostname : data.name;
  return { id: existing?.id || uid('mcp'), name: serverName(name), url: url.href,
    transport: transport(data.transport ?? data.type), headers: Object.keys(headers).length ? JSON.stringify(headers, null, 2) : '',
    enabled, timeoutSec: timeout, disabledTools: [...new Set<string>(disabledTools)] };
}

export function validateServer(server: McpServerConfig) {
  return fromObject('', { ...server, name: server.name.trim() || undefined }, server);
}

function rows(value: unknown): [string, unknown][] {
  if (Array.isArray(value)) return value.map((x, i) => [object(x) && typeof x.name === 'string' ? x.name : `服务 ${i + 1}`, x]);
  if (!object(value)) throw new Error('需要 mcpServers 对象、单个服务配置或服务数组。');
  if ([value.url, value.baseUrl, value.baseURL, value.serverUrl, value.command].some(v => typeof v === 'string')) return [['', value]];
  const map = value.mcpServers ?? value.servers ?? value;
  if (Array.isArray(map)) return rows(map);
  if (!object(map)) throw new Error('mcpServers 必须是对象。');
  return Object.entries(map);
}

function signature(s: McpServerConfig) {
  const headers = Object.entries(headerObject(s.headers)).map(([key, value]) => [key.toLowerCase(), value]).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([new URL(s.url).href, s.transport, headers, [...s.disabledTools].sort(), s.timeoutSec]);
}

export function importPreview(text: string, current: McpServerConfig[]): ImportItem[] {
  const entries = rows(parse(text));
  if (!entries.length || entries.length > 100) throw new Error('每批支持 1–100 个服务。');
  const seen = new Set(current.map(signature));
  const names = new Set(current.map(s => s.name));
  return entries.map(([key, data]) => {
    const label = key || '单个服务';
    try {
      const server = fromObject(key, data);
      server.enabled = false; // 文件的启用状态不是授权，批量导入不自动连接。
      const fingerprint = signature(server);
      if (seen.has(fingerprint)) throw new Error('相同配置已存在，跳过此项。');
      seen.add(fingerprint);
      const original = server.name;
      let number = 2;
      while (names.has(server.name)) server.name = `${original.slice(0, 115)}-${number++}`;
      names.add(server.name);
      return { name: server.name, server, note: server.name === original ? undefined : '服务重名，已为新服务添加序号' };
    } catch (err) { return { name: label, error: (err as Error).message }; }
  });
}

export function parseSingle(text: string, original: McpServerConfig) {
  const entries = rows(parse(text));
  if (entries.length !== 1) throw new Error('这里只编辑一个服务。批量添加请使用「导入 JSON」。');
  return fromObject(entries[0][0], entries[0][1], original);
}

function serialize(server: McpServerConfig, secrets: boolean) {
  const headers = headerObject(server.headers);
  const url = serviceUrl(server.url);
  if (!secrets) {
    for (const key in headers) headers[key] = '__REDACTED__';
    if (url.search) url.search = '?__REDACTED__';
    url.hash = '';
    if (!['/', '/mcp', '/sse'].includes(url.pathname)) url.pathname = '/__REDACTED__';
  }
  return {
    name: server.name, type: server.transport === 'streamable-http' ? 'streamableHttp' : server.transport,
    url: url.href, headers, isActive: server.enabled, timeoutSec: server.timeoutSec, disabledTools: server.disabledTools,
  };
}

export function serverJson(server: McpServerConfig) {
  const blank = { name: server.name, type: server.transport, url: server.url, headers: headerObject(server.headers), isActive: server.enabled, timeoutSec: server.timeoutSec, disabledTools: server.disabledTools };
  return JSON.stringify(blank, null, 2);
}

export function exportServers(servers: McpServerConfig[], secrets = false) {
  const mcpServers: Record<string, unknown> = Object.create(null);
  for (const server of servers) {
    const name = serverName(server.name);
    let key = name;
    for (let n = 2; Object.hasOwn(mcpServers, key); n++) key = `${name}-${n}`;
    mcpServers[key] = serialize(server, secrets);
  }
  return JSON.stringify({ mcpServers }, null, 2);
}
