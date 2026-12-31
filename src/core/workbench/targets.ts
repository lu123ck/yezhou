import type { TabRef } from '@/shared/types';
import { checkTab, watchNavigation } from '@/core/browser/tabs';
import { isRestrictedUrl } from '@/core/util/text';
import { isPdfTab } from '@/core/pdf/address';
import { redactLinks } from '@/core/content/pageRead';
import { errorMessage, mapLimit } from '@/core/util/async';
import { pinDomTarget, releaseDomTarget, type ConnectPage, type DomSession, type DomTarget } from './domSession';

interface Binding {
  target?: DomTarget;
  session?: DomSession;
  error?: string;
}

// 授权范围仅含当前页、用户 @ 的网页和本轮实际列出的页面，绑定失败的编号保持失效。
export class PageTargets {
  private readonly bindings = new Map<number, Binding>();
  private readonly index?: Map<number, TabRef>;
  private readonly navigation?: ReturnType<typeof watchNavigation>;

  constructor(private readonly connect: ConnectPage, private readonly signal: AbortSignal, tabs?: TabRef[]) {
    if (tabs) {
      this.index = new Map(tabs.map(t => [t.tabId, t]));
      this.navigation = watchNavigation(tabs, id => this.get(id)?.session?.close());
    }
  }

  get(id: number) { return this.bindings.get(id); }

  assertUnchanged(id: number) {
    this.navigation?.check(id);
  }

  async pin(tabs: TabRef[], selectionId?: number, figureTabId?: number) {
    await mapLimit(tabs, 5, async tab => {
      const id = tab.tabId;
      if (this.bindings.has(id) || this.signal.aborted) return;
      const item: Binding = {};
      this.bindings.set(id, item);
      try {
        if (this.index && this.index.get(id)?.url !== tab.url) throw new Error('标签页已关闭、跳转或不在提问窗口内。');
        this.assertUnchanged(id);
        if (isPdfTab(tab)) throw new Error('目标为 PDF，支持按页阅读和阅读层操作。');
        if (isRestrictedUrl(tab.url)) throw new Error('此页限制实时操作。正文读取由网页阅读工具提供。');
        const target = await pinDomTarget(tab, id === selectionId, this.signal);
        try { this.assertUnchanged(id); }
        catch (err) { releaseDomTarget(target); throw err; }
        if (id === figureTabId) target.pinFigures = true;
        item.target = target;
      } catch (err) { item.error = tab.url ? redactLinks(errorMessage(err), tab.url) : '原标签已失效。'; }
    });
    this.signal.throwIfAborted();
  }

  async session(target: DomTarget): Promise<DomSession> {
    const item = this.get(target.tab.tabId);
    if (!item || item.target !== target) throw new Error('本轮未绑定该网页。');
    this.signal.throwIfAborted();
    this.assertUnchanged(target.tab.tabId);
    if (item.session?.active) return item.session;
    if (item.session || item.error) {
      await checkTab(target.tab, this.signal);
      throw new Error(item.error || '原网页连接已断开。');
    }
    try {
      const session = await this.connect(target, this.signal);
      if (!session?.active) throw new Error('未连接到原网页。');
      item.session = session;
      this.assertUnchanged(target.tab.tabId);
      return session;
    } catch (err) { item.error = errorMessage(err); throw err; }
  }

  hasItems() {
    for (const item of this.bindings.values()) {
      if (item.session?.groups.some(g => g.buttons || g.marks || g.contents || g.scenes)) return true;
    }
    return false;
  }

  dispose() {
    this.navigation?.dispose();
    for (const item of this.bindings.values()) {
      item.session?.close();
      if (item.target) releaseDomTarget(item.target);
    }
    this.bindings.clear();
  }
}
