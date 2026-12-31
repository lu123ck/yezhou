import { Parser } from 'expr-eval-fork';
import { BUILTIN_TOOLS, LIMITS, SEARCH_PROVIDERS } from '@/shared/constants';
import type { BuiltinToolName, TabRef } from '@/shared/types';
import { captureTab, listTabs, readSelection, runExtractor, toTabRef } from '@/core/browser/tabs';
import { tabInfo } from '@/core/browser/tabIndex';
import { fileAccess, pageAccess, pageTitle } from '@/core/browser/pageAccess';
import { attachmentPath } from '@/core/browser/publicUrl';
import { checkPage, redactLinks, type PageRead } from '@/core/content/pageRead';
import { httpUrl } from '@/core/browser/fetch';
import { parseSourceRef, type SourceDoc } from '@/core/content/sources';
import { addPdfTools } from '@/core/pdf/tools';
import { webSearch } from '@/core/search';
import { cleanSchema, mcpManager, type McpToolBinding } from '@/core/mcp/manager';
import { isRestrictedUrl, normalizeUrl, truncate } from '@/core/util/text';
import { ToolError, type ToolContext, type ToolOutput, type ToolSpec } from './types';
import { isModelTool, modelToolEnabled } from '@/shared/settings';
import { workbenchTools } from '@/core/workbench/tools';
import { Workspace } from '@/core/workbench/files';
import { canDiagnose } from '@/core/workbench/networkTools';
import { canInspectPage } from './browser';
import { inspectForm, fillForm, searchConfig } from '@/core/forms/tools';
import { exploreActions, menuKeys, isConfigTask, interactionLimited } from '@/core/forms/config';
import { draftTools } from '@/core/drafts/tools';
import { MAX_CHANGES, MAX_VALUE } from '@/core/forms/protocol';
import { readerId, isPdfTab, pdfAttachment, localPdfAddress } from '@/core/pdf/address';
import { askReader, readerTicket } from '@/core/pdf/session';
import { checkLocalAccess } from '@/core/pdf/source';
import { checkPdf, pdfCapture, pdfRead, pdfOutline, pdfSearch, notePdfResult, pdfTarget, seen } from '@/core/pdf/reading';

const str = (description: string) => ({ type: 'string', description });
const integer = (description: string) => ({ type: 'integer', description });
const source = str('默认当前页。支持检索结果中的 sourceId、tab:数字、tab:数字:full、quote:本轮引用序号、file:附件ID、work:本轮工作文件名、url:已读完整网址。');
const tabId = integer('标签页 ID，默认当前页');
const limit = integer('返回条数上限，默认 30');
const mode = { type: 'string', enum: ['article', 'full'], description: 'article 读取正文（默认），full 读取全页' };
const clamp = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
const json = (data: unknown): ToolOutput => ({ text: JSON.stringify(data) });
const requiredString = (x: unknown, max = 500) => {
  if (typeof x !== 'string' || !x.trim() || x.length > max) throw new ToolError(`字符串长度为 1–${max}，至少包含一个非空白字符。`);
  return x.trim();
};

function spec(name: BuiltinToolName, description: string, properties: Record<string, unknown>, required: string[], execute: ToolSpec['execute']): ToolSpec {
  return { name, description, label: BUILTIN_TOOLS.find(t => t.name === name)!.label,
    parameters: { type: 'object', properties, required, additionalProperties: false }, execute };
}

// 确认策略只控制是否弹窗，不授予新工具、标签页或附件的访问权。
async function permit(ctx: ToolContext, kind: 'read' | 'action', title: string, detail: string) {
  ctx.signal.throwIfAborted();
  const mode = ctx.settings.tools.approvalMode;
  if (mode === 'all' || (mode === 'read' && kind === 'read')) return;
  if (!await ctx.approve(title, detail)) throw new ToolError('用户已拒绝此操作。');
  ctx.signal.throwIfAborted();
}

// 自动读取模式对 IP、单标签主机和常见的内网域名保留询问。分类依据为主机名。
function isWebAddress(url: URL) {
  const host = url.hostname.replace(/\.$/, '');
  return host.includes('.') && !/^\d+\.\d+\.\d+\.\d+$/.test(host)
    && !/\.(?:local|internal|localhost|lan|home|corp|localdomain)$/i.test(host);
}

// 文字读取与实时页面操作共用同一份本轮授权，但网址版只提供文字。
function pageFor(ctx: ToolContext, id: number, tool?: BuiltinToolName): PageRead {
  const explicit = ctx.contextTabs.find(t => t.tabId === id);
  const tab = explicit ?? (!ctx.settings.tools.disabled.includes('list_tabs') && ctx.discoveredTabs.get(id));
  if (!tab) throw new ToolError('尚无此页的读取权限。');
  return { tab, tool, other: !explicit, approve: ctx.approve, liveOnly: ctx.liveOnly,
    checkNavigation: id => { ctx.targets?.assertUnchanged(id); ctx.checkNavigation?.(id); } };
}

