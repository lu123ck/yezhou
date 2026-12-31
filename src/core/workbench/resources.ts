import { checkTab } from '@/core/browser/tabs';
import { visibleChild } from '@/core/browser/network';
import { fileAccess, pageAccess } from '@/core/browser/pageAccess';
import { addressReason } from '@/core/browser/publicUrl';
import { readLimited } from '@/core/browser/fetch';
import { ToolError, type Permit, type ToolContext, type ToolSpec } from '@/core/tools/types';
import type { ToolUiData } from '@/shared/types';
import { addressSummary, maskedAddress, noFileRequest, resourceAddress, withAddresses } from './resourceAddress';
import { uid } from '@/core/util/id';
import { normalizeUrl } from '@/core/util/text';
import { checkModelTool } from '@/shared/settings';
import { playbackActive, type Playback } from '@/shared/playback';
import { discoverResources, hasProtectedMedia, identify, isFragment, isMediaResource, resourceSite, type Resource, type ResourceInfo, type ResourceIssue, type ResourcePage } from './discover';
import { detectMediaFormat } from './mediaFormat';
import { canDiagnose, networkTools } from './networkTools';
import type { NetworkRecord } from './networkRecords';
import type { DomSession } from './domSession';
import { extension, fileName, type Workspace } from './files';
import { IMPORT_LIMIT, MB } from './protocol';
import { parseCaptions, renderTranscript } from './subtitles';
import { FileResponseError, publicResource, transfer } from './transfer';
import { inspectVod, vodAddress } from './vod';

const categories = ['media','video','audio','subtitle','manifest','document','data','image','attachment','all'];
const unavailable = '来源无效。本轮资源编号、用户提供的公开文件链接和搜索结果可用。';
const expired = '原网页或资源已变化。';
const number = (n: unknown, fallback: number, max: number) => {
  if (n === undefined) return fallback;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > max) throw new Error('分页参数或标签页编号无效。');
  return n;
};

function mediaSummary(rows:NetworkRecord[]) {
  if (!rows.length) return;
  return {
    count:rows.length, addresses:new Set(rows.map(r=>r.addressGroup)).size,
    localSkips:rows.filter(r=>r.localSkip).length, unknownStatus:rows.filter(r=>!r.status && !r.error).length,
    recent:[...rows].sort((a,b)=>b.at-a.at).slice(0,6).map(({addressGroup,kind,format,method,status,range,reason})=>
      ({addressGroup,kind,format,method,status,range,reason})),
  };
}

function missingMediaHint(filter:string, mode:'timing'|'live'|undefined, rows:NetworkRecord[], issues:ResourceIssue[],
  playback:Playback|undefined, summary:ReturnType<typeof mediaSummary>) {
  const current = issues.filter(i=>i.current);
  if (current.length === 1) {
    const {status,reason} = current[0];
    return `正在播放的来源${status && !reason.includes(`HTTP ${status}`) ? `（网页 HTTP ${status}）` : ''}：${reason}`;
  }
  if (current.length > 1) return '有多个播放器在播放。';
  if (filter) return '关键词匹配数为 0。';
  const player = issues.find(i=>i.player != null);
  const signal = playback?.detached?.length ? '脚本播放器正在播放。' : playback?.state === 'playing' ? '网页报告正在播放。'
    : playback?.audible ? '这个标签页最近有声音。' : '';
  if (signal && player) return `${signal}${player.reason}`;
  if (rows.length === 1 && rows[0].reason) {
    const row = rows[0];
    const status = row.status && !row.reason?.includes(`HTTP ${row.status}`) ? `（HTTP ${row.status}）` : '';
    return `${signal}${row.from==='timing' ? '一条历史记录' : '一条相关请求'}${status}：${row.reason}`;
  }
  if (summary && rows.length > 1) {
    const sameReason = summary.localSkips === rows.length && rows.every(r=>r.reason===rows[0].reason);
    const local = sameReason ? `页舟本地跳过全部记录：${rows[0].reason?.replace(/^页舟/,'')}` : summary.localSkips ? `页舟在本机跳过 ${summary.localSkips} 条。` : '';
    return `${signal}${rows.length} 条${mode==='timing' ? '相关历史记录' : '相关请求'}涉及 ${summary.addresses} 个地址。${local}`;
  }
  if (signal) return `${signal}没找到当前播放的公开原件。`;
  if (player) return player.reason;
  if (mode === 'live') return '观察期间没有匹配的媒体请求。';
  return issues[0]?.reason ?? '没找到可单独导入的媒体原件。';
}

