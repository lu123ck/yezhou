import { fetchResource } from '@/core/browser/fetch';
import { pageAccess, pageTitle, fileAccess } from '@/core/browser/pageAccess';
import { looksLikePdfUrl } from '@/core/util/text';
import { isPdfTab, pdfHeader } from '@/core/pdf/address';
import { getTab } from '@/core/browser/tabs';
import { parseDocument } from '@/core/files';
import { loadSettings, providerLabel, resolveModel } from '@/shared/settings';
import type { BuiltinToolName, Settings, TabRef } from '@/shared/types';

export interface PageRead {
  tab: TabRef;
  approve: (title: string, detail: string) => Promise<boolean>;
  checkNavigation?: (id: number) => void;
  other?: boolean;
  liveOnly?: boolean;
  manual?: boolean;
  reader?: boolean;
  /** 显式读取已知网址时只读网络副本，不提升到登录后的实时页面。 */
  urlOnly?: boolean;
  tool?: BuiltinToolName;
}

// 所有路径（含缓存、等待确认、下载和解析）都以提问时的原标签为准。
export async function checkPage(page: Pick<PageRead, 'tab' | 'checkNavigation' | 'manual'>, signal?: AbortSignal) {
  const { tab, checkNavigation } = page;
  signal?.throwIfAborted();
  checkNavigation?.(tab.tabId);
  const live = await getTab(tab.tabId);
  signal?.throwIfAborted();
  checkNavigation?.(tab.tabId);
  if (!live || (live.id != null && live.id !== tab.tabId) || !tab.url || live.url !== tab.url || live.pendingUrl || live.discarded || live.frozen
    || (page.manual && !live.active) || (tab.windowId != null && live.windowId !== tab.windowId)) {
    throw new Error('原网页已跳转、关闭或不可用。');
  }
  if (pageAccess(tab.url).kind === 'blocked') throw new Error('浏览器内部页面不可读。');
}

// 保留正文中的普通公开引用；不把当前地址、文件路径和私人链接作为正文或出处转交。
export function redactLinks(value = '', source: string) {
  if (!value || !value.includes('://')) return value;
  const url = new URL(source);
  const self = url.origin + url.pathname;
  return value.replace(/(?:https?:\/\/|file:\/\/)[^\s<>"'）。，、)]+/gi, raw => {
    try {
      const link = new URL(raw);
      if (link.origin + link.pathname === self && (!link.search || url.search === link.search)) return '（本页）';
      if (pageAccess(raw).network === 'auto') return raw;
    } catch { /* 无效链接不作来源。 */ }
    return '（链接已隐藏）';
  });
}

export function placeholder(text: string) {
  return text.length < 180 && /^(?:#+\s*)?(?:loading|please wait|please enable javascript|正在加载(?:中)?|加载中|请稍候|请启用\s*JavaScript)\s*[.。…!！]*$/i.test(text.trim());
}

const changed = '主模型或读取设置已变化，网址版读取已停止。';
export async function checkNetwork(page: PageRead, settings: Settings, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (page.liveOnly) throw new Error('本次只读取实时页面。');
  if (settings.tools.disabled.includes('fetch_url')) throw new Error('「读取网址」已关闭。');
  const url = page.tab.url;
  const publicPdf = /^http:/i.test(url) && looksLikePdfUrl(url) && fileAccess(new URL(url),true) === 'auto';
  if (!publicPdf && pageAccess(url).network === 'never') throw new Error('地址受限或可能含敏感信息，已跳过网址版。');
  const before = resolveModel(settings);
  const latest = await loadSettings();
  const now = resolveModel(latest);
  const disabled = latest.tools.disabled;
  if (!before || !now || before.provider.id !== now.provider.id || before.provider.baseUrl !== now.provider.baseUrl
    || before.model.id !== now.model.id || (!page.manual && !now.model.tools) || disabled.includes('fetch_url')
    || (page.tool && disabled.includes(page.tool)) || (page.other && disabled.includes('list_tabs'))
    || settings.tools.approvalMode !== latest.tools.approvalMode || settings.tools.keepLinks !== latest.tools.keepLinks) {
    throw new Error(changed);
  }
  await checkPage(page,signal);
  return now;
}

/** 独立的只读请求；不向模型、外部解析服务或搜索引擎提交标签地址。 */
export async function pageCopy(page: PageRead, settings: Settings, signal?: AbortSignal,
  onPdf?: (data: ArrayBuffer) => Promise<import('@/core/pdf/source').PdfSource>) {
  const { tab } = page;
  const { network } = pageAccess(tab.url);
  const model = await checkNetwork(page,settings,signal);
  const address = new URL(tab.url);
  // 片段从不发送给站点，也不通过网络猜测单页应用的内部路由。
  address.hash = '';
  if (network === 'confirm' || settings.tools.approvalMode === 'ask') {
    const purpose = page.reader ? '增强阅读只在本机打开，内容不会自动发给模型。'
      : page.manual ? '快照会在本机生成，随问题发送前可预览或移除。'
      : `提取的文字将按需发给 ${providerLabel(settings,model.provider)}。`;
    const note = network === 'confirm' ? '网址中可能包含私人信息。\n' : '';
    const ok = await page.approve('允许读取此页的网址版？',
      `${pageTitle(tab.title,tab.url)}\n${address.origin}\n${note}将按原网址向该站点请求一次，不带登录信息。${purpose}`);
    signal?.throwIfAborted();
    if (!ok) throw new Error('用户已拒绝读取网址版。');
    await checkNetwork(page,settings,signal);
  }
  let parsed;
  try {
    const { data, mime } = await fetchResource(address.href,{ signal, page:true });
    signal?.throwIfAborted();
    const type = mime.toLowerCase().split(';')[0].trim();
    if (type && !/^(?:text\/|application\/(?:pdf|xhtml\+xml|(?:[\w.+-]+\+)?(?:json|xml)|octet-stream|vnd\.openxmlformats-officedocument\.))/.test(type)) throw new Error();
    const prefix = new TextDecoder().decode(data.slice(0,1024)).trimStart();
    const html = /^(?:text\/html|application\/xhtml\+xml)$/.test(type) || /^(?:<!doctype\s+html|<(?:html|head|body|main|article|form|script)\b)/i.test(prefix);
    const pdf = !html && pdfHeader(prefix);
    if (!pdf && (address.protocol === 'http:' || page.reader || isPdfTab(tab))) throw new Error();
    if (onPdf && pdf) {
      await checkNetwork(page,settings,signal);
      return onPdf(data);
    }
    parsed = await parseDocument({ data, mime:html ? 'text/html' : mime, url:address.href, name:html ? 'page.html' : undefined,
      keepLinks: settings.tools.keepLinks && network === 'auto', includeFull:true });
  } catch {
    signal?.throwIfAborted();
    throw new Error('未能读取网址版。');
  }
  signal?.throwIfAborted();
  const body = (parsed.fullText ?? parsed.text).trim();
  if (!body || parsed.meta.scanned || placeholder(body) || /^(?:#+\s*)?(?:sign in|log in|login|access denied|just a moment|请先登录|登录后查看|访问受限)\s*[.。…!！]*$/i.test(body)) {
    throw new Error('网址版未提取到正文。');
  }
  return parsed;
}