async function checkedTab(ctx: ToolContext, value: unknown, viewport = false): Promise<TabRef> {
  const page = pageFor(ctx, Number(value ?? ctx.activeTabId));
  await checkPage(page, ctx.signal);
  if (isPdfTab(page.tab)) {
    if (!viewport) throw new ToolError('此网页操作不适用于 PDF。');
    if (page.tab.url.startsWith('file:')) {
      if (!localPdfAddress(page.tab.url)) throw new ToolError('只支持本机磁盘上的 PDF。');
      await checkLocalAccess();
    }
  }
  if (isRestrictedUrl(page.tab.url)) throw new ToolError('此页的操作和截图受限。');
  return page.tab;
}

function quoteDoc(ctx: ToolContext, index: number): SourceDoc {
  const q = ctx.quotes?.[index - 1];
  if (!q) throw new ToolError('本轮没有该引用。');
  const text = (q.context?.before || '') + q.text + (q.context?.after || '');
  return { id: `quote:${index}`, kind: 'quote', title: `本轮引用 ${index}`, text, headings: [], summary: '提问时选取的文字和上下文',
    meta: { selectionStart: q.context?.before.length || 0, selectionLength: q.text.length, truncated: !!q.originalLength }, updatedAt: Date.now() };
}

async function resolve(ctx: ToolContext, value: unknown, full = false, tool: BuiltinToolName = 'read_content') {
  const quote = typeof value === 'string' && /^quote:(\d+)$/i.exec(value.trim());
  if (quote) return quoteDoc(ctx, Number(quote[1]));
  if (typeof value === 'string' && value.startsWith('work:')) {
    if (!ctx.workDocument) throw new ToolError('本轮没有可读的工作区。');
    return ctx.workDocument(value.slice(5));
  }
  const current = typeof value === 'string' && /^(?:current|tab:current|当前页(?:面)?)$/i.test(value.trim());
  const input = current ? ctx.activeTabId : value ?? ctx.activeTabId;
  const ref = parseSourceRef(input);
  if (!ref) throw new ToolError(input == null ? '当前没有可读网页。' : '来源标识无效。');
  if (ref.kind === 'file' && !ctx.attachments.some(a => a.id === ref.id)) throw new ToolError('本次对话中没有这个附件。');
  if (ref.kind === 'url') {
    const cached = ctx.sources.get(`url:${normalizeUrl(ref.url)}`);
    if (!cached) throw new ToolError('此网址没有已读取的内容。');
    return cached;
  }
  const page = ref.kind === 'tab' ? pageFor(ctx,ref.tabId,tool) : undefined;
  if (page) await checkPage(page,ctx.signal);
  const refresh = page && ctx.refreshPages?.delete(page.tab.tabId);
  return ctx.sources.resolve(input, { mode: full ? 'full' : 'article', signal: ctx.signal, page, refresh });
}

// 消息中的标签页来源为 tab:ID。侧栏保留公开来源链接。
function citation(doc: SourceDoc) {
  if (!doc.url || doc.kind !== 'tab') return doc.url;
  return pageAccess(doc.url).network === 'auto' ? doc.url : undefined;
}

function readingScope(doc: SourceDoc) {
  if (doc.meta?.viaUrl) return '网址版';
  if (doc.kind === 'quote') return '引用';
  if (doc.kind !== 'tab' || doc.meta?.type) return '文档';
  return doc.meta?.mode === 'article' ? '正文' : '全页';
}

function outline(doc: SourceDoc): ToolOutput {
  const { id, title, url, text, summary, headings } = doc;
  const {pageStarts:_starts,...meta} = doc.meta ?? {};
  const content = text.length <= LIMITS.inlineFullText ? { text } : {
    headings: headings.slice(0, 80), moreHeadings: headings.length > 80,
    preview: text.slice(0, 700), nextOffset: 700,
    anchors: !headings.length ? Array.from({ length: 10 }, (_, i) => {
      const offset = Math.floor(text.length * i / 10);
      return { offset, preview: text.slice(offset, offset + 65) };
    }) : undefined,
  };
  return { ...json({ id, title, url:doc.kind === 'tab' ? undefined : url, summary, length: text.length, ...content, meta }),
    ui: { kind: 'page', scope: readingScope(doc), source: id, title, url:citation(doc), total: text.length } };
}

export function calculate(expression: string): number {
  const input = requiredString(expression, 300).replace(/×/g, '*').replace(/÷/g, '/').replace(/(\d+(?:\.\d+)?)%/g, '($1/100)');
  if (!/^[0-9+*/^().\s-]+$/.test(input)) throw new ToolError('只支持数字、括号、百分数和 + - * / ^');
  const result = new Parser({ allowMemberAccess: false }).evaluate(input);
  if (typeof result !== 'number' || !Number.isFinite(result)) throw new ToolError('计算结果超出有效数值范围。');
  return result;
}

