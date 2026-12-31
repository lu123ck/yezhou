import type { Settings, TabRef } from '@/shared/types';
import { activeScriptId } from '@/shared/settings';
import { fileAccess, pageAccess, pageTitle } from './pageAccess';
import { isPdfTab } from '@/core/pdf/address';

/** 本轮可选标签页的来源编号、标题、站点及访问方式。 */
export function tabInfo(tab: TabRef, settings: Settings, liveOnly = false) {
  const { kind, site, network: policy } = pageAccess(tab.url);
  const pdf = isPdfTab(tab);
  const network = pdf && kind === 'page' && tab.url.startsWith('http:') ? fileAccess(new URL(tab.url),true) : policy;
  const disabled = settings.tools.disabled;
  const url = liveOnly || network === 'never' || disabled.includes('fetch_url') ? 'off'
    : network === 'confirm' || settings.tools.approvalMode === 'ask' ? 'confirm' : 'auto';
  const live = kind === 'local' || (!pdf && kind === 'page');
  const editable = pdf ? (live || (kind === 'page' && url !== 'off')) && !disabled.includes('read_content') : kind === 'page';
  const readable = !disabled.includes('get_outline') || !disabled.includes('read_content') || !disabled.includes('search_content');
  return { tabId: tab.tabId, source: `tab:${tab.tabId}`, title: pageTitle(tab.title, tab.url), site: tab.site || site,
    ...(pdf && { format:'pdf' }),
    access: { live:live && readable, url:readable ? url : 'off', modify: editable && !!activeScriptId(settings) } };
}

// 历史只需知道能否沿用原标签，无需记录参数、私人分享路径、图标地址或 documentId。
export async function addressKey(url: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export async function rememberTab(tab: TabRef): Promise<TabRef> {
  return { tabId: tab.tabId, windowId: tab.windowId, title: pageTitle(tab.title, tab.url), site: pageAccess(tab.url).site,
    url: '', urlKey: await addressKey(tab.url) };
}

export async function restoreTab(tab: TabRef, candidates: TabRef[]): Promise<TabRef> {
  // 旧版保留了原地址，仍由读取工具按原地址严格核对。
  if (!tab.urlKey) return tab;
  const current = candidates.find(t => t.tabId === tab.tabId && t.windowId === tab.windowId);
  return current && await addressKey(current.url) === tab.urlKey ? { ...current, title: tab.title } : tab;
}
