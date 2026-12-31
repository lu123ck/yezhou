// 模型程序只能描述本页上的样式和事件规则。选择器、属性和值均校验后才交给网页。
export const nativeEvents = ['copy', 'selectstart', 'contextmenu', 'dragstart', 'mousedown', 'copyShortcut'] as const;
export type NativeEvent = typeof nativeEvents[number];
export type Style = Record<string, string>;
export type DomRule =
  | { op: 'style'; selector: string; style: Style }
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
  return fontKeys.some(key => !!style[key]);
}
export function needsContrast(style?: Style) {
  return !!style && (changesFont(style) || !!style.color || !!style.backgroundColor);
}

const color = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const properties: Record<string, RegExp> = {
  fontSize: /^(?:1\d|[2-5]\d|6[0-4])px$/, fontWeight: /^(?:[1-9]00|normal|bold)$/,
  fontFamily: /^(?:system-ui|sans-serif|serif|monospace)$/, wordSpacing: /^(?:normal|(?:\d|1[0-6])px)$/,
  lineHeight: /^(?:[12](?:\.\d{1,2})?|3(?:\.0+)?)$/, letterSpacing: /^(?:[0-9]|1[0-2])px$/,
  color, backgroundColor: color, textAlign: /^(?:start|end|left|center|right|justify)$/,
  whiteSpace: /^(?:normal|pre-wrap|pre-line)$/, overflowWrap: /^(?:normal|anywhere|break-word)$/,
  maxWidth: /^(?:(?:[2-9]\d\d|1\d{3})px|(?:[2-9]\d|1\d\d)ch|(?:[2-9]\d|100)%|none)$/,
  marginInline: /^auto$/, userSelect: /^(?:text|auto)$/, fontStyle: /^(?:italic|normal)$/,
  textDecorationLine: /^(?:underline|line-through|none)$/, textDecorationColor: color,
  borderRadius: /^(?:[0-9]|[12]\d|3[0-2])px$/, paddingBlock: /^(?:[0-9]|1\d|2[0-4])px$/, paddingInline: /^(?:[0-9]|1\d|2[0-4])px$/,
};
export function styleOf(raw: unknown): Style {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length) throw new Error('样式对象至少要有一个属性。');
  const style: Style = {};
  for (const [key, v] of Object.entries(raw)) {
    const value = typeof v === 'number' ? String(v) : v;
    if (!Object.hasOwn(properties, key) || typeof value !== 'string' || value.length > 24 || !properties[key].test(value)) {
      throw new Error(`阅读样式名称或取值无效：${key.slice(0, 40)}。`);
    }
    style[key] = value;
  }
  return style;
}
export function selectorOf(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || !/^[\p{L}\p{N}_*#. ,>+~-]+$/u.test(value)
    || value.split(',').some(s => !s.trim()) || value.split(',').length > 16) {
    throw new Error('选择器限标签、类、ID 及其层级组合，最多 16 个非空组、共 120 字符。输入框查询接口：dom.fields()、inspect_form。');
  }
  return value.trim();
}
export function plainLabel(value: unknown, limit: number, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\p{Bidi_Control}]/u.test(value)) {
    throw new Error(`${label}应为 1–${limit} 个字符的普通文字。`);
  }
  return value.trim().replace(/\s+/g, ' ');
}
export const MAX_COMMANDS=64;
export function checkedDomActions(raw: unknown[]): DomAction[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_COMMANDS) throw new Error(`每次允许 1–${MAX_COMMANDS} 项网页操作。`);
  return raw.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('每项网页操作应为一个对象。');
    const a = value as Record<string, unknown>;
    const op = a.op;
    const keys = ['op', 'selector', ...(op === 'style' || op === 'theme' ? ['style'] : op === 'on' ? ['event', 'style'] : op === 'events' ? ['events'] : op === 'note' ? ['text'] : [])];
    if (Object.keys(a).some(key => !keys.includes(key))) throw new Error('网页操作含多余参数。DOM 改动与播放、滚动、临时高亮互斥。');
    if (op === 'restore' && a.selector === undefined) return { op };
    const selector = selectorOf(a.selector);
    if (op === 'untheme' && selector === 'html') return { op, selector };
    if (op === 'restore' || op === 'off' || op === 'allowCopy' || op === 'hide') return { op, selector };
    if (op === 'note') return { op, selector, text: plainLabel(a.text, 160, '批注') };
    if (op === 'style') return { op, selector, style: styleOf(a.style) };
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
  return Object.entries(style).map(([key, value]) => `${styleLabels[key]} ${value}`).join('、');
}
export function describeDom(action: DomAction) {
  const scope = action.selector || '整页';
  switch (action.op) {
    case 'allowCopy': return `${scope}：恢复文本选择、复制和右键菜单`;
    case 'events': return `${scope}：使用浏览器默认行为（${action.events.map(e => eventLabels[e]).join('、')}）`;
    case 'on': return `${scope}：${action.event === 'hover' ? '悬停时' : '双击切换'}${describeStyle(action.style)}`;
    case 'style': return `${scope}：${describeStyle(action.style)}`;
    case 'theme': return `整页阅读主题：${describeStyle(action.style)}`;
    case 'untheme': return '已撤销整页阅读主题';
    case 'hide': return `${scope}：隐藏`;
    case 'note': return `${scope}：添加批注「${action.text}」`;
    case 'off': return `${scope}：撤销页舟的事件规则`;
    case 'restore': return `${scope}：还原页舟的网页改动`;
  }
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
    const match = rules.find(r => r.selector === a.selector && r.op === a.op && (a.op !== 'on' || (r.op === 'on' && r.event === a.event)));
    if (match) rules.splice(rules.indexOf(match), 1);
    rules.push((a.op === 'style' || a.op === 'theme') && match?.op === a.op
      ? { ...a, style: { ...match.style, ...a.style } } : a);
  }
  if (rules.length > 40) throw new Error('本页最多保留 40 条规则。');
  return rules;
}
