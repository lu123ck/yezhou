import type { TabRef, TextLocation } from '@/shared/types';
import { assetPath, BrowserError, getTab, listTabs, toTabRef } from '@/core/browser/tabs';
import { addressKey } from '@/core/browser/tabIndex';
import { pageTitle } from '@/core/browser/pageAccess';
import { checkPage } from '@/core/content/pageRead';
import { pageHint, readerId } from './address';
import type { PdfFocus } from './types';

// 地址和阅读器令牌只存在扩展会话内。标签 URL、模型消息和落盘改动都不携带原文件路径。
export interface ReaderTicket {
  id: string;
  tabId: number;
  key: string;
  title: string;
  original?: string;
  attachment?: string;
  page: number;
  focus?: PdfFocus;
  translationOptions?: boolean;
}
export interface ReaderState { page: number; paused: boolean; count: number; selection?: string; block?: string; sentence?: string }
export const ticketName = (id: string) => 'pdf-reader:' + id;
export function changesChannel(key: string) { return new BroadcastChannel('pdf-changes:' + key); }
export function notifyPdf(key: string) {
  const channel = changesChannel(key);
  channel.postMessage('refresh'); channel.close();
}
export function readerChannel(id: string) { return new BroadcastChannel('reader:' + id); }
export async function readerTicket(tab: TabRef): Promise<ReaderTicket> {
  const id = readerId(tab.url);
  if (id) {
    const name = ticketName(id);
    const ticket = (await chrome.storage.session.get(name))[name] as ReaderTicket | undefined;
    if (ticket?.tabId === tab.tabId && ticket.id === id && /^[a-f0-9]{64}$/.test(ticket.key)) return ticket;
  }
  throw new Error('阅读会话已结束，已保存的译文仍在本机。');
}

// chrome.runtime 消息会把大图转为 JSON；只在同源且绑定到此标签的阅读页之间传输 Blob。
export async function askReader<T = ReaderState>(tab: TabRef, action: 'status'|'selection'|'blob'|'toggle'|'focus'|'translationOptions', focus?: PdfFocus, signal?: AbortSignal) {
  const ticket = await readerTicket(tab);
  await checkPage({tab},signal);
  const channel = readerChannel(ticket.id);
  const request = crypto.randomUUID();
  try {
    return await new Promise<T>((resolve,reject) => {
      const finish = (error?: Error, result?: T) => {
        clearTimeout(timer); signal?.removeEventListener('abort',abort);
        if (error) reject(error); else resolve(result!);
      };
      const abort = () => finish(new Error('已停止读取。'));
      const timer = setTimeout(() => finish(new Error('阅读页响应超时。')), action === 'status' ? 1200 : 5000);
      signal?.addEventListener('abort',abort,{once:true});
      channel.onmessage = event => {
        if (event.data?.reply !== request) return;
        finish(event.data.error ? new Error('阅读页已变化。') : undefined,event.data.result);
      };
      channel.postMessage({request,action,focus});
    });
  } finally { channel.close(); }
}

interface Present {
  tab?: TabRef;
  attachment?: string;
  title: string;
  key: string;
  data: Blob;
  page?: number;
  focus?: PdfFocus;
  translationOptions?: boolean;
}

