// 只有确实命中当前文档静态锚点时，才把片段标识当作页内跳转。未知 hash 可能是 SPA 路由。
export function sectionId(hash: string) {
  const fragment = hash.slice(1);
  if (!fragment || fragment.length > 300) return '';
  try {
    const id = decodeURIComponent(fragment);
    return /^[\p{L}\p{N}_.:-]+$/u.test(id) ? id : '';
  } catch { return ''; }
}
export function sectionLink() {
  const id = sectionId(location.hash);
  return !!id && !!document.getElementById(id);
}

export function runtimeLive() {
  try { return !!chrome.runtime?.id && !!chrome.runtime.getURL(''); }
  catch { return false; } // 重载后旧隔离世界的回调可能还在，扩展 API 已失效。
}

declare global {
  var __yezhouReading: (() => boolean) | undefined;
}

// 新文档由常驻脚本启动；扩展重载不会在已打开的文档中重跑常驻脚本，接回时补上监听。
export function watchReading(initial = true) {
  if (globalThis.__yezhouReading?.()) return;
  globalThis.__yezhouReading = runtimeLive;
  let generation = 0, previous = initial ? '' : location.href;
  async function check(force = false) {
    const href = location.href;
    if (!force && previous === href) return;
    previous = href;
    const token = ++generation;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'layers:probe', href, section: sectionLink(), ready: !!(globalThis as any).__AISP__?.alive?.() });
      if (token !== generation || location.href !== href || !result) return;
      if (result.empty || result.scriptId) await (globalThis as any).__AISP__?.restore?.(href, result.scriptId);
    } catch { /* 扩展重新加载或页面已关闭 */ }
  }
  const navigate = () => { void check(); };
  window.navigation?.addEventListener('currententrychange', navigate);
  window.addEventListener('popstate', navigate);
  window.addEventListener('hashchange', navigate);
  window.addEventListener('pagehide', () => { generation++; previous = ''; });
  window.addEventListener('pageshow', navigate);
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id === chrome.runtime.id && !sender.tab && msg?.type === 'layers:refresh') void check(true);
  });
  if (initial) navigate();
}