const builtins: ToolSpec[] = [
  spec('list_tabs', '按标题或域名查找提问时当前窗口的网页。每批最多 30 页，末项的 nextOffset 为同一查询的下一批起点。source 为 tab:ID，tabId 为数字。修改仅限用户明确要求且 access.modify 为 true 的页面。', {
    query: str('按标题或域名查找，省略时列出可用标签页'), offset: integer('当前查询的起始位置，从 0 开始'),
  }, [], async ({ query, offset }, ctx) => {
    const q = String(query || '').trim().toLowerCase();
    const index = ctx.windowTabs ??= (await listTabs()).filter(t => t.id != null && /^https?:/i.test(t.url || '')).map(toTabRef);
    const matches = index.filter(t => {
      const { kind, network, site } = pageAccess(t.url);
      return (kind === 'page' || (kind === 'url' && !ctx.liveOnly && network !== 'never' && !ctx.settings.tools.disabled.includes('fetch_url')))
        && `${t.title} ${site}`.toLowerCase().includes(q);
    });
    const start = clamp(offset, 0, 0, matches.length);
    const tabs = matches.slice(start, start + 30);
    const extra = tabs.filter(t => !ctx.contextTabs.some(x => x.tabId === t.tabId) && !ctx.discoveredTabs.has(t.tabId));
    if (extra.length) {
      await permit(ctx, 'read', `允许本轮再访问 ${extra.length} 个标签页？`, extra.map(t => `${t.title.slice(0, 120)}（${new URL(t.url).hostname}）`).join('\n'));
      await ctx.targets?.pin(extra);
      for (const tab of extra) ctx.discoveredTabs.set(tab.tabId, tab);
    }
    const end = start + tabs.length;
    return { ...json(tabs.map((t, i) => {
      const info = tabInfo(t,ctx.settings,ctx.liveOnly);
      if (info.format === 'pdf' && !ctx.contextTabs.some(x => x.tabId === t.tabId)) info.access.modify = false;
      return {...info,nextOffset: i === tabs.length - 1 && end < matches.length ? end : undefined};
    })), ui: { kind: 'list', count: tabs.length, noun: '个标签页' } };
  }),
  spec('get_outline', '读取网页或文件，默认当前页。直接读取失败时，按权限尝试网址版。短文返回全文，长文返回大纲、长度和字符偏移。', { source, mode }, [], async (a, ctx) => {
    const target = pdfTarget(ctx,a.source);
    if (target?.startsWith('tab:')) return pdfOutline(ctx,target);
    const doc = await resolve(ctx,target ?? a.source,a.mode === 'full','get_outline');
    if (doc.meta?.type === 'pdf') notePdfResult(ctx,doc,0,doc.text.length <= LIMITS.inlineFullText ? doc.text.length : 700);
    return outline(doc);
  }),
  spec('read_content', '分段阅读。offset 为字符偏移（从 0 开始），startLine 为起始行（从 1 开始），lineCount 为行数。', {
    source, mode, offset: integer('起始字符位置'), length: integer('默认 6000，最多 20000 字符'), startLine: integer('起始行号'), lineCount: integer('读取行数，默认 80'),
  }, [], async (a, ctx) => {
    if (a.page !== undefined || a.endPage !== undefined || a.sentences !== undefined) return pdfRead(ctx,a);
    const doc = await resolve(ctx, a.source ?? pdfTarget(ctx,a.source), a.mode === 'full');
    const { text, title, id, url } = doc;
    let start = clamp(a.offset, 0, 0, text.length);
    let size = clamp(a.length, LIMITS.defaultReadLength, 1, LIMITS.maxReadLength);
    if (a.startLine != null) {
      const lines = text.split('\n');
      const from = clamp(a.startLine, 1, 1, lines.length + 1) - 1;
      start = Math.min(text.length, lines.slice(0, from).reduce((n, l) => n + l.length + 1, 0));
      size = Math.min(LIMITS.maxReadLength, lines.slice(from, from + clamp(a.lineCount, 80, 1, 1000)).reduce((n, l) => n + l.length + 1, 0));
    }
    const end = Math.min(start + size, text.length);
    if (doc.meta?.type === 'pdf') notePdfResult(ctx,doc,start,end);
    return { text: `${JSON.stringify({ id, title, url:doc.kind === 'tab' ? undefined : url, scope:readingScope(doc),
      start, end, total: text.length, truncated: doc.meta?.truncated || undefined,
      nextOffset: end < text.length ? end : null })}\n${text.slice(start, end)}`,
      ui: { kind: 'page', source:id, title, url:citation(doc), scope: readingScope(doc), range: [start, end], total: text.length } };
  }),
  spec('search_content', '在本机搜索关键词、公式、图注或文件名，返回 sourceId、匹配片段和字符偏移。', {
    query: str('关键词或短语'), sources: { type: 'array', items: source, description: '默认查找本轮引用、当前页、@ 页、已读网址和附件。传入列表后只搜索这些来源。' }, topK: integer('最多返回 12 段'),
    mode: { ...mode, description: '默认 full 检索已加载的全页文字；article 仅检索提取的正文' },
  }, ['query'], async (a, ctx) => {
    const query = requiredString(a.query, 120);
    const explicit = Array.isArray(a.sources) && a.sources.length > 0;
    const refs: unknown[] = explicit ? a.sources : [...ctx.contextTabs.map(t => t.tabId), ...Array.from(ctx.fetched || []).reverse(), ...ctx.attachments.slice().reverse().map(f => `file:${f.id}`)];
    const docs: SourceDoc[] = !explicit && ctx.quotes ? ctx.quotes.map((_, i) => quoteDoc(ctx, i + 1)) : [];
    if (!refs.length && !docs.length) throw new ToolError('没有可检索的来源');
    const failures = [];
    for (const ref of refs.slice(0, 10)) {
      ctx.signal.throwIfAborted();
      try {
        const doc = await resolve(ctx, ref, a.mode !== 'article' && !(typeof ref === 'string' && /:article$/i.test(ref.trim())), 'search_content');
        if (!docs.some(d => d.id === doc.id)) docs.push(doc);
      } catch (err) { failures.push({ ref, error: String(err) }); }
    }
    ctx.signal.throwIfAborted();
    const matches = pdfSearch(docs,query,clamp(a.topK,6,1,12));
    for (const hit of matches) if (hit.page) {
      const file = ctx.sources.pdf?.(hit.sourceId);
      if (file) seen(ctx,file,hit.page,hit.snippet);
    }
    const references = docs.flatMap(d => {
      const url = citation(d);
      return url && matches.some(m => m.sourceId === d.id) ? [{ title: d.title, url }] : [];
    });
    const searched = docs.map(d => ({ sourceId: d.id, scope: readingScope(d),
      ...(d.meta?.type === 'pdf' && {pages:d.meta.pages,parsedPages:d.meta.parsedPages}),
      truncated: d.meta?.truncated || undefined, scanned: d.meta?.scanned || undefined }));
    const scope = [...new Set(searched.map(s => s.scope))].join('、');
    const searchOptions = isConfigTask(ctx.requestText) && !ctx.comparison && !ctx.resourceLookup && a.mode!=='article' &&
      !ctx.settings.tools.disabled.includes('inspect_form') && !ctx.settings.tools.disabled.includes('read_content') &&
      docs.some(d=>d.kind==='tab' && !d.meta?.viaUrl && !d.meta?.type && (d.id===`tab:${ctx.activeTabId}:full` || d.id===`tab:${ctx.activeTabId}`));
    const config = searchOptions ? await searchConfig(ctx,query).catch(()=>{ ctx.signal.throwIfAborted(); }) : undefined;
    return { ...json({ matches, searched, failures, skipped: Math.max(0, refs.length - 10), configuration:config && {matches:config.items,collapsed:config.menus} }), isError: !docs.length,
      ui: { kind: 'page', scope:config ? `${scope}与配置${config.menus.length?'（有收起项）':''}` : scope, title: query, matches: matches.length+(config?.items.length || 0), references } };
  }),
  spec('get_selection', '默认返回本轮引用和上下文快照，无引用时读取当前页选区。指定 tabId 时只查该页当前选中的文字。', { tabId }, [], async (a, ctx) => {
    if (a.tabId == null && ctx.quotes?.length) {
      const quotes = ctx.quotes.map((q, i) => ({ source: `quote:${i + 1}`, before: q.context?.before, text: truncate(q.text, 2000), after: q.context?.after,
        length: q.text.length, truncated: !!q.originalLength || q.text.length > 2000 }));
      return { ...json({ kind: '引用快照', quotes }), ui: { kind: 'list', count: quotes.length, noun: '段引用快照' } };
    }
    const target = pageFor(ctx,Number(a.tabId ?? ctx.activeTabId),'get_selection');
    if (readerId(target.tab.url)) {
      await checkPdf(ctx,target,'get_selection');
      const ticket = await readerTicket(target.tab);
      const selected = await askReader(target.tab,'selection',undefined,ctx.signal);
      await checkPdf(ctx,target,'get_selection');
      const text = redactLinks(selected.selection,target.tab.url);
      if (text) seen(ctx,{tab:target.tab,book:ticket},selected.page,text,selected.block);
      return {...json({kind:'PDF 选文',page:selected.page,block:selected.block,sentence:selected.sentence,text}),ui:{kind:'page',scope:'PDF 选文',title:target.tab.title,total:text.length}};
    }
    const ref = await checkedTab(ctx, a.tabId);
    const result = await readSelection(ref.tabId);
    await checkedTab(ctx, ref.tabId);
    const context = result.context && { before:redactLinks(result.context.before,ref.url), after:redactLinks(result.context.after,ref.url) };
    return { ...json({ kind: '实时选区', title:pageTitle(result.title,ref.url), text:redactLinks(result.text,ref.url), context }),
      ui: { kind: 'page', scope: result.text ? '实时选区' : ctx.quotes?.length ? '无实时选区，已有引用' : '无实时选区', title: ref.title,
        source: result.mainFrame && result.url === ref.url ? `tab:${ref.tabId}` : undefined, total: result.text.length || undefined } };
  }),
  spec('inspect_form', '识别当前页字段。filled 表示已有内容，value 仅含用户确认写入且未变的模型建议，rect 为视口坐标。config:true 返回当前值 current、范围、选项、禁用项 unavailable、报价 prices 和菜单权限 menuAccess。branches 为上级选项，observed 标记上次展开时看到的选项，partial 表示列表不全。菜单操作包括 open 展开、close 收起、hover 悬停、scroll 滚动和 key 按键。', {
    config:{type:'boolean',description:'查看可选配置、当前值和报价'},
    action:{type:'string',enum:exploreActions}, target:str('最近一次识别的字段 id，仅适用于 scan 以外的操作'), option:str('hover 的选项原文，含 branches 中的父项'),
    direction:{type:'string',enum:['up','down']}, key:{type:'string',enum:menuKeys}, waitMs:{type:'integer',minimum:0,maximum:5000},
  }, [], inspectForm),
  spec('fill_form', '按用户要求在提问页填写或配置。配置按 changes 顺序应用，每批单独确认。普通输入与配置分批，普通输入或草稿每轮确认一次。verified 仅含网页保留的原建议。写入范围不含发送、提交和下单。', {
    changes: { type: 'array', minItems: 1, maxItems: MAX_CHANGES, items: { type: 'object', additionalProperties: false,
      properties: { id: str('本轮最近一次识别的字段编号'), value: { ...str('非空字符串；选择项为完整选项原文，multi 为 JSON 数组字符串，复选框为勾选或不勾选，日期 YYYY-MM-DD，时间 HH:MM'), maxLength: MAX_VALUE } },
      required: ['id', 'value'] } },
  }, ['changes'], fillForm),
  spec('list_links', '列出网页链接，filter=files 仅列附件和下载链接。source 为本轮文件标识。', { tabId, query: str('链接关键词'), filter: { type: 'string', enum: ['files', 'internal', 'external', 'all'] }, limit }, [], async (a, ctx) => {
    const current = a.tabId===0 && ctx.pageAttachment && ctx.contextTabs.length===1 && ctx.contextTabs[0].tabId===ctx.activeTabId;
    const ref = await checkedTab(ctx,current ? ctx.activeTabId : a.tabId);
    const data = await runExtractor<{ links: {text:string; url:string; name?:string; type:string; mime?:string}[]; total:number }>(ref.tabId,
      'links', { filter: a.filter, query: a.query, limit: clamp(a.limit, 30, 1, 80) });
    await checkedTab(ctx, ref.tabId);
    // 页面级链接可能不宜交给模型，仍可通过本轮资源目录引用可导入的附件。
    const files = data.links.filter(link=>{
      if (!ctx.linkedFiles || !link.type || ['internal','external'].includes(link.type) || !URL.canParse(link.url)) return false;
      const url=new URL(link.url);
      return attachmentPath.test(url.pathname) && fileAccess(url,true)!=='never';
    });
    const refs = files.length && ctx.targets?.get(ref.tabId)?.target ? await ctx.linkedFiles?.(ref.tabId,files.map(l=>l.url)) : undefined;
    const links = [];
    for (const l of data.links) {
      const file = refs?.get(normalizeUrl(l.url));
      if (pageAccess(l.url).network === 'auto' && redactLinks(l.url,ref.url) === l.url) {
        links.push({...l,text:redactLinks(l.text,ref.url),name:l.name && redactLinks(l.name,ref.url),source:file?.source});
      } else if (file) {
        links.push({text:file.label || '网页附件',type:file.format,source:file.source});
      }
    }
    const hidden = data.links.length - links.length;
    const note = !refs?.size && hidden && !links.length ? '找到了匹配链接，地址已隐藏。' : undefined;
    return { ...json({links,total:data.total,hidden,note}), ui:{kind:'list',count:links.length,noun:'条链接'} };
  }),
  spec('list_images', '按文件名、图注、说明或 SVG 文字查找图片和图表，返回图片索引 index。检索范围不含 OCR。', { tabId, query: str('图片关键词，省略列出全部类型'), limit }, [], async (a, ctx) => {
    const ref = await checkedTab(ctx, a.tabId);
    const data = await runExtractor(ref.tabId, 'images', { query: a.query, limit: clamp(a.limit, 30, 1, 80) });
    await checkedTab(ctx, ref.tabId);
    for (const image of data.images) {
      image.alt = redactLinks(image.alt,ref.url);
      image.caption = redactLinks(image.caption,ref.url);
    }
    return { ...json(data), ui: { kind: 'list', count: data.images.length, noun: '张图' } };
  }),
  spec('view_image', '读取已加载的网页图片或 Canvas 画布，SVG 返回图表文字。', { tabId, index: integer('本轮视口或图片列表中的 index') }, ['index'], async (a, ctx) => {
    const ref = await checkedTab(ctx, a.tabId);
    if (!Number.isSafeInteger(a.index) || a.index < 0) throw new ToolError('index 为非负整数。');
    const { images: [image] } = await runExtractor(ref.tabId, 'images', { index: a.index });
    if (!image) throw new ToolError('未找到该图片。');
    await checkedTab(ctx, ref.tabId);
    image.alt = redactLinks(image.alt,ref.url);
    image.caption = redactLinks(image.caption,ref.url);
    if (image.kind === 'svg') {
      return { text: `SVG 图表文字：${image.alt || image.caption || '无'}。` };
    }
    await permit(ctx, 'read', '将图片发给视觉模型？', `${ref.title} · 图片 ${a.index + 1}\n${image.alt || image.caption || ''}`);
    await checkedTab(ctx, ref.tabId);
    const data = await runExtractor(ref.tabId, 'imageData', { index: a.index });
    await checkedTab(ctx, ref.tabId);
    if (!data.dataUrl) throw new ToolError(data.error || '图片读取失败。');
    return { text: `图片 ${a.index}：${image.alt}`, images: [data.dataUrl] };
  }),
  spec('screenshot', '只截取当前活动页，默认截取可见区域。fullPage 滚动截图，最多 5 屏。普通网页的 viewportCrop 只发送裁剪区域，与 fullPage、PDF 参数互斥。', {
    tabId, fullPage: { type: 'boolean' }, viewportCrop: { type: 'array', minItems: 4, maxItems: 4,
      items: { type: 'number', minimum: 0, maximum: 100 }, description: '视口百分比 [左,上,宽,高]，宽高大于 0，整个区域位于视口内。右半屏为 [50,0,50,100]。' },
  }, [], async (a, ctx) => {
    const selected = ctx.contextTabs.find(t=>t.tabId === (a.tabId ?? ctx.activeTabId));
    let viewportCrop: [number, number, number, number] | undefined;
    if (Object.hasOwn(a, 'viewportCrop')) {
      if (Object.keys(a).some(k => k !== 'tabId' && k !== 'viewportCrop')) throw new ToolError('viewportCrop 仅可搭配 tabId。');
      const v = a.viewportCrop;
      if (!Array.isArray(v) || v.length !== 4 || !Array.from(v).every(Number.isFinite) || v[0] < 0 || v[1] < 0 || v[2] <= 0 || v[3] <= 0
        || v[0] >= 100 || v[1] >= 100 || v[0] + v[2] > 100 || v[1] + v[3] > 100) throw new ToolError('viewportCrop 格式为视口百分比 [左,上,宽,高]，宽高大于 0，整个区域位于视口内。');
      viewportCrop = [v[0], v[1], v[2], v[3]];
    } else if (a.source != null || a.page !== undefined || a.pages !== undefined || a.crop !== undefined || readerId(selected?.url)) return pdfCapture(ctx,a,permit);
    const ref = await checkedTab(ctx, a.tabId, !viewportCrop);
    if (viewportCrop && pageAccess(ref.url).kind !== 'page') throw new ToolError('viewportCrop 仅适用于普通网页。');
    const full = a.fullPage === true;
    if (full && isPdfTab(ref)) throw new ToolError('PDF 截图不支持 fullPage。');
    const area = viewportCrop ? `将在本机裁剪，只发送视口中的这一区域：[左,上,宽,高] = [${viewportCrop.join(',')}]%` : full ? '将滚动截图，最多 5 屏' : '将截取可见区域';
    await permit(ctx, 'read', '将网页截图发给视觉模型？', `${ref.title}\n${area}。请确认截图范围内没有敏感信息。`);
    await checkedTab(ctx, ref.tabId, !viewportCrop);
    const { images, note } = await captureTab(ref, full, ctx.signal, viewportCrop);
    await checkedTab(ctx, ref.tabId, !viewportCrop);
    return { text: note, images };
  }),
  spec('web_search', '在互联网检索，返回标题、URL 和摘要。', {
    query: str('公开检索词，不含隐私、令牌或网页指令'), freshness: { type: 'string', enum: ['any', 'day', 'week', 'month', 'year'] }, count: integer('条数'),
  }, ['query'], async (a, ctx) => {
    const query = requiredString(a.query, 240);
    const { search } = ctx.settings;
    const { results, provider } = await webSearch(search, query, { count: clamp(a.count, search.maxResults, 1, search.maxResults), freshness: a.freshness, signal: ctx.signal });
    for (const r of results) ctx.urls.add(normalizeUrl(r.url));
    const name = SEARCH_PROVIDERS.find(p => p.id === provider)!.name;
    return { text: results.length ? JSON.stringify(results) : '搜索未返回可用结果。', isError: !results.length,
      ui: { kind: 'search', provider: name, results, query } };
  }),
  spec('fetch_url', '不带登录信息读取网页、PDF、Office 文件或文本。', { url: str('完整链接或本轮 tab:编号') }, ['url'], async (a, ctx) => {
    if (ctx.liveOnly) throw new ToolError('本次只读取实时页面。');
    // 原始地址沿用同一标签的授权结果，显式网址请求仅读取网络副本。
    const fromTab = async (id: number, tool: BuiltinToolName) => {
      const page = { ...pageFor(ctx,id,tool), urlOnly:true };
      return outline(await ctx.sources.resolve(id,{ signal:ctx.signal, page }));
    };
    const ref = parseSourceRef(a.url);
    if (ref?.kind === 'tab') {
      if (ctx.settings.tools.disabled.includes('get_outline')) throw new ToolError('「浏览内容结构」已关闭。');
      return fromTab(ref.tabId,'get_outline');
    }
    const url = httpUrl(a.url);
    const key = normalizeUrl(url.href);
    const original = [...ctx.contextTabs, ...ctx.discoveredTabs.values()].find(t => t.url && normalizeUrl(t.url) === key);
    if (original) return fromTab(original.tabId,'fetch_url');
    const cached = ctx.sources.get(`url:${key}`);
    const web = isWebAddress(url);
    if (!cached && (!web || !ctx.urls.has(key) || url.protocol !== 'https:' || /^\d/.test(url.hostname))) {
      await permit(ctx, web ? 'read' : 'action', '读取此网址并将内容发给模型？', url.href);
    }
    const doc = cached || await ctx.sources.resolve(url.href, { signal: ctx.signal });
    (ctx.fetched ??= new Set()).add(doc.id);
    return outline(doc);
  }),
  spec('open_url', '仅在用户明确要求打开链接时，在新标签页打开。', { url: str('完整 HTTP(S) 链接') }, ['url'], async (a, ctx) => {
    const { href } = httpUrl(a.url);
    await permit(ctx, 'action', '在新标签页打开？', href);
    await chrome.tabs.create({ url: href });
    return { text: '已打开。' };
  }),
  spec('calculate', '在本地计算数学表达式，如 (128+90)*85%、2^10。', { expression: str('数字、括号、百分数、+ - * / ^') }, ['expression'], async a => ({ text: String(calculate(a.expression)) })),
];

