import { checkedEntries, fieldLabel, type FieldKind, type FormChange, type FormField, type FormWriteResult, type FormSnapshot } from '@/core/forms/protocol';
import { editorInfo, editorMatches, hasAttachment, insertText } from './editor';
import { CODE_EDITORS } from '@/core/drafts/protocol';
import { PRIVATE_INPUT } from '@/core/content/semantics';

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
interface Target {
  field: FormField;
  nodes: HTMLElement[];
  form: HTMLFormElement | null;
  parent: Element | null;
  previous: Element | null;
  signature: string;
  initial: string;
  choices?: HTMLOptionElement[];
  observer?: MutationObserver;
  edited?: boolean;
}
const native = (el: HTMLElement): el is Control => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
const formOf = (el: HTMLElement) => native(el) ? el.form : el.closest('form');
const allowed = new Set(['text', 'search', 'email', 'tel', 'url', 'number', 'date', 'time', 'checkbox', 'radio']);
const protectedField = /密码|口令|密钥|私钥|助记词|令牌|验证码|校验码|动态码|安全码|授权码|短信码|身份证|证件号|护照|银行卡|卡号|信用卡|支付|付款|签名|签署|同意|阅读并|已阅读|我接受|隐私|条款|协议|授权|承诺|声明|订阅|我确认|自动续费|登录|登陆|注册账号|用户名|账号|captcha|password|passcode|passwd|passphrase|secret|privatekey|apikey|token|one.time|onetime|verification|securitycode|authcode|smscode|creditcard|cardnumber|cardholder|cardexpiry|bankaccount|payment|billing|passport|identitynumber|nationalid|signature|consent|terms|privacy|agree|accept|acknowledge|subscribe|login|signin|username|\b(?:pin|otp|pwd|cvv2?|cvc2?|cc|iban|ssn|2fa|mfa)\b/i;
export const sensitive = (text: string) => {
  const normalized = text.normalize('NFKC').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
  return protectedField.test(normalized) || protectedField.test(normalized.replace(/\s+/g, ''));
};
const plain = (s?: string | null) => s?.replace(/\s+/g, ' ').trim() || '';
const textbox = '[role=textbox i],[role=searchbox i]';
const editors = '[contenteditable=""],[contenteditable=true i],[contenteditable=plaintext-only i]';
const candidates = `input:not([type=hidden i]),textarea,select,${editors}`;
const ignored = '[hidden],[inert],[aria-hidden=true i],[data-yezhou-ignore],[data-yezhou-toolbar]';
const noCaption = `input,textarea,select,option,[contenteditable],${CODE_EDITORS},${textbox},script,style,${ignored}`;

