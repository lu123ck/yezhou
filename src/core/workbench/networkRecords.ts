import { pageAccess } from '@/core/browser/pageAccess';
import type { RequestSample } from '@/core/browser/network';
import { uid } from '@/core/util/id';
import { normalizeUrl } from '@/core/util/text';
import { addressReason } from '@/core/browser/publicUrl';
import { identify, isFragment, isMediaResource, knownFileMime, resourceFormat, resourceKind, resourceSite, type Resource, type ResourcePage } from './discover';

export const requestKinds = ['all','api','media','audio','video','manifest','subtitle','image','document','data','script','style','font','other'];
const methods = ['GET','POST','HEAD','PUT','PATCH','DELETE','OPTIONS'];
const routes = new Set(('api rest graphql rpc search query list detail items products orders cart checkout users profile login logout auth '
  + 'upload download files images assets static media audio video stream play health status config data posts comments messages').split(' '));
const commonMime = /^(?:application\/(?:json|problem\+json|octet-stream|xml|javascript|wasm)|image\/(?:svg\+xml|avif)|text\/(?:plain|html|css|javascript|xml|event-stream)|font\/(?:woff2?|ttf|otf))$/;

// 只给出常见路由词、分组号和类型，不把查询参数、未知路径、文档/网络请求的真实编号发给模型。
function routeLabel(path: string) {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return;
  return parts.slice(0,6).map(s => routes.has(s.toLowerCase()) || /^v\d{1,2}$/i.test(s) ? s.toLowerCase()
    : /^\d+$/.test(s) ? ':id' : ':part').join(' › ');
}

function classify(type: string, mime: string, format?: string) {
  if (/mpegurl|dash\+xml/.test(mime)) return 'manifest';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'text/vtt' || type === 'track') return 'subtitle';
  if (mime.startsWith('image/') || type === 'image' || type === 'img') return 'image';
  if (type === 'script' || mime.includes('javascript')) return 'script';
  if (type === 'stylesheet' || mime === 'text/css') return 'style';
  if (type === 'font' || mime.startsWith('font/')) return 'font';
  if (format && format !== 'data') return format;
  if (['fetch','xmlhttprequest','beacon'].includes(type)) return 'api';
  if (type === 'video' || type === 'audio' || type === 'media') return type;
  if (mime === 'text/html' || type === 'iframe') return 'document';
  return format || 'other';
}

