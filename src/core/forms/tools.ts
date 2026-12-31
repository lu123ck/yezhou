import { checkActive, runDocumentExtractor } from '@/core/browser/tabs';
import { LIMITS } from '@/shared/constants';
import { sleep } from '@/core/util/async';
import { fold } from '@/core/content/search';
import { withConfigView, withCurrentValues } from './view';
import { configFrame, verifyFrame, type ConfigFrame } from './frame';
import { allowsExplore, configMatches, configReadOnly, exploration, interactionLimited, isConfigTask, type ConfigAction, type ConfigReceipt, type Explore } from './config';
import { activeScriptId, loadSettings, resolveModel } from '@/shared/settings';
import type { Settings, TabRef } from '@/shared/types';
import { ToolError, type ToolContext, type ToolOutput } from '@/core/tools/types';
import { checkedEntries, fieldLabel, type FormField, type FormSnapshot, type FormResult, type FormWriteResult } from './protocol';

interface Inspected extends FormSnapshot { documentId: string; tab: TabRef; scope: string; frame?: ConfigFrame }
const rounds = new WeakMap<ToolContext, Inspected>();
// 普通填写与文稿仍只核对一次。配置每批单独核对，取消后所有入口都关闭。
export const closed = new WeakSet<ToolContext>();
interface ConfigTurn {
  batches: number;
  explored: number;
  main?: string;
  frame?: ConfigFrame;
  parentOnly?: boolean;
  approved?: boolean;
  blocked: Set<string>;
  verified: Map<string,{value:string; path?:string[]}>;
  drift: Set<string>;
}
const configs = new WeakMap<ToolContext,ConfigTurn>();
function configTurn(ctx: ToolContext) {
  let state = configs.get(ctx);
  if (!state) {
    state={batches:0,explored:0,blocked:new Set(),verified:new Map(),drift:new Set()};
    configs.set(ctx,state);
  }
  return state;
}
function stopConfig(ctx:ToolContext) {
  closed.add(ctx);
  ctx.configStopped=true;
}
function release(ctx:ToolContext,snap:Inspected) {
  const stop = async () => {
    await runDocumentExtractor(snap.tab.tabId,'configure',{type:'stop',token:snap.token,scope:snap.scope,expected:snap.tab.url},snap.frame?.documentId ?? snap.documentId).catch(()=>{});
  };
  ctx.disposeConfig=stop;
}
async function verifyConfig(ctx:ToolContext,snap:Inspected) {
  if (ctx.liveOnly || ctx.comparison || ctx.draftOnly || ctx.configStopped || ctx.settings.tools.disabled.includes('read_content')) throw new ToolError('本轮网页配置操作不可用。');
  const tab=currentPage(ctx);
  if (tab.tabId!==snap.tab.tabId || tab.url!==snap.tab.url || (ctx.domTarget && ctx.domTarget.documentId!==snap.documentId)) throw new ToolError('原网页已变化。');
  await checkGrant(ctx,true,snap.scope);
  const live=await checkActive(tab,ctx.signal);
  if (live.incognito) throw new ToolError('网页配置仅支持普通窗口。');
  if (snap.frame) await verifyFrame(tab,snap.frame);
  currentPage(ctx);
}
async function command(ctx:ToolContext,snap:Inspected,cmd:ConfigAction) {
  await verifyConfig(ctx,snap);
  const {token,scope,tab}=snap;
  const documentId=snap.frame?.documentId ?? snap.documentId;
  const stop=()=>{ void ctx.disposeConfig?.(); };
  ctx.signal.addEventListener('abort',stop,{once:true});
  try {
    const response=await runDocumentExtractor<ConfigReceipt>(tab.tabId,'configure',{...cmd,token,scope,expected:tab.url},documentId,ctx.signal);
    await verifyConfig(ctx,snap);
    if (response.documentId!==documentId || !response.result) throw new ToolError('配置页已变化，结果未核实。');
    return response.result;
  } finally {
    ctx.signal.removeEventListener('abort',stop);
    (ctx.refreshPages ??= new Set()).add(tab.tabId);
  }
}

