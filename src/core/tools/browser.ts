import { pageControls, type Control, type ControlAction, type ControlResult } from '@/core/browser/controls';
import { pageAccess } from '@/core/browser/pageAccess';
import { isPdfTab } from '@/core/pdf/address';
import { checkTab } from '@/core/browser/tabs';
import { pinDomTarget, type DomTarget } from '@/core/workbench/domSession';
import type { networkTools } from '@/core/workbench/networkTools';
import { loadSettings, resolveModel } from '@/shared/settings';
import { playbackActive } from '@/shared/playback';
import { sleep } from '@/core/util/async';
import { uid } from '@/core/util/id';
import type { Permit, ToolContext, ToolOutput, ToolSpec } from './types';

export const browserNames = ['browser_snapshot','browser_action'];
const labels = { click:'点击', hover:'悬停', play:'播放', pause:'暂停', scroll:'滚动至' };
const actions = Object.keys(labels) as ControlAction[];
const stale = '网页、模型或读取权限已变化。';
const missing = '控件编号无效。';
const schema = (properties:Record<string,unknown>,required:string[]=[])=>({type:'object',additionalProperties:false,properties,required});
const ref = {type:'string',description:'本轮同页快照返回的控件编号'};
const waitMs = {type:'integer',minimum:0,maximum:5000,description:'等待毫秒数，最多 5000'};
const snapshotFields = {tabId:{type:'integer'},ref,query:{type:'string',description:'按名称或角色查找，省略时列出控件'},
  offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:40},waitMs};
const actionFields = {target:{type:'string',description:'控件名称（可省略“按钮”后缀）或快照中的 ref；hover 仅支持 ref'},action:{type:'string',enum:actions},
  observe:{type:'boolean',description:'查看新增请求和异常，排错和播放时默认开启'},waitMs};

function validate(args:Record<string,unknown>, fields:Record<string,unknown>) {
  if (Object.keys(args).some(k=>!Object.hasOwn(fields,k))) throw new Error('含有不支持的参数。');
  for (const [k,min,max] of [['limit',1,40],['offset',0,60000],['waitMs',0,5000]] as const) {
    const n=args[k];
    if (n!==undefined && (typeof n!=='number' || !Number.isSafeInteger(n) || n<min || n>max)) throw new Error(`${k} 的取值为 ${min}–${max} 的整数。`);
  }
  for (const s of [args.query,args.target,args.ref]) if (s!==undefined && (typeof s!=='string' || !s.trim() || s.length>120)) throw new Error('query、target 和 ref 为 1–120 个字符的非空白字符串。');
  if (args.observe!==undefined && typeof args.observe!=='boolean') throw new Error('observe 仅支持布尔值。');
}

export function canInspectPage(ctx:ToolContext,pages:boolean) {
  return pages && !ctx.comparison && !!resolveModel(ctx.settings)?.model.tools && !ctx.settings.tools.disabled.includes('read_content')
    && ctx.contextTabs.some(t=>!isPdfTab(t) && pageAccess(t.url).kind==='page');
}