function restriction(e: RequestSample, resource: Resource | undefined, page: ResourcePage, addressPolicy: ReturnType<typeof pageAccess>['network']) {
  if (e.error) return e.error === 'net::ERR_ABORTED' ? '网页请求已中止。' : '浏览器报告网络错误。';
  if (e.status === 401 || e.status === 403) return `网页请求返回 HTTP ${e.status}。`;
  if (e.auth) return '网页要求身份验证';
  if (e.redirected) return '请求发生了跳转';
  if (e.pending && !e.status) return '正在等待响应';
  if (e.status && ![200,206].includes(e.status)) return `网页请求返回 HTTP ${e.status}`;
  if (e.method && e.method !== 'GET') return '导入文件需要 GET 请求';
  if (['script','stylesheet','font','iframe','object','beacon'].includes(e.type)) return '网页加载的依赖文件';
  if (e.crossFrame) return '内嵌页跨站或来源不明';
  if (addressPolicy === 'never') return {localSkip:true,reason:addressReason(e.url)};
  if (normalizeUrl(page.tab.url) === normalizeUrl(e.url)) return '当前网页地址';
  if (!resource) {
    if (isFragment(new URL(e.url)) || /^(?:audio|video)\/(?:mp2t|iso\.segment)$/.test(e.mime || '')) return '单个媒体分段';
    return '未找到独立的公开文件';
  }
  if (!e.method) return '历史记录缺少请求方法。';
  // 原生播放器可能一直缓冲；只给已知总长度的 200 或媒体范围响应发放候选，导入另核全长。
  const buffering = e.type === 'media' && e.status === 200 && !!e.totalBytes;
  if (e.pending && !buffering && !(e.range && (/^(audio|video)\//.test(e.mime || '') || e.type === 'media'))) return '文件仍在传输';
  if (e.status !== 200 && e.status !== 206) return '缺少响应状态码';
  if (resource.info.kind === 'data' || /^(?:application\/(?:json|xml|problem\+json)|text\/(?:html|xml|event-stream))$/.test(e.mime || '')) return '接口返回了数据或页面';
  const binaryMedia = ['audio','video'].includes(resource.info.kind) && resource.info.format !== 'auto'
    && /^(?:application|binary)\/octet-stream$/.test(e.mime || '');
  if (['fetch','xmlhttprequest'].includes(e.type) && !binaryMedia && !knownFileMime(e.mime || '')) return '接口未注明文件类型';
  if ((e.range || e.status === 206) && !['video','audio','media'].includes(resource.info.kind)) return '只观察到部分响应';
  if (e.bytes === 0) return '响应为空';
}

export interface NetworkRecord {
  id: string;
  routeGroup: number;
  addressGroup: number;
  localSkip?: boolean;
  site: string;
  route?: string;
  method?: string;
  kind: string;
  api: boolean;
  sameOrigin: boolean;
  frame: 'main' | 'child';
  from: 'live' | 'timing';
  at: number;
  status?: number;
  error?: string;
  pending?: boolean;
  durationMs?: number;
  firstByteMs?: number;
  bytes?: number;
  totalBytes?: number;
  range?: boolean;
  mime?: string;
  format?: string;
  cached?: boolean;
  allowOrigin?: RequestSample['allowOrigin'];
  reason?: string;
  candidate?: Resource;
}

/** 归约后仅允许可导入候选在宿主保有原地址。其他请求只保留去标识化的诊断信息。 */
export function networkRecords(samples: RequestSample[], page: ResourcePage, refused?: Set<string>, ids?: string[]) {
  const origin = new URL(page.tab.url).origin;
  const groups = new Map<string,number>();
  // 按本批请求的地址分组，含参数，去掉片段。
  const addresses = new Map<string,number>();
  const candidates = new Map<string,Resource>();
  const result: NetworkRecord[] = [];
  for (const [index,sample] of samples.entries()) {
    const {url,from,at,type,frame} = sample;
    const access = pageAccess(url);
    if (access.kind !== 'page') continue;
    const u = new URL(url);
    const method = methods.includes(sample.method || '') ? sample.method : undefined;
    const mime = sample.mime?.toLowerCase().split(';')[0].trim() || '';
    const native = type === 'media' || type === 'audio' || type === 'video';
    const format = identify({from:'network',url,mime,at,bytes:sample.bytes,native,status:sample.status,
      kind:type === 'audio' || type === 'video' ? type : undefined},page);
    const kind = classify(type,mime,format?.info.kind ?? resourceKind(u.pathname,mime));
    const key = `${method || '?'} ${u.origin}${u.pathname}`;
    if (!groups.has(key)) groups.set(key,groups.size+1);
    const requestUrl = normalizeUrl(url);
    if (!addresses.has(requestUrl)) addresses.set(requestUrl,addresses.size+1);
    const restrictionInfo = restriction({...sample,mime},format,page,access.network);
    const {reason,localSkip} = typeof restrictionInfo === 'object' ? restrictionInfo : {reason:restrictionInfo,localSkip:undefined};
    // 实时的请求方式、跳转和失败信息优先于扫描器从后缀做出的推断。
    if (reason && (from === 'live' || sample.redirected || (sample.status ?? 0) >= 400)) refused?.add(requestUrl);
    let candidate: Resource | undefined;
    if (!reason && format) {
      const address = `${sample.childDocumentId ?? frame} ${format.urls[0].href}`;
      candidate = candidates.get(address) ?? format;
      if (sample.childDocumentId) candidate.childDocumentId = sample.childDocumentId;
      if (sample.range || sample.status === 206) candidate.info.range = true;
      if (sample.totalBytes != null) candidate.info.totalBytes = sample.totalBytes;
      candidates.set(address,candidate);
    }
    const site = resourceSite(access.site);
    // 同一个只追加的观察窗口内，pending → 完成仍用原来的不透明编号。
    const id = ids?.[index] ?? `request:${uid()}`;
    if (ids) ids[index] = id;
    result.push({id,routeGroup:groups.get(key)!,addressGroup:addresses.get(requestUrl)!,localSkip:localSkip || undefined,site,route:routeLabel(u.pathname),kind,method,
      format:format?.info.format ?? resourceFormat(u.pathname,mime),
      api:['fetch','xmlhttprequest','beacon'].includes(type),sameOrigin:u.origin === origin,
      frame,from,at,status:sample.status || undefined,error:sample.error,pending:sample.pending || undefined,
      durationMs:sample.durationMs,firstByteMs:sample.firstByteMs,bytes:sample.bytes,totalBytes:sample.totalBytes,
      range:sample.range || sample.status === 206 || undefined,mime:knownFileMime(mime) || commonMime.test(mime) ? mime : undefined,
      cached:sample.cached,allowOrigin:sample.allowOrigin,reason,candidate});
  }
  return result;
}

export function failed(r: NetworkRecord) { return !!r.error || (r.status ?? 0) >= 400; }

export function diagnostics(r: NetworkRecord) {
  const tips: string[] = [];
  const status = r.status || 0;
  if (r.error) tips.push('浏览器报告网络错误。');
  if (r.pending) tips.push('记录时请求仍在进行。');
  if (status >= 500) tips.push(`服务端返回 HTTP ${status}。`);
  if (status >= 400 && status < 500) tips.push(`网页请求返回 HTTP ${status}。`);
  if (r.api && r.mime === 'text/html') tips.push('接口返回 HTML。');
  if (r.allowOrigin === 'not-seen' || r.allowOrigin === 'other') tips.push('未记录到匹配的跨域来源标记。');
  if (r.range) tips.push('部分响应。');
  if (r.firstByteMs != null && r.firstByteMs >= 1000) tips.push(`首字节耗时 ${r.firstByteMs} 毫秒。`);
  if (!status && !r.error && !r.pending) tips.push('浏览器未记录状态码。');
  return tips;
}

export const filters = {
  kind:{type:'string',enum:requestKinds}, status:{type:'string',description:'failed、pending、unknown、2xx 至 5xx，或具体状态码如 404'},
  method:{type:'string',enum:methods}, query:{type:'string',description:'站点、路由标签、文件格式、MIME 或错误类型'},
  order:{type:'string',enum:['recent','slowest','largest']}, minMs:{type:'integer',minimum:0}, minBytes:{type:'integer',minimum:0},
  sinceMs:{type:'integer',minimum:1,maximum:3600000}, offset:{type:'integer',minimum:0}, limit:{type:'integer',minimum:1,maximum:25},
};

export function queryRecords(a:Record<string,unknown>) {
  const {kind='all',order='recent',method,query=''} = a;
  if (a.status !== undefined && typeof a.status !== 'string' && typeof a.status !== 'number') throw new Error('状态码或状态类别格式有误。');
  const status = String(a.status ?? 'all').toLowerCase();
  if (typeof query !== 'string' || query.length > 96 || typeof kind !== 'string' || !requestKinds.includes(kind)
    || typeof order !== 'string' || !['recent','slowest','largest'].includes(order)
    || (method !== undefined && (typeof method !== 'string' || !methods.includes(method)))
    || !/^(?:all|failed|pending|unknown|[2-5](?:xx|\d\d))$/.test(status)) throw new Error('请求类型、方法、状态或检索词无效。');
  function number(key:string, fallback:number, max:number, min=0) {
    const n = a[key] ?? fallback;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) throw new Error('筛选参数超出范围。');
    return n;
  }
  const after = a.sinceMs === undefined ? 0 : number('sinceMs',0,3600000,1);
  const minMs=number('minMs',0,3600000), minBytes=number('minBytes',0,Number.MAX_SAFE_INTEGER);
  const offset=number('offset',0,10000), limit=number('limit',10,25,1);
  const word=query.trim().toLowerCase();
  return {offset,limit,filter:(rows:NetworkRecord[]) => {
    const now = Date.now();
    return rows.filter(r => {
      if (kind === 'media' ? !isMediaResource(r.kind) : kind === 'api' ? !r.api : kind !== 'all' && r.kind !== kind) return false;
      if ((after && r.at < now-after) || (method && r.method !== method) || (minMs && (r.durationMs ?? -1)<minMs) || (minBytes && (r.bytes ?? -1)<minBytes)) return false;
      if (word && ![r.site,r.route,r.kind,r.format,r.mime,r.error].join(' ').toLowerCase().includes(word)) return false;
      if (status === 'failed') return failed(r);
      if (status === 'pending') return !!r.pending;
      if (status === 'unknown') return !r.status && !r.error && !r.pending;
      return status === 'all' || (status.endsWith('xx') ? String(r.status).startsWith(status[0]) : String(r.status) === status);
    }).sort((x,y)=> (order === 'slowest' ? (y.durationMs ?? -1)-(x.durationMs ?? -1)
      : order === 'largest' ? (y.bytes ?? -1)-(x.bytes ?? -1) : 0) || y.at-x.at);
  }};
}