export function currentPage(ctx: ToolContext) {
  ctx.signal.throwIfAborted();
  const tab = ctx.contextTabs.find(t => t.tabId === ctx.activeTabId);
  if (!tab) throw new ToolError('本轮没有可读的当前网页。');
  const pinned = ctx.domTarget?.tab;
  ctx.checkNavigation?.(tab.tabId);
  ctx.targets?.assertUnchanged(tab.tabId);
  if (ctx.targets && !pinned) throw new ToolError('未找到提问时的原网页。');
  if (pinned && (pinned.tabId !== tab.tabId || pinned.url !== tab.url)) throw new ToolError('本轮网页已变化。');
  return tab;
}

// 核对期间其他侧栏可能换了主模型、修改服务地址或关闭工具。不开脚本也可使用独立的网页输入权限。
function identity(settings: Settings, write: boolean, script = false) {
  const current = resolveModel(settings);
  const disabled = settings.tools.disabled;
  if (!current?.model.tools || disabled.includes('inspect_form') || (write && disabled.includes('fill_form'))) return;
  const grant = activeScriptId(settings);
  if (script && (!grant || disabled.includes('read_content'))) return;
  return JSON.stringify([current.provider.id, current.provider.baseUrl, current.model.id, grant, settings.tools.approvalMode, disabled.includes('read_content')]);
}
export async function checkGrant(ctx: Pick<ToolContext, 'settings' | 'signal' | 'formAccessed'>, write: boolean, expected?: string) {
  const owner = identity(ctx.settings, write, ctx.formAccessed);
  const changed = '主模型或网页输入权限已变化。';
  if (!owner || owner !== identity(await loadSettings(), write, ctx.formAccessed)) throw new ToolError(changed);
  // 地址只参与侧栏本地比对，隔离世界仅接收不透明的作用域；不使用密钥。
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(owner));
  const scope = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  ctx.signal.throwIfAborted();
  if (expected && scope !== expected) throw new ToolError(changed);
  return scope;
}

function menuTarget(ctx:ToolContext, last:Inspected|undefined, {operation:op,target}:Explore) {
  if (!op) return;
  if (!canExploreMenus(ctx)) throw new ToolError('本轮只允许查看已加载的配置，菜单操作已停用。');
  if (!last) throw new ToolError('尚未识别配置项。');
  const fields=last.fields.filter(f=>f.control);
  const rows=fields.filter(f=>f.id===target || f.label===target);
  const hint='上次识别的可用菜单 [id, 标题]：'+JSON.stringify(fields.filter(f=>!f.disabled && f.expanded!==undefined).slice(0,12).map(f=>[f.id,f.label]));
  if (rows.length!==1) throw new ToolError(rows.length?'有多个同名配置项。':'没有找到这个配置项。',hint);
  const field=rows[0];
  if (field.disabled) throw new ToolError(field.hint?.includes('同名配置项')?'有多个同名配置项，已跳过。':'这个配置项当前不可选。',hint);
  if (!allowsExplore(field,op)) throw new ToolError(field.control==='native'?'原生控件的选项已列出。':'该配置项不支持此操作或选项。',hint);
  return field;
}
async function explore(ctx: ToolContext, last: Inspected, field:FormField, op:NonNullable<Explore['operation']>) {
  const state=configTurn(ctx);
  if (++state.explored>24) throw new ToolError('本轮查看菜单的次数已达 24 次上限。');
  await verifyConfig(ctx,last);
  // 仅在提问确实涉及选项时按读取策略展开。严格询问模式只问一次，不逐个子菜单打断。
  if (!state.approved && (ctx.settings.tools.approvalMode==='ask' || !isConfigTask(ctx.requestText))) {
    if (ctx.formAccessed) throw new ToolError('本轮查看菜单尚未获用户确认。');
    if (!await ctx.approve('允许本轮查看网页上的配置选项？', `${new URL(last.tab.url).origin}\n查找选项时会按需展开菜单、悬停或滚动，网页可能加载数据。选择或填写前会另请你确认。`)) {
      stopConfig(ctx); throw new ToolError('用户已取消查看配置。');
    }
    state.approved=true;
  }
  const result=await command(ctx,last,{type:'explore',id:field.id,op});
  if (result.issue) {
    if (result.issue.includes('改变了当前值')) stopConfig(ctx);
    throw new ToolError(result.issue,ctx.configStopped?'本次配置已停止。':undefined);
  }
}

