export interface VodTrack {
  kind: 'video' | 'audio' | 'subtitle' | 'combined';
  format: string;
  label: string;
  duration?: number;
  width?: number;
  height?: number;
  language?: string;
  /** 工作区按列表下载，初始化段排在首项。 */
  segments: URL[];
}

type TrackInfo = Partial<Omit<VodTrack, 'format' | 'label' | 'segments'>> & { bandwidth?: number };
type LoadText = (url: URL) => Promise<string>;
const MAX_TRACKS = 12, MAX_SEGMENTS = 500, MAX_SECONDS = 6 * 3600;
const LIMIT = '点播清单最多 12 轨，每轨最多 500 段（含初始化段）。';
const PUBLIC = '点播资源限定为同源、无凭据或签名的公开 HTTPS 地址。';
const STATIC = '清单缺少静态点播结束标记。';
const PROTECTED = '清单涉及加密、密钥或受保护的媒体，已停止导入。';
const RANGE = '清单使用字节范围或索引分段。';
const JOIN = '分段格式或顺序不匹配，拼接已停止。';
const INVALID = '点播清单格式有误，解析失败。';

class VodError extends Error {}
function check(ok: unknown, reason = INVALID): asserts ok {
  if (!ok) throw new VodError(reason);
}

// 只接受普通域名和文件路径；不靠枚举查询参数黑名单猜测一个链接是否已签名。
export function vodAddress(raw: string): URL {
  try { return address(raw); } catch { throw new VodError(PUBLIC); }
}
function address(raw: string, base?: URL): URL {
  check(raw && raw.length <= 2048 && !/[\s\\#@]|%(?:25|2f|5c)|^https?:(?!\/\/)/i.test(raw), PUBLIC);
  const url = new URL(raw, base), host = url.hostname;
  check(url.protocol === 'https:' && !url.port && !url.username && !url.password && (!base || url.origin === base.origin)
    && host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
    && !/\.(?:local|internal|localhost|lan|home|corp|localdomain|intranet|private|arpa|onion)$/.test(host)
    && !/(?:^|\.)(?:nip\.io|sslip\.io|localtest\.me|lvh\.me)$/.test(host), PUBLIC);
  const path = pathOf(url);
  check(!/\.(?:m3u8|mpd)\//i.test(path) && url.href.length <= 2048 && (!url.search || /^\?(?:v|ver|version)=\d{1,8}(?:\.\d{1,4}){0,2}$/.test(url.search))
    && /^[\p{L}\p{N}._/ -]+$/u.test(path) && !/[\w-]{48,}|[a-f\d]{32,}/i.test(path)
    && !/(?:^|[./_-])(?:auth(?:key|token)?|token|access_token|signature|signed|sig|sign|jwt|hmac|hdnea|hdnts|key|secret|session(?:id)?|policy|expires?|credential|x-amz|x-goog)(?:[./_-]|$)/i.test(path), PUBLIC);
  return url;
}

function integer(value: string | null, min = 1) {
  check(value && /^\d+$/.test(value) && Number.isSafeInteger(+value) && +value >= min);
  return +value;
}
function seconds(n: number) {
  check(n > 0 && n <= MAX_SECONDS, '点播时长无效或超过 6 小时。');
  return n;
}
function language(value: string | null | undefined) {
  if (value == null) return;
  check(/^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?$/i.test(value));
  return value;
}
const pathOf = (url: URL) => decodeURIComponent(url.pathname);
const extension = (url: URL) => /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1].toLowerCase();

// 不拼接多个完整容器、多个 WebVTT 文件或没有初始化段的 MP4 分片。
function track(info: TrackInfo, media: URL[], init?: URL, mime?: string, whole = false): VodTrack {
  const segments = init ? [init, ...media] : media;
  check(segments.length <= MAX_SEGMENTS, LIMIT);
  check(media.length && new Set(segments.map(pathOf)).size === segments.length, JOIN);
  const ext = extension(media[0]);
  check(ext && media.every(u => extension(u) === ext), JOIN);
  const { width, height, bandwidth, duration, language } = info;
  const audioOnly = [ext, init && extension(init)].some(s => s === 'cmfa' || s === 'm4a');
  const kind = info.kind ?? (audioOnly ? 'audio' : ext === 'vtt' ? 'subtitle' : 'video');
  check((!audioOnly || kind === 'audio') && (!(width || height) || kind === 'video' || kind === 'combined'), JOIN);
  let format: string;
  if (init) {
    const initExt = extension(init);
    check(initExt && ['mp4', 'm4s', 'm4a', 'cmfa', 'cmfv'].includes(initExt)
      && ['m4s', 'cmfv', 'cmfa'].includes(ext) && kind !== 'subtitle'
      && (kind !== 'audio' || (ext !== 'cmfv' && initExt !== 'cmfv')), JOIN);
    format = kind === 'audio' ? 'm4a' : 'mp4';
  } else if (ext === 'ts' && kind !== 'subtitle') format = 'ts';
  else if (ext === 'vtt' && kind === 'subtitle' && media.length === 1) format = 'vtt';
  else {
    check(whole && media.length === 1 && kind !== 'subtitle' && ['mp4', 'm4a', 'webm'].includes(ext), JOIN);
    format = ext === 'mp4' && kind === 'audio' ? 'm4a' : ext;
  }
  const container = format === 'ts' ? 'mp2t' : format === 'm4a' ? 'mp4' : format;
  check(!mime || mime === `${kind === 'subtitle' ? 'text' : kind}/${container}`, JOIN);
  const title = !info.kind && kind === 'video' ? '媒体（音轨未确认）'
    : { video: '视频', audio: '音频', subtitle: '字幕', combined: '音视频' }[kind];
  const label = [title, width && height && `${width}×${height}`, language, bandwidth && `${Math.round(bandwidth / 1000)} kbps`]
    .filter(Boolean).join(' · ');
  return { kind, format, label, duration, width, height, language, segments };
}

// HLS 属性列表中 CODECS 和 NAME 的引号内也可能有逗号。
function attributes(raw: string, allowed: string) {
  const attrs: Record<string, string> = Object.create(null);
  const pair = /([A-Z0-9-]+)=(?:"([^"\r\n]*)"|([^",\s]+))(?:,|$)/y;
  check(raw && !raw.endsWith(','));
  while (pair.lastIndex < raw.length) {
    const m = pair.exec(raw);
    check(m && !Object.hasOwn(attrs, m[1]) && allowed.split(' ').includes(m[1]));
    attrs[m[1]] = m[2] ?? m[3];
    check(attrs[m[1]]);
  }
  return attrs;
}

