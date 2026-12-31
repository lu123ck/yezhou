import { cssKey, styleOf } from './css';

export { cssKey, isLayoutStyle, styleOf } from './css';
export const MAX_COMMANDS = 256;
export const MAX_RULES = 256;
export const MAX_NOTE = 12000;
export const SELECTOR_LIMIT = 2048;
export const SELECTOR_GROUP_LIMIT = 64;

// 模型程序只能描述本页上的样式和事件规则。选择器、属性和值均校验后才交给网页。
export const nativeEvents = ['copy', 'selectstart', 'contextmenu', 'dragstart', 'mousedown', 'copyShortcut'] as const;
export type NativeEvent = typeof nativeEvents[number];
export type Style = Record<string, string>;
export type DomRule =
  | { op: 'style'; selector: string; style: Style; media?: string }
  | { op: 'theme'; selector: 'html'; style: Style }
  | { op: 'hide' | 'allowCopy'; selector: string }
  | { op: 'note'; selector: string; text: string }
  | { op: 'events'; selector: string; events: NativeEvent[] }
  | { op: 'on'; selector: string; event: 'hover' | 'dblclick'; style: Style };
export type DomAction = DomRule | { op: 'off'; selector: string } | { op: 'restore'; selector?: string } | { op: 'untheme'; selector: 'html' };
export interface DomReply { rules: DomRule[]; results: string[]; skipped?: number; contrastFixes?: number; warning?: string }

