import { PRIVATE_INPUT } from '@/core/content/semantics';
import { CODE_EDITORS } from '@/core/drafts/protocol';
import type { ConfigField, ConfigOp } from '@/core/forms/config';
import { sensitive } from './forms';

export type { ConfigField, ConfigOp };
export interface ConfigControl {
  el: HTMLElement;
  field: ConfigField;
  // 仅在隔离世界中比对；原生 option.value 等内部标识不进入模型资料。
  signature?: string;
  act: (op: ConfigOp, alive: () => boolean) => Promise<void> | void;
}

export const clean = (s?: string | null) => s?.replace(/\s+/g,' ').trim() || '';
export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export function configDocument() {
  return document.visibilityState==='visible' && (window===top || (parent===top && location.protocol==='https:' && window.origin===location.origin));
}
const blocked = `a[href],area,[href],[role="link" i],[formaction],[formtarget],[download],[data-url],[data-href],[data-to],[popovertarget],button:not([type="button" i]),input:is([type="submit" i],[type="image" i],[type="reset" i],[type="button" i]),[role="alertdialog" i],${PRIVATE_INPUT},[contenteditable],${CODE_EDITORS}`;
const hidden = '[hidden],[inert],[aria-hidden="true" i],[data-yezhou-ignore],[data-yezhou-toolbar],script,style,template,noscript';
const skip = `${hidden},input,select,textarea,option,[contenteditable],[role="textbox" i],[role="searchbox" i],${CODE_EDITORS}`;
const danger = /购买|下单|立即买|去买|订购|加入购物车|支付|付费|付款|充值|提现|结算|开通|续费|退订|退款|转账|交易|提交|发送|上传|发布|代扣|免密|登录|退出|登出|注销|注册|保存|重启|停止服务|清空|邀请|添加成员|应用设置|确认|确定|同意|接受|授权|签署|条款|协议|绑定|删除|注销|重置|移除|验证码|安全验证|人机验证|滑动验证|密码|密钥|助记词|口令|身份|证件|账号|账户|余额|地址簿|住址|收货|联系方式|手机号|电话|邮箱|姓名|出生|年龄|健康|病历|订单|银行卡|信用卡|折扣码|优惠码|联系人|收件人|开票|发票|购物车|(?:^|[^a-z])(?:buy|apply|approve|purchase|place.?order|checkout|order|cart|billing|subscribe|renew|transfer|pay(?:ment)?|charge|commit|delete|remove|reset|post|publish|send|submit|save|confirm|accept|agree|terms|consent|login|sign.?in|sign.?up|account|address|user|email|mobile|phone|contact|birthday|age|balance|captcha|verify|verification|signature|passport|identity|private|secret|password|token|pin|otp|credit|cardnumber|payment|sso|auth|security)(?:$|[^a-z])/i;
const transaction = /buy(?:now)?|purchase|placeorder|checkout|addtocart|payment|autorenew|subscription|submit|delete|signout|signoff|logout|logoff|autopay|changepassword|confirm|consent|acceptterms|creditcard|cardnumber|password|captcha|verificationcode|onetimecode|personali[dD]|idcard|phone(number)?|realname|username|emailaddress/i;
const looksPrivate = /[\p{Cf}\u0000-\u001f\u007f@]|(?:https?|file|data|blob|javascript):|www\.|(?:\d[ -]?){9}|[\da-z_-]{30,}|\b(?:sk-|gh[pousr]_|Bearer\s+)\S{6,}/iu;
function forbidden(s: string) {
  const value = s.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2');
  const joined = value.replace(/[^\p{L}\p{N}]/gu,'');
  return danger.test(value) || danger.test(joined) || transaction.test(joined) || sensitive(s);
}
export function safeText(value: string) {
  return !!value.trim() && value.length <= 120 && !looksPrivate.test(value) && !forbidden(value);
}

