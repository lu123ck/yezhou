import { addressKey } from '@/core/browser/tabIndex';
import { pageAccess, pageTitle } from '@/core/browser/pageAccess';
import { parseSourceRef } from '@/core/content/sources';
import type { ToolContext } from '@/core/tools/types';
import type { Receipt } from './digest';
import { safeJsonParse } from '@/core/util/text';
import { modelToolEnabled, resolveModel } from '@/shared/settings';
import type { BuiltinToolName, ChatMessage, Settings, TabRef, ToolCallRecord } from '@/shared/types';

// 按页面缓存的隔离键匹配服务，配置和授权编号留在本机比对。
export function receiptScopeKey(settings: Settings) {
  const selected = resolveModel(settings);
  if (!settings.useHistory || !selected?.model.tools) return;
  const { provider, model } = selected;
  return JSON.stringify([provider.id, provider.baseUrl, model.id, model.scriptId, settings.tools.keepLinks,
    settings.tools.approvalMode, [...settings.tools.disabled].sort(), !!model.importFiles, !!model.ffmpeg]);
}

export async function toolScope(settings: Settings, conversationId?: string) {
  const key = receiptScopeKey(settings);
  if (key && conversationId) return addressKey(JSON.stringify([conversationId,key]));
}

export function refreshRequest(text = '') {
  return /最新|实时|有没有(?:更新|变化)|(?:重新|再|现在|刷新后)\s*(?:看|读|查|核实|确认|检查|获取)|(?:页面|网页|内容|数据).{0,8}(?:更新|变了|变化)|\b(?:latest|refresh|re-?check|re-?read|up[ -]to[ -]date|changed)\b/i.test(text)
    && !/(?:不(?:要|用|必)?|无需|别)\s*(?:再|重新|刷新)|仅用之前|只用(?:刚才|之前)|\b(?:without|don't|do not) (?:re-?read|refresh)\b/i.test(text);
}

type Page = NonNullable<ToolCallRecord['readPages']>[number];
interface Hit { sourceId: string; snippet: string }
interface Result {
  matches?: Hit[];
  links?: { text?: string; name?: string; type?: string; url?: string }[];
  items?: { kind: string; from: string; format?: string; label?: string }[];
  text?: string;
  preview?: string;
  headings?: { text: string }[];
  output?: string;
  files?: { name: string; size: number }[];
}
const parsed = (call: ToolCallRecord) => safeJsonParse<Result>(call.resultText || '');
// 只在本次投影中关联已核验的原标签；不把标签编号序列化到历史工具资料。
export const receiptPage = new WeakMap<Receipt, number>();
export const receiptPdf = new WeakMap<Receipt, {key:string; page:number; text:string}[]>();
const readTools = new Set(['get_outline','read_content','search_content','fetch_url']);
const listTools = new Set(['list_links','list_resources']);
const workTools = new Set(['run_script','stage_file','workspace','run_ffmpeg','media_text','sample_frames']);

// 只在工具成功时绑定实际来源，不把缓存中的其他页面或整页原文当作模型读过的片段。
export async function captureReceipt(call: ToolCallRecord, ctx: ToolContext) {
  if (!ctx.toolScope || call.status !== 'done' || call.transient) return;
  if (ctx.formAccessed || ctx.inspectedFields) { call.transient = true; return; }
  if (ctx.webFiles && (workTools.has(call.name) || readTools.has(call.name))) call.webFiles = true;
  const pages: Page[] = [];
  if (readTools.has(call.name) && call.ui?.kind === 'page') {
    const sources = call.name === 'search_content' ? parsed(call)?.matches?.map(m => m.sourceId) : [call.ui.source];
    for (const source of new Set(sources)) {
      const ref = parseSourceRef(source);
      if (ref?.kind !== 'tab' || !source) continue;
      const tab = ctx.contextTabs.find(t => t.tabId === ref.tabId);
      if (!tab || pages.some(p => p.tabId === ref.tabId)) continue;
      const title = pageTitle(tab.title, tab.url);
      const stamp = ctx.sources.getStamp(ref.tabId);
      if ((ctx.sources.pdf?.(source) && /^https?:/.test(tab.url)) || ctx.sources.get(source)?.meta.viaUrl) {
        if (pageAccess(tab.url).network === 'auto' && ctx.settings.tools.approvalMode !== 'ask') pages.push({ tabId: ref.tabId, title, viaUrl: true });
      } else if (stamp) {
        const pdfKey = ctx.sources.pdf?.(source)?.book.key;
        pages.push({ tabId: ref.tabId, title, stamp, ...(pdfKey && {pdfKey}) });
      }
    }
  } else if (listTools.has(call.name) || call.name === 'run_script') {
    if (call.name === 'run_script') {
      if (!call.args || call.ui?.kind !== 'workbench' || call.ui.pages) return;
      if (ctx.scriptPage == null) { call.localScript = true; return; }
      if (call.ui.domChanges || !parsed(call)?.output) return;
    }
    let labels: string[] | undefined;
    if (call.name === 'list_resources') {
      if (ctx.resourceLookup || call.args?.source) return;
      const files = parsed(call)?.items?.filter(i => i.from === 'link' && ['document','data'].includes(i.kind))
        .map(i => clean(i.label || i.format)).filter(Boolean);
      if (!files?.length) return;
      labels = files;
    }
    const id = call.name === 'run_script' ? ctx.scriptPage : (call.args?.tabId || ctx.activeTabId);
    const tab = ctx.contextTabs.find(t => t.tabId === id);
    if (!tab) return;
    const stamp = await ctx.sources.mark(tab, ctx.signal, id => { ctx.targets?.assertUnchanged(id); ctx.checkNavigation?.(id); });
    if (stamp) {
      pages.push({ tabId: tab.tabId, title: pageTitle(tab.title,tab.url), stamp });
      if (labels) call.listedFiles = labels;
    }
  }
  if (pages.length) call.readPages = pages;
}

// 第二次发送只用可读的输出。舍弃凭据、临时句柄和内嵌二进制，不尝试从网页文本还原任何操作能力。
function clean(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return '';
  if (/-----BEGIN [\w ]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|bearer\s+)\S{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|(?:cookie|authorization|token|password|passcode|secret|api[ _-]?key|session[ _-]?id|signature|密码|验证码|密钥|令牌)["']?\s*[:=：]|data:[^\s,]*;base64,/i.test(value.normalize('NFKC'))) return '';
  return value.replace(/(?:https?|file):\/\/[^\s<>"'）。，、)]+/gi, url => pageAccess(url).network === 'auto' ? url : '（链接已隐藏）')
    .replace(/\b(?:resource|request|asset|work|quote|file|tab):[^\s,;"'，。】}]+|\b\d{6,10}-\d{6,10}-(?:(?:item-)?\d+|selection)\b/gi, '（旧编号）');
}

interface Options {
  scope?: string;
  settings: Settings;
  pages: boolean;
  web: boolean;
  tabs: TabRef[];
  windowTabs?: TabRef[];
  fresh: boolean;
  liveOnly?: boolean;
  stamps?: Map<number, string | undefined>;
}

function enabled(name: string, opts: Options) {
  if (workTools.has(name) || name === 'list_resources') {
    if (name === 'list_resources' && opts.settings.tools.disabled.includes('list_links')) return false;
    return modelToolEnabled(opts.settings, name === 'run_script' || name === 'run_ffmpeg' ? name : 'stage_file');
  }
  if (name === 'web_search' && (!opts.web || opts.liveOnly)) return false;
  if (name === 'fetch_url' && opts.liveOnly) return false;
  return !opts.settings.tools.disabled.includes(name as BuiltinToolName);
}

function readText(call: ToolCallRecord) {
  const text = call.resultText || '';
  if (call.name === 'read_content') {
    const i = text.indexOf('\n');
    return i > 0 ? clean(text.slice(i + 1)) : '';
  }
  const data = parsed(call);
  return clean(data?.text || [data?.preview, ...data?.headings?.map(h => h.text) ?? []].filter(Boolean).join('\n'));
}

function fileInfo(call: ToolCallRecord, data?: Result) {
  const ui = call.ui;
  if (ui?.kind !== 'workbench') return '';
  const files = new Map<string,number>();
  for (const f of data?.files ?? []) if (typeof f.name === 'string' && Number.isSafeInteger(f.size)) files.set(f.name,f.size);
  for (const f of ui.files) files.set(f.name,f.data.size);
  const names = [...files].flatMap(([name,size]) => {
    const safe = clean(name);
    return safe ? [`${safe} (${size} B)`] : [];
  });
  return [names.length && `当时的文件：${names.join('、')}`, ui.files.length && `已交付 ${ui.files.length} 个文件`,
    ui.domChanges && `页面操作 ${ui.domChanges} 项`, ui.readingChanges, ui.pages && `处理完成 ${ui.pages.filter(p => p.status === 'done').length}/${ui.pages.length} 页`,
    call.name !== 'run_script' && ui.detail].filter(Boolean).join('；');
}

export function receiptPages(messages: ChatMessage[], scope?: string) {
  const latest = new Map<number,string>();
  if (scope) for (const m of messages) if (m.role === 'assistant' && m.status === 'done' && m.toolScope === scope) {
    for (const r of m.rounds ?? []) for (const c of r.toolCalls) {
      for (const p of c.readPages ?? []) if (p.stamp) latest.set(p.tabId,p.stamp);
    }
  }
  return latest;
}

// 请求和用量面板共用投影，版本匹配后才标为实时页面。
export function projectReceipts(messages: ChatMessage[], opts: Options) {
  const materials = new Map<ChatMessage,Receipt[]>(), searchable = new Map<ChatMessage,Receipt[]>();
  const seen = new Set<string>();
  const changed = new Set<number>(), verifiedTabs = new Set<number>();
  if (!opts.scope || !opts.settings.useHistory || !resolveModel(opts.settings)?.model.tools) return { materials, searchable, changed };
  const current = new Set(opts.tabs.map(t => t.tabId));
  const open = new Set(opts.windowTabs?.map(t => t.tabId));
  // 同一标签可能多次改版。版本未知时只把最近的版本当作旧快照，其他版本仍可按需回查。
  const latest = receiptPages(messages,opts.scope);
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant' || m.status !== 'done' || m.toolScope !== opts.scope) continue;
    const rows: Receipt[] = [], all: Receipt[] = [];
    function add(call: ToolCallRecord, text: string, label: string, include = true, tabId?: number) {
      if (!text) return;
      const args = call.args ?? {};
      const params = Object.fromEntries(['query','mode','filter','offset','length','startLine','lineCount','page','endPage','action','expression','selectors'].flatMap(k => {
        const v = args[k];
        if (typeof v === 'number' && Number.isFinite(v)) return [[k, String(v)]];
        const value = clean(Array.isArray(v) ? v.join(', ') : v);
        return value ? [[k, value.slice(0,240)]] : [];
      }));
      const line: Receipt = { 工具:call.name, 来源:label, ...(Object.keys(params).length && {参数:params}), 结果:text };
      if (tabId != null && readTools.has(call.name) && call.name !== 'fetch_url') {
        receiptPage.set(line, tabId);
        const key = call.readPages?.find(p => p.tabId === tabId)?.pdfKey;
        if (key && call.name === 'read_content' && call.ui?.kind === 'page' && call.ui.pdfRanges && call.resultText) {
          const value = call.resultText.slice(call.resultText.indexOf('\n')+1);
          receiptPdf.set(line,call.ui.pdfRanges.map(({page,start,end}) => ({page,key,text:clean(value.slice(start,end)).replace(/^\[p\d+b\d+ [\d.,]+\] /gm,'')})));
        }
      }
      all.push(line);
      const key = `${label}\n${text}`;
      if (include && !seen.has(key)) { seen.add(key); rows.push(line); }
    }
    function from(call: ToolCallRecord, source: string | undefined, text: string) {
      if (!text) return;
      const ref = parseSourceRef(source);
      if (ref?.kind === 'file') return add(call,text,'曾读附件');
      if (source?.startsWith('work:') && modelToolEnabled(opts.settings,'stage_file')) return add(call,text,'上轮工作文件（编号已失效）');
      if (!opts.pages) return;
      if (ref?.kind === 'url' && !opts.liveOnly && !opts.settings.tools.disabled.includes('fetch_url') && pageAccess(ref.url).network === 'auto') {
        return add(call,text,'曾读网址版（非实时）', !opts.fresh);
      }
      const page = call.readPages?.find(p => ref?.kind === 'tab' ? p.tabId === ref.tabId : !source);
      if (!page) return;
      const title = clean(page.title) || '网页';
      if (page.viaUrl) {
        if (!opts.liveOnly && !opts.settings.tools.disabled.includes('fetch_url')) add(call,text,`网址版快照（非实时）· ${title}`,!opts.fresh);
        return;
      }
      if (!page.stamp) return;
      const here = current.has(page.tabId);
      const newest = latest.get(page.tabId) === page.stamp;
      const verified = here && !opts.fresh && opts.stamps?.get(page.tabId) === page.stamp;
      if (verified) verifiedTabs.add(page.tabId);
      else if (here) changed.add(page.tabId);
      const closed = !here && !!opts.windowTabs && !open.has(page.tabId);
      if (verified) add(call,text,`已读，提问时页面未变 · ${title}`,true,page.tabId);
      else if (!opts.liveOnly) add(call,text,`历史快照，非当前页面 · ${title}`,closed && newest && !opts.fresh);
    }
    for (const round of m.rounds ?? []) for (const call of round.toolCalls) {
      const {name,ui} = call;
      if (call.status !== 'done' || call.transient || (!opts.pages && call.webFiles) || !enabled(name, opts) || ui?.kind === 'form') continue;
      if (readTools.has(name) && ui?.kind === 'page') {
        if (name === 'search_content') {
          for (const hit of parsed(call)?.matches ?? []) from(call,hit.sourceId,clean(hit.snippet));
        } else from(call,ui.source,readText(call));
      } else if (name === 'web_search' && ui?.kind === 'search') {
        for (const r of ui.results) {
          const value = [clean(r.title),clean(r.snippet), pageAccess(r.url).network === 'auto' && r.url].filter(Boolean).join(' · ');
          add(call,value,'曾搜索（非实时）',!opts.fresh);
        }
      } else if (name === 'calculate' && call.resultText && Number.isFinite(Number(call.resultText))) {
        add(call,call.resultText,'计算结果');
      } else if (name === 'list_links') {
        for (const item of parsed(call)?.links ?? []) {
          from(call,undefined,[clean(item.text || item.name), item.url && pageAccess(item.url).network === 'auto' && item.url].filter(Boolean).join(' · '));
        }
      } else if (name === 'list_resources' && call.listedFiles) {
        from(call,undefined,call.listedFiles.map(clean).filter(Boolean).join('、'));
      } else if (workTools.has(name) && ui?.kind === 'workbench' && call.args) {
        const data = parsed(call);
        if (name === 'run_script' && !ui.pages) {
          const result = clean(data?.output);
          if (call.localScript) add(call,result,'脚本计算');
          else from(call,undefined,result);
        }
        if (opts.pages || call.localScript) add(call,fileInfo(call,data),'历史进度，工作区不跨轮');
      }
    }
    if (rows.length) materials.set(m,rows);
    if (all.length) searchable.set(m,all);
  }
  for (const id of verifiedTabs) changed.delete(id);
  return { materials, searchable, changed };
}

export async function prepareReceipts(messages: ChatMessage[], ctx: ToolContext, options: {pages:boolean; web:boolean}) {
  const { toolScope:scope, settings, contextTabs:tabs, windowTabs, signal, liveOnly } = ctx;
  const fresh = refreshRequest(ctx.requestText);
  const stamps = new Map<number,string|undefined>();
  if (fresh) ctx.refreshPages = new Set(tabs.map(t => t.tabId));
  if (scope && options.pages && !fresh) {
    const prior = receiptPages(messages,scope);
    await Promise.all(tabs.filter(t => prior.has(t.tabId)).map(async t => {
      const stamp = await ctx.sources.currentStamp(t,signal,id => { ctx.targets?.assertUnchanged(id); ctx.checkNavigation?.(id); });
      stamps.set(t.tabId,stamp);
    }));
    signal.throwIfAborted();
  }
  return projectReceipts(messages,{ scope, settings, tabs, windowTabs, pages:options.pages, web:options.web, fresh, liveOnly, stamps });
}
