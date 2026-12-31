import { captureTextAnchor, type TextAnchor } from './textAnchor';

// 只在本页的隔离环境保存节点，侧栏和历史都不持有 Range。选区按提问而非按工具调用固定。
interface Anchors {
  pin: () => string | undefined;
  get: (id: string) => TextAnchor | undefined;
  release: (id: string) => void;
  pinned: () => HTMLElement | undefined;
  onRelease?: () => void;
}
declare global {
  var __yezhouAnchors: Anchors | undefined;
}

export function installPageSelection(): Anchors {
  if (globalThis.__yezhouAnchors) return globalThis.__yezhouAnchors;
  let pending: { anchor: TextAnchor; url: string; expires: number } | undefined;
  let pinned: { anchor: TextAnchor; id: string; url: string; expires: number } | undefined;
  let timer = 0, expiry = 0;
  function forget() { clearTimeout(timer); pending = undefined; }
  function release(id: string) {
    if (pinned?.id !== id) return;
    clearTimeout(expiry); pinned = undefined;
    globalThis.__yezhouAnchors?.onRelease?.();
  }
  function clear() { forget(); if (pinned) release(pinned.id); }
  // 有的网站在网页失焦后清空 Selection；只在失焦时短暂保留当时的普通正文选区。
  window.addEventListener('blur', e => {
    if (e.target !== window || !e.isTrusted) return;
    forget();
    const anchor = captureTextAnchor();
    if (!anchor || document.visibilityState !== 'visible') return;
    pending = { anchor, url: location.href, expires: Date.now() + 90000 };
    timer = window.setTimeout(forget, 90000);
  }, true);
  window.addEventListener('pointerdown', forget, true);
  window.addEventListener('keydown', forget, true);
  document.addEventListener('selectionchange', () => {
    if (pending && !window.getSelection()?.isCollapsed) forget();
  });
  window.addEventListener('pagehide', clear);
  // 切走时丢弃未提问的候选选区；已固定的选区归本轮任务，在结束或离开文档时释放。
  document.addEventListener('visibilitychange', () => { if (document.hidden) forget(); });
  (window as Window & { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', clear);
  globalThis.__yezhouAnchors = {
    pinned: () => pinned?.url === location.href ? pinned.anchor.container : undefined,
    pin() {
      const live = window.getSelection();
      const anchor = live && !live.isCollapsed ? captureTextAnchor() : pending && pending.url === location.href
        && pending.expires > Date.now() && pending.anchor.valid() ? pending.anchor : undefined;
      clear();
      if (!anchor) return;
      const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
      pinned = { anchor, id, url: location.href, expires: Date.now() + 300000 };
      expiry = window.setTimeout(() => release(id), 300000);
      return id;
    },
    get(id) {
      // 原文字可能已被这一轮的操作转换成按钮或标记。查询端须验证对应的已挂载对象，或验证原范围。
      if (pinned?.id === id && pinned.expires > Date.now() && pinned.url === location.href) return pinned.anchor;
    },
    release,
  };
  return globalThis.__yezhouAnchors;
}
