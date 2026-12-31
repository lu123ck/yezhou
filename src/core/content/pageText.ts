import { getActiveTab, watchNavigation } from '@/core/browser/tabs';
import { pageAccess } from '@/core/browser/pageAccess';
import { LIMITS } from '@/shared/constants';
import type { PageText, Settings, TabRef } from '@/shared/types';
import type { PageRead } from './pageRead';
import { SourceStore } from './sources';

export async function checkPageTarget(target: TabRef) {
  const live = await getActiveTab();
  if (!live || live.id !== target.tabId || live.url !== target.url || live.pendingUrl || pageAccess(live.url).kind === 'blocked'
    || (target.windowId != null && live.windowId !== target.windowId)) {
    throw new Error('页面已切换或跳转。');
  }
}

export async function capturePageText(target: TabRef, settings: Settings, approve: PageRead['approve'], liveOnly = false): Promise<PageText> {
  const navigation = watchNavigation([target]);
  const store = new SourceStore(() => settings);
  try {
    await checkPageTarget(target);
    const page: PageRead = { tab:target, approve, manual:true, liveOnly, checkNavigation:navigation.check };
    const doc = await store.resolve(target.tabId, { mode: 'full', page });
    await checkPageTarget(target);
    navigation.check(target.tabId);
    if (doc.url !== target.url) throw new Error('网页地址已变化。');
    if (!doc.text.trim() || doc.meta.scanned) throw new Error('未提取到可用的网页文字。');
    const total = doc.text.length;
    const text = doc.text.slice(0, LIMITS.inlinePage).replace(/[\uD800-\uDBFF]$/, '');
    const truncated = !!doc.meta.truncated || (doc.meta.type === 'pdf' && Number(doc.meta.parsedPages) < Number(doc.meta.pages));
    return { title: doc.title.slice(0, 180), text, total, truncated, viaUrl:doc.meta.viaUrl === true || undefined };
  } finally { store.dispose(); navigation.dispose(); }
}

export function pageTextLabel(page: PageText) {
  const n = page.text.length.toLocaleString('zh-CN');
  const version = page.viaUrl ? '网址版 · ' : '';
  if (page.total > page.text.length || page.truncated) {
    return `${version}仅前 ${n} / ${page.total.toLocaleString('zh-CN')}${page.truncated ? '+' : ''} 字符`;
  }
  return `${version}整页文字 · ${n} 字符`;
}
