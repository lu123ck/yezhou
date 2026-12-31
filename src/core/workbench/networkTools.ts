import { checkDocument, recentRequests, sampleLimit, startRequestWatch, visibleChild, watchRequests, type RequestBatch } from '@/core/browser/network';
import { pageErrors, type PageFault } from '@/core/browser/pageErrors';
import { uid } from '@/core/util/id';
import { pageAccess } from '@/core/browser/pageAccess';
import { isPdfTab } from '@/core/pdf/address';
import { checkTab } from '@/core/browser/tabs';
import { addressKey } from '@/core/browser/tabIndex';
import type { Permit, ToolContext, ToolOutput, ToolSpec } from '@/core/tools/types';
import { loadSettings, modelToolEnabled, resolveModel } from '@/shared/settings';
import type { Settings, TabRef } from '@/shared/types';
import { pinDomTarget } from './domSession';
import { addressSummary, maskedAddress, resourceAddress, withAddresses } from './resourceAddress';
import { hasProtectedMedia, isMediaResource, type Resource, type ResourcePage } from './discover';
import { diagnostics, failed, filters, networkRecords, queryRecords, type NetworkRecord } from './networkRecords';

export const networkNames = ['observe_network','search_network','inspect_resource'];
const unavailable = '没有可观察的原网页。';
const changed = '网页、主模型或读取授权已变化。';
const expired = '请求编号已失效。';
const tabId = {type:'integer',description:'本轮页面编号，默认提问页'};
const schema = (properties:Record<string,unknown>,required:string[]=[])=>({ type:'object',additionalProperties:false,properties,required });
const notes = {
  timing:'来自浏览器近期的加载记录。',
  live:'来自观察期间的新请求。',
};

interface LiveWindow {
  target: ResourcePage;
  watch: ReturnType<typeof startRequestWatch>;
  ids: string[];
  revision: number;
  until: number;
  duration: number;
  scope: string;
  faults?: {items:PageFault[]; partial:boolean};
  ending?: Promise<void>;
}

export function canDiagnose(ctx:ToolContext, pages:boolean) {
  return pages && !ctx.comparison && !ctx.liveOnly && !!resolveModel(ctx.settings)?.model.tools && !ctx.settings.tools.disabled.includes('list_links')
    && ctx.contextTabs.some(t=>!isPdfTab(t) && pageAccess(t.url).kind === 'page');
}

interface WindowResult {
  target: ResourcePage;
  records: NetworkRecord[];
  mode: 'live' | 'timing';
  partial: boolean;
  protectedPage?: boolean;
  mediaUnchecked?: boolean;
}

function checkArgs(a:Record<string,unknown>, fields:Record<string,unknown>) {
  if (Object.keys(a).some(key=>!Object.hasOwn(fields,key))) throw new Error('请求筛选参数无效。');
}

function summary(rows:NetworkRecord[]) {
  return { addresses:new Set(rows.map(r=>r.addressGroup)).size, localSkips:rows.filter(r=>r.localSkip).length,
    failed:rows.filter(failed).length, pending:rows.filter(r=>r.pending).length,
    unknown:rows.filter(r=>!r.error && !r.pending && !r.status).length,
    slow:rows.filter(r=>(r.durationMs ?? 0)>=1000).length, ranges:rows.filter(r=>r.range).length };
}

function mediaNote(row:NetworkRecord, reason?:string) {
  const kind = row.kind==='audio' ? '音频' : row.kind==='video' ? '视频' : row.kind==='manifest' ? '播放清单' : row.kind==='subtitle' ? '字幕' : '媒体';
  const status = row.status ? `HTTP ${row.status}` : '状态未知';
  const format = row.mime ?? (row.format && row.format !== 'auto' ? `格式线索 ${row.format.toUpperCase()}` : '');
  const summary = [kind, format, row.from==='live' ? '实时' : '历史', row.method, status, row.range ? '部分响应' : row.pending && '传输中'].filter(Boolean).join(' · ');
  return `${summary}${reason ? `。${reason}` : ''}`;
}