function hlsLines(text: string) {
  check(text.length <= 1024 * 1024 && !/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text));
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(s => s && (!s.startsWith('#') || /^#ext/i.test(s)));
  check(lines.shift() === '#EXTM3U' && lines.length && lines.length <= 10000);
  for (const line of lines) {
    check(line.length <= 4096 && !line.includes('\r'));
    check(!/^#EXT-X-(?:SESSION-)?KEY/i.test(line), PROTECTED);
    check(!/^#EXT-X-(?:BYTERANGE|MAP:.*\bBYTERANGE=)/i.test(line), RANGE);
    check(!/^#EXT-X-(?:PART|SERVER-CONTROL|PRELOAD-HINT|SKIP|PLAYLIST-TYPE:EVENT)/i.test(line), STATIC);
  }
  return lines;
}

function hlsMedia(base: URL, lines: string[], info: TrackInfo): VodTrack {
  check(lines.pop() === '#EXT-X-ENDLIST', STATIC);
  const media: URL[] = [], seen = new Set<string>();
  let init: URL | undefined, duration = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const entry = /^#EXTINF:(\d+(?:\.\d+)?)(?:,.*)?$/.exec(line);
    if (entry) {
      duration = seconds(duration + seconds(+entry[1]));
      const ref = lines[++i];
      check(ref && !ref.startsWith('#'));
      check(media.length + (init ? 1 : 0) < MAX_SEGMENTS, LIMIT);
      media.push(address(ref, base));
    } else {
      const tag = line.split(':', 1)[0];
      check(!media.length && !seen.has(tag));
      seen.add(tag);
      if (tag === '#EXT-X-MAP') init = address(attributes(line.slice(tag.length + 1), 'URI').URI, base);
      else check(/^#EXT-X-(?:VERSION:\d+|TARGETDURATION:\d+|MEDIA-SEQUENCE:\d+|PLAYLIST-TYPE:VOD|INDEPENDENT-SEGMENTS)$/.test(line));
    }
  }
  return track({ ...info, duration }, media, init);
}

function codecs(raw: string) {
  let audio = false, video = false;
  for (const code of raw.split(',').map(s => s.trim())) {
    if (/^(?:avc[13]|hvc1|hev1|av01|vp0?[89])(?:\.[a-z\d]+)*$/i.test(code)) video = true;
    else if (/^(?:mp4a|ac-3|ec-3|opus|vorbis|flac)(?:\.[a-z\d]+)*$/i.test(code)) audio = true;
    else check(false, '音视频编码格式未知或不兼容。');
  }
  return audio && video ? 'combined' : audio ? 'audio' : 'video';
}

async function hls(base: URL, text: string, loadText: LoadText): Promise<VodTrack[]> {
  const lines = hlsLines(text);
  if (!lines.some(s => /^#EXT-X-(?:STREAM-INF|MEDIA):/.test(s))) return [hlsMedia(base, lines, {})];
  const variants: { url: URL; info: TrackInfo }[] = [], renditions: typeof variants = [];
  const groups = new Set<string>(), referenced = new Set<string>(), paths = new Set([pathOf(base)]);
  function child(ref: string) {
    check(paths.size <= MAX_TRACKS, LIMIT);
    const url = address(ref, base);
    check(extension(url) === 'm3u8' && !paths.has(pathOf(url)), '子清单地址重复或格式与 m3u8 不符。');
    paths.add(pathOf(url));
    return url;
  }
  // 先检查整个主清单和请求预算，再逐个读取。子清单只能走媒体解析器。
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attributes(line.slice(line.indexOf(':') + 1), 'BANDWIDTH AVERAGE-BANDWIDTH CODECS RESOLUTION FRAME-RATE AUDIO SUBTITLES CLOSED-CAPTIONS VIDEO-RANGE');
      check(!a['CLOSED-CAPTIONS'] || a['CLOSED-CAPTIONS'] === 'NONE');
      const info: TrackInfo = { bandwidth: integer(a.BANDWIDTH), kind: a.CODECS ? codecs(a.CODECS) : undefined };
      if (a.RESOLUTION) {
        const dims = /^(\d+)x(\d+)$/.exec(a.RESOLUTION);
        check(dims && info.kind !== 'audio');
        info.width = integer(dims[1]); info.height = integer(dims[2]);
      }
      // CODECS 描述整个变体，列出的音频编码可能仅用于独立音轨。
      if (a.AUDIO) {
        check(info.kind !== 'audio');
        referenced.add(`AUDIO:${a.AUDIO}`); info.kind = 'video';
      }
      if (a.SUBTITLES) referenced.add(`SUBTITLES:${a.SUBTITLES}`);
      variants.push({ url: child(lines[++i]), info });
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attributes(line.slice(line.indexOf(':') + 1), 'TYPE GROUP-ID NAME URI LANGUAGE ASSOC-LANGUAGE DEFAULT AUTOSELECT FORCED CHANNELS CHARACTERISTICS');
      check((a.TYPE === 'AUDIO' || a.TYPE === 'SUBTITLES') && a['GROUP-ID'] && a.URI);
      groups.add(`${a.TYPE}:${a['GROUP-ID']}`);
      renditions.push({ url: child(a.URI), info: { kind: a.TYPE === 'AUDIO' ? 'audio' : 'subtitle', language: language(a.LANGUAGE) } });
    } else check(/^#EXT-X-(?:VERSION:\d+|INDEPENDENT-SEGMENTS)$/.test(line));
  }
  check(variants.length && groups.size === referenced.size && [...groups].every(g => referenced.has(g)), '音轨或字幕分组不明确。');
  const tracks: VodTrack[] = [];
  for (const { url, info } of [...variants, ...renditions]) {
    let childText: string;
    try { childText = await loadText(new URL(url.href)); }
    catch { throw new VodError('读取点播子清单失败。'); }
    const childLines = hlsLines(childText);
    check(!childLines.some(s => /^#EXT-X-(?:STREAM-INF|MEDIA):/.test(s)), '子清单出现递归引用。');
    tracks.push(hlsMedia(url, childLines, info));
  }
  return tracks;
}

// DASH 只解释明确的单 Period 结构。按父子关系和属性白名单拒绝外部引用、
// 继承歧义、未识别的保护标记和可能需要额外请求的扩展。
const representationAttrs = 'id mimeType contentType codecs width height lang frameRate audioSamplingRate sar scanType';
const dashSchema: Record<string, [string, string?]> = {
  MPD: ['id type profiles mediaPresentationDuration minBufferTime maxSegmentDuration', 'BaseURL Period ProgramInformation'],
  ProgramInformation: ['lang', 'Title Source Copyright'], Title: [''], Source: [''], Copyright: [''],
  Period: ['id duration start', 'BaseURL AdaptationSet'],
  AdaptationSet: [`${representationAttrs} group segmentAlignment startWithSAP maxWidth maxHeight maxFrameRate par`,
    'BaseURL Representation SegmentList SegmentTemplate Role AudioChannelConfiguration Label'],
  Representation: [`${representationAttrs} bandwidth startWithSAP`, 'BaseURL SegmentList SegmentTemplate AudioChannelConfiguration'],
  BaseURL: ['serviceLocation'], Role: ['schemeIdUri value'], AudioChannelConfiguration: ['schemeIdUri value'], Label: ['lang'],
  SegmentList: ['timescale duration startNumber presentationTimeOffset', 'Initialization SegmentURL SegmentTimeline'],
  Initialization: ['sourceURL'], SegmentURL: ['media'],
  SegmentTemplate: ['timescale duration startNumber presentationTimeOffset initialization media', 'SegmentTimeline'],
  SegmentTimeline: ['', 'S'], S: ['t d r'],
};
function validateXml(node: Element, namespace: string | null, allowed = 'MPD') {
  const name = node.localName;
  check(!/protection|pssh|encrypt|license|drm|key/i.test(name), PROTECTED);
  check(name !== 'SegmentBase', RANGE);
  check(node.namespaceURI === namespace && allowed.split(' ').includes(name) && Object.hasOwn(dashSchema, name));
  const [attrs, children] = dashSchema[name];
  for (const a of node.attributes) {
    check(!/range|index/i.test(a.name), RANGE);
    check(!/protect|pssh|kid|cenc|encrypt|license|drm|key/i.test(a.name), PROTECTED);
    if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) continue;
    check(attrs.split(' ').includes(a.name) && a.value.length <= 2048);
  }
  for (const child of node.children) validateXml(child, namespace, children ?? '');
  if (!['BaseURL', 'Label', 'Title', 'Source', 'Copyright'].includes(name)) {
    for (const child of node.childNodes) check(child.nodeType !== 3 && child.nodeType !== 4 || !child.textContent?.trim());
  }
}
const elements = (node: Element, name: string) => Array.from(node.children).filter(c => c.localName === name);
function single(node: Element, name: string): Element | undefined {
  const matches = elements(node, name);
  check(matches.length <= 1);
  return matches[0];
}
function xmlBase(node: Element, parent: URL) {
  const base = single(node, 'BaseURL');
  return base ? address(base.textContent?.trim() ?? '', parent) : parent;
}
function isoDuration(value: string | null) {
  if (value == null) return;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value);
  check(m && value !== 'PT');
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}

// 时间单位保留整数 tick，只有计算时长和固定时长模板的段数时才换算秒。
function timing(node: Element, declared?: number, listSize?: number) {
  const scale = integer(node.getAttribute('timescale') ?? '1');
  const offset = integer(node.getAttribute('presentationTimeOffset') ?? '0', 0);
  const timeline = single(node, 'SegmentTimeline');
  const times: number[] = [];
  let start = 0, end = 0;
  if (timeline) {
    check(!node.hasAttribute('duration'));
    for (const s of elements(timeline, 'S')) {
      const d = integer(s.getAttribute('d')), count = integer(s.getAttribute('r') ?? '0', 0) + 1;
      check(count <= MAX_SEGMENTS - times.length, LIMIT);
      const t = integer(s.getAttribute('t') ?? String(end), 0);
      if (!times.length) {
        check(!offset || offset === t);
        start = end = t;
      }
      check(t === end, JOIN);
      for (let i = 0; i < count; i++) { times.push(end); end += d; }
      check(Number.isSafeInteger(end));
    }
    check(times.length && (listSize == null || listSize === times.length));
  } else {
    check(!offset);
    if (listSize && !node.hasAttribute('duration')) return { times, duration: declared };
    const d = integer(node.getAttribute('duration'));
    check(listSize || declared, '固定时长模板需要明确的点播时长。');
    const count = listSize ?? Math.ceil(declared! * scale / d - 1e-10);
    check(count > 0 && count <= MAX_SEGMENTS, LIMIT);
    end = count * d;
    check(Number.isSafeInteger(end));
    for (let i = 0; i < count; i++) times.push(i * d);
  }
  const duration = seconds((end - start) / scale);
  // 按清单保留所有分段，末段实际时长可短于标称值。
  if (declared) check(declared > (times[times.length - 1] - start) / scale && declared <= duration + 0.001);
  return { times, duration: declared ?? duration };
}

function dashSegments(node: Element, rep: Element, base: URL, info: TrackInfo, mime?: string) {
  if (node.localName === 'SegmentList') {
    const init = single(node, 'Initialization'), items = elements(node, 'SegmentURL');
    check(items.length && (!init || node.firstElementChild === init));
    check(items.length + (init ? 1 : 0) <= MAX_SEGMENTS, LIMIT);
    const { duration } = timing(node, info.duration, items.length);
    return track({ ...info, duration }, items.map(s => address(s.getAttribute('media') ?? '', base)),
      init && address(init.getAttribute('sourceURL') ?? '', base), mime);
  }
  const media = node.getAttribute('media'), init = node.getAttribute('initialization');
  check(media && /\$(Number|Time)(?:%0\d+d)?\$/.test(media) && !(/\$Number/.test(media) && /\$Time/.test(media)));
  const start = integer(node.getAttribute('startNumber') ?? '1', 0);
  const { times, duration } = timing(node, info.duration);
  check(times.length + (init != null ? 1 : 0) <= MAX_SEGMENTS && Number.isSafeInteger(start + times.length), LIMIT);
  function expand(pattern: string, index?: number) {
    const ref = pattern.replace(/\$(RepresentationID|Bandwidth|Time|Number)(?:%0(\d{1,2})d)?\$/g, (_, token, pad) => {
      if (token === 'RepresentationID') {
        const id = rep.getAttribute('id');
        check(id && /^[\w-]{1,64}$/.test(id) && !pad);
        return id;
      }
      check(!pad || +pad <= 16);
      const value = token === 'Bandwidth' ? info.bandwidth : index == null ? undefined : token === 'Time' ? times[index] : start + index;
      check(value != null);
      return String(value).padStart(+pad || 0, '0');
    });
    check(!ref.includes('$'));
    return address(ref, base);
  }
  return track({ ...info, duration }, times.map((_, i) => expand(media, i)), init == null ? undefined : expand(init), mime);
}

function dash(base: URL, text: string): VodTrack[] {
  check(text.length <= 1024 * 1024 && !/<!\s*(?:DOCTYPE|ENTITY)|<\?(?!xml\s)/i.test(text));
  const mpd = new DOMParser().parseFromString(text, 'application/xml').documentElement;
  check(mpd?.localName === 'MPD' && (!mpd.namespaceURI || mpd.namespaceURI === 'urn:mpeg:dash:schema:mpd:2011'));
  check((mpd.getAttribute('type') ?? 'static') === 'static', STATIC);
  validateXml(mpd, mpd.namespaceURI);
  const period = single(mpd, 'Period');
  check(period && !isoDuration(period.getAttribute('start')), '点播时期需为单个且从零开始。');
  const total = isoDuration(mpd.getAttribute('mediaPresentationDuration'));
  const length = isoDuration(period.getAttribute('duration')) ?? total;
  check(total == null || total === length);
  const duration = length == null ? undefined : seconds(length);
  const root = xmlBase(period, xmlBase(mpd, base)), tracks: VodTrack[] = [];
  for (const set of elements(period, 'AdaptationSet')) {
    const parent = xmlBase(set, root), reps = elements(set, 'Representation');
    check(reps.length);
    check(tracks.length + reps.length <= MAX_TRACKS, LIMIT);
    for (const rep of reps) {
      const attr = (name: string) => rep.getAttribute(name) ?? set.getAttribute(name);
      const number = (name: string) => attr(name) == null ? undefined : integer(attr(name));
      const mime = attr('mimeType') ?? undefined;
      const type = attr('contentType') ?? mime?.split('/')[0];
      check(type === 'video' || type === 'audio' || type === 'text', '轨道类型不明。');
      const kind = type === 'text' ? 'subtitle' : type;
      const codec = attr('codecs');
      check(codec == null || (kind === 'subtitle' ? codec === 'wvtt' : codecs(codec) === kind));
      const info: TrackInfo = { kind, duration, language: language(attr('lang')), bandwidth: number('bandwidth'),
        width: number('width'), height: number('height') };
      const url = xmlBase(rep, parent);
      const schemes = [set, rep].flatMap(n => [...elements(n, 'SegmentList'), ...elements(n, 'SegmentTemplate')]);
      check(schemes.length <= 1, '同一轨道包含多种分段方式。');
      if (schemes.length) tracks.push(dashSegments(schemes[0], rep, url, info, mime));
      else {
        check(url !== parent, '独立轨道缺少完整媒体文件。');
        tracks.push(track(info, [url], undefined, mime, true));
      }
    }
  }
  check(tracks.length);
  return tracks;
}

/**
 * 本地解析；只为 HLS 主清单调用 loadText。调用方须保证清单及分段可公开下载，
 * 校验实际网络目标，使用 credentials: 'omit'、redirect: 'error'。
 */
export async function inspectVod(url: URL, text: string, kind: 'hls' | 'dash', loadText: LoadText): Promise<VodTrack[]> {
  try {
    const base = address(url.href);
    check(kind === 'hls' || kind === 'dash');
    const tracks = kind === 'hls' ? await hls(base, text, loadText) : dash(base, text);
    const source = pathOf(base);
    check(tracks.every(t => t.segments.every(s => pathOf(s) !== source)), '检测到递归清单。');
    return tracks;
  } catch (error) {
    // 只返回归一化的清单错误。
    if (error instanceof VodError) throw error;
    throw new VodError(INVALID);
  }
}