// inspect_form 与脚本共享本轮最近一次识别；文档、作用域和一次性 token 不传给模型或脚本。
export async function inspectFields(ctx: ToolContext, args:Record<string,unknown>={}): Promise<Omit<FormSnapshot,'token'>> {
  const request=exploration(args);
  const last=rounds.get(ctx);
  if (ctx.comparison || ctx.draftOnly) throw new ToolError('本轮未启用表单识别。');
  const tab = currentPage(ctx);
  const pinned = ctx.domTarget?.documentId ?? last?.documentId ?? configs.get(ctx)?.main;
  const scope = await checkGrant(ctx, false,last?.scope);
  const live=await checkActive(tab, ctx.signal);
  const config=!live.incognito && !ctx.settings.tools.disabled.includes('read_content') && !!(isConfigTask(ctx.requestText) || request.config || request.operation || configs.has(ctx));
  if ((request.config || request.operation) && !config) throw new ToolError('配置识别仅适用于已开启「分段阅读」的普通窗口。');
  // 本地参数校验失败没有操作页面，不消耗识别结果；发出动作前独占并重验快照。
  if (last!==rounds.get(ctx)) throw new ToolError('识别结果已更新。');
  const field=menuTarget(ctx,last,request);
  rounds.delete(ctx);
  if (last && field && request.operation) await explore(ctx,last,field,request.operation);
  if (request.waitMs) {
    await sleep(request.waitMs,ctx.signal);
    await checkGrant(ctx,false,scope);
    await checkActive(currentPage(ctx),ctx.signal);
  }
  const params={expected:tab.url,scope,...(config ? {config:true,previous:last?.token} : {})};
  const task=config ? configTurn(ctx) : undefined;
  let result:FormSnapshot | null=null;
  let documentId=pinned;
  if (!task?.frame) {
    const top=await runDocumentExtractor<FormSnapshot | null>(tab.tabId,'inspectForm',params,pinned,ctx.signal);
    documentId=top.documentId;
    result=top.result;
    if (!documentId || !result || (pinned && pinned!==documentId)) throw new ToolError('当前页已变化或不可见。');
    if (task) {
      task.main=documentId;
      if (result.fields.some(f=>f.control)) task.parentOnly=true;
      if (!task.parentOnly && !task.batches && !ctx.liveOnly && !closed.has(ctx) && isConfigTask(ctx.requestText)) {
        const panel=await configFrame(tab,documentId).catch(()=>undefined);
        if (panel) {
          const origin=new URL(tab.url).origin;
          if (panel.origin!==origin || ctx.settings.tools.approvalMode==='ask') {
            if (ctx.formAccessed) throw new ToolError('嵌入面板的来源尚未获用户确认。');
            if (!await ctx.approve('查看嵌入的配置面板？',`${origin} 内的 ${panel.origin}\n本轮只读取面板中可见的选项、配置和报价，必要时会展开菜单。修改前会另请你确认。`)) {
              task.parentOnly=true; stopConfig(ctx); throw new ToolError('用户已取消查看面板。');
            }
            task.approved=true;
          }
          task.frame=panel;
          await runDocumentExtractor(tab.tabId,'configure',{type:'stop',expected:tab.url,scope,token:result.token},documentId,ctx.signal).catch(()=>{});
        }
      }
    }
  }
  const frame=task?.frame;
  if (frame) {
    await checkGrant(ctx,false,scope);
    await checkActive(currentPage(ctx),ctx.signal);
    await verifyFrame(tab,frame);
    const panel=await runDocumentExtractor<FormSnapshot | null>(tab.tabId,'inspectForm',{...params,frame:{origin:frame.origin,position:frame.position}},frame.documentId,ctx.signal);
    if (!panel.result || panel.documentId!==frame.documentId) throw new ToolError('嵌入的配置面板已变化，已停止读取。');
    await verifyFrame(tab,frame);
    result={...panel.result,embedded:frame.origin};
  }
  if (!documentId || !result) throw new ToolError('配置页面已变化。');
  await checkGrant(ctx, false, scope);
  await checkActive(currentPage(ctx), ctx.signal);
  ctx.inspectedFields = true;
  const snap={...result,tab,documentId,scope,frame};
  const { token:_token,...data }=result;
  if (config) {
    release(ctx,snap);
    const state=configTurn(ctx);
    state.drift.clear();
    for (const [name,{value,path}] of state.verified) {
      const match=data.fields.filter(f=>f.label===name && f.control);
      if (match.length!==1 || !configMatches(match[0],value,path)) state.drift.add(name);
    }
    if (state.drift.size) data.issue='以下配置未匹配到先前核对的值：'+[...state.drift].join('、')+'。';
    if (data.issue && data.issue.length>600) data.issue=data.issue.slice(0,570)+'…（列表已截断）';
  }
  if (result.fields.length && !closed.has(ctx)) rounds.set(ctx,snap);
  return data;
}

