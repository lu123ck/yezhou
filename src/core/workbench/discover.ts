import type { TabRef } from '@/shared/types';
import { checkTab } from '@/core/browser/tabs';
import { blockReason, checkPublicResource } from '@/core/browser/publicUrl';
import { pageAccess } from '@/core/browser/pageAccess';
import type { Cue } from './subtitles';

export type ResourceKind = 'audio' | 'video' | 'subtitle' | 'manifest' | 'document' | 'data' | 'image';
type From = 'player' | 'source' | 'track' | 'cues' | 'link' | 'image' | 'timing' | 'network';
interface Candidate {
  url?: string;
  from: From;
  kind?: ResourceKind;
  player?: number;
  label?: string;
  language?: string;
  mime?: string;
  bytes?: number;
  at?: number;
  cues?: Cue[];
  partial?: boolean;
  methodUnknown?: boolean;
  native?: boolean;
  current?: boolean;
  status?: number;
  range?: boolean;
}
export interface ResourceIssue {
  kind: ResourceKind | 'media' | 'page';
  localSkip?: boolean;
  attachment?: boolean;
  site?: string;
  format?: string;
  bytes?: number;
  player?: number;
  current?: boolean;
  status?: number;
  reason: string;
}
export interface ResourcePage { tab: TabRef; documentId: string }
export interface ResourceInfo {
  kind: ResourceKind | 'combined' | 'media';
  from: From | 'playlist';
  current?: boolean;
  status?: number;
  format: string;
  site?: string;
  label?: string;
  language?: string;
  player?: number;
  bytes?: number;
  at?: number;
  cues?: number;
  partial?: boolean;
  methodUnknown?: boolean;
  range?: boolean;
  totalBytes?: number;
  duration?: number;
  width?: number;
  height?: number;
  parts?: number;
}
export interface Resource {
  info: ResourceInfo;
  urls: URL[];
  cues?: Cue[];
  page?: ResourcePage;
  childDocumentId?: string;
}
const kinds: Record<ResourceKind, string[]> = {
  video: ['mp4','webm','mov','mkv','m4v','flv','mpeg','mpg','ogv','avi','wmv','3gp','3g2'],
  audio: ['mp3','m4a','m4b','aac','wav','ogg','oga','flac','opus','mka','aif','aiff','ac3','wma'],
  subtitle: ['vtt','srt'], manifest: ['mpd','m3u8'], document: ['pdf','docx','xlsx','pptx','txt','md'],
  data: ['json','jsonl','csv','tsv','xml'], image: ['png','jpg','jpeg','webp','gif','bmp'],
};
const formats = new Map(Object.entries(kinds).flatMap(([kind, list]) => list.map(ext => [ext, kind as ResourceKind] as const)));
// 只映射具体文件格式，不用 audio/* 猜 MP3，也不把通用 JSON、XML、纯文本接口当成文件。
const mimeFormats = new Map(Object.entries({
  'audio/mpeg':'mp3', 'audio/mp3':'mp3', 'audio/x-mp3':'mp3', 'audio/mp4':'m4a', 'audio/m4a':'m4a', 'audio/x-m4a':'m4a',
  'audio/aac':'aac', 'audio/x-aac':'aac', 'audio/aacp':'aac', 'audio/ogg':'ogg', 'audio/opus':'opus', 'audio/webm':'webm',
  'audio/wav':'wav', 'audio/wave':'wav', 'audio/x-wav':'wav', 'audio/vnd.wave':'wav', 'audio/flac':'flac', 'audio/x-flac':'flac',
  'audio/x-matroska':'mka', 'audio/matroska':'mka', 'audio/aiff':'aiff', 'audio/x-aiff':'aiff', 'audio/ac3':'ac3', 'audio/x-ms-wma':'wma',
  'video/mp4':'mp4', 'video/webm':'webm', 'video/mpeg':'mpeg', 'video/x-msvideo':'avi', 'video/x-ms-wmv':'wmv',
  'video/3gpp':'3gp', 'video/3gpp2':'3g2', 'image/bmp':'bmp', 'video/quicktime':'mov', 'video/x-m4v':'m4v',
  'video/ogg':'ogv', 'video/x-matroska':'mkv', 'video/matroska':'mkv',
  'video/x-flv':'flv', 'text/vtt':'vtt', 'application/x-subrip':'srt',
  'application/vnd.apple.mpegurl':'m3u8', 'application/x-mpegurl':'m3u8', 'audio/mpegurl':'m3u8', 'audio/x-mpegurl':'m3u8',
  'application/dash+xml':'mpd', 'application/pdf':'pdf', 'text/csv':'csv', 'text/tab-separated-values':'tsv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':'pptx',
  'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp', 'image/gif':'gif',
}));
const safeLabel = (text = '') => text.replace(/[\p{Cc}\p{Bidi_Control}]/gu,' ').replace(/\S*[:/?=&#@%\\]\S*|[A-Za-z0-9_-]{28,}/g, '').trim().slice(0,72);
const fragment = /\.(?:m4s|ts|cmfv|cmfa|m4f|part|key)$|(?:^|[\/_.-])(?:init|frag(?:ment)?|seg(?:ment)?|chunk|part)[\/_.-]?\d*(?:\.(?:mp4|m4a|webm|aac))?$/i;
const segmentTypes = ['video/mp2t','audio/mp2t','video/iso.segment','audio/iso.segment'];

export function knownFileMime(mime: string) {
  return mimeFormats.has(mime) || segmentTypes.includes(mime);
}

export function resourceSite(host: string) {
  return host.length > 100 || /[\w-]{28,}|\d{10,}/.test(host) ? '已隐藏站点' : host;
}

export function isMediaResource(kind: string) {
  return ['video','audio','media','subtitle','manifest','combined'].includes(kind);
}

// 格式识别使用固定标签，获取权限单独校验。
export function resourceFormat(path: string, mime = '') {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  return mimeFormats.get(mime) ?? (ext && formats.has(ext) ? ext : undefined);
}

export function resourceKind(path: string, mime = '') {
  const format = resourceFormat(path,mime);
  if (format === 'm3u8' || format === 'mpd') return 'manifest';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  return format ? formats.get(format) : undefined;
}

export function isFragment(url: URL) {
  return fragment.test(decodeURIComponent(url.pathname));
}

export function identify(item: Candidate, page?: ResourcePage): Resource | undefined {
  return classify(item,page);
}

function classify(item: Candidate, page?: ResourcePage, issues?: ResourceIssue[], addressOnly=false): Resource | undefined {
  const { from, player, bytes, at, partial, current, status } = item;
  const language = item.language && /^[\w-]{1,24}$/.test(item.language) ? item.language : undefined;
  if (from === 'cues' && item.cues?.length) {
    return { info: { kind: 'subtitle', from, format: 'vtt', language, player, cues: item.cues.length, partial }, urls: [], cues: item.cues, page };
  }
  if (!item.url || item.url.length > 4096) return;
  const mime = (item.mime ?? '').split(';',1)[0].trim().toLowerCase();
  const raw = item.url;
  const issue = (reason:string, localSkip=false) => {
    const path = raw.split(/[?#]/,1)[0];
    const kind = item.kind ?? resourceKind(path,mime);
    if (kind) issues?.push({kind,player,current,status,reason,localSkip,
      ...(from==='link' && (kind==='document' || kind==='data') && {attachment:true}),
      ...(current && {site:resourceSite(pageAccess(raw).site),format:resourceFormat(path,mime),bytes})});
  };
  const url = checkPublicResource(raw,from==='link');
  if (typeof url === 'string') {
    if (issues) issue(blockReason(url),true);
    return;
  }
  const ext = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1].toLowerCase() ?? '';
  const hint = mimeFormats.get(mime);
  if (isFragment(url) || segmentTypes.includes(mime)) {
    issue('只找到了单个媒体分段。');
    return;
  }
  const format = formats.has(ext) ? ext : hint;
  if (!format) {
    // 只查地址时，已播放的原生来源不必有已知后缀。这不会扩大文件导入或接口重取范围。
    const playbackAddress = addressOnly && current && from==='player';
    const binary = !mime || /^(?:application|binary)\/octet-stream$/.test(mime);
    if (item.native && ((!ext && binary) || (playbackAddress && (binary || /^(?:audio|video)\//.test(mime))))) {
      const kind = item.kind === 'audio' || item.kind === 'video' ? item.kind : 'media';
      return { info:{kind,from,site:resourceSite(url.hostname),format:'auto',player,current,status,bytes,at,range:item.range},urls:[url],page };
    }
    if (from === 'player' || from === 'source' || item.kind === 'audio' || item.kind === 'video' || /^(audio|video)\//.test(mime)) {
      issue('扩展名和 MIME 类型都没有标明媒体格式。');
    }
    return;
  }
  let kind = formats.get(format)!;
  if (format === 'json' && (item.kind === 'subtitle' || /subtitle|caption|字幕/i.test(url.pathname))) kind = 'subtitle';
  const observed = from === 'timing' || from === 'network';
  // 明确的响应类型用于排除登录页和接口，通用二进制类型保留为未知。
  if (mime && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream') {
    const av = kind === 'audio' || kind === 'video';
    const family = (ext:string) => ['m4a','m4b','m4v','mov','mp4','3gp','3g2'].includes(ext) ? 'iso'
      : ['ogg','oga','ogv','opus'].includes(ext) ? 'ogg' : ['mkv','mka','webm'].includes(ext) ? 'ebml'
      : ['mpg','mpeg'].includes(ext) ? 'mpeg' : ['aif','aiff'].includes(ext) ? 'aiff' : ext;
    if ((av && (!/^(audio|video)\//.test(mime) || hint && family(hint) !== family(format))) || (kind === 'manifest' && hint !== format)
      || (kind === 'subtitle' && !['text/vtt','text/plain','application/x-subrip'].includes(mime) && !(format === 'json' && mime === 'application/json'))) {
      issue('响应类型与媒体格式不符，已跳过。');
      return;
    }
    if (/^(?:text\/html|application\/(?:xhtml\+xml|javascript)|text\/javascript)$/.test(mime)) return;
    if (observed && /(?:\/|\+)json$/.test(mime) && kind !== 'subtitle') return;
    if (!av && kind !== 'subtitle' && hint && formats.get(hint) !== kind) return;
  }
  if (kind === 'video' && (mime.startsWith('audio/') || (!hint && item.kind === 'audio'))) kind = 'audio';
  if (mime === 'video/ogg' && format === 'ogg') kind = 'video';
  if (observed && kind === 'data' && !['csv','tsv','jsonl'].includes(format)) return;
  if ((from === 'player' || from === 'source') && !['audio','video','manifest'].includes(kind)) return;
  if (from === 'track' && kind !== 'subtitle') return;
  const label = observed ? undefined : safeLabel(item.label);
  const site = resourceSite(url.hostname);
  return { info: { kind, from, site, format, player, current, status, language, label, bytes, at, range:item.range,
    methodUnknown:from === 'timing' && item.methodUnknown || undefined }, urls: [url], page };
}

type Scope = 'shadow' | 'frame' | 'frame-shadow' | 'detached';
interface Options {
  images: boolean;
  captions: boolean;
  formats: [string, ResourceKind][];
  mimeFormats: [string, string][];
  fragment: string;
  segmentTypes: string[];
}

interface PlaybackRef { player: number; href: string; unique?: string }

// 空 options 只检查保护状态；确认当前原件时额外核对这一个播放器，地址不会作为回执返回。
function scan(expected: string, options: Options | null, playback:PlaybackRef | null) {
  if (location.href !== expected || window.top !== window) return null;
  const roots: { root: Document | ShadowRoot; scope?: Scope; omit?: boolean }[] = [{ root:document }];
  const views = [window];
  const media: { el: HTMLMediaElement; player: number; scope?: Scope; protected: boolean }[] = [];
  const skip = 'form,input,textarea,select,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable],[role=textbox],[role=searchbox],[data-yezhou-ignore],[data-yezhou-toolbar]';
  const issues = new Map<string,ResourceIssue>();
  function note(kind:ResourceIssue['kind'], reason:string, player?:number) {
    if (issues.size < 100) issues.set(`${kind}:${player}:${reason}`,{kind,reason,player});
  }
  const coverage = new Set<string>();
  const playerLimit = '播放器数量超过展示上限。', sizeLimit = '部分候选或地址超出扫描上限。';
  let protectedPage = false, incomplete = false, matched = !playback;
  let nodes = 0, playerCount = 0, frames = 0, ambiguous = false;
  // DOM 的 resource 可指向已暂停的原件；current: 在确认和交付时还须排除新开始的第二路播放。
  function checkCurrent(el: HTMLMediaElement, player: number, omitted: boolean) {
    if (!playback || omitted) return;
    const detached = player >= 256;
    if (playback.unique) {
      if (playback.unique !== 'media' && playback.unique !== el.localName) return;
      if (el.paused || el.ended || el.error || el.readyState < 1) return;
      if (player !== playback.player) { ambiguous = true; return; }
    }
    if (player !== playback.player || el.srcObject) return;
    const src = el.currentSrc;
    matched = src.split('#',1)[0] === playback.href && (!(detached || playback.unique) || !el.hasAttribute('src') || el.src === src);
  }
  // 广度优先：主文档的播放器序号仍与网页快照一致，嵌套播放器只向后追加。
  walk: for (const { root, scope, omit } of roots) {
    const doc = (root.ownerDocument ?? root) as Document;
    const walker = doc.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++nodes > 60000) { incomplete = true; break walk; }
      const el = node as Element;
      if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
      // 同源文档间移入的元素可能保留创建时的原型，按元素名识别。
      if (el.localName === 'audio' || el.localName === 'video') {
        if (playerCount >= 256) { incomplete = true; break walk; }
        const player = playerCount++, source = el as HTMLMediaElement, locked = !!source.mediaKeys;
        if (locked && !options) return true;
        if (playback) checkCurrent(source,player,!!omit || !!el.closest(skip));
        protectedPage ||= locked;
        if (options && !omit && !el.closest(skip)) {
          if (media.length < 24) media.push({el:source,player,scope,protected:locked}); else coverage.add(playerLimit);
        }
      }
      const shadow = el.shadowRoot;
      if (shadow?.mode === 'open') {
        if (roots.length >= 512) { incomplete = true; break walk; }
        roots.push({ root:shadow, scope:scope?.startsWith('frame') ? 'frame-shadow' : 'shadow', omit:omit || !!((options || playback) && el.closest(skip)) });
      }
      if (el.localName !== 'iframe') continue;
      if (++frames > 16) { incomplete = true; break walk; }
      if (!el.checkVisibility({ checkOpacity:true, checkVisibilityCSS:true })) continue;
      const style = doc.defaultView!.getComputedStyle(el);
      if (style.width === '0px' || style.height === '0px') continue;
      // 只用浏览器已允许访问的可见子文档。about:blank/srcdoc 可继承父文档的源。
      let child: Document | null = null;
      try { child = (el as HTMLIFrameElement).contentDocument; } catch (error) {
        if ((error as Error).name !== 'SecurityError') throw error;
      }
      if (!child?.defaultView || (child.location.origin !== location.origin && !(child.location.protocol === 'about:' && ['blank','srcdoc'].includes(child.location.pathname)))) {
        const reason = '已跳过跨域或访问受限的嵌入页。';
        coverage.add(reason); note('page',reason);
        continue;
      }
      const hidden = omit || !!((options || playback) && el.closest(skip));
      roots.push({root:child, scope:scope?.includes('shadow') ? 'frame-shadow' : 'frame', omit:hidden});
      if (options && !hidden) views.push(child.defaultView);
    }
  }
  // 未挂载的原生对象只来自本页隔离环境，用独立编号，不改变已有 DOM、影子树或子页编号。
  const detached = globalThis.__yezhouMedia?.players();
  if (detached?.incomplete) incomplete = true;
  for (const {el,player,omit} of detached?.entries ?? []) {
    const locked = !!el.mediaKeys;
    if (locked && !options) return true;
    protectedPage ||= locked;
    if (omit || el.paused || el.ended || el.error) continue;
    if (++playerCount > 256) { incomplete = true; break; }
    if (playback && el.readyState >= 1) checkCurrent(el,player,false);
    if (options && media.length < 24) media.push({el,player,scope:'detached',protected:locked});
    else if (options) coverage.add(playerLimit);
  }
  if (!options) {
    if (incomplete) throw new Error('媒体保护状态检查未完成。');
    return matched && !ambiguous ? false : 'changed' as const;
  }
  if (incomplete) {
    const reason = '检查范围超出上限，已跳过媒体。';
    coverage.add(reason); note('page',reason);
  }
  const { images, captions } = options;
  const blocked = protectedPage || incomplete;
  const items: Candidate[] = [];
  const seen = new Map<string,Candidate>();
  let budget = 350000, cueBudget = 600000, cueReads = 12000;
  let truncatedLinks = false;
  function skipLarge(candidate:Candidate) {
    if (candidate.from==='link') truncatedLinks=true;
    coverage.add(sizeLimit);
  }
  function take<T>(list: ArrayLike<T>, max: number) {
    if (list.length > max) coverage.add(sizeLimit);
    return Array.from({length:Math.min(list.length,max)}, (_,i) => list[i]);
  }
  const typeOf = (value?: string) => (value ?? '').slice(0,128).split(';',1)[0].trim().toLowerCase();
  const add = (candidate: Candidate) => {
    const { url } = candidate;
    if (url && !url.startsWith('https://') && !(candidate.from==='link' && url.startsWith('http://') && ['document','data'].includes(candidate.kind || ''))) {
      const kind = candidate.kind ?? 'media';
      if (url.startsWith('blob:') && candidate.kind) note(kind,'播放器使用临时 blob 地址。',candidate.player);
      else if (candidate.from === 'player' || candidate.from === 'source') note(kind,'播放器未提供公开 HTTPS 来源。',candidate.player);
      return;
    }
    if (url && url.length > 4096) return skipLarge(candidate);
    const identity = url?.split('#',1)[0];
    const duplicate = identity && seen.get(identity);
    if (duplicate) {
      if (candidate.current && !duplicate.current) Object.assign(duplicate,candidate);
      // 同一文件可能出现在多个文档中。新的实际响应类型优先于 source 的声明。
      if (candidate.from === 'timing' && (duplicate.at == null || candidate.at! > duplicate.at)) {
        duplicate.at = candidate.at; duplicate.bytes = candidate.bytes;
        duplicate.status = candidate.status;
        duplicate.range = candidate.range;
        duplicate.native ||= candidate.native;
        if (candidate.mime && !candidate.mime.endsWith('/octet-stream')) duplicate.mime = candidate.mime;
      }
      if (candidate.from === 'link' && duplicate.from === 'timing' && (candidate.label || candidate.kind==='document' || candidate.kind==='data')) {
        duplicate.from = 'link'; duplicate.label = candidate.label; duplicate.kind ??= candidate.kind;
      }
      return;
    }
    if (items.length >= 600 || (url && url.length > budget)) return skipLarge(candidate);
    if (url && identity) { seen.set(identity,candidate); budget -= url.length; }
    items.push(candidate);
  };
  const players = media.map(({el,player,scope,protected:locked}) => {
    const view = el.ownerDocument.defaultView!;
    const detached = scope === 'detached';
    const src = blocked ? '' : el.currentSrc || (!detached && el.getAttribute('src')?.trim() ? el.src : '');
    const kind = el.localName === 'audio' ? 'audio' : 'video';
    const mode = locked ? 'protected' : el.srcObject ? 'live' : src.startsWith('blob:') ? 'blob' : src.startsWith('https://') ? 'url' : 'unknown';
    if (mode === 'live') note(kind,'播放器使用实时媒体流，缺少可导入的文件地址。',player);
    if (!blocked && mode !== 'live') {
      const sources = take(el.querySelectorAll<HTMLSourceElement>(':scope > source[src]'),16).filter(s => s instanceof view.HTMLSourceElement && s.getAttribute('src')?.trim());
      const native = !!el.currentSrc && el.readyState >= 1 && !el.error;
      if ((detached && !native) || (native && el.hasAttribute('src') && el.src !== src)) note(kind,'播放器正在加载或切换来源。',player);
      else if (src) add({ from:'player', kind, player, url:src, native, current:native && !el.paused && !el.ended || undefined,
        mime:typeOf(sources.find(s => s.src === src)?.type) });
      else if (!sources.length) note(kind,'播放器还没提供媒体来源。',player);
      if (!detached) for (const s of sources) add({ from:'source', kind, player, url:s.src, mime:typeOf(s.type) });
      if (captions && !detached) {
        for (const track of take(el.textTracks,12)) {
          if (!['captions','subtitles'].includes(track.kind)) continue;
          try {
            const list = track.cues;
            if (!list?.length) continue;
            const cues: Cue[] = [];
            let clipped = false;
            for (let n = 0; n < list.length; n++) {
              if (n >= 6000 || cueReads <= 0 || cueBudget < 40) { coverage.add('字幕超过读取上限。'); clipped = true; break; }
              cueReads--;
              const cue = list[n];
              if (!(cue instanceof view.VTTCue) || !Number.isFinite(cue.startTime) || !Number.isFinite(cue.endTime) || cue.startTime < 0 || cue.endTime <= cue.startTime) continue;
              if (cue.text.length + 40 > cueBudget) { coverage.add('字幕超过读取上限。'); clipped = true; break; }
              cueBudget -= cue.text.length + 40;
              if (cue.text.trim()) cues.push({ start:cue.startTime, end:cue.endTime, text:cue.text });
            }
            if (cues.length) add({ from:'cues', player, cues, language:track.language.slice(0,24), partial:clipped || undefined });
          } catch { /* 只读取浏览器允许读取的已加载字幕，不强制切换轨道。 */ }
        }
        for (const node of take(el.querySelectorAll(':scope > track[src]'),16)) {
          if (node instanceof view.HTMLTrackElement && node.getAttribute('src')?.trim() && ['subtitles','captions'].includes(node.kind)) {
            add({ from:'track', kind:'subtitle', player, url:node.src, language:node.srclang.slice(0,24), label:node.label.slice(0,72), mime:'text/vtt' });
          }
        }
      }
    }
    return { player, ...(scope && {scope}), kind, mode, playing: !el.paused && !el.ended, currentTime: el.currentTime, duration: Number.isFinite(el.duration) ? el.duration : null,
      width: el.clientWidth, height: el.clientHeight };
  });
  const formats = new Map(options.formats), mimeFormats = new Map(options.mimeFormats);
  const parts = new RegExp(options.fragment,'i');
  const extension = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? '';
  // 只读已加载的 Resource Timing，各文档共用预算，按各自的时间原点换算。
  const latest = new Map<string,{at:number; failed:boolean; status?:number; redirected?:boolean}>();
  let remaining = 800;
  for (const [index,view] of views.entries()) {
    try {
      const perf = view.performance;
      const history = perf.getEntriesByType('resource') as PerformanceResourceTiming[];
      const limit = Math.min(history.length,remaining - (views.length - index - 1) * 32);
      if (history.length > limit) coverage.add('已检查部分历史加载记录。');
      remaining -= limit;
      for (let n = history.length - 1; n >= history.length - limit; n--) {
        const entry = history[n], initiator = entry.initiatorType;
        if (!['video','audio','track','link','fetch','xmlhttprequest','other'].includes(initiator)) continue;
        const url = entry.name;
        if (url.length > 4096) { coverage.add(sizeLimit); continue; }
        const at = Math.round(perf.timeOrigin + entry.startTime);
        const failed = entry.redirectEnd > 0 || (!!entry.responseStatus && ![200,206].includes(entry.responseStatus));
        const key = url.split('#',1)[0];
        if ((latest.get(key)?.at ?? -1) >= at) continue;
        latest.set(key,{at,failed,status:entry.responseStatus || undefined,redirected:entry.redirectEnd>0});
        const mime = typeOf((entry as PerformanceResourceTiming & { contentType?: string }).contentType);
        const path = url.split(/[?#]/,1)[0];
        const fileKind = formats.get(extension(path));
        const mediaKind = initiator === 'audio' || initiator === 'video' ? initiator : undefined;
        const kind = mediaKind ?? (initiator === 'track' ? 'subtitle' : fileKind ?? formats.get(mimeFormats.get(mime) ?? ''));
        if (failed) {
          const original = seen.get(key);
          if (!original?.current && kind && ['audio','video','subtitle','manifest'].includes(kind)) note(kind,entry.redirectEnd > 0 ? '媒体请求发生了跳转。'
            : `网页请求返回 HTTP ${entry.responseStatus}。`,original?.player);
          continue;
        }
        if (parts.test(path) || options.segmentTypes.includes(mime)) {
          note(kind ?? 'media','只找到了单个媒体分段。');
          if (!seen.has(key)) continue;
        }
        if (!seen.has(key)) {
          // Timing 缺少请求方法，无后缀 fetch/XHR 记录只保留媒体类型。
          if (!fileKind && !mediaKind && initiator !== 'track') {
            if (kind && /^(audio|video)\//.test(mime)) note(kind,'这条历史记录缺少请求方法。');
            continue;
          }
          if ((kind === 'image' && !images) || (kind === 'subtitle' && !captions)) continue;
          if (index && kind && ['document','data','image'].includes(kind)) continue;
        }
        const methodUnknown = !mediaKind && initiator !== 'track' && initiator !== 'link';
        add({ from:'timing', kind:mediaKind, methodUnknown, native:!!mediaKind && [200,206].includes(entry.responseStatus),
          status:entry.responseStatus || undefined, range:entry.responseStatus === 206 || undefined, url, mime, bytes:entry.encodedBodySize || undefined, at });
      }
    } catch { coverage.add('部分文档缺少加载记录。'); }
  }
  // 普通链接与图片仍只取自主文档，不采集嵌入页文字或表单。
  const anchors = document.querySelectorAll('a[href]');
  if (anchors.length>800) truncatedLinks=true;
  for (const el of take(anchors,800)) {
    if (!(el instanceof HTMLAnchorElement) || el.closest(skip) || el.querySelector(skip)) continue;
    const kind = formats.get(extension(el.pathname));
    if (kind && (images || kind !== 'image')) {
      if ((kind==='document' || kind==='data') && el.checkVisibility && !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
      add({from:'link',kind,url:el.href,label:(el.download || el.textContent?.trim() || el.title).slice(0,72)});
    }
  }
  if (images) for (const el of take(document.querySelectorAll('img'),240)) {
    if (el.closest(skip)) continue;
    const src = el.currentSrc || el.src;
    if (formats.get(extension(src.split(/[?#]/,1)[0])) === 'image') add({ from:'image', url:src, label:el.alt.slice(0,72) });
  }
  const available = items.filter(item=>{
    const failure = item.url && latest.get(item.url.split('#',1)[0]);
    if (!failure || !failure.failed) return true;
    const attachment = item.from==='link' && (item.kind==='document' || item.kind==='data');
    if ((item.current || attachment) && item.kind) {
      const reason = failure.redirected ? '网页请求发生了跳转。' : `网页请求返回 HTTP ${failure.status}。`;
      issues.set(attachment ? `attachment:${reason}` : `current:${item.player}`,{kind:item.kind,reason,player:item.player,current:item.current,status:failure.status,...(attachment && {attachment:true})});
    }
    return false;
  });
  const state = globalThis.__yezhouMedia?.playback(captions);
  return { players, playback:state, detachedAvailable:!!detached?.connected, items:available, protectedPage, partial:!!coverage.size, coverage:[...coverage], incomplete, truncatedLinks, morePlayers:playerCount>24, issues:[...issues.values()] };
}

async function inspect(page: ResourcePage, signal: AbortSignal, options: Options | null, playback?:PlaybackRef) {
  const { tab, documentId } = page;
  await checkTab(tab, signal);
  if (!documentId) throw new Error('找不到原网页。');
  let entry: chrome.scripting.InjectionResult<ReturnType<typeof scan>> | undefined;
  try {
    [entry] = await chrome.scripting.executeScript({ target: { tabId:tab.tabId, documentIds:[documentId] },
      func:scan, args:[tab.url,options,playback ?? null] });
  } catch {
    signal.throwIfAborted();
    throw new Error('原网页的媒体保护状态核对失败。');
  }
  if (entry?.result == null || entry.documentId !== documentId || (entry.frameId != null && entry.frameId !== 0)) {
    throw new Error('原网页已刷新或失去响应。');
  }
  const live = await checkTab(tab, signal);
  if (typeof entry.result === 'object' && live.audible) entry.result.playback = {...entry.result.playback,audible:true};
  if (entry.result === 'changed') throw new Error('播放器来源已变化。');
  return entry.result;
}

export async function hasProtectedMedia(page: ResourcePage, signal: AbortSignal, playback?:PlaybackRef): Promise<boolean> {
  const result = await inspect(page,signal,null,playback);
  if (typeof result !== 'boolean') throw new Error('原网页的媒体保护状态核对失败。');
  return result;
}

export async function discoverResources(page: ResourcePage, images: boolean, captions: boolean, signal: AbortSignal, addressOnly = false) {
  const result = await inspect(page,signal,{ images, captions, formats:[...formats], mimeFormats:[...mimeFormats], fragment:fragment.source, segmentTypes });
  if (typeof result === 'boolean') throw new Error('读取原网页的公开资源失败。');
  const { players, items, protectedPage, partial, incomplete, issues } = result;
  const resources: Resource[] = [];
  for (const candidate of items) {
    const resource = classify(candidate,page,issues,addressOnly);
    if (!resource) continue;
    const kind = resource.info.kind;
    if ((kind === 'image' && !images) || (kind === 'subtitle' && !captions)) continue;
    if ((protectedPage || incomplete) && isMediaResource(kind)) continue;
    resources.push(resource);
  }
  return { players, resources, protectedPage, partial, ...(!result.detachedAvailable && {detachedUnavailable:true}),
    ...(partial && {coverage:result.coverage}), ...(result.truncatedLinks && {truncatedLinks:true}),
    ...(result.playback && {playback:result.playback}), ...(result.morePlayers && {morePlayers:true}),
    ...(incomplete && {mediaUnchecked:true}), ...(issues.length && {issues}) };
}
