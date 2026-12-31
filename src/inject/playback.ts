import { mediaPlay, mediaReady, mediaStop, type Playback } from '@/shared/playback';

interface Entry { player: number; el: HTMLMediaElement; omit: boolean }
interface MediaBridge {
  players: () => { entries: Entry[]; incomplete: boolean; connected: boolean };
  playback: (metadata: boolean) => Playback | undefined;
}

declare global {
  var __yezhouMedia: MediaBridge | undefined;
}

// 媒体元数据只取标题和艺术家短标签，过滤地址、长标识、凭据和隐藏控制符。
function label(raw: string) {
  if (!raw || raw.length > 120) return;
  const text = raw.normalize('NFKC').trim();
  if (!text || /[\p{C}@?#%=:&\\/<>]|[\w-]+\.[a-z]{2,}\b|[a-z\d_-]{24}|(?:\d[ -]*){7}|token|secret|cookie|bearer|session|password|signature|authorization|credential|(?:api|access)[ _-]?key|密钥|密码|令牌|签名|验证码/iu.test(text)) return;
  return text;
}

export function installMedia() {
  if (globalThis.__yezhouMedia || window !== window.top) return;
  // 本页隔离环境按对象分配递增编号，查询时读取原生播放状态。
  const refs = new Map<number,WeakRef<HTMLMediaElement>>();
  let next = 256, incomplete = false;
  let channel: DocumentFragment | undefined;
  function players() {
    const entries: Entry[] = [];
    for (const [player, ref] of refs) {
      const el = ref.deref();
      if (!el || el.ownerDocument !== document || el.isConnected) { refs.delete(player); continue; }
      // 保护检查保留全部对象，标为 omit 的条目从播放来源和元数据中排除。
      const omit = el.getRootNode() !== el || el.matches('[data-yezhou-ignore],[data-yezhou-toolbar],[contenteditable],[role=textbox],[role=searchbox]');
      entries.push({player,el,omit});
    }
    return { entries, incomplete, connected:!!channel };
  }
  function remember(event: Event) {
    const el = event instanceof FocusEvent && event.relatedTarget;
    if (!(el instanceof HTMLMediaElement) || el.ownerDocument !== document || el.isConnected) return;
    for (const ref of refs.values()) if (ref.deref() === el) return;
    if (refs.size >= 64) {
      for (const {player,el} of players().entries) if ((el.paused || el.ended) && !el.mediaKeys) refs.delete(player);
      if (refs.size >= 64) { incomplete = true; return; }
    }
    refs.set(next++, new WeakRef(el));
  }
  function stop() {
    window.removeEventListener(mediaReady,connect);
    channel?.removeEventListener(mediaPlay,remember);
    channel?.dispatchEvent(new Event(mediaStop));
    channel = undefined;
    refs.clear(); incomplete = false;
  }
  function connect(event: Event) {
    const node = event instanceof FocusEvent && event.relatedTarget;
    if (!(node instanceof DocumentFragment) || node instanceof ShadowRoot || node.ownerDocument !== document) return;
    event.preventDefault();
    window.removeEventListener(mediaReady,connect);
    channel = node;
    channel.addEventListener(mediaPlay,remember);
  }
  if (!chrome.extension.inIncognitoContext) {
    window.addEventListener(mediaReady,connect);
    // 不接收字符串、URL 或指令；单次握手最迟在文档就绪时关闭。
    document.addEventListener('DOMContentLoaded',()=>window.removeEventListener(mediaReady,connect),{once:true});
    chrome.runtime.onMessage.addListener((msg,sender)=>{
      if (msg?.type === 'media:stop' && sender.id === chrome.runtime.id && !sender.tab) stop();
    });
    window.addEventListener('pagehide',event=>{ if (!event.persisted) stop(); });
    // 缓存页面可能错过撤权通知，返回时再次核对。
    window.addEventListener('pageshow',event=>{
      if (event.persisted && channel) void chrome.runtime.sendMessage({type:'media:enabled'})
        .then(enabled=>{ if (enabled !== true) stop(); }).catch(stop);
    });
  }
  globalThis.__yezhouMedia = { players, playback(metadata) {
    const result: Playback = {};
    try {
      const session = navigator.mediaSession;
      if (session?.playbackState === 'playing' || session?.playbackState === 'paused') result.state = session.playbackState;
      if (metadata && session?.metadata) {
        const title = label(session.metadata.title), artist = label(session.metadata.artist);
        if (title) result.title = title;
        if (artist) result.artist = artist;
      }
    } catch { /* 浏览器未提供媒体会话时仍可核对实际播放器。 */ }
    const active = players().entries.filter(({el,omit})=>!omit && !el.paused && !el.ended && !el.error);
    if (active.length) result.detached = active.slice(0,8).map(({el})=>({
      kind:el.localName === 'audio' ? 'audio' : 'video', time:el.currentTime,
      duration:Number.isFinite(el.duration) ? el.duration : null, ...(el.mediaKeys && {protected:true as const}),
    }));
    if (incomplete || active.length > 8) result.partial = true;
    return Object.keys(result).length ? result : undefined;
  } };
}
