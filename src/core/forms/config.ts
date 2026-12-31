import type { FormChange, FormField } from './protocol';

export type ConfigKind = 'dropdown'|'cards'|'switch'|'slider'|'stepper'|'native'|'multi';
export interface ConfigDetails {
  control: ConfigKind;
  current?: string;
  unavailable?: string[];
  // 用于菜单导航的可展开父项。
  branches?: string[];
  // 无有效标题的控件按本轮节点编号定位，重绘后绑定失效。
  unnamed?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  partial?: boolean;
  path?: string[];
  // 上次展开时记录的选项，应用时按实际可选项核对。
  observed?: boolean;
}
export interface ConfigField extends ConfigDetails {
  label: string;
  kind: 'select'|'radio'|'checkbox'|'number';
  options?: string[];
  min?: string;
  max?: string;
  step?: string;
  hint?: string;
}
export const menuKeys = ['ArrowUp','ArrowDown','ArrowRight','ArrowLeft','Escape','Home','End'] as const;
export const exploreActions = ['scan','open','close','hover','scroll','key'] as const;
export interface ConfigOp {
  action: 'open'|'close'|'hover'|'scroll'|'key'|'set';
  value?: string;
  option?: string;
  key?: typeof menuKeys[number];
  direction?: 'up'|'down';
  path?: string[];
}
export interface Explore {
  config?: boolean;
  target?: string;
  operation?: ConfigOp;
  waitMs?: number;
}
export interface ConfigStatus { prices?: string[]; warnings?: string[]; pending?: boolean; issue?: string; embedded?: string }
export interface ConfigReceipt extends ConfigStatus { applied: string[]; attempted: string[] }
export type ConfigAction =
  | {type:'explore'; id:string; op:ConfigOp}
  | {type:'step'; changes?:FormChange[]; index:number}
  | {type:'finish'}
  | {type:'stop'};
export type ConfigCommand = { scope:string; expected:string; token:string } & ConfigAction;