function canExploreMenus(ctx:ToolContext) {
  return !ctx.liveOnly && !!ctx.reviewForm && !ctx.settings.tools.disabled.includes('fill_form') && !closed.has(ctx) && !interactionLimited(ctx.requestText);
}

// 配置问题的全页检索另列控件命中，仅查询已加载的字段。
export async function searchConfig(ctx:ToolContext,query:string) {
  if (!ctx.contextTabs.some(t=>t.tabId===ctx.activeTabId && /^https?:/.test(t.url))) return;
  const data=await inspectFields(ctx,{config:true});
  const fields=data.fields.filter(f=>f.control);
  if (!fields.length) return;
  const q=fold(query).trim();
  const hits=fields.filter(f=>[f.label,f.current,...f.options || [],...f.unavailable || []].some(s=>s && fold(s).includes(q)));
  const menus=fields.filter(f=>f.expanded===false && !f.disabled).slice(0,8).map(({id,label})=>({id,label}));
  const items=hits.slice(0,6).map(f=>({id:f.id,label:f.label,current:f.current?.slice(0,120),disabled:f.disabled,
    options:f.options?.filter(s=>fold(s).includes(q)).slice(0,4),unavailable:f.unavailable?.filter(s=>fold(s).includes(q)).slice(0,2)}));
  return {items,menus};
}

export function fieldSummary(fields: FormField[], truncated: boolean, target?:unknown): ToolOutput['ui'] {
  const config=fields.filter(f=>f.control);
  const shown=config.length ? config : fields;
  function status(f:FormField) {
    if (f.disabled) return f.hint?.includes('同名配置项') ? '同名，待区分' : '不可选';
    if (f.expanded===false) return '已收起';
    if (f.branches?.length && f.branches.length===f.options?.length) return `${f.branches.length} 个子菜单`;
    if (f.control && f.options?.length) return `${f.options.length} 个选项`;
    if (f.control && f.kind==='number') return '数值';
    return f.value != null ? '已核对' : f.filled ? '已有内容' : f.required ? '必填' : '可选';
  }
  const focused=config.find(f=>f.id===target || f.label===target);
  const summary=focused ? `${focused.label} · ${status(focused)}` : config.length ? `${config.length} 个配置项` : `${fields.length} 个字段`;
  return withCurrentValues({ kind: 'form', summary,
    fields: shown.map(f => ({ label: fieldLabel(f), status:status(f) })),
    note: !fields.length ? '未找到可填写的输入框。' : truncated ? '表单较长，只列出部分字段。' : undefined },shown);
}

export async function inspectForm(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  const data=await inspectFields(ctx,args);
  const {fields,truncated}=data;
  const config=fields.some(f=>f.control);
  const menuAccess=config && canExploreMenus(ctx);
  return { text: JSON.stringify(config ? {...data,menuAccess,readOnly:!menuAccess || configReadOnly(ctx.requestText)} : data),
    ui: fieldSummary(fields, truncated, args.target) };
}

// 普通文本框也可能被用来粘贴密钥或卡号。即便是模型提议，也不为这些内容保留回读能力。
function privateValue(value: string) {
  const text = value.normalize('NFKC');
  return /密码|验证码|密钥|私钥|助记词|口令|卡号|令牌|\b(?:password|passcode|secret|token|api[ _-]?key|otp|cvv|cvc)\b|-----BEGIN [\w ]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|Bearer\s+)\S{8,}/i.test(text)
    || /(?:\d[ -]?){13}|^\s*\d{4,8}\s*$/.test(text);
}