// 从 label 中提取显式描述，跳过控件、编辑区和隐藏文字。
function caption(el?: Element | null) {
  if (!el || el.closest(noCaption)) return '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let result = '', count = 0;
  for (let n = walker.nextNode(); n && result.length < 200 && ++count <= 100; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest(noCaption)) continue;
    if (p.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) result += n.textContent?.slice(0, 200) || '';
  }
  return plain(result).slice(0, 160);
}
function referenced(el: HTMLElement, attr: 'aria-labelledby' | 'aria-describedby') {
  const ids = el.getAttribute(attr)?.trim().split(/\s+/).slice(0, 4) || [];
  return plain(ids.map(id => caption(document.getElementById(id))).join(' '));
}
function placeholders(el: HTMLElement) {
  return ['placeholder', 'aria-placeholder', 'data-placeholder'].map(k => plain(el.getAttribute(k))).filter(Boolean);
}
function label(el: HTMLElement) {
  const previous = el.previousElementSibling;
  const adjacent = previous instanceof HTMLLabelElement && !previous.control && !previous.htmlFor ? caption(previous) : '';
  return referenced(el, 'aria-labelledby') || plain(el.getAttribute('aria-label')) || caption(native(el) ? el.labels?.[0] : el.closest('label')) || adjacent;
}
function group(el: HTMLElement) {
  const section = el.closest('fieldset,[role=radiogroup],[role=group]');
  return caption(section?.querySelector(':scope > legend')) || plain(section?.getAttribute('aria-label')) || plain(formOf(el)?.getAttribute('aria-label'));
}
function inViewport(rect: DOMRect) {
  return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
}
function usable(el: HTMLElement) {
  if (!el.isConnected || el.matches(':disabled,[disabled],[readonly]') || el.closest(`${ignored},[aria-disabled=true i],[aria-readonly=true i],fieldset[disabled]`) ||
      el.parentElement?.closest('[contenteditable]')) return false;
  if (el instanceof HTMLInputElement && (!allowed.has(el.type) || el.indeterminate || el.validity.badInput)) return false;
  if (el instanceof HTMLSelectElement && (el.multiple || el.options.length > 500)) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 3 || rect.height < 3 || rect.right + scrollX <= 0 || rect.bottom + scrollY <= 0 || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const style = getComputedStyle(el);
  // CodeMirror 5 的滚动容器默认带 inset(0px)，边界与未裁剪相同。
  const clipped = style.clipPath !== 'none' && !(el.matches('.CodeMirror') && style.clipPath === 'inset(0px)');
  if (style.pointerEvents === 'none' || clipped || style.clip !== 'auto' || style.getPropertyValue('-webkit-text-security') !== 'none' ||
      (style.position === 'fixed' && !inViewport(rect))) return false;
  if (inViewport(rect)) {
    const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
    if (!el.contains(document.elementFromPoint(x, y))) return false;
  }
  const form = formOf(el);
  const hints = [el.id, el.getAttribute('name'), el.getAttribute('autocomplete'), el.getAttribute('aria-label'), ...placeholders(el), el.title,
    ...Array.from(native(el) ? el.labels || [] : [], caption), group(el), label(el), referenced(el, 'aria-describedby'), form?.id, form?.getAttribute('name')];
  return !sensitive(hints.join(' ')) && !form?.querySelector(`${PRIVATE_INPUT},input[autocomplete*="one-time-code" i]`);
}

// 文稿只复用字段的可见性、说明和敏感性检查，不经表单快照返回原稿。
export function draftField(el: HTMLElement) {
  const form = formOf(el);
  if (!usable(el) || hasAttachment(el, form) || el.closest('[role=searchbox i],[aria-multiline=false i],a,button,[role=button],[role=link]')) return;
  const name = label(el) || placeholders(el)[0] || plain(el.title) || plain(el.getAttribute('name'));
  if (name.length > 160 || /收件人|抄送|密送|搜索|验证码|^(?:to|cc|bcc|recipient|search)$/i.test(name)) return;
  const signature = JSON.stringify([name, group(el), el.id, el.getAttribute('name'), el.getAttribute('contenteditable'), el.getAttribute('maxlength'), form?.getAttribute('action')]);
  return { name, signature, form };
}