const fontKeys = ['fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'wordSpacing'];
const themeKeys = new Set([...fontKeys, 'color', 'backgroundColor']);
export function changesFont(style: Style) {
  return !!style.font || fontKeys.some(key => !!style[key]);
}
export function needsContrast(style?: Style) {
  return !!style && (changesFont(style) || !!style.color || !!style.background || !!style.backgroundColor || !!style.webkitTextFillColor);
}

const ident = /^(?:--|-?[\p{L}_])[\p{L}\p{M}\p{N}_-]*/u;
const structural = new Set(['root', 'scope', 'empty', 'hover', 'first-child', 'last-child', 'only-child',
  'first-of-type', 'last-of-type', 'only-of-type']);
// 匹配数本身也能透露信息。只比较公开结构标记，链接等只查有无，不读地址、输入值或控件状态。
const publicAttrs = new Set(['role', 'class', 'id', 'lang', 'dir', 'scope', 'itemprop', 'aria-level', 'aria-hidden',
  'data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa', 'data-role', 'data-component']);
const presenceOnly = new Set(['href', 'src', 'alt', 'title', 'aria-label', 'aria-labelledby', 'hidden', 'inert', 'contenteditable']);

// 快照、查询和持久化规则共用这一小段选择器语法。递归检查每个分支，
// 同时约束引号和括号的边界，保证嵌入 :is(…) 后仍是一条完整选择器。
export function selectorOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > SELECTOR_LIMIT) {
    throw new Error(`选择器应为 1–${SELECTOR_LIMIT} 个字符。`);
  }
  const selector = value.trim();
  let pos = 0;
  function take(re: RegExp) {
    const match = re.exec(selector.slice(pos));
    if (match) pos += match[0].length;
    return match?.[0];
  }
  const space = () => take(/^[ \t\r\n]+/);
  function check(ok: unknown): asserts ok {
    if (!ok) throw new Error('选择器语法或条件不支持。可用标签、类、ID、[role=main]、a[href]、:not()、:has() 等。');
  }
  function attribute() {
    space();
    const name = take(/^[a-z][a-z\d-]*/i)?.toLowerCase();
    check(name && (publicAttrs.has(name) || presenceOnly.has(name)));
    space();
    const op = take(/^[~|^$*]?=/);
    if (op) {
      check(publicAttrs.has(name) && (op === '=' || op === '~=' || (name === 'lang' && op === '|=')));
      space();
      check(take(/^(?:"[\p{L}\p{N}\p{M}_., :%+-]+"|'[\p{L}\p{N}\p{M}_., :%+-]+')/u) || take(ident));
      if (space() && take(/^i/i)) space();
    }
    check(take(/^\]/));
  }
  function pseudo(depth: number, inHas: boolean) {
    const name = take(/^[a-z-]+/i)?.toLowerCase();
    check(name);
    if (structural.has(name)) return;
    check(take(/^\(/));
    space();
    if (['is', 'where', 'not', 'has'].includes(name)) {
      check(name !== 'has' || !inHas);
      list(depth + 1, inHas || name === 'has', name === 'has');
    } else if (/^nth-(?:last-)?(?:child|of-type)$/.test(name)) {
      check(take(/^(?:odd|even|[+-]?(?:\d*n(?:[ \t\r\n]*[+-][ \t\r\n]*\d+)?|\d+))/i));
      if (space() && name.endsWith('child') && take(/^of[ \t\r\n]+/i)) list(depth + 1, inHas);
    } else {
      check(name === 'lang' && take(/^[a-z]+(?:-[a-z0-9]+)*/i));
      space();
    }
    check(take(/^\)/));
  }
  function list(depth: number, inHas: boolean, relative = false) {
    check(depth <= 16);
    let count = 0;
    do {
      if (++count > SELECTOR_GROUP_LIMIT) throw new Error(`选择器每层最多 ${SELECTOR_GROUP_LIMIT} 组。`);
      space();
      if (relative && take(/^[>+~]/)) space();
      for (;;) {
        const start = pos;
        if (!take(ident)) take(/^\*/);
        for (;;) {
          if (take(/^[.#]/)) check(take(ident));
          else if (take(/^\[/)) attribute();
          else if (take(/^:/)) pseudo(depth, inHas);
          else break;
        }
        check(pos > start);
        const gap = space();
        if (take(/^[>+~]/)) space();
        else if (!gap || pos === selector.length || /[),]/.test(selector[pos])) break;
      }
    } while (take(/^,/));
  }
  list(0, false);
  check(pos === selector.length);
  return selector;
}
function plainText(value: unknown, limit: number, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(value)) {
    throw new Error(`${label}应为 1–${limit} 个字符的普通文字。`);
  }
  return value.trim();
}
export function plainLabel(value: unknown, limit: number, label: string) {
  return plainText(value, limit, label).replace(/\s+/g, ' ');
}
export function noteText(value: unknown) {
  return plainText(value, MAX_NOTE, '批注').replace(/\r\n?/g, '\n');
}

export function checkedDomActions(raw: unknown[]): DomAction[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_COMMANDS) throw new Error(`每次允许 1–${MAX_COMMANDS} 项网页操作。`);
  return raw.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('每项网页操作应为一个对象。');
    const a = value as Record<string, unknown>;
    const op = a.op;
    const keys = ['op', 'selector', ...(op === 'style' ? ['media'] : []), ...(op === 'style' || op === 'theme' ? ['style'] : op === 'on' ? ['event', 'style'] : op === 'events' ? ['events'] : op === 'note' ? ['text'] : [])];
    if (Object.keys(a).some(key => !keys.includes(key))) throw new Error('网页操作含多余参数。');
    if (op === 'restore' && a.selector === undefined) return { op };
    const selector = selectorOf(a.selector);
    if (op === 'untheme' && selector === 'html') return { op, selector };
    if (op === 'restore' || op === 'off' || op === 'allowCopy' || op === 'hide') return { op, selector };
    if (op === 'note') return { op, selector, text: noteText(a.text) };
    if (op === 'style') {
      const media=a.media;
      if (media!==undefined && (typeof media!=='string' || !media.trim() || media.length>1024 || !/^[a-z0-9. %,():=<>+-]+$/i.test(media)
        || (typeof matchMedia==='function' && matchMedia(media).media==='not all'))) throw new Error('媒体查询条件无效。');
      return { op, selector, style: styleOf(a.style), ...(typeof media==='string' && {media}) };
    }
    if (op === 'theme') {
      const style = styleOf(a.style);
      if (selector !== 'html' || Object.keys(style).some(key => !themeKeys.has(key))) {
        throw new Error('整页主题仅支持背景色、字色和字体排印。局部样式与布局接口：dom.style(selector,style)。');
      }
      return { op, selector, style };
    }
    if (op === 'on' && (a.event === 'dblclick' || a.event === 'hover')) return { op, selector, event: a.event, style: styleOf(a.style) };
    if (op === 'events' && Array.isArray(a.events) && a.events.length && a.events.length <= nativeEvents.length
      && a.events.every(e => nativeEvents.includes(e))) return { op, selector, events: Array.from(new Set<NativeEvent>(a.events)) };
    throw new Error('网页操作或事件无效。dom.native(selector,events) 设置默认阅读事件，dom.on(selector,event,style) 支持 hover 和 dblclick。');
  });
}

