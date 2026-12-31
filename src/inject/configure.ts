import { allowsExplore, configMatches, multiValue, type ConfigCommand, type ConfigReceipt, type ConfigStatus } from '@/core/forms/config';
import { checkedEntries, fieldProblem, type FormChange, type FormField, type FormSnapshot } from '@/core/forms/protocol';
import { closePreview, formCurrent, inspectForm, onPreviewEnd, panelPreview } from './forms';
import { clean, configDocument, delay, reach, safeText, text, type ConfigControl, type ConfigField } from './configControl';
import { runtimeLive } from './pageAddress';
import { nativeControls } from './choiceNative';
import { groupControls } from './choiceGroups';
import { popupControls } from './choicePopup';

interface Bound {
  control: ConfigControl;
  field: FormField;
  identity: string;
  parent: Element | null;
  form: HTMLFormElement | null;
}
interface Preview {
  token: string;
  href: string;
  frame?: {origin:string; position:number};
  fields: Bound[];
  // 只有本轮亲自展开的菜单，才可在查看下一项前自动收起。
  opened?: HTMLElement;
  prices: string[];
  plan?: (FormChange & {target: Bound})[];
  attempted: string[];
  interrupted: boolean;
  busy: boolean;
  issue?: string;
}
let current: Preview | undefined;
const refs = new WeakMap<HTMLElement,string>();
let next = 0;
const stale = '原配置、候选项或所在页面已变化。';
const optionKey = (field: ConfigField) => [field.label,field.kind,field.control];
function identity({el,field}: ConfigControl) {
  const form=el.closest('form');
  return JSON.stringify([...optionKey(field),el.tagName,el.id,el.getAttribute('name'),el.getAttribute('role'),el.getAttribute('type'),form?.action]);
}
function fieldId(el:HTMLElement) {
  let id=refs.get(el);
  if (!id) { id='c'+ ++next; refs.set(el,id); }
  return id;
}
function valid(c: ConfigControl) {
  const {label,current,options,unavailable,control,path,branches}=c.field;
  if (!safeText(label) || (options && (!options.every(safeText) || new Set(options).size!==options.length)) ||
      unavailable?.some(v=>!safeText(v)) || path?.some(v=>!safeText(v)) || branches?.some(v=>!options?.includes(v))) return false;
  if (current && !(control==='multi' ? multiValue(current)?.every(safeText) : safeText(current))) return false;
  return !c.field.hint || safeText(c.field.hint);
}
function activeModal() {
  const dialogs=Array.from(document.querySelectorAll<HTMLElement>('dialog[open],[role="dialog" i],.next-drawer,.next-dialog,.ant-drawer-content,.el-drawer'))
    .filter(el=>!el.closest('[hidden],[inert],[aria-hidden="true" i]') && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
  const modal=dialogs.findLast(el=>el.matches('dialog[open],[aria-modal="true" i]'));
  if (modal) return modal;
  // 有些抽屉没有 aria-modal。只把占据主要视野且实际可见的配置层作为当前范围。
  return dialogs.findLast(el=>{
    const r=el.getBoundingClientRect();
    const x=Math.max(0,r.left),y=Math.max(0,r.top),w=Math.min(innerWidth,r.right)-x,h=Math.min(innerHeight,r.bottom)-y;
    return w>=260 && h>=160 && w*h>=innerWidth*innerHeight*.28 && !!el.querySelector('select,[role="combobox" i],.next-select,.ant-select,.el-select,input[type="number" i]') &&
      [[.15,.15],[.85,.15],[.15,.85],[.85,.85]].some(([dx,dy])=>el.contains(document.elementFromPoint(x+w*dx,y+h*dy)));
  });
}
// 同一标题下按操作类型区分配置项，类型也相同时保留重名标记。
function distinguish(controls: ConfigControl[]) {
  const kinds=new Map<string,Set<ConfigField['kind']>>();
  for (const {field:{label,kind}} of controls) {
    if (!kinds.has(label)) kinds.set(label,new Set());
    kinds.get(label)!.add(kind);
  }
  const suffix={select:'选项',radio:'单选',checkbox:'开关',number:'数值'};
  for (const {field} of controls) {
    if (kinds.get(field.label)!.size>1) field.label+=` · ${suffix[field.kind]}`;
  }
}
function scan() {
  const menus=popupControls();
  for (const {el,field} of menus) if (!field.label) {
    field.unnamed=true;
    field.label=`下拉菜单（${fieldId(el)}）`;
  }
  const custom=[...menus,...groupControls()].filter(valid);
  const skip=new Set<HTMLElement>();
  for (const {el,field} of custom) {
    skip.add(el);
    if (field.control!=='native') for (const input of el.querySelectorAll<HTMLElement>('input,select')) skip.add(input);
  }
  // 搜索式下拉和步进器的内嵌输入框由对应控件处理。
  for (const el of document.querySelectorAll<HTMLElement>('[role="combobox" i] input,input[role="combobox" i],input[role="spinbutton" i]:not([type="number" i])')) skip.add(el);
  // 有活动弹层时只保留层内的配置项。
  const modal=activeModal();
  if (modal) for (const el of document.querySelectorAll<HTMLElement>('input,textarea,select,[contenteditable]')) if (!modal.contains(el)) skip.add(el);
  const native=nativeControls(skip);
  // 选择控件统一从普通填表候选中排除。
  for (const el of document.querySelectorAll<HTMLElement>('select,input:is([type="checkbox" i],[type="radio" i])')) skip.add(el);
  const controls=[...custom,...native.controls].filter(c=>!modal || modal.contains(c.el)).sort((a,b)=>a.el.compareDocumentPosition(b.el)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
  distinguish(controls);
  for (const {field} of controls) {
    if (field.unnamed && (!field.current || controls.some(c=>c.field!==field && c.field.unnamed && c.field.current===field.current))) {
      field.disabled=true;
      field.hint='未命名菜单的当前值为空，或与其他菜单相同。';
    }
  }
  return {controls,skip,truncated:native.truncated};
}

// 只取页面已显示的报价和校验短句，不读取订单、地址或输入值，也不把旧价格推算成新价格。
function status(): ConfigStatus {
  const prices=new Set<string>(),warnings=new Set<string>();
  const scope=activeModal() || document.body;
  let pending=false, checked=0;
  const price=/[¥￥$€£]\s*\d[\d,.]*|\d[\d,.]*\s*(?:元|(?:CNY|RMB|USD|EUR)\b)/i;
  const warning=/不兼容|不支持|不可用|超出|无库存|库存不足|售罄|缺货|请选择|错误|失败|invalid|incompatible|unavailable|out of stock/i;
  const selector='output,[aria-busy="true" i],[role="status" i],[role="alert" i],[aria-live],[class*="price" i],[id*="price" i],[class*="cost" i],[class*="amount" i],[class*="total" i],[class*="error" i],[class*="warning" i],[class*="loading" i],footer';
  function add(el: Element) {
    if (!scope.contains(el) || el.closest('del,s,strike,[hidden],[aria-hidden="true" i],select,textarea,[contenteditable],[role="textbox" i],[role="option" i]') || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return;
    const value=text(el);
    if (el.matches('[aria-busy="true" i]') || /正在加载|正在计算|计算中|加载中|正在刷新|^loading\b/i.test(value)) pending=true;
    if (!value || value.length>120) return;
    if (price.test(value) && prices.size<8 && !el.querySelector('del,s,strike') && safeText(value.replace(/应付费用|应付金额|支付总额|付款金额/g,'报价'))) prices.add(value);
    if (warnings.size<6 && safeText(value) && (el.matches('[role="alert" i]') || warning.test(value))) warnings.add(value);
  }
  if (scope.matches(selector)) add(scope);
  for (const el of scope.querySelectorAll(selector)) {
    if (++checked>240) break;
    add(el);
  }
  const walker=document.createTreeWalker(scope,NodeFilter.SHOW_TEXT);
  for (let node=walker.nextNode(),i=0;node && ++i<=6000 && (prices.size<8 || warnings.size<6);node=walker.nextNode()) {
    const parent=node.parentElement, line=node.nodeValue || '';
    if (!parent || line.length>100 || !(price.test(line) || warning.test(line)) || parent.closest('script,style,noscript,button,a,[role="option" i]')) continue;
    if (parent.parentElement && parent.parentElement.childElementCount<=5 && /价格|应付|报价|合计|费用|总计|合共|总价|price|cost|total/i.test(text(parent.parentElement))) add(parent.parentElement);
    add(parent);
  }
  const unique=[...prices].filter(p=>![...prices].some(other=>other!==p && other.includes(p) && !/\d$/.test(other.slice(0,other.indexOf(p))) && !/^[\d.]/.test(other.slice(other.indexOf(p)+p.length))));
  return {prices:unique,warnings:[...warnings],pending:pending||undefined};
}

function binding(c: ConfigControl, last?: Bound): Bound {
  const {el}=c;
  const id=fieldId(el);
  const r=el.getBoundingClientRect();
  const field: FormField={...c.field,id,required:el.matches(':required,[aria-required="true" i]'),filled:!!c.field.current,
    rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)},
    inViewport:r.bottom>0 && r.right>0 && r.x<innerWidth && r.y<innerHeight};
  if (last && last.identity===identity(c) && last.field.current===field.current && !field.expanded && !field.options?.length && last.field.options?.length &&
      (field.control==='dropdown' || (field.control==='multi' && field.expanded===false))) {
    field.options=last.field.options;
    field.branches=last.field.branches;
    field.unavailable=last.field.unavailable;
    field.path=last.field.path;
    field.partial=last.field.partial;
    field.observed=true;
  }
  return {field,control:c,identity:identity(c),parent:el.parentElement,form:el.closest('form')};
}
interface ScanRequest { expected:string; scope:string; previous?:string; frame?:Preview['frame'] }
function correctDocument(expected:string,frame?:Preview['frame']) {
  if (!runtimeLive() || !configDocument() || !document.body) return false;
  if (!frame) return window===top && location.href===expected;
  return window!==top && parent===top && parent[frame.position]===window && location.origin===frame.origin;
}
export function inspectConfig(req: ScanRequest): FormSnapshot | null {
  if (!req.scope || !correctDocument(req.expected,req.frame)) return null;
  const previous=current && !current.interrupted && current.token===req.previous && formCurrent(current.token,req.scope,location.href) ? current : undefined;
  const {controls,skip,truncated}=scan();
  const ordinary=req.frame ? panelPreview(req.scope) : inspectForm(req,skip);
  if (!ordinary) return null;
  const info=status();
  const view:Preview={token:ordinary.token,fields:[],href:location.href,frame:req.frame,prices:info.prices || [],attempted:[],interrupted:false,busy:false};
  current=view;
  const life=new AbortController();
  const interrupt=(event:Event)=>{
    if (event.isTrusted && (!view.busy || event.type==='keydown' || event.type==='pointerdown')) view.interrupted=true;
  };
  for (const event of ['keydown','pointerdown','input','change']) document.addEventListener(event,interrupt,{capture:true,signal:life.signal});
  const hide=()=>{ if (document.visibilityState!=='visible') view.interrupted=true; };
  document.addEventListener('visibilitychange',hide,{signal:life.signal});
  onPreviewEnd(()=>{life.abort(); if (current===view) current=undefined;});
  let remaining=17500;
  const fields: FormField[]=[];
  const duplicate=new Set<string>(), seen=new Set<string>();
  for (const control of controls) {
    const key=control.field.label;
    if (seen.has(key)) duplicate.add(key);
    seen.add(key);
  }
  for (const control of controls) {
    const prior=previous?.fields.find(b=>b.control.el===control.el);
    const target=binding(control,prior);
    const {field}=target;
    if (prior && previous?.opened===control.el && field.expanded && prior.identity===target.identity && prior.parent===target.parent && prior.field.current===field.current) view.opened=control.el;
    if (duplicate.has(field.label)) { field.disabled=true; field.hint='页面上有多个同名配置项。'; }
    if ((field.options?.length || 0)>120) {
      field.options=field.options!.slice(0,120);
      if (field.branches) field.branches=field.branches.filter(name=>field.options!.includes(name));
      field.partial=true;
    }
    if ((field.unavailable?.length || 0)>24) { field.unavailable=field.unavailable!.slice(0,24); field.partial=true; }
    const length=JSON.stringify(field).length+1;
    if (length>remaining || fields.length>=80) { ordinary.truncated=true; continue; }
    remaining-=length;
    view.fields.push(target);
    fields.push(field);
  }
  for (const f of ordinary.fields) {
    const size=JSON.stringify(f).length+1;
    if (size>remaining || fields.length>=80) { ordinary.truncated=true; break; }
    remaining-=size;
    fields.push(f);
  }
  return {fields,token:view.token,truncated:ordinary.truncated || truncated,...info};
}

// 重定位联动子项时核对唯一名称、控件标识、所属表单和原节点的连接状态。
function resolve(bound: Bound, controls:ConfigControl[], linked: boolean) {
  const matches=controls.filter(c=>c.field.label===bound.field.label);
  if (matches.length!==1) return;
  const found=matches[0], {el}=found;
  if (identity(found)!==bound.identity || el.closest('form')!==bound.form) return;
  if (el!==bound.control.el) {
    if (bound.field.unnamed || !linked || bound.control.el.isConnected || !el.id && !el.getAttribute('name')) return;
    if (el.id && document.getElementById(el.id)!==el) return;
    if (!el.id && el.parentElement!==bound.parent) return;
  } else if (el.parentElement!==bound.parent) return;
  return found;
}
function unaltered(original:Bound, found:ConfigControl) {
  const before=original.control.field, after=found.field;
  if (before.current!==after.current || after.disabled || original.control.signature!==found.signature) return false;
  if (before.expanded && after.expanded===false && (after.control==='dropdown' || after.control==='multi')) return true;
  return JSON.stringify(before)===JSON.stringify(after);
}
function audit(view:Preview, controls:ConfigControl[]): ConfigReceipt {
  const applied:string[]=[];
  for (const {id,target,value} of view.plan || []) {
    if (!view.attempted.includes(id)) continue;
    const found=resolve(target,controls,true);
    if (found && configMatches(found.field,value,target.field.path)) applied.push(id);
  }
  return {applied,attempted:view.attempted,...status(),issue:view.issue};
}
// 等待控件值、下级选项、加载标志和报价稳定。
async function settle(view:Preview, alive:()=>boolean, finish=false) {
  const start=performance.now();
  let changed=start, prior='';
  while (alive()) {
    const {controls}=scan();
    const receipt=audit(view,controls);
    const stamp=JSON.stringify([controls.slice(0,100).map(c=>c.field),receipt]);
    const now=performance.now();
    if (stamp!==prior) { changed=now; prior=stamp; }
    const ready=!receipt.pending && receipt.applied.length===view.attempted.length;
    if (ready && now-start>=(finish?550:360) && now-changed>=200) return receipt;
    if (now-start>=2600) return {...receipt,pending:receipt.pending || now-changed<200 || undefined};
    await delay(now-start<800?85:160);
  }
  throw new Error(stale);
}

// 弹层会遮住下一行的控件。切换目标时只收起自己展开、仍能验证归属的那一层。
async function clearMenu(view:Preview, next:Bound, controls:ConfigControl[], alive:()=>boolean) {
  if (!view.opened || view.opened===next.control.el) return controls;
  const prior=view.fields.find(b=>b.control.el===view.opened);
  const menu=prior && resolve(prior,controls,false);
  view.opened=undefined;
  if (!prior || !menu || !menu.field.expanded) return controls;
  if (!unaltered(prior,menu)) throw new Error(stale);
  await menu.act({action:'close'},alive);
  if (!alive()) throw new Error(stale);
  const fresh=scan().controls;
  const after=resolve(prior,fresh,false);
  if (!after || after.field.expanded || after.field.current!==menu.field.current) throw new Error('查看选项时页面改变了当前值，已停止。');
  return fresh;
}
async function run(view: Preview, cmd: ConfigCommand, alive:()=>boolean): Promise<ConfigReceipt> {
  if (cmd.type==='finish') return settle(view,alive,true);
  let {controls}=scan();
  if (cmd.type==='explore') {
    const bound=view.fields.find(b=>b.field.id===cmd.id);
    if (!bound || view.plan || !allowsExplore(bound.field,cmd.op) || !resolve(bound,controls,false)) throw new Error(stale);
    if (cmd.op.action==='open' || cmd.op.action==='hover') controls=await clearMenu(view,bound,controls,alive);
    const control=resolve(bound,controls,false);
    if (!control || !unaltered(bound,control)) throw new Error(stale);
    if (cmd.op.action==='scroll' && !cmd.op.direction) {
      if (!reach(control.el)) throw new Error('当前配置项不可操作。');
    } else await control.act(cmd.op,alive);
    await delay(120);
    if (!alive()) throw new Error(stale);
    const fresh=scan().controls;
    const after=resolve(bound,fresh,true);
    if (after?.field.expanded && !control.field.expanded && after.el===control.el) view.opened=after.el;
    if (after && after.field.current!=null && control.field.current!=null && after.field.current!==control.field.current && after.field.control===control.field.control) view.issue='查看选项时页面改变了当前值，已停止。';
    return audit(view,fresh);
  }
  if (cmd.type!=='step' || cmd.index!==view.attempted.length || view.issue) throw new Error(stale);
  if (!cmd.index) {
    if (view.plan || !cmd.changes) throw new Error(stale);
    const entries=checkedEntries(view.fields.map(b=>b.field),cmd.changes);
    if (JSON.stringify(status().prices)!==JSON.stringify(view.prices)) throw new Error('核对期间页面报价发生变化，未应用配置。');
    view.plan=entries.map(({field,value})=>{
      const target=view.fields.find(b=>b.field===field)!;
      const control=resolve(target,controls,false);
      if (!control || !unaltered(target,control)) throw new Error(stale);
      return {id:field.id,value,target};
    });
  } else if (cmd.changes || audit(view,controls).applied.length!==cmd.index) throw new Error('上一步结果已被网页改写，停止联动。');
  const plan=view.plan;
  if (!plan || !plan[cmd.index]) throw new Error(stale);
  const entry=plan[cmd.index];
  const {id,value,target}=entry;
  if (view.opened && view.opened!==target.control.el) {
    controls=await clearMenu(view,target,controls,alive);
    if (cmd.index) {
      if (audit(view,controls).applied.length!==cmd.index) throw new Error(stale);
    } else {
      if (JSON.stringify(status().prices)!==JSON.stringify(view.prices)) throw new Error(stale);
      for (const item of plan) {
        const found=resolve(item.target,controls,false);
        if (!found || !unaltered(item.target,found)) throw new Error(stale);
      }
    }
  }
  const control=resolve(target,controls,cmd.index>0);
  if (!control || control.field.disabled) throw new Error('联动后此项缺失、重名或已禁用，已停止配置。');
  const field=control.field;
  const popup=field.control==='dropdown' || (field.control==='multi' && field.expanded!==undefined);
  if (!popup && fieldProblem({...target.field,...field},value)) throw new Error('联动后选项、范围或步长已变化，已停止配置。');
  view.attempted.push(id);
  if (!configMatches(field,value,target.field.path)) {
    await control.act({action:'set',value,path:target.field.path},alive);
  }
  const receipt=await settle(view,alive);
  if (!receipt.applied.includes(id) || receipt.pending) receipt.issue='页面未稳定或没有保留预期值，已停止后续操作。';
  return receipt;
}
export async function configure(cmd:ConfigCommand): Promise<ConfigReceipt> {
  const view=current;
  const alive=()=>!!view && view===current && !view.interrupted && correctDocument(cmd.expected,view.frame) && formCurrent(cmd.token,cmd.scope,view.href);
  if (!view || view.token!==cmd.token) return {applied:[],attempted:[],issue:stale};
  if (cmd.type==='stop') { view.interrupted=true; closePreview(); return {applied:[],attempted:[]}; }
  if (!alive() || view.busy) return {applied:[],attempted:view.attempted,issue:stale};
  view.busy=true;
  try {
    const result=await run(view,cmd,alive);
    if (!alive()) return {applied:[],attempted:view.attempted,issue:stale};
    view.issue=result.issue;
    return result;
  } catch (err) {
    view.issue=err instanceof Error && /^[一-龥，、。；：\s]{2,80}$/.test(err.message) ? clean(err.message) : stale;
    return alive() ? audit(view,scan().controls) : {applied:[],attempted:view.attempted,issue:stale};
  } finally { view.busy=false; }
}