async function loadManifest(url: URL, signal: AbortSignal) {
  const source = vodAddress(publicResource(url.href).href);
  try {
    const response = await fetch(source.href, { signal:AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', cache:'no-store' });
    if (response.status !== 200 || response.redirected || !response.body || response.headers.has('content-range')
      || /html/i.test(response.headers.get('content-type') ?? '') || Number(response.headers.get('content-length')) > MB) {
      await response.body?.cancel(); throw new Error();
    }
    return new TextDecoder('utf-8',{ fatal:true }).decode(await readLimited(response.body,MB));
  } catch {
    signal.throwIfAborted();
    throw new Error('点播清单读取失败（上限 1 MB）。');
  }
}

// 不把错误响应、碎片或明显不匹配的格式作为可下载的成品，音视频具体轨道仍由 ffprobe 核实。
export async function checkResource(data: Blob, name: string) {
  const head = new Uint8Array(await data.slice(0,65536).arrayBuffer());
  const text = new TextDecoder('latin1').decode(head);
  const ext = extension(name);
  if (!head.length || /^(MZ|\x7fELF|#!)/.test(text)) throw new Error('文件为空或格式不符。');
  const iso = ['mp4','mov','m4a','m4b','m4v','m4s','3gp','3g2'].includes(ext);
  if (iso && /(?:pssh|encv|enca|tenc|sinf)/.test(text)) throw new Error('文件含媒体保护标记，已停止导入。');
  const matches = iso ? /^.{4}(?:ftyp|moov|wide|free|mdat)/s.test(text)
    : ['mkv','webm','mka'].includes(ext) ? head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
    : ext === 'ts' ? head[0] === 0x47 && head[188] === 0x47
    : ['mp3','mp2','aac'].includes(ext) ? text.startsWith('ID3') || (head[0] === 255 && (head[1] & 224) === 224)
    : ext === 'wav' ? /^(?:RIFF|RF64).{4}WAVE/s.test(text)
    : ext === 'avi' ? /^RIFF.{4}AVI /s.test(text)
    : ['aif','aiff'].includes(ext) ? /^FORM.{4}AIF[FC]/s.test(text)
    : ['asf','wmv','wma'].includes(ext) ? [0x30,0x26,0xb2,0x75,0x8e,0x66,0xcf,0x11,0xa6,0xd9,0x00,0xaa,0x00,0x62,0xce,0x6c].every((b,i)=>head[i]===b)
    : ext === 'ac3' ? head[0] === 0x0b && head[1] === 0x77
    : ext === 'flac' ? text.startsWith('fLaC') : ['ogg','oga','ogv','opus'].includes(ext) ? text.startsWith('OggS')
    : ext === 'flv' ? text.startsWith('FLV') : ['mpg','mpeg'].includes(ext) ? text.startsWith('\0\0\x01')
    : ext === 'pdf' ? text.slice(0,1024).includes('%PDF-') : ['docx','xlsx','pptx'].includes(ext) ? text.startsWith('PK\x03\x04')
    : ext === 'png' ? head[0] === 137 && text.slice(1,4) === 'PNG' : ['jpg','jpeg'].includes(ext) ? head[0] === 255 && head[1] === 216
    : ext === 'webp' ? /^RIFF.{4}WEBP/s.test(text) : ext === 'gif' ? text.startsWith('GIF8') : ext === 'bmp' ? text.startsWith('BM') : true;
  if (!matches) throw new Error('文件头与扩展名不符，已停止导入。');
}

// 每次问答单独的能力表。URL、原始字幕与文档身份只存在于宿主，查询结果仅包含展示信息和随机编号。
export function resourceTools(ctx: ToolContext, pages: boolean, permit: Permit, work: Workspace,
  assets: Map<string,{url:string;session:DomSession}>) {
  const records = new Map<string, Resource>();
  const handles = new WeakMap<Resource,string>();
  const scans = new Map<number, Awaited<ReturnType<typeof discoverResources>>>();
  const manifests = new Map<string,Promise<Resource[]>>();
  const permissions = new Map<string,Promise<void>>();
  const imports = new Map<string, {name:string; data:WeakRef<Blob>}>();
  const disabled = ctx.settings.tools.disabled;
  const canList = pages && !disabled.includes('list_links');
  const onlyAddress = !!ctx.resourceLookup;
  const noDownload = onlyAddress || noFileRequest(ctx.requestText);
  const canFetch = !noDownload && !ctx.liveOnly && !disabled.includes('fetch_url');
  function showSources<T extends ToolUiData>(ui:T, sources:string[], issue?:ResourceIssue) {
    const rows = sources.map(source=>{
      const resource = records.get(source);
      return resource && resourceAddress(resource);
    });
    if (issue) rows.unshift(maskedAddress(issue));
    if (ui.kind==='list' && onlyAddress) ui.addressOnly = true;
    return withAddresses(ui,rows);
  }
  function describe(resource: Resource) {
    let source = handles.get(resource);
    if (!source) {
      if (records.size >= 1000) throw new Error('本轮已达到 1000 个资源的上限。');
      source = `resource:${uid()}`;
      handles.set(resource,source); records.set(source,resource);
    }
    return { source, ...resource.info };
  }
  function retire(r:Resource) {
    const key=handles.get(r);
    if (key) records.delete(key);
    handles.delete(r);
  }
  function invalidate(page: ResourcePage) {
    for (const r of records.values()) if (r.page?.documentId === page.documentId) retire(r);
    for (const key of manifests.keys()) if (key.startsWith(`manifest:${page.documentId}:`)) manifests.delete(key);
    scans.delete(page.tab.tabId);
  }
  const network = canDiagnose(ctx,pages) ? networkTools(ctx,permit,describe,invalidate,retire) : undefined;
  function afterAction(page:ResourcePage) {
    // 动作可能在同一文档切换曲目或换掉列表。保留本次观察，重新发现播放器和链接。
    invalidate(page);
    for (const row of network?.latest(page.tab.tabId)?.records ?? []) {
      if (!row.candidate) continue;
      delete row.candidate.info.current;
      delete row.candidate.info.player;
    }
  }
  // 标签页地址与资源编号共用网页读取授权。
  function checkAddresses(urls: URL[], attachment = false) {
    if (!urls.length) return;
    if (urls.some(u=>fileAccess(u,attachment) === 'never')) throw new Error('地址可能含有凭据或操作参数，已跳过。');
    const addresses = new Set(urls.map(u => u.href));
    const matches = [...ctx.contextTabs,...ctx.discoveredTabs.values()]
      .some(tab => tab.url && addresses.has(normalizeUrl(tab.url)) && pageAccess(tab.url).network !== 'auto');
    if (matches) throw new Error('该网页地址受限。');
  }
  async function check(page?: ResourcePage, info?: ResourceInfo, remote = true) {
    ctx.signal.throwIfAborted();
    const latest = await checkModelTool(ctx.settings, 'stage_file');
    const off = (key: typeof disabled[number]) => disabled.includes(key) || latest.tools.disabled.includes(key);
    if (remote && (noDownload || ctx.liveOnly)) throw new Error('本次只读取现有页面，未请求远程文件。');
    if (latest.tools.approvalMode !== ctx.settings.tools.approvalMode) throw new Error('工具确认方式已变化。');
    if (remote && off('fetch_url')) throw new Error('「读取网址」已关闭。');
    if (page) {
      const { tab, documentId } = page;
      if (!canList || off('list_links') || (!ctx.contextTabs.some(t => t.tabId === tab.tabId) && off('list_tabs'))
        || (info?.kind === 'image' && off('list_images')) || (info?.kind === 'subtitle' && off('read_content'))) {
        throw new Error('网页资源阅读设置已变化，操作已停止。');
      }
      if (ctx.targets?.get(tab.tabId)?.target?.documentId !== documentId) throw new Error(expired);
      ctx.targets.assertUnchanged(tab.tabId);
      await checkTab(tab,ctx.signal);
      ctx.targets.assertUnchanged(tab.tabId);
    }
    ctx.signal.throwIfAborted();
    return latest;
  }
  function sourceFor(source: string): Resource {
    const saved = records.get(source);
    if (saved) return saved;
    const asset = assets.get(source);
    if (asset && !asset.session.active) throw new Error(expired);
    const raw = asset?.url ?? (ctx.urls.has(normalizeUrl(source)) ? source : undefined);
    if (!raw) throw new Error(unavailable);
    const direct = !!asset || !!ctx.requestText?.includes(source);
    const url = publicResource(raw,direct);
    const page = asset && { tab:asset.session.tab, documentId:asset.session.documentId };
    const found = identify({ from:'link', url:url.href },page);
    if (found) return found;
    if (isFragment(url)) throw new Error('来源为单个媒体分段。');
    return { page, urls:[url], info:{ from:'link', kind:'data', format:'', site:url.hostname } };
  }
  async function approve(key: string, title: string, detail: string, resource: Resource) {
    const refused = permissions.get(key);
    if (refused) return refused;
    const warning = resource.page && resource.urls.some(u=>fileAccess(u,resource.info.from==='link') === 'confirm') ? '地址含不明参数或私人路径，请确认这是可公开获取的文件。'
      : resource.info.methodUnknown ? '早期加载记录没有请求方法。请确认这是可通过 GET 获取的公开文件。' : '';
    const pending = warning ? ctx.approve(title,`${detail}\n${warning}`).then(ok=>{
      if (ok !== true) throw new Error('用户已拒绝。');
    }) : permit(ctx,'action',title,detail);
    permissions.set(key,pending);
    await pending;
    // 记住拒绝，不用一次允许替后续请求授权。
    permissions.delete(key);
  }
  async function checkSource(resource:Resource) {
    const {page,childDocumentId,urls}=resource;
    if (!page) return;
    const handle=handles.get(resource);
    await network?.sync(page.tab.tabId);
    if (handle && !records.has(handle)) throw new Error(expired);
    if (childDocumentId && !await visibleChild(page.tab,childDocumentId)) throw new Error(expired);
    if (network && (await Promise.all(urls.map(url=>network.blocked(page,url)))).some(Boolean)) {
      throw new Error('请求未通过公开文件检查，已跳过导入。');
    }
  }
  async function checkMedia({page,info,urls}:Resource, unique?:string) {
    if (!page || !isMediaResource(info.kind)) return;
    const playback = info.current && info.player != null ? {player:info.player,href:urls[0].href,...(unique && {unique})} : undefined;
    if (await hasProtectedMedia(page,ctx.signal,playback)) throw new Error('检测到受保护播放器，已停止导入。');
  }
  async function inspect(source: string) {
    const resource = sourceFor(source);
    const { page, info, urls } = resource;
    if (info.kind !== 'manifest') throw new Error('资源类型与 m3u8 或 MPD 清单不符。');
    checkAddresses(urls);
    const [url] = urls;
    const verify = () => check(page, info);
    await checkSource(resource);
    await verify();
    const key = `manifest:${page?.documentId ?? ''}:${url.href}`;
    if (!manifests.has(key)) manifests.set(key, (async () => {
      await approve(key, '读取公开点播清单？', `${url.origin}\n页舟将读取清单和同源子清单，列出可选的音轨和画面。`,resource);
      await verify();
      await checkMedia(resource);
      const load = async (child: URL) => {
        if (child.origin !== url.origin) throw new Error('子清单需要与主清单同源。');
        checkAddresses([child]);
        await checkSource({...resource,urls:[child]});
        await verify();
        return loadManifest(child,ctx.signal);
      };
      const tracks = await inspectVod(url, await load(url), info.format === 'mpd' ? 'dash' : 'hls', load);
      await verify();
      return tracks.map(({ segments, ...metadata }): Resource => ({ urls:segments, page, childDocumentId:resource.childDocumentId,
        info:{ ...metadata, from:'playlist', site:resourceSite(url.hostname), player:info.player, parts:segments.length } }));
    })());
    const tracks = await manifests.get(key)!;
    const latest = await verify();
    const captions = !disabled.includes('read_content') && !latest.tools.disabled.includes('read_content');
    return tracks.filter(t => t.info.kind !== 'subtitle' || captions).map(describe);
  }
  async function scanPage(target:ResourcePage, images:boolean, captions:boolean) {
    const scan = await discoverResources(target,images,captions,ctx.signal,onlyAddress);
    const documentUrl = normalizeUrl(target.tab.url);
    const excluded = await Promise.all(scan.resources.map(async r=>{
      const url = r.urls[0];
      if (!url) return;
      if (documentUrl === url.href) return '该地址指向当前网页。';
      if (fileAccess(url,r.info.from==='link') === 'never') return addressReason(url.href);
      if (await network?.blocked(target,url)) return '请求未通过文件检查，已跳过。';
    }));
    if (!excluded.some(Boolean)) return scan;
    const issues:ResourceIssue[] = [...(scan.issues ?? [])];
    const resources = scan.resources.filter((r,i)=>{
      const reason = excluded[i];
      if (!reason) return true;
      const {kind,player,current,status,site,format,bytes} = r.info;
      issues.push({kind:kind === 'combined' ? 'media' : kind,player,current,status,reason,localSkip:true,
        ...(r.info.from==='link' && (kind==='document' || kind==='data') && {attachment:true}),
        ...(current && {site,format,bytes})});
      return false;
    });
    return {...scan,resources,issues};
  }
  const manifestOnly = '网页读取已关闭。source 支持本轮提供或搜索到的公开点播清单。';
  const singleLookup = onlyAddress && ctx.resourceLookup!=='list';
  const defaultTab = (singleLookup || ctx.pageAttachment) && ctx.contextTabs.length===1 && ctx.contextTabs[0].tabId===ctx.activeTabId;
  const list: ToolSpec = {
    name:'list_resources', label:onlyAddress ? '查看资源地址' : '查找网页资源', addressOnly:onlyAddress,
    description: !canList ? manifestOnly : onlyAddress ? '当前网页的资源地址。公开链接显示在工具卡里。' : '查找网页资源，默认 media。current 标记正在播放的直接来源，currentUnavailable 表示当前来源缺失。observed.related 为同批记录汇总，range 为部分响应。format=auto 在导入时识别格式。source 为文件或清单的资源编号。公开地址仅在本机侧栏显示。',
    brief:!canList ? manifestOnly : onlyAddress ? '查找当前页资源地址，公开链接显示在侧栏。' : '查找播放器、字幕和公开资源。source 支持展开清单。',
    parameters:{ type:'object', additionalProperties:false, properties:{
      tabId:defaultTab ? {type:'integer',description:'省略或传 0 指当前页'} : {type:'integer'},
      kind:{type:'string',enum:ctx.resourceLookup==='current' ? ['media','audio','video'] : categories},
      ...(!singleLookup && {offset:{type:'integer',minimum:0}, limit:{type:'integer',minimum:1,maximum:30},
        query:{type:'string',description:'站点、名称、语言或格式'}, refresh:{type:'boolean',description:'网页加载新资源后重新检查；本页旧资源及轨道编号失效'}}),
      ...(!onlyAddress && {source:{type:'string',description:'仅展开清单时传该编号或本轮提供的公开清单 URL，其他参数省略'}}),
    } },
    async execute(a) {
      if (a.source !== undefined) {
        if (onlyAddress) throw new Error('本轮只查看资源地址。');
        if (typeof a.source !== 'string' || Object.keys(a).length !== 1) throw new Error('清单查询只接受 source。');
        const tracks = await inspect(a.source);
        return { text:JSON.stringify({ tracks }), ui:{kind:'list', count:tracks.length, noun:'条轨道'} };
      }
      const focused = ctx.resourceLookup==='current';
      const kind = a.kind==='audio' || a.kind==='video' ? a.kind : 'media';
      const tabId = defaultTab && a.tabId===0 ? ctx.activeTabId : a.tabId;
      const data = await listPage(focused ? {kind,tabId} : {kind:ctx.pageAttachment ? 'attachment' : onlyAddress ? 'all' : 'media',...a,tabId});
      if (focused || (ctx.resourceLookup==='auto' && !a.query && !a.offset && ['audio','video','media','all'].includes(a.kind ?? 'media')
        && (data.players.some(p=>p.playing) || data.currentUnavailable || data.currentIssue))) return currentAddress(data,kind);
      const shown = data.currentOutsideFilter ? [data.currentOutsideFilter] : data.items;
      const sources = shown.filter(r=>!data.currentUnavailable || !isMediaResource(r.kind)).map(r=>r.source);
      const ui = showSources({kind:'list',count:data.items.length,noun:'个候选资源',note:data.hint},sources,data.currentIssue);
      const addressesInPanel=addressSummary(ui);
      if (onlyAddress) {
        const {hint,total,nextOffset}=data;
        return {text:JSON.stringify({addressesInPanel,hint,total,nextOffset}),ui};
      }
      return {text:JSON.stringify({...data,addressesInPanel}),ui};
    },
  };
  // 从 list_links 查到的文件也必须匹配原文档的真实链接。复用同一份扫描结果和撤销机制。
  async function linkedFiles(tabId:number,urls:string[]) {
    const selected = new Set(urls.map(normalizeUrl));
    const data = await listPage({tabId,kind:'attachment'},selected);
    const result = new Map<string,{source:string;label?:string;format:string}>();
    for (const {source,label,format} of data.items) {
      const url = records.get(source)?.urls[0];
      if (url) result.set(url.href,{source,label,format});
    }
    return result;
  }
  async function listPage(a:Record<string,any>, selected?:Set<string>) {
    if (!canList) throw new Error('本轮未启用网页读取或「列出链接与文件」。');
    const id = number(a.tabId, ctx.activeTabId ?? -1, Number.MAX_SAFE_INTEGER);
    const tab = ctx.contextTabs.find(t => t.tabId === id) ?? ctx.discoveredTabs.get(id);
    const target = ctx.targets?.get(id)?.target;
    if (!tab || !target || target.tab.url !== tab.url) throw new Error('没有这个网页的记录。');
    const kind = a.kind ?? (ctx.pageAttachment ? 'attachment' : 'media'), offset = number(a.offset,0,10000), limit = number(a.limit,16,30);
    if (!categories.includes(kind) || !limit || (a.query != null && (typeof a.query !== 'string' || a.query.length > 100))) throw new Error('资源类型、关键词或每批数量无效。');
    const filter = (a.query || '').trim().toLowerCase();
    let latest = await check(target,undefined,false);
    const allowed = (key: 'list_images' | 'read_content') => !disabled.includes(key) && !latest.tools.disabled.includes(key);
    await network?.sync(id);
    if (a.refresh === true || !scans.has(id) || (onlyAddress && !offset)) {
      const captions = allowed('read_content');
      if (network && ctx.contextTabs.some(t=>t.tabId===id)) await network.authorize(tab);
      else await permit(ctx, 'read', '查看本页公开资源？', `${new URL(tab.url).hostname}\n列出文件类型、名称、站点和播放器信息${captions ? '，在本机暂存已加载的字幕' : ''}。`);
      latest = await check(target,undefined,false);
      const scan = await scanPage(target,allowed('list_images'),captions && allowed('read_content'));
      latest = await check(target,undefined,false);
      // 重新扫描后清除旧轨道和分段引用。
      if (a.refresh === true) {
        if (network?.hasWatch(id)) afterAction(target);
        else { invalidate(target); network?.clear(id); }
      }
      scans.set(id,scan);
    }
    const scan = scans.get(id)!;
    let observed = network?.latest(id);
    const wantsMedia = ['media','audio','video'].includes(kind) || (kind==='all' && ctx.resourceLookup==='auto');
    const relevant = (k:string) => (kind === 'all' || k === kind || (kind === 'media' && isMediaResource(k))
      || (kind==='attachment' && (k==='document' || k==='data')))
      && (k !== 'image' || allowed('list_images')) && (k !== 'subtitle' || allowed('read_content'));
    const matchKind = (r:Resource) => relevant(r.info.kind) && (kind!=='attachment' || r.info.from==='link')
      && (!selected || selected.has(r.urls[0]?.href));
    const currentExcluded = scan.issues?.some(i=>i.current && i.localSkip && relevant(i.kind));
    // 先回查已保留的记录，不为一次列举阻塞模型，也不把重播交给用户。
    if (network && !observed && wantsMedia && !offset && !scan.protectedPage && !scan.mediaUnchecked && !currentExcluded
      && canFetch && !latest.tools.disabled.includes('fetch_url') && !scan.resources.some(matchKind)
      && ctx.contextTabs.some(t=>t.tabId===id) && typeof globalThis.chrome?.scripting?.executeScript==='function') {
      observed=(await network.collect(tab,0)).data;
      latest=await check(target,undefined,false);
      scans.set(id,scan);
    }
    const protectedPage = scan.protectedPage || !!observed?.protectedPage;
    const unchecked = scan.mediaUnchecked || observed?.mediaUnchecked;
    const resources = new Map<string,Resource>();
    for (const r of scan.resources) {
      const key = r.urls[0]?.href ?? `cues:${resources.size}`;
      // 同址资源优先保留播放器绑定，独立 GET 移除时间片段（如 #t=5）。
      if (!resources.get(key)?.info.current) resources.set(key,r);
    }
    for (const row of observed?.records ?? []) if (row.candidate && canFetch && !latest.tools.disabled.includes('fetch_url')) {
      const r = row.candidate, key = r.urls[0].href;
      const existing = resources.get(key);
      if (existing?.info.from==='link' && (existing.info.kind==='document' || existing.info.kind==='data')) {
        existing.info.totalBytes = r.info.totalBytes ?? existing.info.totalBytes;
        continue;
      }
      if (existing?.info.from === 'network' && !existing.childDocumentId) continue;
      if (r.info.current && (existing?.info.player!==r.info.player || !existing?.info.current)) retire(r);
      if (!existing) {
        delete r.info.current;
        delete r.info.player;
      }
      if (existing && existing !== r) {
        const {player,label,language,current} = existing.info;
        const kind = r.info.kind === 'media' || (current && existing.info.kind==='audio' && r.info.kind==='video'
          && (!row.mime || row.mime.endsWith('/octet-stream'))) ? existing.info.kind : r.info.kind;
        r.info = {...r.info,kind,player,label,language,current};
      }
      resources.set(key,r);
    }
    const candidates = Array.from(resources.values()).filter(r => matchKind(r) && (!(protectedPage || unchecked) || !isMediaResource(r.info.kind)));
    const matches = !filter ? candidates : candidates.filter(r=>[r.info.label,r.info.language,r.info.site,r.info.format].join(' ').toLowerCase().includes(filter));
    if (wantsMedia) matches.sort((a,b)=>Number(!!b.info.current)-Number(!!a.info.current));
    const items = matches.slice(offset,offset+(selected?.size ?? limit)).map(describe);
    // 只汇总目标类型的过滤结果。
    const issues = (scan.issues ?? []).filter(i=>relevant(i.kind) && (kind!=='attachment' || i.attachment));
    const playback = (wantsMedia || kind==='all') && scan.playback ? {...scan.playback} : undefined;
    if (playback && !allowed('read_content')) { delete playback.title; delete playback.artist; }
    const hasSignal = playbackActive(playback);
    const currentUnavailable = wantsMedia && (issues.some(i=>i.current) || hasSignal) && !candidates.some(r=>r.info.current);
    const activeIssues = currentUnavailable ? issues.filter(i=>i.current) : [];
    const currentIssue = activeIssues.length === 1 && !protectedPage && !unchecked ? activeIssues[0] : undefined;
    const outside = wantsMedia && filter && !matches.length ? candidates.filter(r=>r.info.current) : [];
    const currentOutsideFilter = outside.length === 1 ? describe(outside[0]) : undefined;
    const rows = observed?.records.filter(r=>relevant(r.kind) && isMediaResource(r.kind)) ?? [];
    const related = wantsMedia && (currentUnavailable || !matches.length) ? mediaSummary(rows) : undefined;
    const reasons = new Set<string>();
    if (wantsMedia && !matches.length) for (const issue of scan.issues ?? []) if (issue.kind==='page') reasons.add(issue.reason);
    for (const issue of issues) if (issue.player != null) reasons.add(`播放器 ${issue.player}：${issue.reason}`);
    for (const row of rows) if (row.reason) reasons.add(row.reason);
    for (const issue of issues) if (issue.player == null) reasons.add(issue.reason);
    const hint = kind==='attachment' && !matches.length && issues.length ? issues[0].reason
      : protectedPage && wantsMedia ? '播放器中的媒体受保护。' : unchecked && wantsMedia ? '播放器保护状态未知，已跳过媒体。'
      : !onlyAddress && (!canFetch || latest.tools.disabled.includes('fetch_url')) ? '远程文件读取已关闭。'
      : currentOutsideFilter ? '已在筛选范围外找到正在播放的来源。'
      : currentUnavailable || (!matches.length && wantsMedia) ? missingMediaHint(filter,observed?.mode,rows,issues,playback,related) : undefined;
    const coverage = [...(scan.coverage ?? [])];
    if (observed?.partial) coverage.push('部分请求记录缺失。');
    if (wantsMedia && scan.detachedUnavailable && !scan.players.length) coverage.push('本页未关联到脚本播放器。');
    const attachmentUncertain = kind==='attachment' && (scan.truncatedLinks || issues.length>0) || undefined;
    return {tabId:id,playback,players:scan.players,morePlayers:scan.morePlayers,items,total:matches.length,attachmentUncertain,partial:scan.partial || !!observed?.partial,hint,
      currentOutsideFilter,currentIssue,currentUnavailable:currentUnavailable || undefined,coverage:coverage.length ? coverage : undefined,
      observed:observed && {mode:observed.mode,requests:observed.records.length,related},reasons:[...reasons].slice(0,6),
      nextOffset:offset+limit < matches.length ? offset+limit : null};
  }
  async function importResource(source: string, name: string, unique?:string) {
    const resource = sourceFor(source);
    // 导入期间实时观察可能继续更新候选；原播放器和原地址以用户确认前这份快照为准。
    const binding = {...resource, info:{...resource.info}};
    if (unique && unique!=='attachment' && (!binding.info.current || binding.info.player == null)) throw new Error(expired);
    const { page, info, urls, cues } = binding;
    const attachment = info.from==='link' && (info.kind==='document' || info.kind==='data');
    if (unique==='attachment' && !attachment) throw new Error(expired);
    checkAddresses(urls,attachment);
    if (info.kind === 'manifest') throw new Error('当前编号对应点播清单，导入对象为具体轨道。');
    const asset = assets.get(source);
    const verify = async () => {
      await check(page,info,!cues);
      if (asset && !asset.session.active) throw new Error(expired);
    };
    await verify();
    const format = extension(name);
    if (format === 'auto' && info.format !== 'auto') throw new Error('.auto 仅匹配格式标为 auto 的媒体。');
    if (info.format && info.format !== 'auto' && format !== info.format && !(['jpeg','jpg'].includes(format) && ['jpeg','jpg'].includes(info.format))) {
      throw new Error(`原件扩展名为 .${info.format}。`);
    }
    if (cues) {
      if (info.partial) throw new Error('字幕超出读取上限，现有片段不完整。');
      const transcript = parseCaptions(JSON.stringify({segments:cues}));
      return { name, data:new Blob([renderTranscript(transcript,'vtt')], {type:'text/vtt'}) };
    }
    const key = `file:${urls.map(u => u.href).join('\n')}`;
    const previous = imports.get(key);
    if (previous && work.list().some(f => f.name === previous.name)
      && work.take([previous.name],IMPORT_LIMIT)[0].data === previous.data.deref()) throw new Error(`文件已导入为 ${previous.name}。`);
    const limit = Math.min(IMPORT_LIMIT,work.remaining());
    if (limit <= 0) throw new Error('工作区已满。');
    await checkSource(resource);
    const display = info.format === 'auto' ? `${name.slice(0,name.lastIndexOf('.'))}（导入后核对格式）` : name;
    const transport = urls[0].protocol==='http:' ? 'HTTP 未加密，传输中的文件可能被替换。' : '';
    await approve(key,'导入公开文件？',`${urls[0].origin}\n${display}${info.parts ? ` · ${info.parts} 个同源分段` : ''}，最多 ${Math.floor(limit / MB)} MB。\n${transport}下载时不带 Cookie。请确认你有权下载该文件。`,resource);
    await verify();
    await checkSource(resource);
    await checkMedia(binding,unique);
    const data = await transfer(urls,{limit,signal:ctx.signal,check:verify,attachment}).catch(err=>{
      if (!(err instanceof FileResponseError) || !page || !info.current || ctx.signal.aborted) throw err;
      const ui = withAddresses({kind:'workbench',files:[]},[maskedAddress(info)]);
      throw new ToolError(`页舟另行请求文件时收到 HTTP ${err.status}，导入已停止。`,undefined,ui);
    });
    if ([info.totalBytes,resource.info.totalBytes].some(size=>size != null && size !== data.size)) {
      throw new Error('文件大小与网页标明的完整长度不符，已停止导入。');
    }
    if (info.format === 'auto') {
      if (!page || !['audio','video','media'].includes(info.kind)) throw new Error('媒体来源未识别。');
      const kind = info.kind === 'audio' || info.kind === 'video' ? info.kind : 'media';
      const ext = await detectMediaFormat(data,kind);
      const base = name.slice(0,name.lastIndexOf('.'));
      name = fileName(`${base}.${ext}`,true);
      const names = new Set(work.list().map(f=>f.name));
      for (let i=2; names.has(name); i++) name = fileName(`${base.slice(0,76)}-${i}.${ext}`,true);
    }
    await checkResource(data,name);
    if (info.current) { await checkSource(resource); await checkMedia(binding,unique); }
    await verify();
    imports.set(key,{name,data:new WeakRef(data)});
    return {name,data};
  }
  // 只问地址和索取原件共用唯一性核对。重新读取此刻状态，不让关键词、分页或预载替代当前来源。
  type PageList = Awaited<ReturnType<typeof listPage>>;
  function currentSource(data:PageList,kind:string) {
    const playing=data.players.filter(p=>p.playing && (kind==='media' || kind===p.kind));
    const matches=data.items.filter(r=>r.current && r.from!=='playlist' && r.kind!=='manifest');
    if (data.morePlayers || playing.length>1) return {reason:'当前播放器不唯一或列表不全。'};
    if (playing.length===1 && matches.length===1 && playing[0].player===matches[0].player && !data.currentUnavailable) {
      return {source:matches[0].source};
    }
    return {reason:data.hint || '还没找到与当前播放内容匹配的原件。',issue:data.currentIssue};
  }
  async function currentAddress(data:PageList,kind:string) {
    const {source,reason,issue} = currentSource(data,kind);
    if (source) {
      const resource=sourceFor(source);
      await checkMedia(resource,kind);
      await check(resource.page,resource.info,false);
    }
    const ui = showSources({kind:'list',count:0,noun:'个播放地址',note:reason},source ? [source] : [],issue);
    const addressesInPanel=addressSummary(ui);
    ui.count = addressesInPanel?.copyable ?? 0;
    if (!reason && !ui.count) ui.note = '仅有来源摘要，链接已隐藏。';
    const result = ui.note || '当前播放地址已显示在「查看资源地址」卡片。';
    return {text:JSON.stringify({result,addressesInPanel}),ui};
  }
  async function resolveCurrent(source:string) {
    if (ctx.activeTabId!=null) scans.delete(ctx.activeTabId);
    if (source==='current:attachment') {
      const data=await listPage({kind:'attachment'});
      if (!data.total) throw new ToolError(data.reasons[0] || '没有找到可导入的网页附件。');
      if (data.total!==1 || data.attachmentUncertain) {
        throw new ToolError(`本页识别到 ${data.total} 份附件，当前附件未唯一匹配。`);
      }
      return data.items[0].source;
    }
    const kind=source.slice(8);
    if (!['audio','video','media'].includes(kind)) throw new Error('当前播放来源支持 current:audio、current:video、current:media。');
    const {source:match,reason,issue} = currentSource(await listPage({kind}),kind);
    if (match===undefined) {
      const ui = issue?.site ? showSources({kind:'workbench',files:[]},[],issue) : undefined;
      const context = issue?.site ? `资源站点：${issue.site}。${issue.format && issue.format!=='auto' ? `格式线索：${issue.format.toUpperCase()}。` : ''}` : '';
      throw new ToolError(reason, context || undefined,ui);
    }
    return match;
  }
  function defaultName(source:string) {
    const {info}=sourceFor(source);
    if (!info.format) throw new Error('文件类型未知，文件名缺少扩展名。');
    let stem=info.kind==='audio' ? '音频' : info.kind==='video' ? '视频' : info.kind==='subtitle' ? '字幕' : '原件';
    if (info.label && (info.kind==='document' || info.kind==='data') && extension(info.label)===info.format) {
      try { stem=fileName(info.label,true).slice(0,-info.format.length-1); } catch { /* 不用含路径或特殊字符的链接文字作文件名。 */ }
    }
    const occupied=new Set(work.list().map(f=>f.name));
    let name=`${stem}.${info.format}`;
    for (let n=2;occupied.has(name);n++) name=`${stem}-${n}.${info.format}`;
    return name;
  }
  return {list, linkedFiles, importResource, canList, canFetch, network, afterAction, resolveCurrent, defaultName, showSources};
}