async function applyConfig(ctx:ToolContext, snap:Inspected, entries:ReturnType<typeof checkedEntries>): Promise<ToolOutput> {
  if (!ctx.reviewForm || configReadOnly(ctx.requestText)) throw new ToolError('本次只查看配置。');
  const state=configTurn(ctx);
  if (entries.some(e=>!e.field.control)) throw new ToolError('配置项与普通文本字段须分批确认。');
  if (state.batches>=6 || entries.some(e=>state.blocked.has(e.field.label) || state.verified.get(e.field.label)?.value===e.value)) {
    throw new ToolError('该项已处理、已跳过，或本轮已达到批次上限。');
  }
  await verifyConfig(ctx,snap);
  if (closed.has(ctx) || rounds.get(ctx)!==snap) throw new ToolError('配置预览已失效。');
  rounds.delete(ctx);
  state.batches++;
  const proposed=new Map(entries.map(e=>[e.field.id,e.value]));
  const chosen=await ctx.reviewForm({origin:new URL(snap.tab.url).origin,entries,prices:snap.prices,embedded:snap.frame?.origin});
  ctx.signal.throwIfAborted();
  if (!chosen?.length) {
    stopConfig(ctx);
    return {text:JSON.stringify({applied:[],verified:[],failed:[],skipped:[...proposed.keys()],note:'用户已取消本批配置，之前的选择已保留，本次配置已结束。'}),ui:{kind:'text',preview:'已取消本批'}};
  }
  const accepted=checkedEntries(entries.map(e=>e.field),chosen);
  const changes=accepted.map(({field,value})=>({id:field.id,value}));
  const skipped=[...proposed.keys()].filter(id=>!changes.some(c=>c.id===id));
  const edited=new Set(changes.filter(c=>proposed.get(c.id)!==c.value).map(c=>c.id));
  for (const {field} of entries) if (edited.has(field.id) || skipped.includes(field.id)) state.blocked.add(field.label);
  let receipt:ConfigReceipt={applied:[],attempted:[]};
  try {
    for (let index=0; index<changes.length; index++) {
      ctx.progress?.({kind:'form',summary:`正在核对 ${index+1}/${changes.length}`,fields:[],note:'等待网页选项和报价更新'});
      receipt=await command(ctx,snap,{type:'step',index,...(!index?{changes}:{})});
      if (receipt.issue || receipt.pending || receipt.applied.length!==index+1) break;
    }
    if (receipt.attempted.length) {
      const final=await command(ctx,snap,{type:'finish'});
      receipt={...final,issue:final.issue||receipt.issue};
    }
  } catch (err) {
    stopConfig(ctx);
    ctx.signal.throwIfAborted();
    throw new ToolError('配置中断，未核对最终状态。',err instanceof Error ? err.message : undefined);
  }
  const applied=changes.filter(c=>receipt.applied.includes(c.id) && receipt.attempted.includes(c.id)).map(c=>c.id);
  const failed=changes.filter(c=>!applied.includes(c.id)).map(c=>c.id);
  const verified:FormResult['verified']=[];
  for (const {field,value} of accepted) {
    if (failed.includes(field.id)) state.blocked.add(field.label);
    else if (!edited.has(field.id)) {
      verified.push({id:field.id,label:field.label,value});
      state.verified.set(field.label,{value,path:field.path});
    }
  }
  const warnings=receipt.warnings || [];
  const problem=receipt.issue || (receipt.pending ? '页面仍在加载。' : failed.length ? '网页未保留部分配置。' : undefined);
  const note=problem ? `${problem} 已停止配置。` : '已核对所选配置，未提交。';
  if (problem) stopConfig(ctx);
  ctx.configProgress=()=>`已核对 ${state.verified.size} 项配置。${ctx.configStopped?'配置已停止。':state.drift.size?`有 ${state.drift.size} 项未匹配到先前核对的值。`:''}`;
  if (!applied.length && problem) throw new ToolError(note);
  const result:FormResult={applied,failed,skipped,verified,note,attempted:receipt.attempted,prices:receipt.prices,warnings,pending:receipt.pending};
  const ui=withConfigView({kind:'form',summary:`已核对 ${applied.length} 项${failed.length?`，待核对 ${failed.length} 项`:''}`,
    fields:entries.map(({field:{id,label}})=>({label,warning:failed.includes(id),status:skipped.includes(id)?'已跳过':applied.includes(id)?'已应用':receipt.attempted.includes(id)?'待核对':'未执行'})),
    note:problem || (warnings.length?'网页有提示。':'未提交或下单。')}, entries,result);
  return {text:JSON.stringify(result),ui};
}