// 原生控件的 .value 可被页面静默改写，仅在隔离世界内比较，不随快照返回。
function state(nodes: HTMLElement[]) {
  const el = nodes[0];
  if (!native(el)) return '';
  if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) {
    return nodes.map(n => (n as HTMLInputElement).checked ? '1' : '0').join('');
  }
  if (el instanceof HTMLSelectElement) return String(el.selectedIndex);
  return el.value;
}
function describe(nodes: HTMLElement[], id: string): Target | null {
  const el = nodes[0];
  if (nodes.length > 100 || !nodes.every(usable) || el.closest(CODE_EDITORS)) return null;
  const form = formOf(el);
  const kind = (el instanceof HTMLSelectElement ? 'select' : native(el) ? el.type : 'editor') as FieldKind;
  const editor = native(el) ? null : editorInfo(el);
  if (!native(el) && !editor) return null;
  const text = ['text', 'textarea', 'search', 'editor'].includes(kind);
  if (text && hasAttachment(el, form)) return null;
  const section = group(el);
  const hints = [...placeholders(el), ...(editor?.placeholders || []).map(plain)];
  const fallback = kind === 'search' || el.matches('[role=searchbox i]') ? '搜索框' : kind === 'textarea' ? '多行输入框' : kind === 'editor' ? '文本编辑框' : kind === 'text' ? '文本输入框' : '';
  const title = kind === 'radio' ? section || plain(el.getAttribute('name')) : label(el) || hints[0] || plain(el.title) || plain(el.getAttribute('name')) || fallback;
  if (!title || title.length > 160 || section.length > 160 || hints.some(sensitive)) return null;
  if (kind === 'checkbox' && ((el as HTMLInputElement).required || el.getAttribute('aria-required') === 'true')) return null;
  hints.unshift(referenced(el, 'aria-describedby'));
  const hint = [...new Set(hints.filter(s => s && s !== title && !sensitive(s)))].join('；').slice(0, 200);
  const field: FormField = { id, kind, label: title, group: section && section !== title ? section : undefined,
    hint: hint || undefined, required: nodes.some(n => (native(n) && n.required) || n.getAttribute('aria-required') === 'true'), filled: false };
  let choices: HTMLOptionElement[] | undefined;
  if (el instanceof HTMLSelectElement) {
    choices = Array.from(el.options).filter(o => !o.matches(':disabled,[hidden]') && !o.closest('optgroup[hidden]') && !!o.value);
    field.options = choices.map(o => plain(o.label));
    field.filled = !!el.value;
  } else if (kind === 'radio') {
    field.options = nodes.map(n => label(n) || placeholders(n)[0] || plain(n.title) || plain(n.getAttribute('name')));
    field.filled = nodes.some(n => (n as HTMLInputElement).checked);
  } else if (kind === 'checkbox') {
    field.options = ['勾选', '不勾选'];
    field.filled = (el as HTMLInputElement).checked;
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    field.filled = !!el.value;
    if (el.minLength > 0) field.minLength = el.minLength;
    if (el.maxLength >= 0) field.maxLength = el.maxLength;
    if (el instanceof HTMLInputElement && ['number', 'date', 'time'].includes(kind)) {
      for (const k of ['min', 'max', 'step'] as const) if (el[k] && /^[0-9.e:+-]{1,32}$/i.test(el[k])) field[k] = el[k];
    }
  } else if (editor) {
    field.filled = editor.filled;
    if (el.matches('[aria-multiline=false i],[role=searchbox i]')) field.multiline = false;
    const max = el.getAttribute('maxlength');
    if (max && /^\d{1,8}$/.test(max)) field.maxLength = Number(max);
  }
  if (field.options && (!field.options.length || field.options.length > 100 || new Set(field.options).size !== field.options.length
    || field.options.some(s => !s || s.length > 120 || sensitive(s)))) return null;
  // 输入后段落占位可能消失；只固定宿主与外部说明。段落变化在写前由 observer 检查。
  const stable = editor ? { ...field, label: label(el), group: section, hint: referenced(el, 'aria-describedby') } : field;
  const signature = JSON.stringify([{ ...stable, id: undefined, filled: undefined }, nodes.map(n => [n.id, n.title, ...placeholders(n),
    ...['name', 'autocomplete', 'pattern', 'minlength', 'type', 'aria-label', 'role', 'contenteditable'].map(k => n.getAttribute(k)),
    kind === 'radio' || kind === 'checkbox' ? (n as HTMLInputElement).value : undefined]), choices?.map(o => [o.index, o.value]), form?.getAttribute('action')]);
  const rect = el.getBoundingClientRect();
  field.rect = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  if (nodes.includes(document.activeElement as HTMLElement)) field.focused = true;
  if (inViewport(rect)) field.inViewport = true;
  return { field, nodes, form, parent: el.parentElement, previous: el.previousElementSibling, initial: state(nodes), choices, signature };
}