// 仅影响工具排序与配置资料的呈现，写权限独立校验。
export function isConfigTask(text = '') {
  return /配置(?!文件)|选项|下拉|选中(?!的?(?:文字|内容|文本|段落|单词|原文))|选定|可选|选配|选规格|选一下|选哪个|选择(?![，。？！])|帮我选|帮我配|怎么配|配一(?:下|台|套)|怎么选|可用区|系统盘|选个|选一(?:台|款|个|套)|配好|能选|有哪些可以选|改选|切换到|单选|多选|套餐|规格|联动|级联|滑块|步进|筛选|勾选|选到|选成|选为|选取|调到|调成|设置为|设置成|(?:展开|收起|多级)的?菜单|\b(?:configure|configuration|options?|choose|dropdown|select|slider|filter|combo ?box|radio buttons?)\b/i.test(text)
    || /预算|每(?:年|月)不超过|多少钱以内|\bbudget\b/i.test(text) && /帮我挑|给我挑|哪种|哪款|哪套|搭建|部署|服务器|怎么搭配|合适的|\b(?:pick|recommend|deploy)\b/i.test(text)
    || /(?:地域|镜像|操作系统|存储|带宽|版本|型号|机型|容量|尺寸|颜色|数量|区域).{0,10}(?:换成|改成|改到|改为|换为|换到|设成|设为|选|有哪些)/.test(text);
}
export function interactionLimited(text = '') {
  // 针对购买、提交等按钮的限制与整页只读分开识别。
  const intent=text.replace(/(?:不[要许能]?|(?<!识)别)\s*(?:点(?:击)?|操作|触发)\s*[「“"']?(?:立即)?(?:购买|下单|开通|支付|确认|提交)|(?:do not|don['’]t|never) click (?:buy|submit|pay)\b/gi,'');
  return /(?:禁止|不[要许用能]?|(?<!识)别|无需)\s*(?:再|实际|自动|帮我|自行)?\s*(?:点|操作(?!系统)|展开|交互|悬停|滚动|触发|动网页)|只(?:看|读)当前可见|仅观察|只观察|\b(?:do not|don['’]t|never) (?:click|operate|open|interact)|\bread[ -]only\b/i.test(intent);
}
export function configReadOnly(text = '') {
  // “只改地域，其他不改”仅限制其他字段。
  const intent=text.replace(/(?:其他|其它|其余|剩下的)(?:的|项目|项|选项|配置)?(?:都)?\s*(?:不(?:要)?|别)(?:改动|修改|更改|改|动)(?=[，,。；;！!\s]|$)/g,'');
  return interactionLimited(intent) || /(?:不(?:要再?|[许用能])?|禁止|无需|(?<!识)别|先不|暂不)\s*(?:帮我|实际|自动|再)?\s*(?:改|修改|更改|填|写入|选中|选择|配置|设置|切换|应用)|(?:只|仅)(?:要|需)?(?:看看|查看|分析|读|解释|推荐|建议|说说|查询|对比|比较)|\b(?:don['’]t|do not|never) (?:change|fill|modify|set|select)\b/i.test(intent);
}

export function exploration(args: Record<string,unknown>): Explore {
  const { action='scan', target, waitMs, option, key, direction, config } = args;
  if ((config!==undefined && typeof config!=='boolean') || Object.keys(args).some(k=>!['action','target','waitMs','option','key','direction','config'].includes(k))) throw new Error('当前页识别参数无效，config 仅支持布尔值。');
  if (waitMs!==undefined && (typeof waitMs!=='number' || !Number.isInteger(waitMs) || waitMs<0 || waitMs>5000)) throw new Error('等待时间为 0–5000 毫秒。');
  if (typeof action!=='string' || !exploreActions.some(v=>v===action)) throw new Error('action 仅支持 scan、open、close、hover、scroll 和 key。');
  if ((action==='scan' ? target!==undefined : typeof target!=='string' || !target.trim() || target.length>120) ||
      (option!==undefined && (action!=='hover' || typeof option!=='string' || !option.trim() || option.length>120)) ||
      (action==='key' ? !menuKeys.some(k=>k===key) : key!==undefined) ||
      (direction!==undefined && (action!=='scroll' || (direction!=='up' && direction!=='down')))) throw new Error('控件编号或操作参数无效。hover 的 option 为选项原文，key 仅支持方向键、Home、End 和 Escape。');
  if (action==='scan') return {waitMs,config};
  return {target:target as string, waitMs, operation:{action, option, key, direction} as ConfigOp};
}
export function allowsExplore(field: FormField, op: ConfigOp) {
  if (!field.control || field.disabled || op.action==='set') return false;
  if (op.action==='hover') return !op.option || !!field.options?.includes(op.option);
  if (op.action==='scroll' && !op.direction) return true;
  if (field.control==='multi' && field.expanded===undefined) return false;
  return (field.control==='dropdown' || field.control==='multi') && (op.action!=='key' || field.expanded===true);
}
export function configMatches(field:Pick<FormField,'kind'|'control'|'current'>,value:string,path?:string[]) {
  if (field.kind==='number') return !!field.current && +field.current===+value;
  if (field.control==='multi') {
    const a=multiValue(field.current || ''), b=multiValue(value);
    return !!a && !!b && a.length===b.length && a.every(v=>b.includes(v));
  }
  if (field.current===value) return true;
  if (path?.length && field.current) {
    const parts=field.current.split(/\s*(?:\/|>|›|»|→)\s*/);
    return parts.length===path.length+1 && parts.at(-1)===value && path.every((p,i)=>p===parts[i]);
  }
  return false;
}
export function multiValue(value: string): string[] | undefined {
  try {
    const list: unknown = JSON.parse(value);
    if (Array.isArray(list) && list.length<=30 && list.every(v=>typeof v==='string' && v.length<=120) && new Set(list).size===list.length) return list;
  } catch { /* 不是选项列表 */ }
}
export function displayConfig(value?: string) {
  if (value?.startsWith('[')) {
    const list=multiValue(value);
    if (list) return list.join('、') || '未选';
  }
  return value || '未选';
}