export async function fillForm(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  if (ctx.liveOnly || ctx.comparison || ctx.draftOnly) throw new ToolError('本轮未启用网页填写。');
  if (!ctx.reviewForm || Object.keys(args).some(k => k !== 'changes')) throw new ToolError('填写仅接受 changes 字段，写入需用户确认。');
  if (closed.has(ctx)) throw new ToolError('本轮填表预览已结束。');
  const snap = rounds.get(ctx);
  if (!snap) throw new ToolError('本轮没有有效的表单识别结果。');
  const active = currentPage(ctx);
  if (active.tabId !== snap.tab.tabId || active.url !== snap.tab.url || (ctx.domTarget && ctx.domTarget.documentId !== snap.documentId)) {
    throw new ToolError('页面已变化，之前的字段编号已失效。');
  }
  const { tab, fields, documentId, token, scope } = snap;
  const entries = checkedEntries(fields, args.changes);
  if (entries.some(e=>e.field.control)) return applyConfig(ctx,snap,entries);
  if (configs.has(ctx) && configReadOnly(ctx.requestText)) throw new ToolError('本轮只查看配置。');
  const proposed = new Map(entries.map(({ field, value }) => [field.id, value]));
  await checkGrant(ctx, true, scope);
  await checkActive(tab, ctx.signal);
  // 表单预览由用户单独确认，独立于工具自动执行偏好。
  if (closed.has(ctx) || rounds.get(ctx) !== snap) throw new ToolError('本轮识别结果已失效，填写已停止。');
  closed.add(ctx);
  rounds.delete(ctx);
  const chosen = await ctx.reviewForm({ origin: new URL(tab.url).origin, entries });
  ctx.signal.throwIfAborted();
  if (!chosen?.length) {
    const cancelled: FormResult = { applied: [], failed: [], skipped: [...proposed.keys()], verified: [], note: '用户已取消填写，表单未改。' };
    return { text: JSON.stringify(cancelled), ui: { kind: 'text', preview: '已取消' } };
  }
  const accepted = checkedEntries(entries.map(e => e.field), chosen);
  const changes = accepted.map(({ field, value }) => ({ id: field.id, value }));
  const verify = changes.filter(({ id, value }) => proposed.get(id) === value && !privateValue(value)).map(c => c.id);
  await checkGrant(ctx, true, scope);
  await checkActive(tab, ctx.signal);
  ctx.checkNavigation?.(tab.tabId);
  ctx.targets?.assertUnchanged(tab.tabId);
  let result: FormWriteResult;
  try {
    const response = await runDocumentExtractor<FormWriteResult>(tab.tabId, 'fillForm', { expected: tab.url, token, scope, changes, verify }, documentId, ctx.signal);
    if (!response.result || response.documentId !== documentId) throw new Error();
    result = response.result;
    await checkActive(tab, ctx.signal);
  } catch {
    ctx.signal.throwIfAborted();
    throw new ToolError('填写已停止，结果未核实。');
  }
  await checkGrant(ctx, true, scope);
  const skipped = [...proposed.keys()].filter(id => !changes.some(c => c.id === id));
  if (!result.applied.length) throw new ToolError(result.note || '未能确认填写结果。');
  const summary: FormResult = { applied: result.applied, failed: result.failed, skipped, verified: [], note: result.note };
  // 只用原建议生成回执；逐项控制长度，避免外层工具截断 JSON 或部分回显长文本。
  let remaining = LIMITS.toolResultMax - JSON.stringify(summary).length - 32;
  for (const { field: { id, label } } of entries) {
    if (!verify.includes(id) || !result.applied.includes(id) || !result.confirmed.includes(id)) continue;
    const receipt = { id, label, value: proposed.get(id)! };
    const size = JSON.stringify(receipt).length + 1;
    if (size > remaining) { summary.truncated = true; continue; }
    remaining -= size;
    summary.verified.push(receipt);
  }
  return { text: JSON.stringify(summary), ui: { kind: 'form',
    summary: `已填 ${result.applied.length} 项${result.failed.length ? `，待核对 ${result.failed.length} 项` : ''}${skipped.length ? `，跳过 ${skipped.length} 项` : ''}`,
    fields: entries.map(({ field }) => ({ label: fieldLabel(field), warning: result.failed.includes(field.id),
      status: skipped.includes(field.id) ? '已跳过' : result.applied.includes(field.id) ? '已填入' : '待核对' })),
    note: '未发送或提交。' } };
}
