import type { TabRef } from '@/shared/types';
import { pageAccess } from '@/core/browser/pageAccess';
import { addressKey } from '@/core/browser/tabIndex';
import { checkPage, type PageRead } from './pageRead';
import type { TabSnapshot } from './sources';

declare const __BUILD_ID__: string;

// 侧栏内存中的少量 DOM 结果。没有会话键时仅本轮复用，不缓存权限、工具回执或网址版。
const MAX_PAGES = 6;
const MAX_CHARS = 750_000;
const TTL = 10 * 60_000;
interface Entry {
  scope?: string;
  tabId: number;
  windowId?: number;
  keepLinks: boolean;
  snap: TabSnapshot;
  stamp?: string;
  until: number;
  timer?: ReturnType<typeof setTimeout>;
}
const shared = new Set<Entry>();

function drop(entries: Set<Entry>, entry: Entry) {
  clearTimeout(entry.timer);
  entries.delete(entry);
}

/** 释放侧栏缓存的正文。原文档的观察标记不含正文或会话，仍可独立核对历史。 */
export function clearPageCache(scope?: string) {
  for (const entry of shared) if (scope === undefined || entry.scope === scope) drop(shared, entry);
}

function publicPage({ url, title }: Pick<TabRef, 'url' | 'title'>) {
  // HTTP 正文也可本地复用。只借用公开路径判定，不改写请求目标或放宽联网策略。
  const access = pageAccess(url.replace(/^http:/i, 'https:'));
  return access.kind === 'page' && access.network === 'auto' && !/登录|登入|登錄|\b(?:sign|log)[ -]?in\b/i.test(title);
}
const login = /退出登录|退出登錄|已登录|登出|请先登录|登录后(?:查看|可见|继续)|密码登录|扫码登录|访问受限|\b(?:sign|log)[ -]?out\b|\b(?:login required|sign in to continue|access denied)\b/i;
const loginOnly = /^\s*(?:#+\s*)?(?:登录|登入|请登录|(?:log|sign)[ -]?in)\s*[.!！。…]*\s*$/i;

export class PageCache {
  private entries: Set<Entry>;
  private read = new Map<number, string>();

  constructor(private scope?: string) {
    this.entries = scope ? shared : new Set();
  }

  // 只有随机版本和本轮隔离条件的摘要可进历史，不记录 URL、文档 ID 或正文哈希。
  private stamp(tab: TabRef, keepLinks: boolean, revision: string) {
    return addressKey(JSON.stringify([this.scope, tab.tabId, tab.windowId, keepLinks, revision]));
  }

  async probe(tab: TabRef, keepLinks: boolean, mark: boolean, signal: AbortSignal, checkNavigation?: PageRead['checkNavigation']) {
    signal.throwIfAborted();
    if (!this.scope || !publicPage(tab)) return;
    try {
      await checkPage({ tab, checkNavigation }, signal);
      // 不安装提取器。侧栏重开、正文已淘汰时也只向原文档询问一个版本号。
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.tabId },
        func: (expected: string, build: string, create: boolean) => {
          const extractor = (globalThis as any).__AISP__;
          if (location.href === expected && extractor?.build === build) return extractor.revision?.(create);
        },
        args: [tab.url, __BUILD_ID__, mark],
      });
      signal.throwIfAborted();
      const revision = result?.result;
      if (!revision || typeof revision !== 'string') return;
      const stamp = await this.stamp(tab, keepLinks, revision);
      await checkPage({ tab, checkNavigation }, signal);
      return stamp;
    } catch { signal.throwIfAborted(); }
  }

  private find(tabId: number) {
    for (const entry of this.entries) {
      if (entry.until <= Date.now()) drop(this.entries, entry);
      else if (entry.scope === this.scope && entry.tabId === tabId) return entry;
    }
  }

  match(tab: TabRef, keepLinks: boolean) {
    const entry = this.find(tab.tabId);
    if (entry && entry.snap.url === tab.url && entry.windowId === tab.windowId && entry.keepLinks === keepLinks && publicPage(tab)) return entry;
  }

  // 只报告本轮已读取的快照。预检仅核对已有的历史关联。
  getStamp(tabId: number) {
    const stamp = this.read.get(tabId);
    if (stamp && this.find(tabId)?.stamp === stamp) return stamp;
  }

  forget(tabId: number) {
    this.read.delete(tabId);
    const entry = this.find(tabId);
    if (entry) drop(this.entries, entry);
  }

  async prepare(tab: TabRef, keepLinks: boolean, snap: TabSnapshot): Promise<Entry | undefined> {
    const previous = this.match(tab, keepLinks);
    if (previous?.snap === snap) return previous;
    if (!snap.revision || !snap.hash || snap.privateInput || snap.stats.truncated || !publicPage(tab) || !publicPage(snap)) return;
    const size = Object.values(snap).reduce<number>((n, v) => n + (typeof v === 'string' ? v.length : 0), 0);
    if (size > MAX_CHARS || login.test(snap.full) || loginOnly.test(snap.full)) return;
    const stamp = this.scope ? await this.stamp(tab, keepLinks, snap.revision) : undefined;
    return { scope: this.scope, tabId: tab.tabId, windowId: tab.windowId, keepLinks, snap, stamp, until: Date.now() + TTL };
  }

  remember(tabId: number, entry?: Entry) {
    this.forget(tabId);
    if (!entry) return;
    if (this.entries.size >= MAX_PAGES) drop(this.entries, this.entries.values().next().value!);
    entry.until = Date.now() + TTL;
    if (this.scope) entry.timer = setTimeout(() => shared.delete(entry), TTL);
    this.entries.add(entry);
    if (entry.stamp) this.read.set(tabId, entry.stamp);
  }
}