export async function showReader(input: Present, signal?: AbortSignal) {
  const {tab,attachment,key,data,focus} = input;
  if (tab && readerId(tab.url)) {
    if ((await readerTicket(tab)).key !== key) throw new Error('PDF 已更换。');
    if (focus) await askReader(tab,'focus',focus,signal);
    return;
  }
  if (!tab && !attachment) throw new Error('未指定 PDF。');
  if (tab ? (await getTab(tab.tabId)).incognito : (await chrome.windows.getCurrent()).incognito) throw new BrowserError('增强阅读会在本机保存阅读进度，仅支持普通窗口。');
  if (tab) await checkPage({tab},signal);
  else {
    // 同一份附件重复定位、继续校订时复用本窗口原阅读器，不随每次回答新开页。
    for (const page of await listTabs()) {
      if (!page.id || page.pendingUrl || page.frozen || page.discarded || !readerId(page.url)) continue;
      const ref = toTabRef(page);
      const session = await readerTicket(ref).catch(()=>undefined);
      if (session?.attachment !== attachment || session?.key !== key) continue;
      signal?.throwIfAborted();
      if (focus) await askReader(ref,'focus',focus,signal);
      await chrome.tabs.update(page.id,{active:true});
      return;
    }
  }
  signal?.throwIfAborted();
  const id = crypto.randomUUID(), name = ticketName(id);
  const url = chrome.runtime.getURL(assetPath('reader.html')) + '#' + id;
  const target = tab ?? {tabId:(await chrome.tabs.create({url:'about:blank',active:false})).id!};
  const ticket: ReaderTicket = {id,tabId:target.tabId,key,attachment,original:tab?.url,translationOptions:input.translationOptions,
    title:pageTitle(input.title,tab?.url ?? ''),page:focus?.page ?? input.page ?? (tab && pageHint(tab.url)) ?? 0,focus};
  const channel = readerChannel(id);
  const timer = setTimeout(() => channel.close(),30000);
  channel.onmessage = ({data:message}) => {
    if (message?.action === 'initial') {
      channel.postMessage({reply:message.request,result:data});
      clearTimeout(timer); channel.close();
    }
  };
  try {
    const index = `pdf-tab:${ticket.tabId}`;
    const previous = (await chrome.storage.session.get(index))[index];
    if (typeof previous === 'string') await chrome.storage.session.remove(ticketName(previous));
    await chrome.storage.session.set({[name]:ticket,[index]:ticket.id});
    if (tab) await checkPage({tab},signal);
    else {
      const blank = await getTab(ticket.tabId);
      if (blank.url !== 'about:blank' || (blank.pendingUrl && blank.pendingUrl !== 'about:blank')) throw new Error('打开阅读页时标签已切换。');
    }
    signal?.throwIfAborted();
    await chrome.tabs.update(ticket.tabId,{url,...(!tab && {active:true})});
  } catch (error) {
    clearTimeout(timer); channel.close();
    const index = `pdf-tab:${ticket.tabId}`;
    await chrome.storage.session.remove((await chrome.storage.session.get(index))[index] === id ? [name,index] : name);
    if (!tab) {
      const page = await getTab(target.tabId).catch(()=>null);
      if (page?.url === 'about:blank' && !page.pendingUrl) await chrome.tabs.remove(target.tabId);
    }
    throw error;
  }
}

export async function initialData(ticket: ReaderTicket): Promise<Blob | undefined> {
  const channel = readerChannel(ticket.id), request = crypto.randomUUID();
  try {
    return await new Promise(resolve => {
      const timer = setTimeout(()=>resolve(undefined),650);
      channel.onmessage = ({data}) => {
        if (data?.reply !== request || !(data.result instanceof Blob)) return;
        clearTimeout(timer); resolve(data.result);
      };
      channel.postMessage({request,action:'initial'});
    });
  } finally { channel.close(); }
}

export async function openPdfFile(attachment:string, focus?:PdfFocus, expected?:string, signal?:AbortSignal) {
  const { openSourcePdf } = await import('./source');
  const file = await openSourcePdf({attachment,signal});
  try {
    if (expected && file.book.key !== expected) throw new BrowserError('附件已更换。');
    await showReader({attachment,title:file.title,key:file.book.key,data:file.data,focus},signal);
  } finally { file.book.close(); }
}

/** 点击定位仅使用原标签和已核验的文件，回答中的页号只用于文档内定位。 */
export async function followPdf(location: TextLocation, signal: AbortSignal) {
  const {pdf} = location;
  if (!pdf) throw new BrowserError('PDF 定位信息不完整。');
  const focus = {page:pdf.page,block:pdf.block,nonce:Date.now(),query:/^第\s*\d+\s*页$/.test(location.query) ? undefined : location.query};
  if (location.file) return openPdfFile(location.file.id,focus,pdf.key,signal);
  const {tab} = location;
  const live = await getTab(tab.tabId);
  if (!live.url || live.windowId !== tab.windowId || live.pendingUrl || live.discarded || live.frozen ||
      (await chrome.windows.getCurrent()).id !== tab.windowId) throw new BrowserError('原 PDF 已关闭或移到其他窗口。');
  const target = {...tab,url:live.url};
  const ticket = readerId(live.url) && await readerTicket(target);
  if (ticket ? ticket.key !== pdf.key : await addressKey(live.url) !== tab.urlKey) throw new BrowserError('标签页已切换。');
  signal.throwIfAborted();
  if (!live.active) await chrome.tabs.update(tab.tabId,{active:true});
  const { cachedPdf, checkLocalAccess, openSourcePdf } = await import('./source');
  if (ticket) {
    if (ticket.original?.startsWith('file:')) await checkLocalAccess();
    return askReader(target,'focus',focus,signal);
  }
  const source = live.url.startsWith('file:') ? await openSourcePdf({tab:target,signal}) : cachedPdf(target,pdf.key);
  if (!source || source.book.key !== pdf.key) throw new BrowserError('PDF 已变化或缓存已释放，定位失败。');
  await showReader({tab:target,key:pdf.key,title:tab.title,data:source.data,focus},signal);
}