function canStage(settings:Settings, record:NetworkRecord) {
  const off = settings.tools.disabled;
  return modelToolEnabled(settings,'stage_file') && !off.includes('fetch_url')
    && !(record.kind === 'image' && off.includes('list_images')) && !(record.kind === 'subtitle' && off.includes('read_content'));
}

/** 每轮的请求快照只存在当前侧栏内存。每个页面最多保留一批，重新观察后原编号失效。 */
export function networkTools(ctx:ToolContext, permit:Permit, describe:(r:Resource)=>{source:string}, revoke:(page:ResourcePage)=>void,
  retire:(r:Resource)=>void) {
  const windows = new Map<number,WindowResult>();
  const decisions = new Map<number,Promise<void>>();
  // 刷新列表只撤销编号，不抹掉已知的非文件请求。仅保留本轮、原文档下的地址指纹。
  const refused = new Map<string,Set<string>>();
  const live = new Map<number,LiveWindow>();
  const pinned = new Map<number,ResourcePage>();
  let waitBudget = 45000, starts = 0;
  const notify=()=>ctx.observing?.(Array.from(live.values()).filter(s=>s.watch.running).length);
  const allowed = (id:number) => ctx.contextTabs.find(t=>t.tabId===id && !isPdfTab(t));
  const checkNavigation = (id:number) => { ctx.checkNavigation?.(id);ctx.targets?.assertUnchanged(id); };
  async function check(tab:TabRef) {
    ctx.signal.throwIfAborted();
    checkNavigation(tab.tabId);
    const latest=await loadSettings();
    const before=resolveModel(ctx.settings), current=resolveModel(latest);
    if (!canDiagnose(ctx,true) || !allowed(tab.tabId) || !before || !current?.model.tools || before.provider.id !== current.provider.id
      || before.provider.baseUrl !== current.provider.baseUrl || before.model.id !== current.model.id
      || latest.tools.disabled.includes('list_links') || latest.tools.approvalMode !== ctx.settings.tools.approvalMode) throw new Error(changed);
    const live=await checkTab(tab,ctx.signal);
    if (live.incognito || live.id !== tab.tabId) throw new Error('当前目标处于隐私窗口或与原网页不符。');
    checkNavigation(tab.tabId);
    return latest;
  }
  function find(id:unknown) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id<0) throw new Error(unavailable);
    const tab=allowed(id);
    if (!tab || pageAccess(tab.url).kind !== 'page') throw new Error(unavailable);
    return tab;
  }
  function authorize(tab:TabRef, included=false) {
    const id=tab.tabId;
    if (included && !decisions.has(id)) decisions.set(id,Promise.resolve());
    if (!decisions.has(id)) decisions.set(id,permit(ctx,'read','允许本轮查看这个页面的网络请求？',
      `${tab.title}\n${pageAccess(tab.url).site}\n主模型会收到相关的公开资源信息、字幕、请求摘要和页面异常类别。请求和响应正文留在浏览器内。`));
    return decisions.get(id)!;
  }
  async function blocked(page:ResourcePage, url:URL) {
    const set=refused.get(page.documentId);
    return !!set?.size && set.has(await addressKey(url.href));
  }
  async function prepare(tab:TabRef) {
    const id=tab.tabId;
    await check(tab);
    await authorize(tab);
    await check(tab);
    let target=ctx.targets?.get(id)?.target ?? pinned.get(id);
    if (!target && !ctx.targets) target=await pinDomTarget(tab,false,ctx.signal).catch(()=>undefined);
    if (!target || target.tab.url!==tab.url || !target.documentId) throw new Error(unavailable);
    checkNavigation(id);
    pinned.set(id,target);
    return target;
  }
  function finish(session:LiveWindow) {
    if (!session.ending) {
      if (session.watch.running) waitBudget+=Math.max(0,Math.min(session.until-Date.now(),session.duration));
      session.watch.stop();
      const {tab,documentId}=session.target;
      session.ending=pageErrors(tab,documentId,session.scope,'stop',new AbortController().signal)
        .then(result=>{session.faults=result;},()=>{session.faults=undefined;});
    }
    return session.ending;
  }
  function clear(id:number) {
    const session=live.get(id);
    if (session) void finish(session);
    live.delete(id);
    windows.delete(id);
  }
  async function dispose() {
    const ending=Array.from(live.values(),finish);
    live.clear(); windows.clear(); pinned.clear(); refused.clear();
    await Promise.all(ending);
  }
  function reserve(target:ResourcePage) {
    const id=target.tab.tabId;
    clear(id);
    revoke(target);
    if (windows.size>=5) {
      const old=windows.values().next().value!;
      revoke(old.target); clear(old.target.tab.tabId);
    }
  }
  const exhausted = '已达到 45 秒观察上限。';
  async function begin(tab:TabRef, duration?:number) {
    const target=await prepare(tab);
    const id=tab.tabId, existing=live.get(id);
    if (existing?.watch.running) return existing;
    if (existing) await sync(id);
    const ms=duration ?? Math.min(waitBudget,20000);
    if (ms<1 || ms>waitBudget || starts>=12) throw new Error(exhausted);
    await checkDocument(tab,target.documentId);
    const until=Date.now()+ms;
    const watch=startRequestWatch(tab,target.documentId,ms,ctx.signal);
    const session:LiveWindow={target,watch,scope:uid(),duration:ms,until,ids:[],revision:0};
    starts++; waitBudget-=ms;
    reserve(target);
    live.set(id,session);
    windows.set(id,{target,mode:'live',partial:false,records:[]});
    // 先挂上请求监听，再装异常监听；二者就绪前不向网页发送动作。
    const ready=pageErrors(tab,target.documentId,session.scope,'start',ctx.signal,ms).catch(()=>undefined);
    notify();
    void watch.done.then(async()=>{ notify(); await ready; await finish(session); });
    try {
      session.faults=await ready;
      await check(tab);
      watch.snapshot();
      return session;
    } catch (error) { clear(id); throw error; }
  }
  async function collect(tab:TabRef, waitMs:number) {
    const target=await prepare(tab);
    const id=tab.tabId;
    const old=live.get(id);
    if (old) { await finish(old); await sync(id); }
    if (waitMs>waitBudget) throw new Error(exhausted);
    waitBudget-=waitMs;
    const batch=waitMs ? await watchRequests(tab,target.documentId,waitMs,ctx.signal,()=>{
      ctx.progress?.({kind:'network',count:0,failed:0,waitMs,note:`正在观察「${tab.title}」的新请求。`});
    }) : await recentRequests(tab,target.documentId,Date.now()-3600000).catch(()=>{throw new Error('原网页近期请求记录读取失败。');});
    return store(target,batch,waitMs ? 'live' : 'timing');
  }
  async function store(target:ResourcePage,batch:RequestBatch,mode:WindowResult['mode'],session?:LiveWindow) {
    const {tab}=target, id=tab.tabId;
    const settings = await check(tab);
    const denied = new Set<string>();
    const importEnabled = modelToolEnabled(ctx.settings,'stage_file') && modelToolEnabled(settings,'stage_file');
    const records = networkRecords(batch.samples,target,importEnabled ? denied : undefined,session?.ids);
    for (const row of records) {
      if (row.candidate && !(canStage(ctx.settings,row) && canStage(settings,row))) {
        row.reason=!importEnabled ? '主模型未开启「导入工作文件」' : '导入需启用「读取网址」和相应资源类型';
        delete row.candidate;
      }
    }
    const candidates = records.filter(r=>r.candidate);
    const children = new Map<string,Promise<boolean>>();
    for (const row of candidates) {
      const child = row.candidate?.childDocumentId;
      if (child && !children.has(child) && children.size < 16) children.set(child,visibleChild(tab,child));
    }
    for (const row of candidates) {
      const resource = row.candidate;
      if (resource && row.frame === 'child' && (!resource.childDocumentId || !await children.get(resource.childDocumentId))) {
        denied.add(resource.urls[0].href);
        row.reason='内嵌页来源未知';
        delete row.candidate;
      }
    }
    const data:WindowResult = {target,mode,partial:batch.partial,records};
    // 纯接口排查跳过播放器。核验超出预算时保留诊断，只为已核实的媒体分配编号。
    const media = candidates.filter(r=>r.candidate && isMediaResource(r.candidate.info.kind));
    if (media.length) {
      try { data.protectedPage = await hasProtectedMedia(target,ctx.signal); }
      catch { ctx.signal.throwIfAborted(); data.mediaUnchecked = true; data.partial = true; }
      if (data.protectedPage || data.mediaUnchecked) for (const row of media) {
        row.reason=data.mediaUnchecked ? '未能核对媒体保护状态' : '播放器中的媒体受保护';
        delete row.candidate;
      }
    }
    const keys = refused.get(target.documentId) ?? new Set<string>();
    for (const key of await Promise.all(Array.from(denied,addressKey))) keys.add(key);
    if (keys.size) {
      const verified = new Set(candidates.flatMap(r=>r.candidate ? [r.candidate.urls[0].href] : []));
      for (const key of await Promise.all(Array.from(verified,addressKey))) keys.delete(key);
      refused.set(target.documentId,keys);
    }
    if (mode==='live' && data.protectedPage === undefined) await checkDocument(tab,target.documentId);
    const latest = await check(tab);
    if (session) {
      if (live.get(id)!==session) throw new Error(expired);
      // 同一观察内只更新状态。保留未变化的对象及其 resource 编号，撤销失效来源。
      const previous=new Map(windows.get(id)?.records.map(r=>[r.id,r.candidate]));
      const reused=new Map<Resource,Resource>();
      for (const row of records) {
        const next=row.candidate, old=previous.get(row.id);
        if (!next) continue;
        if (old && old.urls[0].href===next.urls[0].href && old.childDocumentId===next.childDocumentId && old.info.format===next.info.format) {
          // 合并传输进度时保留原播放器绑定。
          const {player,current,kind} = old.info;
          Object.assign(old.info,next.info,{player,current,kind:current ? kind : next.info.kind});
          reused.set(next,old);
        }
        row.candidate=reused.get(next) ?? next;
      }
      const retained=new Set(records.map(r=>r.candidate));
      for (const old of previous.values()) if (old && !retained.has(old)) retire(old);
    } else if (windows.has(id) || mode==='live' || denied.size || windows.size>=5) reserve(target);
    windows.set(id,data);
    return {data,latest};
  }
  async function sync(id:number) {
    const session=live.get(id);
    if (!session) return;
    const revision=session.watch.revision;
    const batch=session.watch.snapshot();
    if (revision===session.revision) return;
    await store(session.target,batch,'live',session);
    session.revision=revision;
  }
  async function faults(session:LiveWindow) {
    if (!session.watch.running) await finish(session);
    else if (session.faults) {
      const {tab,documentId}=session.target;
      session.faults=await pageErrors(tab,documentId,session.scope,'read',ctx.signal).catch(()=>undefined);
    }
    ctx.signal.throwIfAborted();
    return session.faults;
  }
  function canRead(row:NetworkRecord,latest:Settings) {
    const disabled=(key:'list_images'|'read_content') => ctx.settings.tools.disabled.includes(key) || latest.tools.disabled.includes(key);
    return !(row.kind==='image' && disabled('list_images')) && !(row.kind==='subtitle' && disabled('read_content'));
  }
  function project(row: NetworkRecord, latest:Settings) {
    const {candidate,...info}=row;
    if (!candidate) {
      // 普通接口只报告请求状态。
      if (row.kind==='api') delete info.reason;
      return info;
    }
    const allowed=canStage(ctx.settings,row) && canStage(latest,row);
    return {...info,current:candidate.info.current,player:candidate.info.player,source:allowed ? describe(candidate).source : undefined,
      reason:allowed ? undefined : '导入需启用「导入工作文件」和「读取网址」'};
  }
  async function read(a:Record<string,unknown>, observe:boolean): Promise<ToolOutput> {
    const tab=find(a.tabId===undefined ? ctx.activeTabId : a.tabId);
    const id=tab.tabId;
    const query=queryRecords(a);
    const fallback=a.waitMs===undefined ? 'start' : 'wait';
    const action=observe ? (a.action===undefined ? fallback : a.action) : 'read';
    if (observe && (typeof action!=='string' || !['start','stop','wait'].includes(action))) throw new Error('action 的可选值为 start、stop、wait。');
    const ms=a.waitMs ?? (action==='wait' ? 6000 : undefined);
    if (ms!==undefined && (typeof ms!=='number' || !Number.isSafeInteger(ms) || ms<0 || ms>20000 || action==='stop' || (action==='start' && !ms))) {
      throw new Error('每次观察最多 20000 毫秒，waitMs=0 只查近期记录，stop 不传时长。');
    }
    if (a.refresh !== undefined && typeof a.refresh !== 'boolean') throw new Error('refresh 类型为布尔值。');
    if (action==='start') {
      const session=await begin(tab,ms);
      if (!session.watch.running) throw new Error('观察窗口已结束。');
      return {text:JSON.stringify({tabId:id,observing:true,remainingMs:Math.max(0,session.until-Date.now()),
        errorsAvailable:!!session.faults}),
        ui:{kind:'network',count:0,failed:0,started:true,note:'正在后台观察，回答结束或到时自动停止。'}};
    }
    if (action==='stop') {
      const session=live.get(id);
      if (!session) throw new Error('本页还没开始观察。');
      await finish(session);
    }
    const fresh=action==='wait' || a.refresh===true || !windows.has(id);
    if (!fresh) await sync(id);
    const {data,latest}=fresh ? await collect(tab,ms ?? 0) : {data:windows.get(id)!,latest:await check(tab)};
    const session=live.get(id);
    const errors=session && await faults(session);
    if (session) await check(tab);
    const rows=query.filter(data.records.filter(row=>canRead(row,latest)));
    const items=rows.slice(query.offset,query.offset+query.limit).map(row=>project(row,latest));
    const counts=summary(rows);
    const note=rows.length && rows.every(r=>isMediaResource(r.kind))
      ? `${rows.length} 条记录涉及 ${counts.addresses} 个地址。${counts.localSkips ? `已在本机跳过 ${counts.localSkips} 条。` : ''}${notes[data.mode]}` : notes[data.mode];
    const available=rows.filter(r=>r.candidate && canStage(latest,r)).length;
    const state = data.mode === 'live' ? '本次观察' : '历史记录';
    return {text:JSON.stringify({tabId:id,mode:data.mode,observing:session?.watch.running,pageErrors:errors,partial:data.partial,protectedPage:data.protectedPage,mediaUnchecked:data.mediaUnchecked,total:rows.length,withSource:available,...counts,
      items,nextOffset:query.offset+items.length<rows.length ? query.offset+items.length : undefined}),
      ui:{kind:'network',count:rows.length,failed:counts.failed,note:!rows.length ? `${state}中没找到匹配的请求。` : note}};
  }
  const observeFields={tabId,action:{type:'string',enum:['start','stop','wait'],description:'start 立即返回（默认），stop 返回最终记录，wait 等待指定时长'},
    waitMs:{type:'integer',minimum:0,maximum:20000,description:'只传时长表示阻塞等待，0 只读历史'},kind:filters.kind};
  const searchFields={tabId,...filters,refresh:{type:'boolean',description:'重新读取近期性能记录，替换当前结果和编号'}};
  const inspectFields={id:{type:'string',description:'本轮请求编号，如 request:…'}};
  const specs:ToolSpec[]=[{
    name:'observe_network',label:'观察网络请求',parameters:schema(observeFields),
    description:'后台观察当前页或 @ 页的新请求和异常类别。单次最多 20 秒，合计 45 秒。每批使用新编号。',
    brief:'后台观察请求和异常。新批次替换旧编号。',
    async execute(a){checkArgs(a,observeFields);return read(a,true);},
  },{
    name:'search_network',label:'筛选网络请求',parameters:schema(searchFields),
    description:'检索当前页或 @ 页的观察记录，默认读取近期性能记录。可按状态、类型、方法、耗时、大小和时间筛选。kind=api 含 fetch/XHR，media 含音视频和字幕。默认 10 条。routeGroup 按方法、站点和路径分组，addressGroup 按本批含参数的地址分组。at 为毫秒时间戳。',
    brief:'筛选本页上次观察或近期请求；状态、大小、耗时、类型。',
    async execute(a){checkArgs(a,searchFields);return read(a,false);},
  },{
    name:'inspect_resource',label:'核对请求详情',parameters:schema(inspectFields,['id']),
    description:'按请求 id 返回状态、类型、首字节耗时、传输字节数和同路由请求。',
    async execute(a){
      checkArgs(a,inspectFields);
      if (typeof a.id!=='string' || !a.id.startsWith('request:')) throw new Error(expired);
      for (const [id,cached] of windows) {
        if (!cached.records.some(r=>r.id===a.id)) continue;
        await sync(id);
        const data=windows.get(id)!;
        const row=data.records.find(r=>r.id===a.id);
        if (!row) continue;
        const latest=await check(data.target.tab);
        if (!canRead(row,latest)) throw new Error(changed);
        const related = data.records.filter(r=>r.routeGroup===row.routeGroup && canRead(r,latest));
        const tips=diagnostics(row);
        const item=project(row,latest);
        const media=isMediaResource(row.kind);
        const note=media ? mediaNote(row,item.reason) : tips[0] || item.reason || (row.status ? `HTTP ${row.status}` : '状态未知');
        const view = row.candidate && 'source' in item && item.source ? resourceAddress(row.candidate) : media ? maskedAddress(row) : undefined;
        const ui = withAddresses({kind:'network',count:1,failed:Number(failed(row)),media,note},[view]);
        return {text:JSON.stringify({tabId:data.target.tab.tabId,item,addressesInPanel:addressSummary(ui),
          sameRoute:{count:related.length,...summary(related),recent:related.sort((a,b)=>b.at-a.at).slice(0,6).map(r=>({id:r.id,status:r.status,at:r.at,durationMs:r.durationMs}))}}),ui};
      }
      throw new Error(expired);
    },
  }];
  // 动作开始前取游标，结束时只展示之后发起的记录。旧请求迟到的响应不算新请求。
  async function mark(tab:TabRef) {
    // 同页复用已确认的观察权限，保留原拒绝记录。
    await authorize(tab,true);
    const session=await begin(tab);
    const before=await faults(session);
    const prior=new Map(before?.items.map(f=>[faultKey(f),f.count]));
    const start=session.watch.count;
    if (!session.watch.running) throw new Error('观察已结束，网页操作尚未执行。');
    if (start>=sampleLimit) throw new Error('记录已满，网页操作未执行。');
    return async () => {
      await sync(tab.tabId);
      const errors=await faults(session);
      const latest=await check(tab);
      if (session!==live.get(tab.tabId)) throw new Error(expired);
      const data=windows.get(tab.tabId)!;
      const ids=new Set(session.ids.slice(start));
      const rows=data.records.filter(row=>ids.has(row.id) && canRead(row,latest));
      const important=(r:NetworkRecord)=>failed(r) ? 3 : r.candidate ? 2 : r.api || isMediaResource(r.kind) ? 1 : 0;
      const items=rows.sort((a,b)=>important(b)-important(a) || b.at-a.at).slice(0,8).map(row=>project(row,latest));
      const pageErrors=errors?.items.map(f=>({...f,count:f.count-(prior.get(faultKey(f)) ?? 0)})).filter(f=>f.count>0);
      return {total:rows.length,...summary(rows),items,pageErrors,observing:session.watch.running,
        partial:data.partial || !errors || errors.partial || rows.length>items.length || !session.watch.running};
    };
  }
  function faultKey(f:PageFault) { return [f.kind,f.line,f.column,f.resource].join(':'); }
  const progress=()=>Array.from(live.values()).map(s=>`页 ${s.target.tab.tabId} 观察${s.watch.running ? '中' : '已停止'}`).join('；');
  return {specs,authorize,collect,blocked,mark,sync,dispose,progress,clear,hasWatch:(id:number)=>live.has(id),
    latest:(id:number)=>windows.get(id)};
}