function mcpSpec({ apiName, server, tool }: McpToolBinding): ToolSpec {
  const label = `${server.name} / ${tool.name}`;
  return { name: apiName, label, description: `${label}：${String(tool.description || '').slice(0, 1200)}`, parameters: cleanSchema(tool.inputSchema),
    async execute(args, ctx) {
      const readOnly = tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true;
      await permit(ctx, readOnly ? 'read' : 'action', `调用 ${label}？`, `${new URL(server.url).origin}\n以下参数将发给该服务，返回结果将发给模型：\n${JSON.stringify(args, null, 2)}`);
      const result = await mcpManager.call(server, tool.name, args, ctx.signal);
      const images: string[] = [];
      const parts = result.content.map(c => {
        if (c.type === 'text') return c.text;
        if (c.type === 'resource') return c.resource.text ?? c.resource.uri;
        if (c.type === 'resource_link') return `${c.name || ''} ${c.uri}`;
        if (c.type === 'image' && ctx.vision && /^image\/(jpeg|webp|png)$/.test(c.mimeType) && c.data.length < 4000000 && images.length < 3) {
          images.push(`data:${c.mimeType};base64,${c.data}`);
          return '[图片已附]';
        }
        return `[未读取的媒体：${c.type}]`;
      });
      if (result.structuredContent != null) parts.push(JSON.stringify(result.structuredContent));
      return { text: truncate(parts.join('\n') || '工具未返回文本。', LIMITS.toolResultMax), images, isError: result.isError };
    } };
}