// 按文本节点提取控件的可见短说明，跳过编辑区和隐藏选项。
export function text(el?: Element | null) {
  if (!el || el.closest(skip)) return '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let result = '', count = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++count > 160 || result.length > 320) return '';
    const parent = node.parentElement;
    if (!parent || parent.closest(skip) || !parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
    const word = clean(node.nodeValue);
    if (word) result += (result ? ' ' : '') + word.slice(0,321);
  }
  return result.length <= 320 ? result : '';
}
function directText(el: Element) {
  return clean(Array.from(el.childNodes).filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.nodeValue).join(' '));
}
// 组件库给内部搜索框的默认无障碍名称描述的是控件类型，不是所在行的名称。
export function genericLabel(value: string) {
  return /^(?:select(?: box)?|combo[ -]?box|drop[ -]?down|cascader(?: select)?|number[ -]?picker|spinbutton|请选择|下拉(?:选择)?框|选择器)$/i.test(value);
}
export function associatedLabel(el: HTMLElement) {
  const ids = clean(el.getAttribute('aria-labelledby'));
  const named = ids && ids.split(' ').slice(0,4).map(id=>text(document.getElementById(id))).join(' ').trim();
  const native = el instanceof HTMLSelectElement || el instanceof HTMLInputElement;
  const linked = native ? el.labels?.[0] : el.closest('label') || (el.id && document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(el.id)}"]`));
  const caption = linked && linked.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && !linked.closest(hidden)
    ? directText(linked) || (!linked.contains(el) || native && !linked.querySelector('[role="combobox" i]') ? text(linked) : '') : '';
  return [named, clean(el.getAttribute('aria-label')), caption].find(s=>s && !genericLabel(s)) || '';
}
const otherInput = 'input,textarea,button,a,select,[contenteditable],[aria-expanded],[aria-haspopup],[role="combobox" i],[role="radio" i],[role="tab" i],[role="button" i],.next-select,.next-number-picker,.ant-select,.el-select';
function shortLabel(value: string) {
  const s=value.replace(/^\s*[*＊]\s*|[：:*＊\s]+$/g,'');
  return s.length<=48 && /[\p{L}]/u.test(s) && !genericLabel(s) ? s : '';
}
function captionOf(node: Element | null) {
  if (!node || node.matches(otherInput) || node.querySelector(otherInput)) return '';
  return shortLabel(text(node));
}
// 向上跨过包装层，但不跨行借用另一项的标题、值、页面正文或隐藏内容。
function rowLabel(el: HTMLElement) {
  let node: Element | null = el;
  for (let i=0; i<10 && node?.parentElement && node.parentElement!==document.body; i++,node=node.parentElement) {
    const parent: HTMLElement = node.parentElement;
    const headings=parent.childElementCount<=24 ? Array.from(parent.children).filter(n=>n!==node && n.matches('legend,dt,th,label:not([for]),[role="rowheader" i],[class*="label" i],.title,[class$="-title" i]')) : [];
    const prev=node.previousElementSibling;
    const heading=headings.length===1 ? captionOf(headings[0]) : '';
    if (heading && (headings[0].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return heading;
    const leading=node.previousSibling;
    if (leading?.nodeType===Node.TEXT_NODE) {
      const s=shortLabel(clean(leading.nodeValue));
      if (s) return s;
    }
    if (prev && !prev.matches('p,small,output,[role="status" i],[role="alert" i],label[for],[class*="hint" i],[class*="description" i],[class*="help" i]')) {
      const label=captionOf(prev);
      if (label && (prev.childElementCount<2 || headings.includes(prev))) return label;
    }
    if (parent.matches('tr,[role="row" i],.row,.form-row,.config-row,.form-item,.next-form-item,.ant-form-item,.el-form-item,section,form,fieldset,article,main,dialog,[role="dialog" i]')) break;
  }
  return '';
}
export function labelFor(el: HTMLElement) {
  return associatedLabel(el) || rowLabel(el) || [clean(el.title),clean(el.getAttribute('name'))].find(s=>s && !genericLabel(s)) || '';
}
export function disabled(el: HTMLElement) {
  return !!el.closest(':disabled,[disabled],[readonly],[aria-disabled="true" i],[aria-readonly="true" i],fieldset[disabled],.disabled,.is-disabled,.next-disabled,.ant-select-disabled,[class$="-disabled"]');
}
function visible(el: HTMLElement) {
  if (el.ownerDocument !== document || !el.isConnected || el.closest(hidden) || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
  const box = el.getBoundingClientRect(), style = getComputedStyle(el);
  if (box.width<3 || box.height<3 || style.clipPath!=='none' || style.clip!=='auto' || style.getPropertyValue('-webkit-text-security')!=='none') return false;
  if (style.position==='fixed' && (box.top>=innerHeight || box.left>=innerWidth || box.bottom<=0 || box.right<=0)) return false;
  if (box.right+scrollX>0 && box.bottom+scrollY>0) return true;
  // 弹层内部滚动后，先前选中的项可能越过视口顶部。只认可真实滚动容器内可滚回的节点。
  let right=box.right+scrollX,bottom=box.bottom+scrollY;
  for (let p=el.parentElement;p && p!==document.scrollingElement;p=p.parentElement) {
    if (!p.scrollTop && !p.scrollLeft) continue;
    const css=getComputedStyle(p);
    if (/(auto|scroll|overlay)/.test(css.overflowY)) bottom+=p.scrollTop;
    if (/(auto|scroll|overlay)/.test(css.overflowX)) right+=p.scrollLeft;
  }
  return right>0 && bottom>0;
}
export function eligible(el: HTMLElement) {
  if (!visible(el) || el.closest(blocked) || el.closest('form')?.querySelector(PRIVATE_INPUT)) return false;
  if (el instanceof HTMLInputElement && !['number','radio','checkbox','range','text','search'].includes(el.type)) return false;
  if (el instanceof HTMLButtonElement && el.type!=='button') return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLButtonElement) {
    if (el.form?.querySelector(PRIVATE_INPUT) || Array.from(el.labels || []).some(label=>forbidden(text(label)))) return false;
  }
  const description=clean(el.getAttribute('aria-describedby'));
  if (description && description.split(' ').slice(0,4).some(id=>forbidden(text(document.getElementById(id))))) return false;
  for (let node: HTMLElement | null = el; node && node!==document.body; node=node.parentElement) {
    if (node.matches('form,main,section,article') && node!==el) break;
    const interactive = node===el || node.matches('label,button,[role],[onclick],[tabindex],[data-action]');
    const hints = [interactive && node.id, node.getAttribute('name'),node.getAttribute('title'),node.getAttribute('aria-label'),node.getAttribute('autocomplete'),node.getAttribute('placeholder'),node.getAttribute('data-action'),node.getAttribute('data-command'),interactive && node.getAttribute('class')];
    if (hints.some(v=>v && forbidden(v))) return false;
    if (node!==el && node.matches('[role="radiogroup" i],[role="listbox" i],[role="group" i],[role="tablist" i],fieldset')) break;
  }
  return true;
}
export function reach(el: HTMLElement) {
  if (!eligible(el) || disabled(el) || document.visibilityState!=='visible') return false;
  const hit = () => {
    const r=el.getBoundingClientRect();
    const x=r.left+r.width/2, y=r.top+r.height/2;
    return x>=0 && y>=0 && x<innerWidth && y<innerHeight && el.contains(document.elementFromPoint(x,y));
  };
  if (!hit()) el.scrollIntoView({behavior:'instant',block:'center',inline:'nearest'});
  return hit() && eligible(el) && !disabled(el);
}
function safeEvent(el: HTMLElement) {
  if (!reach(el) || el.querySelector(blocked) || forbidden(text(el)) || (el instanceof HTMLLabelElement && el.control && !el.control.matches('input:is([type="checkbox" i],[type="radio" i])'))) throw new Error('目标不可达或包含非配置操作。');
  const r=el.getBoundingClientRect();
  return {view:window,bubbles:true,composed:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2};
}
export function hover(el: HTMLElement) {
  const opts=safeEvent(el);
  for (const type of ['pointerover','pointerenter','mouseover','mouseenter','mousemove']) {
    if (!el.isConnected || !eligible(el) || disabled(el)) return;
    const init = {...opts,bubbles:!type.endsWith('enter')};
    el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type,{...init,pointerType:'mouse'}) : new MouseEvent(type,init));
  }
}
export function press(el: HTMLElement, key: string) {
  if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Escape'].includes(key)) throw new Error('配置控件不支持此按键。');
  safeEvent(el);
  // 部分组件的方向键监听仍使用 keyCode（例如多列级联展开）。
  const keyCode=({ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Home:36,End:35,Escape:27} as Record<string,number>)[key];
  const init={key,code:key,keyCode,which:keyCode,bubbles:true,composed:true,cancelable:true};
  for (const type of ['keydown','keyup']) {
    if (!el.isConnected || !eligible(el) || disabled(el)) return;
    el.dispatchEvent(new KeyboardEvent(type,init));
  }
}
export function click(el: HTMLElement) {
  const opts=safeEvent(el);
  const state = () => [el.getAttribute('aria-expanded'),el.getAttribute('aria-selected'),el.getAttribute('aria-checked'),el.getAttribute('aria-pressed'),el.getAttribute('data-state'),
    [...el.classList].filter(c=>/(?:^|[-_])(active|selected|checked|open)(?:$|[-_])/i.test(c)).join(' '),
    el.querySelector<HTMLInputElement>('input:is([type="radio" i],[type="checkbox" i])')?.checked,text(el)].join('\n');
  const before=state();
  for (const type of ['pointerdown','mousedown','pointerup','mouseup']) {
    if (!el.isConnected || state()!==before || !eligible(el) || disabled(el)) return;
    const init = {...opts,buttons:type.endsWith('down')?1:0};
    el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type,{...init,pointerType:'mouse',isPrimary:true}) : new MouseEvent(type,init));
  }
  if (el.isConnected && state()===before) {
    safeEvent(el);
    HTMLElement.prototype.click.call(el);
  }
}
