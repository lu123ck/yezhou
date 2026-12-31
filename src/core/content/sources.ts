// 内容来源统一管理：标签页（tab:ID）、抓取的网址（url:地址）、上传的附件（file:ID）
// 模型读取、检索时都用同一套来源标识，长内容按需分段读取。
import type { Settings, TabRef } from '@/shared/types';
import { getDocument, type StoredDocument } from '@/core/storage/db';
import { BrowserError, runExtractor } from '@/core/browser/tabs';
import { fetchResource } from '@/core/browser/fetch';
import { pageAccess, pageTitle } from '@/core/browser/pageAccess';
import { checkNetwork, checkPage, pageCopy, placeholder, redactLinks, type PageRead } from './pageRead';
import { parseDocument, type ParsedDocument } from '@/core/files';
import { headingsFromMarkdown, type Heading } from './markdown';
import { looksLikePdfUrl, normalizeUrl } from '@/core/util/text';
import { PageCache, clearPageCache as clearWebCache } from './pageCache';
import { isPdfTab, readerId } from '@/core/pdf/address';
import { openSourcePdf, pdfSummary, type PdfSource, pdfVersion, releasePdfs, checkLocalAccess, cachedPdf, retainPdf, releasePdf } from '@/core/pdf/source';
import { readerTicket } from '@/core/pdf/session';

export function clearPageCache(scope?: string) { clearWebCache(scope); releasePdfs(scope); }

export interface SourceDoc {
  id: string;
  kind: 'tab' | 'url' | 'file' | 'quote';
  title: string;
  url?: string;
  text: string;
  headings: Heading[];
  summary: string;
  meta: Record<string, unknown>;
  updatedAt: number;
}

export type SourceRef =
  | { kind: 'tab'; tabId: number; full: boolean }
  | { kind: 'url'; url: string }
  | { kind: 'file'; id: string };