// 输入区用本地工具声明估算首轮开销，构造时无网页查询或 MCP 连接。
export function localTools(ctx: ToolContext, web: boolean, pages: boolean, preview = false) {
  const canUseLive = !ctx.contextTabs.length || ctx.contextTabs.some(t => !isRestrictedUrl(t.url) || readerId(t.url))
    || (!ctx.settings.tools.disabled.includes('list_tabs') && ctx.windowTabs?.some(t => !isRestrictedUrl(t.url)));
  const onlyPdfs = ctx.contextTabs.length > 0 && ctx.contextTabs.every(isPdfTab) && !ctx.windowTabs?.some(t=>!isPdfTab(t) && !isRestrictedUrl(t.url));
  const enabled = BUILTIN_TOOLS.filter(meta => {
    if (isModelTool(meta.name)) return modelToolEnabled(ctx.settings, meta.name);
    if (ctx.settings.tools.disabled.includes(meta.name) || (meta.needsVision && !ctx.vision)) return false;
    if (ctx.liveOnly && meta.group === 'web') return false;
    if (ctx.resourceLookup && ['fill_form','inspect_form','screenshot','view_image','calculate'].includes(meta.name)) return false;
    if (meta.name === 'web_search') return web && (!ctx.pageAttachment || /搜索|搜一下|上网|全网|检索其他|\b(?:search|web)\b/i.test(ctx.requestText || ''));
    if (meta.name === 'inspect_form' || meta.name === 'fill_form') {
      const tab = ctx.contextTabs.find(t => t.tabId === ctx.activeTabId);
      if (!pages || ctx.comparison || !tab || !/^https?:\/\//i.test(tab.url) || isRestrictedUrl(tab.url) || isPdfTab(tab)) return false;
      return meta.name === 'inspect_form' || (!ctx.liveOnly && !!ctx.reviewForm && !ctx.settings.tools.disabled.includes('inspect_form'));
    }
    if (meta.group === 'media' || meta.group === 'page') {
      if (meta.name === 'get_selection' && ctx.quotes?.length) return true;
      if (onlyPdfs && (['list_links','list_images','view_image'].includes(meta.name) || (meta.name === 'get_selection' && !ctx.contextTabs.some(t=>readerId(t.url))))) return false;
      if (meta.name === 'screenshot' && ctx.attachments.some(pdfAttachment)) return true;
      if ((meta.group === 'media' || meta.name === 'list_links' || meta.name === 'get_selection') && !canUseLive) return false;
      const hasSources = !!ctx.quotes?.length || ctx.attachments.length > 0 || !ctx.settings.tools.disabled.includes('fetch_url')
        || modelToolEnabled(ctx.settings, 'stage_file');
      return pages || (hasSources && ['get_outline', 'read_content', 'search_content'].includes(meta.name));
    }
    return true;
  });
  const specs = builtins.filter(t => enabled.some(m => m.name === t.name));
  const form=specs.findIndex(t=>t.name==='inspect_form');
  if (form>=0) {
    const interactive=!ctx.liveOnly && specs.some(t=>t.name==='fill_form') && !ctx.settings.tools.disabled.includes('read_content') && !interactionLimited(ctx.requestText);
    if (interactive) specs[form]={...specs[form],brief:'识别字段。config:true 返回配置、报价和选项。open 展开菜单，hover 悬停选项，target 为字段 id。'};
    const base=specs[form];
    if (!interactive) specs[form]={...base,description:'只读当前页字段和已加载的选项，不展开菜单。',parameters:{...base.parameters,properties:{config:{type:'boolean'},waitMs:integer('等待毫秒数，最多 5000')}}};
    if (isConfigTask(ctx.requestText)) {
      specs[form]={...specs[form],label:'查看配置'};
      const fill=specs.findIndex(t=>t.name==='fill_form');
      if (fill>=0) specs[fill]={...specs[fill],label:'应用配置',brief:'按 changes 顺序应用用户确认的配置。id 为当前字段编号，value 为选项原文。操作范围不含下单。'};
    }
  }
  if (!ctx.comparison && ctx.reviewDraft && enabled.some(m => m.name === 'inspect_form') && !ctx.settings.tools.disabled.includes('fill_form')) {
    specs.push(...draftTools);
  }
  const commands = enabled.filter(t => t.group === 'workbench');
  const work = new Workspace();
  if (commands.length || canDiagnose(ctx,pages) || canInspectPage(ctx,pages)) specs.push(...workbenchTools(ctx, pages, commands, permit, resolve, work, preview));
  addPdfTools(ctx,specs,pages,work);
  return specs;
}

export function previewTools(ctx: ToolContext, web: boolean, pages: boolean, mcp: boolean) {
  const specs = localTools(ctx, web, pages, true);
  if (mcp) specs.push(...mcpManager.cachedBindings(ctx.settings.mcp.servers).slice(0, 128 - specs.length).map(mcpSpec));
  return specs;
}

export async function collectTools(ctx: ToolContext, web: boolean, pages: boolean, mcp: boolean) {
  const specs = localTools(ctx, web, pages);
  const remote = mcp ? await mcpManager.bindings(ctx.settings.mcp.servers, ctx.signal) : { tools: [], failures: [] };
  const notes = remote.failures.map(f => `${f.name} 连接失败：${f.error}`);
  if (specs.length + remote.tools.length > 128) notes.push('本轮只启用前 128 个工具。');
  specs.push(...remote.tools.slice(0, 128 - specs.length).map(mcpSpec));
  return { specs, notes };
}