const styleLabels: Record<string, string> = {
  fontSize: '字号', fontFamily: '字体', fontWeight: '字重', lineHeight: '行高', letterSpacing: '字距', wordSpacing: '词距', color: '文字颜色', backgroundColor: '背景色',
  textAlign: '对齐', whiteSpace: '空白处理', overflowWrap: '换行', maxWidth: '最大宽度', marginInline: '水平边距', userSelect: '文字选择',
  fontStyle: '字形', textDecorationLine: '文字装饰', textDecorationColor: '装饰线颜色', borderRadius: '圆角', paddingBlock: '纵向内边距', paddingInline: '横向内边距',
};
const eventLabels: Record<NativeEvent, string> = {
  copy: '复制', selectstart: '开始选择', contextmenu: '右键菜单', dragstart: '开始拖动', mousedown: '按下鼠标左键', copyShortcut: '复制快捷键',
};
function describeStyle(style: Style) {
  return Object.entries(style).map(([key, value]) => `${styleLabels[key] ?? cssKey(key)} ${value}`).join('、');
}
export function describeDom(action: DomAction) {
  const scope = action.selector || '整页';
  switch (action.op) {
    case 'allowCopy': return `${scope}：恢复文本选择、复制和右键菜单`;
    case 'events': return `${scope}：使用浏览器默认行为（${action.events.map(e => eventLabels[e]).join('、')}）`;
    case 'on': return `${scope}：${action.event === 'hover' ? '悬停时' : '双击切换'}${describeStyle(action.style)}`;
    case 'style': return `${action.media ? `@media ${action.media} ` : ''}${scope}：${describeStyle(action.style)}`;
    case 'theme': return `整页阅读主题：${describeStyle(action.style)}`;
    case 'untheme': return '已撤销整页阅读主题';
    case 'hide': return `${scope}：隐藏`;
    case 'note': return `${scope}：添加批注「${action.text}」`;
    case 'off': return `${scope}：撤销页舟的事件规则`;
    case 'restore': return `${scope}：还原页舟的网页改动`;
  }
}

// 同名键覆盖时移动到末尾，让新声明优先于旧的简写、长写或逻辑属性。
export function mergeStyle(old: Style | undefined, patch: Style): Style {
  const merged = { ...old };
  for (const key of Object.keys(patch)) delete merged[key];
  return { ...merged, ...patch };
}

export function updateRules(previous: DomRule[], actions: DomAction[]) {
  let rules = previous.slice();
  for (const a of actions) {
    if (a.op === 'untheme') { rules = rules.filter(r => r.op !== 'theme'); continue; }
    if (a.op === 'restore') { rules = a.selector ? rules.filter(r => r.selector !== a.selector) : []; continue; }
    if (a.op === 'off') {
      rules = rules.filter(r => r.selector !== a.selector || (r.op !== 'events' && r.op !== 'on' && r.op !== 'allowCopy'));
      continue;
    }
    const match = rules.find(r => r.selector === a.selector && r.op === a.op && (a.op !== 'style' || r.op==='style' && a.media===r.media) && (a.op !== 'on' || (r.op === 'on' && r.event === a.event)));
    if (match) rules.splice(rules.indexOf(match), 1);
    rules.push((a.op === 'style' || a.op === 'theme') && match?.op === a.op
      ? { ...a, style: mergeStyle(match.style, a.style) } : a);
  }
  if (rules.length > MAX_RULES) throw new Error(`本页最多保留 ${MAX_RULES} 条规则。`);
  return rules;
}