/** 宽松解析模型传来的来源标识：tab:123 / 123 / https://… / url:https://… / file:abc */
export function parseSourceRef(input: unknown): SourceRef | null {
  if (typeof input === 'number' && Number.isFinite(input)) return { kind: 'tab', tabId: input, full: false };
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/^["'「]|["'」]$/g, '');
  let m = /^(?:tab|tabid)\s*[:=#]?\s*(\d+)(?::(full|article))?$/i.exec(s);
  if (m) return { kind: 'tab', tabId: Number(m[1]), full: m[2]?.toLowerCase() === 'full' };
  if (/^\d+$/.test(s)) return { kind: 'tab', tabId: Number(s), full: false };
  m = /^url:\s*(.+)$/i.exec(s);
  if (m) return { kind: 'url', url: m[1].trim() };
  if (/^https?:\/\//i.test(s)) return { kind: 'url', url: s };
  m = /^file:\s*(.+)$/i.exec(s);
  if (m) return { kind: 'file', id: m[1].trim() };
  return null;
}

export function sourceIdOf(ref: SourceRef): string {
  if (ref.kind === 'tab') return `tab:${ref.tabId}${ref.full ? ':full' : ''}`;
  if (ref.kind === 'url') return `url:${normalizeUrl(ref.url)}`;
  return `file:${ref.id}`;
}

export interface TabSnapshot {
  hash: string;
  /** 来自当前文档的随机版本，只用于本机核对，不随来源元数据发送。 */
  revision?: string;
  title: string;
  url: string;
  contentType: string;
  privateInput?: boolean;
  lang: string;
  siteName: string;
  byline: string;
  excerpt: string;
  publishedTime: string;
  description: string;
  article: string | null;
  full: string;
  stats: { images: number; links: number; iframes: number; canvases: number; domNodes: number; readerable: boolean;
    formulas: number; diagrams: number; files: number; truncated: boolean };
}

export class SourceStore {
  private docs = new Map<string, SourceDoc>();
  private cache: PageCache;
  private privateInputs = new Map<number, string>();
  private pending = new Map<string, Promise<SourceDoc>>();
  // 每轮每个目标最多请求一次网址版。正文和全文共用，包括失败或拒绝。
  private copies = new Map<string, Promise<ParsedDocument | PdfSource>>();
  private pdfs = new Map<string, PdfSource>();

  constructor(private settings: () => Settings, private scope?: string) {
    this.cache = new PageCache(scope);
  }

  getStamp(tabId: number) {
    return this.pdfs.get(`tab:${tabId}`)?.stamp ?? this.cache.getStamp(tabId);
  }

  pdf(id: string) { return this.pdfs.get(id.replace(/:full$/,'')); }

  private usePdf(id: string, source: PdfSource) {
    const old = this.pdfs.get(id);
    if (old !== source) {
      if (old) releasePdf(old);
      retainPdf(source);
      this.pdfs.set(id,source);
    }
    return source;
  }

  dispose() {
    for (const source of this.pdfs.values()) releasePdf(source);
    this.pdfs.clear();
    this.copies.clear();
  }

  private async copy(page: PageRead, signal?: AbortSignal) {
    const {tab} = page, settings = this.settings();
    if (this.privateInputs.get(tab.tabId) === tab.url) throw new Error('网页含敏感输入框，已跳过网址版。');
    const key = `${tab.tabId}:${tab.url}`;
    if (!this.copies.has(key)) this.copies.set(key, pageCopy(page,settings,signal,
      data => openSourcePdf({tab,data,signal,scope:this.scope})));
    const result = await this.copies.get(key)!;
    await checkNetwork(page,settings,signal);
    if ('book' in result) this.usePdf(`tab:${tab.tabId}`,result);
    return result;
  }

  async openPdf(id: string, page?: PageRead, signal?: AbortSignal, refresh = false) {
    if (!page) {
      if (!/^file:[\w-]+$/.test(id)) throw new Error('PDF 来源仅限本轮的标签页或本次对话中的附件。');
      return this.usePdf(id,this.pdfs.get(id) ?? await openSourcePdf({attachment:id.slice(5),signal}));
    }
    const {tab} = page;
    await this.checkRead(page,signal);
    if (id !== `tab:${tab.tabId}` || (this.pdfs.has(id) && this.pdfs.get(id)?.tab?.url !== tab.url)) throw new Error('PDF 来源与本轮标签页不匹配。');
    if (/^https?:/.test(tab.url)) {
      if (!isPdfTab(tab) && !this.pdfs.has(id)) throw new Error('当前页未识别为 PDF。');
      const result = await this.copy(page,signal);
      if (!('book' in result)) throw new Error('此网址未返回可读的 PDF。');
      return result;
    }
    if (!isPdfTab(tab) || page.urlOnly) throw new Error('本地 PDF 仅支持原标签页读取。');
    const ticket = readerId(tab.url) ? await readerTicket(tab) : undefined;
    if (!ticket || ticket.original?.startsWith('file:')) await checkLocalAccess();
    const source = this.pdfs.get(id) ?? (!refresh && this.scope ? cachedPdf(tab,ticket?.key,this.scope) : undefined)
      ?? await openSourcePdf({tab,scope:this.scope,signal});
    await this.checkRead(page,signal);
    return this.usePdf(id,source);
  }

  /** 仅由已获授权的页面工具在成功后调用；不提取正文，也不将页面列入已读来源。 */
  mark(tab: TabRef, signal: AbortSignal, checkNavigation?: PageRead['checkNavigation']) {
    return this.cache.probe(tab, this.keepLinks(tab), true, signal, checkNavigation);
  }

  /** 只检查原文档是否仍可关联历史，不授予访问权、不发网络请求。 */
  async currentStamp(tab: TabRef, signal: AbortSignal, checkNavigation?: PageRead['checkNavigation']) {
    if (isPdfTab(tab)) {
      try {
        await checkPage({tab,checkNavigation},signal);
        const stamp = await pdfVersion(tab,this.scope);
        await checkPage({tab,checkNavigation},signal);
        return stamp;
      } catch { signal.throwIfAborted(); return; }
    }
    return this.cache.probe(tab, this.keepLinks(tab), false, signal, checkNavigation);
  }

  async isCurrent(tab: TabRef, stamp: string, signal: AbortSignal, checkNavigation?: PageRead['checkNavigation']) {
    signal.throwIfAborted();
    return !!stamp && stamp === await this.currentStamp(tab,signal,checkNavigation);
  }

  private keepLinks(tab: TabRef) {
    return this.settings().tools.keepLinks && pageAccess(tab.url).network === 'auto';
  }

  private async checkRead(page: PageRead, signal?: AbortSignal) {
    await checkPage(page, signal);
    const { disabled } = this.settings().tools;
    if ((page.tool && disabled.includes(page.tool)) || (page.other && disabled.includes('list_tabs'))) {
      throw new Error('读取工具已关闭。');
    }
  }

  /** 本次会话中已经读取过的来源（用于默认检索范围） */
  known(): SourceDoc[] {
    return Array.from(this.docs.values());
  }

  get(id: string): SourceDoc | undefined {
    return this.docs.get(id);
  }

  async resolve(input: unknown, opts: { mode?: 'article' | 'full'; signal?: AbortSignal; refresh?: boolean; page?: PageRead } = {}): Promise<SourceDoc> {
    const ref = parseSourceRef(input);
    if (!ref) throw new Error('来源格式为 tab:ID、完整网址或 file:ID。');
    opts.signal?.throwIfAborted();
    if (ref.kind === 'tab') {
      const { page, signal } = opts;
      if (!page || page.tab.tabId !== ref.tabId) throw new Error('没有此页面的读取权限。');
      await this.checkRead(page,signal);
      const keepLinks = this.keepLinks(page.tab);
      const { doc, snap } = await this.loadTab(page,ref.full || opts.mode === 'full',keepLinks,signal,opts.refresh);
      const entry = snap && await this.cache.prepare(page.tab,keepLinks,snap);
      await this.checkRead(page,signal);
      if (keepLinks !== this.keepLinks(page.tab)) throw new Error('读取设置已变化。');
      this.cache.remember(ref.tabId,entry);
      this.docs.set(doc.id,doc);
      return doc;
    }
    const id = sourceIdOf(ref);
    if (!opts.refresh && this.docs.has(id)) return this.docs.get(id)!;
    const running = this.pending.get(id);
    if (running) return running;
    const task = (ref.kind === 'url' ? this.loadUrl(ref.url, opts.signal) : this.loadFile(ref.id))
      .finally(() => this.pending.delete(id));
    this.pending.set(id, task);
    return task;
  }

  private async loadTab(page: PageRead, full: boolean, keepLinks: boolean, signal?: AbortSignal, refresh?: boolean): Promise<{ doc: SourceDoc; snap?: TabSnapshot }> {
    const { tabId, url, title } = page.tab;
    const { kind } = pageAccess(url);
    const id = `tab:${tabId}${full ? ':full' : ''}`;
    const pdfDoc = async (file: PdfSource) => {
      const parsed = await pdfSummary(file,signal);
      const remote = /^https?:/.test(url);
      if (remote) await checkNetwork(page,this.settings(),signal);
      else if (url.startsWith('file:') || (readerId(url) && (await readerTicket(page.tab)).original?.startsWith('file:'))) await checkLocalAccess();
      return { doc: { id, kind:'tab' as const, title:file.title, url, text:parsed.text, headings:headingsFromMarkdown(parsed.text),
        summary:(remote ? '网址版 · ' : '') + parsed.summary,
        meta:{...parsed.meta,viaUrl:remote || undefined},updatedAt:Date.now() } };
    };
    if (kind === 'local' && isPdfTab(page.tab) && !page.urlOnly) return pdfDoc(await this.openPdf(`tab:${tabId}`,page,signal,refresh));
    // 浏览器保护的商店页没有 DOM 入口。PDF 阅读器、普通页面的提取失败和空白页也走同一条受控路径。
    const copy = async (): Promise<{ doc: SourceDoc }> => {
      const parsed = await this.copy(page,signal);
      if ('book' in parsed) return pdfDoc(parsed);
      const text = redactLinks(full ? parsed.fullText || parsed.text : parsed.text, url);
      return { doc: { id, kind:'tab', title:pageTitle(title || parsed.title,url), url, text, headings:headingsFromMarkdown(text),
        summary:`网址版 · ${full && parsed.fullText ? '网页全文' : parsed.summary}（未登录）`,
        meta:{ type:parsed.kind, viaUrl:true, mode:full ? 'full' : parsed.meta.mode,
          pages:parsed.meta.pages, parsedPages:parsed.meta.parsedPages, truncated:parsed.meta.truncated }, updatedAt:Date.now() } };
    };
    // 同一轮已使用网址版后，检索和回读沿用同一份文本及其偏移。
    const usedCopy = [this.docs.get(`tab:${tabId}`), this.docs.get(`tab:${tabId}:full`)]
      .some(doc => doc?.url === url && doc.meta.viaUrl);
    if (kind === 'url' || page.urlOnly || usedCopy || this.pdfs.has(`tab:${tabId}`) || isPdfTab(page.tab)) return copy();
    const cached = refresh ? undefined : this.cache.match(page.tab, keepLinks)?.snap;
    let snap: TabSnapshot;
    try {
      const res = await runExtractor<TabSnapshot | { unchanged: true; hash: string; revision: string }>(tabId, 'snapshot', {
        expected: url, keepLinks, knownHash: cached?.hash, revision: cached?.revision, refresh,
      });
      if (!res) throw new Error('原网页已变化。');
      if ('unchanged' in res) {
        if (!cached || res.hash !== cached.hash || res.revision !== cached.revision) throw new Error('原网页已变化，缓存版本不匹配。');
        snap = cached;
      } else snap = res;
    } catch (err) {
      signal?.throwIfAborted();
      if (kind !== 'page' || !(err instanceof BrowserError) || !err.unavailable) throw err;
      return copy();
    }
    if (!snap || snap.url !== url) throw new Error('页面已跳转。');
    if (snap.privateInput) {
      this.cache.forget(tabId);
      this.privateInputs.set(tabId,url);
    } else this.privateInputs.delete(tabId);
    const pdf = snap.contentType === 'application/pdf' || looksLikePdfUrl(url) && /^(?:application\/octet-stream)?$/.test(snap.contentType);
    const empty = !snap.article?.trim() && (!snap.full.trim() || placeholder(snap.full));
    if (kind === 'page' && !snap.privateInput && ((pdf && snap.full.length < 100) || empty)) return copy();
    if (empty && snap.privateInput) throw new Error('本页未提取到文字。因含敏感输入框，已跳过网址版。');
    const useFull = full || !snap.article;
    const text = redactLinks(useFull ? snap.full : snap.article!, url);
    const doc: SourceDoc = {
      id, kind: 'tab',
      title: pageTitle(snap.title || title, url),
      url,
      text,
      headings: headingsFromMarkdown(text),
      summary: useFull ? (full ? '全页文本' : '全页文本（未识别出独立正文）') : '网页正文',
      meta: {
        mode: useFull ? 'full' : 'article',
        articleLength: snap.article?.length ?? 0,
        fullLength: snap.full.length,
        byline: redactLinks(snap.byline, url),
        siteName: redactLinks(snap.siteName, url),
        publishedTime: redactLinks(snap.publishedTime, url),
        description: redactLinks(snap.description, url),
        lang: redactLinks(snap.lang, url),
        ...snap.stats,
        likelyImageHeavy: snap.full.length < 400 && (snap.stats.canvases > 0 || snap.stats.images > 3 || snap.stats.domNodes > 600),
      },
      updatedAt: Date.now(),
    };
    return { doc, snap };
  }

  private async loadUrl(url: string, signal?: AbortSignal): Promise<SourceDoc> {
    const res = await fetchResource(url, { signal });
    const parsed = await parseDocument({ data: res.data, mime: res.mime, url: res.finalUrl, keepLinks: this.settings().tools.keepLinks });
    return this.putParsed(url, parsed, res.finalUrl);
  }

  /** 保存一份已解析的网址内容（fetch_url 的渲染模式、Jina 读取等也走这里） */
  putParsed(url: string, parsed: ParsedDocument, finalUrl?: string): SourceDoc {
    const doc: SourceDoc = {
      id: `url:${normalizeUrl(url)}`,
      kind: 'url',
      title: parsed.title || finalUrl || url,
      url: finalUrl || url,
      text: parsed.text,
      headings: headingsFromMarkdown(parsed.text),
      summary: parsed.summary,
      meta: parsed.meta,
      updatedAt: Date.now(),
    };
    this.docs.set(doc.id, doc);
    if (finalUrl && normalizeUrl(finalUrl) !== normalizeUrl(url)) this.docs.set(`url:${normalizeUrl(finalUrl)}`, doc);
    return doc;
  }

  private async loadFile(id: string): Promise<SourceDoc> {
    const stored = await getDocument(id);
    if (!stored) throw new Error(`找不到附件 file:${id}`);
    return this.putFile(stored);
  }

  putFile(stored: StoredDocument): SourceDoc {
    const doc: SourceDoc = {
      id: `file:${stored.id}`,
      kind: 'file',
      title: stored.title || stored.name,
      text: stored.text,
      headings: headingsFromMarkdown(stored.text),
      summary: stored.summary,
      meta: { ...stored.meta, fileName: stored.name },
      updatedAt: stored.createdAt,
    };
    this.docs.set(doc.id, doc);
    return doc;
  }

  forgetTab(tabId: number) {
    for (const key of this.copies.keys()) if (key.startsWith(`${tabId}:`)) this.copies.delete(key);
    this.privateInputs.delete(tabId);
    const pdf = this.pdfs.get(`tab:${tabId}`);
    if (pdf) releasePdf(pdf);
    this.pdfs.delete(`tab:${tabId}`);
    this.cache.forget(tabId);
    this.docs.delete(`tab:${tabId}`);
    this.docs.delete(`tab:${tabId}:full`);
  }
}