// 预览只用一次；经确认的原建议可跨轮回读。两者都只保留在当前文档的隔离世界。
let current: { token: string; targets: Target[]; expires: number; release?: () => void } | undefined;
export function onPreviewEnd(release: () => void) {
  if (current) current.release = release;
}
let timer = 0;
export function closePreview() {
  clearTimeout(timer);
  current?.release?.();
  current?.targets.forEach(t => t.observer?.disconnect());
  current = undefined;
}
const active = (expected: string) => location.href === expected && document.visibilityState === 'visible' && window.top === window;

type Binding = Pick<Target, 'nodes' | 'choices' | 'signature' | 'form' | 'parent'>;
function sameBinding(a: Binding, b: Binding) {
  return a.signature === b.signature && a.form === b.form && a.parent === b.parent
    && a.nodes.length === b.nodes.length && a.nodes.every((n, i) => n === b.nodes[i])
    && a.choices?.length === b.choices?.length && !a.choices?.some((o, i) => o !== b.choices?.[i]);
}
let owner: ReturnType<typeof openScope> | undefined;
export function clearForm() {
  closePreview();
  owner?.dispose();
  owner = undefined;
}
function openScope(expected: string, scope: string) {
  // 不保存整份 Target：其中 initial 可能含用户原值。选择项只保存模型所用的显示文字。
  const written = new WeakMap<HTMLElement, Binding & { value: string }>();
  function forget(el: HTMLElement) {
    written.get(el)?.nodes.forEach(n => written.delete(n));
  }
  const life = new AbortController();
  const opts = { signal: life.signal, capture: true };
  // 只失效，不记录按键或输入内容。无事件的网页改写在每次识别时逐项检查。
  window.addEventListener('input', e => { if (e.target instanceof HTMLElement) forget(e.target); }, opts);
  window.addEventListener('change', e => {
    if (e.target instanceof HTMLElement && e.target.matches('select,input[type=radio i],input[type=checkbox i]')) forget(e.target);
  }, opts);
  window.addEventListener('reset', clearForm, opts);
  window.addEventListener('popstate', clearForm, opts);
  window.addEventListener('hashchange', clearForm, opts);
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('currententrychange', () => { if (location.href !== expected) clearForm(); }, opts);
  function revoke(message: { type?: string }, sender: chrome.runtime.MessageSender) {
    if (sender.id === chrome.runtime.id && !sender.tab && (message?.type === 'script:revoke' || message?.type === 'form:reset')) clearForm();
  }
  chrome.runtime.onMessage.addListener(revoke);
  return {
    expected, scope, forget,
    dispose() { life.abort(); chrome.runtime.onMessage.removeListener(revoke); },
    remember({ nodes, choices, signature, form, parent }: Target, value: string) {
      const receipt = { nodes, choices, signature, form, parent, value };
      nodes.forEach(n => written.set(n, receipt));
    },
    read(target: Target) {
      const el = target.nodes[0];
      const receipt = written.get(el);
      if (!receipt) return;
      if (sameBinding(target, receipt) && matches(target, receipt.value)) target.field.value = receipt.value;
      else forget(el);
    },
  };
}
function radios(el: HTMLInputElement) {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type=radio]')).filter(r => r.name === el.name && r.form === el.form);
}
function scanOrder(all: HTMLElement[]) {
  if (all.length <= 80) return all;
  // 长对话历史可能含数百个旧控件。保留首尾与焦点，先为视口内的输入框和页尾编辑区留位置。
  const focused = document.activeElement;
  const inputs = all.filter(n => n.matches(`textarea,input[type=search i],${textbox},${editors}`));
  const ends = (nodes: HTMLElement[]) => nodes.length > 600 ? [...nodes.slice(0, 300), ...nodes.slice(-300)] : nodes;
  const priority = ends(inputs).reverse();
  return [...new Set([...(focused instanceof HTMLElement && focused.matches(candidates) ? [focused] : []),
    ...priority.filter(n => inViewport(n.getBoundingClientRect())), ...priority, ...ends(all)])].slice(0, 600);
}
// 嵌入面板复用预览的失效监听，不给它建立普通表单和原稿读写入口。
export function panelPreview(scope: string): FormSnapshot {
  clearForm();
  owner=openScope(location.href,scope);
  const token=crypto.randomUUID();
  current={token,targets:[],expires:Date.now()+300000};
  timer=window.setTimeout(closePreview,300000);
  return {fields:[],token,truncated:false};
}
export function formCurrent(token: string, scope: string, expected: string) {
  return current?.token===token && Date.now()<=current.expires && owner?.scope===scope && owner.expected===expected && location.href===expected;
}
export function inspectForm({ expected, scope }: { expected: string; scope: string }, skip?: Set<HTMLElement>): FormSnapshot | null {
  closePreview();
  if (!scope || !active(expected)) return null;
  if (!owner || owner.expected !== expected || owner.scope !== scope) {
    clearForm();
    owner = openScope(expected, scope);
  }
  const token = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const targets: Target[] = [];
  const seen = new Set<HTMLElement>();
  let remaining = 18000;
  const all = Array.from(document.querySelectorAll<HTMLElement>(candidates)).filter(el => !skip?.has(el));
  const order = scanOrder(all);
  let truncated = order.length < all.length;
  for (const el of order) {
    if (targets.length >= 80) { truncated = true; break; }
    if (seen.has(el) || skip?.has(el)) continue;
    const radio = el instanceof HTMLInputElement && el.type === 'radio';
    if (radio && !el.name) continue;
    const nodes = radio ? radios(el) : [el];
    for (const n of nodes) seen.add(n);
    if (radio && skip && nodes.some(n=>skip.has(n))) continue;
    const target = describe(nodes, `f${targets.length + 1}`);
    if (!target) { owner.forget(el); continue; }
    owner.read(target);
    const size = JSON.stringify(target.field).length;
    if (size > remaining) { truncated = true; continue; }
    remaining -= size;
    targets.push(target);
  }
  // 扫描优先级只决定截断时保留谁，编号和同名序号仍按文档顺序呈现。
  if (all.length > 80) {
    targets.sort((a, b) => a.nodes[0].compareDocumentPosition(b.nodes[0]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    targets.forEach((t, i) => { t.field.id = `f${i + 1}`; });
  }
  const counts = new Map<string, number>();
  for (const t of targets) {
    const key = fieldLabel(t.field);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (t.field.kind === 'editor') {
      // 不抄录或序列化现有正文；同长度修改、删后重建等同样使预览失效。
      t.observer = new MutationObserver(() => { t.edited = true; });
      t.observer.observe(t.nodes[0], { subtree: true, childList: true, characterData: true,
        attributeFilter: ['data-placeholder', 'aria-placeholder', 'placeholder', 'contenteditable'] });
    }
  }
  const position = new Map<string, number>();
  for (const { field } of targets) {
    const key = fieldLabel(field);
    if (counts.get(key)! < 2) continue;
    const index = (position.get(key) || 0) + 1;
    position.set(key, index);
    field.label += `（第 ${index} 个）`;
  }
  current = { token, targets, expires: Date.now() + 300000 };
  timer = window.setTimeout(closePreview, 300000);
  return { token, fields: targets.map(t => t.field), truncated };
}
function unchanged(t: Target, initial = true) {
  const el = t.nodes[0];
  if (formOf(el) !== t.form || el.parentElement !== t.parent || el.getRootNode() !== document) return false;
  if (initial && (el.previousElementSibling !== t.previous || t.edited || t.observer?.takeRecords().length)) return false;
  if (t.field.kind === 'radio') {
    const group = radios(el as HTMLInputElement);
    if (group.length !== t.nodes.length || group.some((n, i) => n !== t.nodes[i])) return false;
  }
  const fresh = describe(t.nodes, t.field.id);
  return !!fresh && sameBinding(t, fresh) && (!initial || fresh.initial === t.initial);
}
function validInput(t: Target, value: string) {
  if (t.field.options || t.field.kind === 'editor') return true;
  const input = t.nodes[0].cloneNode(false) as HTMLInputElement | HTMLTextAreaElement;
  input.value = value;
  return input.value === value && input.validity.valid && (input.minLength < 0 || value.length >= input.minLength);
}
function write(t: Target, value: string, expected: string) {
  const first = t.nodes[0];
  if (!native(first) || first instanceof HTMLTextAreaElement || (first instanceof HTMLInputElement &&
    (first.type === 'search' || (first.type === 'text' && (!first.labels?.length || first.matches(textbox)))))) {
    return insertText(first, value, () => active(expected) && unchanged(t));
  }
  const idx = t.field.options?.indexOf(value) ?? -1;
  const el = t.field.kind === 'radio' ? t.nodes[idx] : first;
  const check = t.field.kind === 'radio' || t.field.kind === 'checkbox';
  const key = check ? 'checked' : t.choices ? 'selectedIndex' : 'value';
  const next = check ? (t.field.kind === 'radio' || value === '勾选') : t.choices ? t.choices[idx].index : value;
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, key)?.set;
  if (!setter) throw new Error('不支持的控件');
  setter.call(el, next);
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  if (el.isConnected && usable(el) && formOf(el) === t.form) el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
function matches(t: Target, value: string) {
  const el = t.nodes[0];
  if (t.field.kind === 'radio') return (t.nodes[t.field.options!.indexOf(value)] as HTMLInputElement).checked;
  if (t.field.kind === 'checkbox') return (el as HTMLInputElement).checked === (value === '勾选');
  if (el instanceof HTMLSelectElement) return el.selectedOptions[0] === t.choices?.[t.field.options!.indexOf(value)];
  return native(el) ? el.value === value : editorMatches(el, value, true);
}

interface WriteRequest { expected: string; token: string; scope: string; changes: FormChange[]; verify: string[] }
export async function fillForm({ expected, token, scope, changes, verify }: WriteRequest): Promise<FormWriteResult> {
  const stale = { applied: [], confirmed: [], failed: changes.map(c => c.id), note: '预览已过期，或网页、字段、已有内容发生了变化。' };
  const saved = current, writer = owner;
  if (!saved || token !== saved.token || !writer || writer.scope !== scope || writer.expected !== expected || !active(expected) || Date.now() > saved.expires) return stale;
  const attempted: { target: Target; value: string }[] = [];
  try {
    const entries = checkedEntries(saved.targets.map(t => t.field), changes);
    const plan = entries.map(({ field, value }) => ({ target: saved.targets.find(t => t.field === field)!, value }));
    if (!plan.every(({ target }) => unchanged(target))) return stale;
    const invalid = plan.filter(({ target, value }) => !validInput(target, value));
    if (invalid.length) return { ...stale, note: `未写入。${invalid.map(x => x.target.field.id).join('、')} 不符合网页格式或范围。` };
    for (const item of plan) {
      if (owner !== writer || !active(expected) || !unchanged(item.target)) break;
      try {
        writer.forget(item.target.nodes[0]);
        if (!write(item.target, item.value, expected)) break;
        attempted.push(item);
      } catch { break; }
    }
  } finally { closePreview(); }
  // 给响应式页面一次回写机会。只保留侧栏认定未被手改、且网页确实逐字保留的原建议。
  await new Promise(resolve => setTimeout(resolve, 100));
  if (owner !== writer || !active(expected)) return stale;
  const applied: string[] = [], confirmed: string[] = [];
  for (const { target, value } of attempted) {
    if (!unchanged(target, false)) continue;
    const exact = matches(target, value);
    if (!exact && (target.field.kind !== 'editor' || !editorMatches(target.nodes[0], value))) continue;
    const { id } = target.field;
    applied.push(id);
    if (exact && verify.includes(id)) {
      writer.remember(target, value);
      confirmed.push(id);
    }
  }
  const failed = changes.map(c => c.id).filter(id => !applied.includes(id));
  return { applied, failed, confirmed, note: failed.length ? '部分字段已变化或未保留填写值。' : undefined };
}
