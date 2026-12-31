import { readLimited } from '@/core/browser/fetch';
import { pageTitle } from '@/core/browser/pageAccess';
import { addressKey } from '@/core/browser/tabIndex';
import { checkPage, redactLinks } from '@/core/content/pageRead';
import { getDocument } from '@/core/storage/db';
import type { ParsedDocument } from '@/core/files';
import type { TabRef } from '@/shared/types';
import type { PdfBook } from './document';
import { localPdfAddress, pdfHeader, readerId } from './address';
import { askReader, readerTicket } from './session';

export interface PdfSource {
  book: PdfBook;
  data: Blob;
  title: string;
  tab?: TabRef;
  attachment?: string;
  summary?: Promise<ParsedDocument>;
  stamp?: string;
}

export const localHint = '直接读取本地 PDF 需要「允许访问文件 URL」权限（edge://extensions/ → 页舟 → 详细信息）。回形针添加的 PDF 附件无需此权限。';
export async function checkLocalAccess() {
  if (!await chrome.extension.isAllowedFileSchemeAccess().catch(()=>false)) throw new Error(localHint);
}

const maxLocal = 64 * 1024 * 1024;
export async function readLocalPdf(raw: string, signal?: AbortSignal) {
  const url = localPdfAddress(raw);
  if (!url) throw new Error('本地读取仅支持本机磁盘上的 PDF 文件，不读取网络共享、目录或其他路径。');
  await checkLocalAccess();
  signal?.throwIfAborted();
  try {
    const response = await fetch(url,{signal,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
    if (response.status !== 200 || !response.body || response.redirected || response.headers.has('content-range') || response.url !== url) throw new Error();
    if (Number(response.headers.get('content-length')) > maxLocal) {
      await response.body.cancel(); throw new RangeError();
    }
    return new Blob([await readLimited(response.body,maxLocal)],{type:'application/pdf'});
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof RangeError || (error instanceof Error && error.message.includes('MB'))) throw new Error('本地 PDF 超过 64 MB。');
    throw new Error('本机 PDF 打开失败。' + localHint);
  }
}

// 只在当前侧栏短时持有原件。切换对话、关闭页面读取或同址刷新后都不再复用旧文件。
interface Entry { source: PdfSource; scope?: string; timer: ReturnType<typeof setTimeout> }
const cache = new Set<Entry>();
const ttl = 10*60_000;
const inUse = new WeakMap<PdfSource,number>();
export function retainPdf(source: PdfSource) {
  inUse.set(source,(inUse.get(source) ?? 0)+1);
}
export function releasePdf(source: PdfSource) {
  const left = (inUse.get(source) ?? 1)-1;
  if (left > 0) { inUse.set(source,left); return; }
  inUse.delete(source);
  if (![...cache].some(e=>e.source === source)) source.book.close();
}
function drop(entry: Entry) {
  clearTimeout(entry.timer); cache.delete(entry);
  if (!inUse.has(entry.source)) entry.source.book.close();
}
export function releasePdfs(scope?: string) {
  for (const entry of cache) if (!scope || entry.scope === scope) drop(entry);
}
function forget(tabId: number) {
  for (const entry of cache) if (entry.source.tab?.tabId === tabId) drop(entry);
}
let watched = false;
function remember(source: PdfSource, scope?: string) {
  if (!watched && globalThis.chrome?.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener((id,change) => {
      if (change.status === 'loading' || change.url || change.discarded) forget(id);
    });
    chrome.tabs.onRemoved?.addListener(forget);
    watched = true;
  }
  for (const old of cache) if (old.scope === scope && old.source.tab?.tabId === source.tab?.tabId) drop(old);
  const entry: Entry = {source,scope,timer:setTimeout(()=>drop(entry),ttl)};
  cache.add(entry);
  // 已在本轮用到的其它文档可能仍要读其余页。淘汰只影响跨轮缓存，不中断本轮读取。
  while (cache.size > 4) drop(cache.values().next().value!);
}
export function cachedPdf(tab: TabRef, key?: string, scope?: string) {
  for (const entry of [...cache].reverse()) {
    const source = entry.source;
    if (source.tab?.tabId === tab.tabId && source.tab.windowId === tab.windowId && source.tab.url === tab.url &&
        (!key || source.book.key === key) && (!scope || entry.scope === scope)) return source;
  }
}
export async function pdfVersion(tab: TabRef, scope?: string) {
  if (!scope) return;
  if (tab.url.startsWith('file:')) await checkLocalAccess();
  const id = readerId(tab.url);
  if (id) {
    const ticket = await readerTicket(tab);
    if (ticket.original?.startsWith('file:')) await checkLocalAccess();
    return stampFor(scope,tab,ticket.key);
  }
  return cachedPdf(tab,undefined,scope)?.stamp;
}
function stampFor(scope: string, tab: TabRef, key: string) {
  return addressKey(JSON.stringify(['pdf',scope,tab.tabId,tab.windowId,key]));
}

interface OpenInput { tab?: TabRef; attachment?: string; data?: ArrayBuffer; scope?: string; signal?: AbortSignal }
export async function openSourcePdf({tab,attachment,data,scope,signal}: OpenInput): Promise<PdfSource> {
  let blob: Blob | undefined;
  let title = tab?.title ?? 'PDF';
  let expected: string | undefined;
  if (tab) {
    await checkPage({tab},signal);
    if (readerId(tab.url)) {
      const ticket = await readerTicket(tab);
      if (ticket.original?.startsWith('file:')) await checkLocalAccess();
      title = ticket.title; expected = ticket.key;
      blob = await askReader<Blob>(tab,'blob',undefined,signal);
    } else if (tab.url.startsWith('file:')) blob = await readLocalPdf(tab.url,signal);
    else if (data) blob = new Blob([data],{type:'application/pdf'});
  } else if (attachment) {
    const stored = await getDocument(attachment);
    if (stored?.meta.type === 'pdf') { blob = stored.pdf; title = stored.name; }
  }
  if (!(blob instanceof Blob) || !blob.size || blob.size > maxLocal) throw new Error('未找到可用的 PDF 原件。');
  const bytes = data ?? await blob.arrayBuffer();
  signal?.throwIfAborted();
  if (!pdfHeader(new TextDecoder().decode(bytes.slice(0,1024)))) throw new Error('未取得有效的 PDF 原件。');
  const {openPdf} = await import('./document');
  const book = await openPdf(bytes).catch(error => {
    throw new Error(error?.name === 'PasswordException' ? '这份 PDF 需要密码。' : 'PDF 解析失败。');
  });
  try {
    if (expected && book.key !== expected) throw new Error('当前 PDF 已换成另一份文件。');
    const stamp = tab && scope ? await stampFor(scope,tab,book.key) : undefined;
    if (tab) await checkPage({tab},signal);
    signal?.throwIfAborted();
    const source = {tab,attachment,book,data:blob,title:pageTitle(title,tab?.url ?? ''),stamp};
    if (tab) remember(source,scope);
    return source;
  } catch (error) { book.close(); throw error; }
}

// 仅全文检索、手动附整页和通用字符偏移读取需要合并。直接按页阅读、查看原图不遍历全文。
export async function pdfSummary(source: PdfSource, signal?: AbortSignal): Promise<ParsedDocument> {
  if (source.summary) return source.summary;
  const {book,title,tab} = source;
  const task = async (): Promise<ParsedDocument> => {
    let length = 0, chars = 0, skipped = 0;
    const parts: string[] = [];
    const starts: number[] = [];
    const limit = Math.min(500,book.pages);
    for (let n = 1; n <= limit && length < 1_500_000; n++) {
      signal?.throwIfAborted();
      const page = await book.page(n).catch(error=>{
        if (error instanceof RangeError) return undefined;
        throw error;
      });
      const text = page?.blocks.map(b => tab ? redactLinks(b.text,tab.url) : b.text).join('\n\n') ?? '';
      const part = `## 第 ${n} 页\n\n${text || (page ? '（本页没有可提取的文字）' : '（本页文字层过大，已跳过）')}`;
      if (length + part.length > 1_500_000) break;
      if (!page) skipped++;
      starts.push(length); parts.push(part); length += part.length + 2; chars += text.length;
    }
    const truncated = parts.length < book.pages || !!skipped;
    return {kind:'pdf',title,text:parts.join('\n\n'),summary:`PDF · ${book.pages} 页${truncated ? ` · 已处理前 ${parts.length} 页` : ''}${skipped ? ` · 跳过 ${skipped} 页过大的文字层` : ''}${!chars ? ' · 未提取到文字' : ''}`,
      meta:{type:'pdf',pages:book.pages,parsedPages:parts.length,scanned:!chars,truncated,pageStarts:starts}};
  };
  return source.summary = task().catch(error => { source.summary = undefined; throw error; });
}
