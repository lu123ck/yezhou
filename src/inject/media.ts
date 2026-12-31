import { mediaPlay, mediaReady, mediaStop } from '@/shared/playback';
import { isRestrictedUrl } from '@/core/util/text';

// 仅在文件工具获准时注册的固定 MAIN 入口。脱离文档的 play 事件不会到达 window。
// 只传原生对象，不传 URL、回调或扩展数据；播放结果和异常原样交回网站。
function install() {
  if (window.top !== window || isRestrictedUrl(location.href) || document.contentType !== 'text/html') return;
  const proto = HTMLMediaElement.prototype;
  const slot = Object.getOwnPropertyDescriptor(proto, 'play');
  const connected = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected')?.get;
  if (!slot?.configurable || !slot.writable || typeof slot.value !== 'function' || !connected) return;
  const original = slot.value;
  const apply = Reflect.apply, dispatch = EventTarget.prototype.dispatchEvent, Signal = FocusEvent;
  // document_start 时只交换一次空的私有事件目标。后续对象不在 window 或网页元素上广播。
  const channel = document.createDocumentFragment();
  if (window.dispatchEvent(new Signal(mediaReady, { relatedTarget: channel, cancelable: true }))) return;
  let active = true;
  const bridge = {
    play(this: HTMLMediaElement, ...args: unknown[]) {
      const result = apply(original, this, args);
      try {
        if (active && !apply(connected, this, [])) {
          apply(dispatch, channel, [new Signal(mediaPlay, { relatedTarget: this })]);
        }
      } catch { /* 不改变网页播放行为。 */ }
      return result;
    },
  };
  channel.addEventListener(mediaStop, () => {
    active = false;
    const current = Object.getOwnPropertyDescriptor(proto, 'play');
    if (current?.configurable && current.value === bridge.play) Object.defineProperty(proto, 'play', slot);
  }, { once: true });
  Object.defineProperty(proto, 'play', { ...slot, value: bridge.play });
}

try { install(); } catch { /* 站点不允许时只使用 DOM 和媒体会话。 */ }