// 自动模式下，未点名或非普通查看类的按钮仍由用户确认目标。
const playButton=/^(?:开始|继续|点击)?播放(?:音乐|音频|视频|示例)?$|^(?:play(?: audio| music| video)?|resume)$/i;
const hoverRequest=/悬停|悬浮|鼠标移入|\bhover\b/i;
function playbackRequest(request:string) {
  return /(?:请|帮我|点|继续|开始|重新|^)(?:一下)?播放|\b(?:play|resume)\b/i.test(request);
}
function direct(request:string, control:Control, action:ControlAction) {
  if (!request || /不[要许能]|禁止|别点|仅(?:看|查|读)|只(?:看|查|读|观察)|\b(?:never|don't|do not|read only)\b/i.test(request)) return false;
  if (action==='scroll') return /滚动|滚到|定位到|翻到|\bscroll\b/i.test(request);
  if (action==='pause') return /暂停|\bpause\b/i.test(request);
  if (action==='play' || (action==='click' && playButton.test(control.name))) {
    const media=/音频|视频|音乐|歌曲|播客|这首歌|\b(?:media|song|music|audio|video|podcast)\b/i.test(request);
    return playbackRequest(request) || (media && /提取|获取|下载|导出|\b(?:extract|download)\b/i.test(request));
  }
  const requested=action==='hover' ? hoverRequest : /点|展开|收起|翻页|排查|测试|重现|复现|\b(?:click|test|expand|collapse)\b/i;
  return /^(?:查询|查看|搜索|预览|展开|收起|加载更多|显示详情|下一页|上一页|search|query|preview|expand|collapse|load more|next page|previous page)$/i.test(control.name)
    && request.toLowerCase().includes(control.name.toLowerCase()) && requested.test(request);
}

interface Session {
  target:DomTarget;
  scope:string;
  issued:Map<string,Control>;
}
function difference(before:ControlResult, after:ControlResult) {
  const prior=new Map(before.items.map(c=>[c.ref,c]));
  const changes=after.items.filter(c=>{
    const prev=prior.get(c.ref);
    if (!prev) return true;
    const {time:_,...a}=prev,{time:__,...b}=c;
    return JSON.stringify(a)!==JSON.stringify(b);
  });
  const messages=after.messages?.filter(t=>!before.messages?.includes(t));
  return {changed:changes.slice(0,8),messages,playback:after.playback,partial:before.partial || after.partial || changes.length>8 || !!before.nextOffset || !!after.nextOffset};
}

export function browserTools(ctx:ToolContext, pages:boolean, permit:Permit, network:ReturnType<typeof networkTools>|undefined,
  invalidate:(target:DomTarget)=>void):ToolSpec[] {
  const sessions=new Map<number,Session>();
  const denied=new Set<string>(), tried=new Set<string>();
  let actionsSent=0;
  ctx.browserProgress=()=>network?.progress() ?? '';
  ctx.disposeBrowser=async()=>{
    // 清理使用独立信号和超时，覆盖网页冻结的情况。
    const jobs:Promise<unknown>[]=Array.from(sessions.values(),({target,scope})=>pageControls(target.tab,target.documentId,scope,{release:true},new AbortController().signal));
    if (network) jobs.unshift(network.dispose());
    sessions.clear();
    if (jobs.length) await Promise.race([Promise.allSettled(jobs),sleep(600)]);
  };
  if (!canInspectPage(ctx,pages)) return [];
  const canAct=!ctx.liveOnly && ctx.contextTabs.some(t=>t.tabId===ctx.activeTabId && !isPdfTab(t) && pageAccess(t.url).kind==='page');
  async function verify(id:number, action=false) {
    ctx.signal.throwIfAborted();
    const tab=ctx.contextTabs.find(t=>t.tabId===id);
    if (!canInspectPage(ctx,pages) || !tab || isPdfTab(tab) || pageAccess(tab.url).kind!=='page' || (action && (!canAct || id!==ctx.activeTabId || ctx.liveOnly))) throw new Error(stale);
    const settings=await loadSettings();
    const before=resolveModel(ctx.settings),current=resolveModel(settings);
    if (!before || !current?.model.tools || current.model.id!==before.model.id || before.provider.id!==current.provider.id
      || before.provider.baseUrl!==current.provider.baseUrl || settings.tools.approvalMode!==ctx.settings.tools.approvalMode
      || settings.tools.disabled.includes('read_content')) throw new Error(stale);
    const live=await checkTab(tab,ctx.signal);
    ctx.checkNavigation?.(id);ctx.targets?.assertUnchanged(id);
    if (live.id!==id || live.incognito || (action && !live.active)) throw new Error('仅支持普通窗口中的原网页，操作时提问页须在前台。');
    return tab;
  }
  async function open(id:number, action=false) {
    const tab=await verify(id,action);
    let session=sessions.get(id);
    if (!session) {
      const target=ctx.targets ? ctx.targets.get(id)?.target : await pinDomTarget(tab,false,ctx.signal);
      if (!target || target.tab.url!==tab.url || !target.documentId) throw new Error(stale);
      session={target,scope:uid(),issued:new Map()};
      sessions.set(id,session);
    }
    return session;
  }
  function inspect(s:Session,command:Parameters<typeof pageControls>[3]) {
    return pageControls(s.target.tab,s.target.documentId,s.scope,command,ctx.signal);
  }
  function remember(s:Session,items:Control[]) {
    const id=s.target.tab.tabId;
    for (const item of items) {
      if (s.issued.size>=500) s.issued.delete(s.issued.keys().next().value!);
      // 各文档都可能有 e1；@ 页只读编号永不解析成提问页的操作目标。
      const key=id===ctx.activeTabId ? item.ref : `tab:${id}:${item.ref}`;
      s.issued.set(key,{...item});
      item.ref=key;
    }
  }
  async function snapshot(a:Record<string,any>):Promise<ToolOutput> {
    validate(a,snapshotFields);
    const id=a.tabId===undefined ? ctx.activeTabId : a.tabId;
    if (!Number.isSafeInteger(id) || (a.ref && (a.query || a.offset!=null || a.limit!=null))) throw new Error('tabId 为整数；ref 与 query、offset、limit 互斥。');
    const session=await open(id);
    if (a.ref && !session.issued.has(a.ref)) throw new Error(missing);
    const end=Date.now()+(a.waitMs ?? 0);
    const rawRef=a.ref && session.issued.get(a.ref)!.ref;
    const read=()=>inspect(session,{ref:rawRef,query:a.query,offset:a.offset,limit:a.limit});
    let state=await read();
    while (!a.ref && a.query && !state.items.length && Date.now()<end) {
      await sleep(Math.min(200,end-Date.now()),ctx.signal);
      await verify(id);
      state=await read();
    }
    if (a.waitMs && !a.query && Date.now()<end) {
      await sleep(end-Date.now(),ctx.signal);
      await verify(id);
      state=await read();
    }
    await verify(id);
    const interactive=canAct && id===ctx.activeTabId;
    if (!interactive) state.items=state.items.map(c=>({...c,actions:[]}));
    remember(session,state.items);
    const note=state.issue || (state.playback?.detached?.length ? '网页中的脚本播放器正在播放。'
      : state.playback?.state==='playing' ? '网页显示正在播放。' : state.playback?.audible ? '标签页近期有声音。'
      : state.items.length ? '' : '未找到匹配的可见控件。');
    return {text:JSON.stringify({tabId:id,...state}),ui:{kind:'browser',summary:`${state.items.length} 个控件`,note}};
  }
  async function act(a:Record<string,any>):Promise<ToolOutput> {
    validate(a,actionFields);
    if (ctx.configStopped) throw new Error('配置已取消或中断，本轮网页操作已停止。');
    const action=a.action as ControlAction;
    if (!actions.includes(action) || !a.target) throw new Error('action 和 target 为必填项，target 为唯一名称或快照中的 ref。');
    const target:string=a.target.trim();
    if (/^tab:/i.test(target)) throw new Error('引用页只读。');
    const id=ctx.activeTabId!;
    const s=await open(id,true),tab=s.target.tab;
    let control:Control;
    if (/^e\d+$/i.test(target)) {
      const issued=s.issued.get(target);
      if (!issued) throw new Error(missing);
      if (action==='hover' && !issued.actions.includes('hover')) throw new Error('该控件不支持 hover。');
      const item=(await inspect(s,{ref:target})).items[0];
      if (!item || item.ref!==issued.ref || item.name!==issued.name || item.role!==issued.role) throw new Error(missing);
      control=item;
    } else {
      if (action==='hover') throw new Error('hover 的 target 仅支持控件 ref。');
      const name=target.replace(/(?:按钮| button)$/i,'').trim() || target;
      const found=await inspect(s,{query:name,limit:40});
      const exact=found.items.filter(c=>c.name===name || c.name===target);
      if (exact.length!==1 || found.partial || found.nextOffset!=null) throw new Error('未找到唯一匹配的控件。');
      control=exact[0];
    }
    if (!control.actions.includes(action) || control.disabled) throw new Error('该控件当前不支持此操作。');
    const key=`${action}:${control.ref}`,intent=`${action}:${control.name}`;
    if (denied.has(intent)) throw new Error('用户已拒绝此操作。');
    if (tried.has(key) || tried.has(intent) || actionsSent>=8) throw new Error('已尝试过此操作或已达本轮 8 次操作上限。');
    const request=ctx.requestText ?? '';
    // 仅授权悬停时，悬停仍走正常审批，其他动作受限。
    const explicitHover=action==='hover' && hoverRequest.test(request);
    if (/(?:禁止|不(?:要再?|[许用])|别|无需)\s*(?:帮我|自行|自动|再)?\s*(?:操作|播放|重播|滚动|悬停|悬浮|鼠标移入)|仅观察|只观察|\b(?:do not|don't|never) (?:operate|play|scroll|hover)\b/i.test(request)
      || (!explicitHover && /(?:禁止|不(?:要再?|[许用])|别|无需)\s*(?:帮我|自行|自动|再)?\s*(?:点击|点按)|\b(?:do not|don't|never) click\b/i.test(request))
      || (action!=='hover' && /(?:只|仅)(?:需|要)?\s*(?:悬停|悬浮|鼠标移入)|\bonly hover\b/i.test(request))) {
      throw new Error('用户限制了此操作，本轮只查看状态。');
    }
    const implicitPlay=!playbackRequest(request) && (action==='play' || (action==='click' &&
      (playButton.test(control.name) || (control.playbackControl && !/暂停|\bpause\b/i.test(request)))));
    if (implicitPlay && !playButton.test(control.name) && action==='click') {
      throw new Error('播放按钮不明确，已跳过。');
    }
    const observe=a.observe ?? (!!network && (network.hasWatch(id) || action==='play' || /接口|请求|联调|排查|复现|诊断|音乐|音频|歌曲|视频|播放|\b(?:api|debug|network|play|media|song|music)\b/i.test(request)));
    if (observe && !network) throw new Error('本轮未启用请求观察，已跳过此次操作。');
    const title=`允许${labels[action]}「${control.name || control.role}」？`;
    const detail=`${pageAccess(tab.url).site} · ${tab.title}\n此操作可能触发网络请求。${observe ? '本轮会将该页的公开资源、字幕、请求与异常摘要发给主模型，不读取网络正文。' : ''}`;
    try {
      if (ctx.settings.tools.approvalMode==='all' && !direct(request,control,action)) {
        if (!await ctx.approve(title,detail)) throw new Error('用户已拒绝此操作。');
      } else await permit(ctx,'action',title,detail);
    } catch (error) { denied.add(intent); throw error; }
    await verify(id,true);
    const before=await inspect(s,{});
    if (implicitPlay) {
      if (before.partial || before.playback?.partial) throw new Error('播放状态或控件列表不全，未启动播放。');
      if (before.playback?.audible) throw new Error('标签页近期有声音，未启动播放。');
      if (playbackActive(before.playback) || before.items.some(c=>c.playing)) throw new Error('检测到正在播放的媒体，未启动播放。');
      if (before.items.some(c=>c.mode==='protected')) throw new Error('检测到受保护的媒体，未启动播放。');
      const entries=before.items.filter(c=>c.actions.includes('play') || (c.actions.includes('click') && (c.playbackControl || playButton.test(c.name))));
      if (entries.length!==1) throw new Error(`找到 ${entries.length} 个播放入口，未启动播放。`);
    }
    const readNetwork=observe && network ? await network.mark(tab) : undefined;
    await verify(id,true);
    actionsSent++;
    tried.add(key);
    if (action==='click' || action==='hover') tried.add(intent);
    let outcome:ControlResult;
    try {
      outcome=await inspect(s,{ref:control.ref,action,implicitPlay});
      if (!outcome.applied) throw new Error(outcome.issue || missing);
    } finally { invalidate(s.target); }
    try {
      // 即使模型给出 0，也留出浏览器派发同步操作引起的异步请求事件的时间。
      await sleep(observe ? Math.max(180,a.waitMs ?? 650) : a.waitMs ?? 250,ctx.signal);
      await verify(id,true);
      const after=await inspect(s,{});
      const delta=difference(before,after);
      const requests=await readNetwork?.();
      await verify(id,true);
      const target=after.items.find(c=>c.ref===outcome.items[0]?.ref) ?? outcome.items[0];
      remember(s,[...delta.changed,...(target ? [target] : [])]);
      const errors=requests?.pageErrors?.reduce((sum,e)=>sum+e.count,0) ?? 0;
      const responses=[...new Set(requests?.items.map(r=>[r.method,r.status && `HTTP ${r.status}`,r.error].filter(Boolean).join(' ')).filter(Boolean))].slice(0,3);
      const faultTypes=[...new Set(requests?.pageErrors?.map(e=>e.kind))].slice(0,2);
      const summary=[requests && `${requests.total} 条新请求`,...responses,requests?.failed && `${requests.failed} 条异常`,errors && `${errors} 次页面报错（${faultTypes.join('、')}）`].filter(Boolean).join('，');
      const note=[outcome.issue,summary].filter(Boolean).join(' ') || (delta.changed.length || delta.messages?.length ? '控件或页面提示已更新。' : '网页暂时没有明显变化。');
      const status=action==='click' ? '已点击' : action==='scroll' ? '已请求滚动'
        : action==='play' && target?.playing ? '播放中' : action==='pause' && target?.playing===false ? '已暂停' : `已请求${labels[action]}`;
      return {text:JSON.stringify({summary,tabId:id,applied:true,action,target,...delta,network:requests,issue:outcome.issue}),
        ui:{kind:'browser',summary:status,note,action:true}};
    } catch {
      ctx.signal.throwIfAborted();
      throw new Error('操作已发出，未获取到操作后的状态。');
    }
  }
  const specs:ToolSpec[]=[{name:'browser_snapshot',label:'查看网页控件',parameters:schema(snapshotFields),
    description:'查看提问页或 @ 页的按钮、标签、播放器和提示。默认列出控件，ref 对应布局和样式详情，query 按名称或角色筛选，waitMs 为等待时间。actions 列出可用操作。playback 为只读状态，state/title/artist 由网页提供。',
    brief:'查看按钮、播放器和提示。ref 对应控件详情，query 按名称或角色筛选，waitMs 为等待时间。',execute:snapshot}];
  if (canAct) specs.push({name:'browser_action',label:'操作并核对网页',parameters:schema(actionFields,['target','action']),exclusive:true,
    description:'在提问页执行一次操作，返回控件变化和网页提示。target 为唯一名称或本轮 ref。hover 仅支持允许悬停的 ref，只模拟悬停。observe=true 时从操作前开始记录，返回新增请求和异常。操作范围不含提交、发送、账号操作和交易。',
    brief:'仅操作提问页。click 的 target 为按钮名或 ref，hover 仅支持 ref。observe=true 同时返回新增请求和异常。',execute:act});
  return specs;
}
