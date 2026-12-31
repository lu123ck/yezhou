import { isRestrictedUrl } from '@/core/util/text';
import { installMedia } from './playback';

// 阅读入口只在扩展隔离环境内共享，不向主世界提供操作接口。
export type NativeBridge = { handle?: (event: Event) => void; menu?: (event: Event) => void };
declare global {
  var __yezhouNative: NativeBridge | undefined;
}

// 早于站点的捕获监听器注册。没有阅读事件规则时不读取按键、选区或剪贴板。
(() => {
  if (globalThis.__yezhouNative || isRestrictedUrl(location.href)) return;
  const bridge: NativeBridge = {};
  globalThis.__yezhouNative = bridge;
  installMedia();
  const forward = (event: Event) => bridge.handle?.(event);
  for (const type of ['copy', 'selectstart', 'contextmenu', 'dragstart', 'mousedown', 'keydown']) {
    window.addEventListener(type, forward, { capture: true, passive: true });
  }
})();
