import { isRestrictedUrl, looksLikePdfUrl } from '@/core/util/text';
import type { TabRef } from '@/shared/types';
import type { ToolContext } from '@/core/tools/types';

export function isPdfTab(tab?: TabRef | null) {
  return tab?.pdf ?? pdfAddress(tab?.url);
}

/** 内置阅读器也有主文档类型。只核对当前或 @ 指定的网页，不获取正文、监听网络或请求原件。 */
export async function identifyPdf(tab: TabRef): Promise<TabRef> {
  if (!/^https?:/.test(tab.url) || isRestrictedUrl(tab.url)) return tab;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: {tabId:tab.tabId}, injectImmediately:true, args:[tab.url],
      func: (expected:string) => location.href === expected ? document.contentType : '',
    });
    if (result?.result === 'application/pdf') return {...tab,pdf:true};
    if (result?.result === 'text/html' && pdfAddress(tab.url)) return {...tab,pdf:false};
  } catch { /* 浏览器不允许查询类型时仍可按 PDF 地址识别，读取时另验文件头。 */ }
  return tab;
}

// 只认本扩展自己的阅读入口，不给任意扩展页面开放网页注入或网址版读取。
export function readerId(raw?: string) {
  if (!raw?.startsWith('chrome-extension://') || !globalThis.chrome?.runtime?.id) return;
  const path = chrome.runtime.getManifest().side_panel?.default_path?.startsWith('dist/') ? 'dist/reader.html' : 'reader.html';
  const prefix = chrome.runtime.getURL(path) + '#';
  if (raw.startsWith(prefix) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(raw.slice(prefix.length))) return raw.slice(prefix.length);
}

export function pdfAttachment(file: { name: string; mime?: string }) {
  return file.mime === 'application/pdf' || /\.pdf$/i.test(file.name);
}

export function scriptPdfSource(ctx:ToolContext,pages:boolean) {
  return pages && !ctx.comparison && !ctx.resourceLookup && !ctx.draftOnly && !ctx.inspectedFields && !ctx.formAccessed &&
    !ctx.settings.tools.disabled.includes('read_content') && (ctx.contextTabs.some(isPdfTab) || ctx.attachments.some(pdfAttachment));
}

export function pdfHeader(prefix: string) {
  return /^%PDF-\d\.\d\b/.test(prefix.trimStart());
}

export function pdfAddress(raw?: string) {
  return !!readerId(raw) || (!!raw && /^(?:https?|file):\/\//i.test(raw) && looksLikePdfUrl(raw));
}

export function pageHint(raw: string) {
  const hash = raw.indexOf('#');
  if (hash < 0) return;
  const page = /(?:^|&)page=(\d{1,6})(?:&|$)/i.exec(raw.slice(hash+1))?.[1];
  return page && Number(page) > 0 ? Number(page) : undefined;
}

/** 只从浏览器给出的本机 PDF 文档读取，不接受 UNC、远程文件共享或目录。 */
export function localPdfAddress(raw: string) {
  if (!/^file:\/\/\/(?!\/)/i.test(raw) || /[\x00-\x1f\\]|%(?:00|2f|5c)/i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'file:' || url.host || url.search || !looksLikePdfUrl(url.href)) return;
    url.hash = '';
    return url.href;
  } catch { return; }
}
