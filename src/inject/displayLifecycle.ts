import { controls } from './domElements';
import { runtimeLive } from './pageAddress';
import { removeEmptyRow, unwrap } from './readingBlock';

// 同步退场，只是通知，不让页面指定要撤销的内容。活实例（含其他安装路径）始终拒绝。
const release = 'yezhou:display:release';
export function claimDisplay(end: () => void, signal: AbortSignal) {
  const alone = window.dispatchEvent(new Event(release, { cancelable: true }));
  window.addEventListener(release, event => {
    if (runtimeLive()) event.preventDefault();
    else end();
  }, { signal });
  // 1.27 没有退场监听；普通新文档不用探查遗留节点。
  if (alone && !globalThis.__yezhouReading?.()) removeOrphans();
}

function hostStyle(root: ShadowRoot) {
  const first = root.adoptedStyleSheets[0]?.cssRules[0] as CSSStyleRule | undefined;
  if (first?.selectorText === ':host') return first.style;
}
function displayRoot(host: HTMLElement) {
  const shadow = host.shadowRoot;
  if (shadow) {
    if (shadow.childNodes.length !== 1 || !(shadow.firstChild instanceof Text)) return;
    if (host.localName === 'aside') {
      if (shadow.firstChild.data.startsWith('页舟批注：') && host.style.borderLeftWidth === '3px'
        && host.style.overflowWrap === 'anywhere' && host.style.getPropertyPriority('color') === 'important') return shadow;
    } else if (host.dataset.yezhouContent === '') {
      const style = hostStyle(shadow);
      if (style?.getPropertyValue('unicode-bidi') === 'plaintext' && style.getPropertyValue('contain') === 'inline-size'
        && style.getPropertyPriority('white-space') === 'important' && style.getPropertyValue('white-space') === 'pre-wrap') return shadow;
    }
    return;
  }
  if (host.localName !== 'span' || !(host.dataset.yezhouScene || host.dataset.yezhouButton === '')) return;
  const root = chrome.dom?.openOrClosedShadowRoot(host);
  if (root?.mode !== 'closed') return;
  if (host.dataset.yezhouScene) {
    const panel = root.firstElementChild;
    if (panel?.matches('div.panel[role="region"][lang="zh-CN"][aria-label^="页舟："]') && panel.querySelector('.art') && panel.querySelector('.sheet')) return root;
    return;
  }
  // 旧选文按钮前的空文本可能是还原点，原词只在旧实例中，留给旧实例恢复。
  if (host.previousSibling instanceof Text && !host.previousSibling.length) return;
  if (root.querySelector('button.trigger[aria-haspopup="dialog"]') && root.querySelector('dialog > h2')?.textContent?.startsWith('页舟')
    && root.querySelector('dialog > #message') && root.querySelector('dialog > #scope')) return root;
}

function retire(host: HTMLElement, root: ShadowRoot, remounted: boolean) {
  const parent = host.parentElement;
  if (!parent) return;
  const row = parent.parentElement;
  const shadow = parent.shadowRoot;
  const paired = host.slot === 'yezhou-content' && parent.matches('span[data-yezhou-source=""]') && shadow
    && hostStyle(shadow)?.display === 'grid' && shadow.querySelector('div > slot:not([name])') && shadow.querySelector('div > slot[name="yezhou-content"]');
  const table = parent instanceof HTMLTableCellElement && parent.matches('td[colspan]') && parent.style.getPropertyValue('all') === 'unset'
    && parent.style.getPropertyPriority('all') === 'important' && row instanceof HTMLTableRowElement && row.dataset.yezhouIgnore === ''
    && row.style.display === 'table-row' && row.style.getPropertyPriority('display') === 'important';
  // 1.27 的观察器可能在 160ms 后按原位置自愈。只为它保留无内容的连接点，
  // 否则不断删掉它就会无限重挂。先移出所有真实子节点，不隐藏原文。
  unwrap(host, remounted ? host : undefined);
  if (paired) unwrap(parent, remounted ? host : undefined);
  if (!remounted) {
    if (table) removeEmptyRow(row, parent);
    return;
  }
  root.replaceChildren(); root.adoptedStyleSheets = [];
  host.removeAttribute('data-yezhou-content'); host.removeAttribute('data-yezhou-scene');
  if (paired) {
    parent.removeAttribute('data-yezhou-source');
    shadow.replaceChildren(); shadow.adoptedStyleSheets = [];
  }
  const anchor = paired ? parent : table && row.childNodes.length === 1 && parent.childNodes.length === 1 ? row : host;
  anchor.hidden = true;
  anchor.style.setProperty('display', 'none', 'important');
  anchor.dataset.yezhouIgnore = '';
}

const selector = 'span[data-yezhou-ignore=""]:is([data-yezhou-content],[data-yezhou-scene],[data-yezhou-button]),aside[data-yezhou-ignore=""]';
function removeOrphans() {
  if (document.designMode === 'on') return;
  const old = new WeakSet<CSSStyleSheet>();
  let watch = false;
  for (const host of document.querySelectorAll<HTMLElement>(selector)) {
    if (host.closest(controls)) continue;
    const root = displayRoot(host);
    if (!root) continue;
    if (!host.hasAttribute('data-yezhou-owner') && root.adoptedStyleSheets[0]) {
      old.add(root.adoptedStyleSheets[0]); watch = true;
    }
    retire(host, root, false);
  }
  if (!watch) return;
  // 只识别旧实例自己复用的 CSSStyleSheet 对象，不凭属性或文本收走后来新增的宿主。
  // 监听随文档保留，持续清理旧实例重新挂载的译文。
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (!(node instanceof HTMLElement) || !node.isConnected) continue;
      const host = node instanceof HTMLTableRowElement && node.dataset.yezhouIgnore === ''
        ? node.querySelector<HTMLElement>('td > span[data-yezhou-content]') : node;
      if (!host || host.localName !== 'span' || host.hasAttribute('data-yezhou-owner') || !host.matches(selector) || host.closest(controls)) continue;
      const root = displayRoot(host);
      if (root && old.has(root.adoptedStyleSheets[0])) retire(host, root, true);
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true });
}
