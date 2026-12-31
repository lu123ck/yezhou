import type { Style } from './dom';

const custom = /^--[\p{L}\p{M}\p{N}_-]+$/u;
const standard = /^(?:-(?:webkit|moz|ms|o)-)?[a-z][a-z\d]*(?:-[a-z][a-z\d]*)*$/;
const prefix = /^-(?:webkit|moz|ms|o)-/;
const blocked = new Set(['all', 'behavior', 'binding', 'content', 'src', 'text-security', 'user-modify',
  'css-text', 'prototype', 'length', 'parent-rule', 'set-property', 'remove-property', 'get-property-value', 'get-property-priority']);

/** CSSOM 和规则文本都用连字符名称；自定义属性名区分大小写。 */
export function cssKey(key: string): string {
  if (key.startsWith('--')) return key;
  if (key === 'cssFloat') return 'float';
  const name = key.includes('-') || key === key.toUpperCase() ? key.toLowerCase()
    : key.replace(/^[A-Z]/, c => c.toLowerCase()).replace(/[A-Z]/g, c => '-' + c.toLowerCase());
  return /^(?:webkit|moz|ms|o)-/.test(name) ? '-' + name : name;
}
function propertyOf(key: string) {
  if (key.length > 256) throw new Error('CSS 属性名最多 256 个字符。');
  const name = cssKey(key);
  if (custom.test(name)) return { name, key: name };
  const camel = name.replace(/^-/, '').replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
  if (!standard.test(name) || blocked.has(name.replace(prefix, '')) || Object.hasOwn(Object.prototype, camel)) {
    throw new Error(`不支持此 CSS 属性：${key.slice(0, 60)}。`);
  }
  return { name, key: camel };
}

// 主容器保留阅读排印与美化；变量可能控制页面任意属性，新属性也按布局处理。
const reading = new Set([
  'color', 'background', 'background-color', 'background-image', 'text-fill-color', 'text-stroke-color',
  'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-kerning', 'font-variant',
  'font-feature-settings', 'font-variation-settings', 'font-optical-sizing', 'font-smoothing', 'text-rendering',
  'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-align-last', 'text-transform', 'text-wrap',
  'white-space', 'overflow-wrap', 'word-wrap', 'word-break', 'hyphens', 'text-decoration', 'text-decoration-line',
  'text-decoration-color', 'text-decoration-style', 'text-decoration-thickness', 'text-underline-offset',
  'max-width', 'margin-inline', 'user-select', 'box-shadow', 'text-shadow', 'accent-color', 'caret-color', 'color-scheme',
]);
export function isLayoutStyle(key: string): boolean {
  const name = cssKey(key).replace(prefix, '');
  return !reading.has(name) && !/^(?:background|border|outline|padding)(?:-|$)/.test(name);
}

// 正向列举不读属性、不创建外部资源的函数。CSS.supports 会接受带有任意后备 token 的 var()，
// 所以即使浏览器接受值，也要逐层检查函数和字符串边界。禁止转义和注释，避免两种分词结果。
const functions = new Set(`
  calc min max clamp round mod rem abs sign pow sqrt hypot log exp sin cos tan asin acos atan atan2
  calc-size fit-content minmax repeat anchor anchor-size sibling-index sibling-count progress
  rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix contrast-color light-dark device-cmyk
  linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient
  -webkit-linear-gradient -webkit-radial-gradient -webkit-repeating-linear-gradient -webkit-repeating-radial-gradient
  -webkit-gradient from to color-stop
  matrix matrix3d translate translate3d translatex translatey translatez scale scale3d scalex scaley scalez
  rotate rotate3d rotatex rotatey rotatez skew skewx skewy perspective
  inset circle ellipse rect xywh polygon path shape ray
  blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia
  cubic-bezier steps linear scroll view stylistic styleset character-variant swash ornaments annotation palette-mix
`.trim().split(/\s+/));

// 这些属性能消费站点变量里的 URL、图片或任意文本，给出的后备值仅在变量失效时生效。
// 例如 background:var(--x) 不安全，background-color:var(--x) 和渐变中的色标则受颜色语法约束。
const indirect = new Set(`
  background cursor mask mask-border border-image list-style clip-path shape-outside filter backdrop-filter box-reflect
  fill stroke marker marker-start marker-mid marker-end offset offset-path motion motion-path font font-family
  list-style-type quotes text-emphasis text-emphasis-style hyphenate-character animation animation-name
`.trim().split(/\s+/));
const typed = /(?:-gradient|^(?:calc|min|max|clamp|rgba?|hsla?|hwb|oklab|oklch|lab|lch|color|color-mix))$/;
const delimiters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}\p{Cs}{};:!@<>\\]|\/[*/]|\*\//u;
function safeValue(name: string, value: string) {
  if (!value || value.length > 8192 || delimiters.test(value)) return false;
  const restricted = name.startsWith('--') || indirect.has(name.replace(prefix, '')) || /-(?:image|source)$/.test(name);
  const stack: string[] = [];
  let quote = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quote) {
      if (c === '\r' || c === '\n') return false;
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      // 站点可在 image-set(var(--x)) 中把单独的字符串当成图片地址。
      if (name.startsWith('--')) return false;
      quote = c;
    } else if (c === '(') {
      let start = i;
      while (start && /[\w-]|[^\x00-\x7f]/.test(value[start - 1])) start--;
      const fn = value.slice(start, i).toLowerCase();
      if (!fn && (!stack.length || !/[+*/(,-]$/.test(value.slice(0, i).trimEnd()))) return false;
      if (fn === 'var' || fn === 'env') {
        if (restricted && !stack.some(parent => typed.test(parent))) return false;
        if (fn === 'var' && !/^[ \r\n\t]*--[\p{L}\p{M}\p{N}_-]+[ \r\n\t]*[,)]/u.test(value.slice(i + 1))) return false;
      } else if (fn && !functions.has(fn)) return false;
      stack.push(fn);
    } else if (c === '[') stack.push('[');
    else if (c === ']' && stack.pop() !== '[') return false;
    else if (c === ')' && (!stack.length || stack.pop() === '[')) return false;
    if (stack.length > 32) return false;
  }
  return !quote && !stack.length;
}

// padding:var(--gap) 等简写在 CSSOM 中展开后各边读到的都是空串。
// 只从浏览器序列化结果取属性名，值仍由 CSSOM 单独读取并交给 styleOf 校验。
export function parsedProperties(css: CSSStyleDeclaration): Style {
  const style: Style = Object.create(null);
  for (const match of css.cssText.matchAll(/(?:^|;)\s*([-\p{L}\p{N}\p{M}_]+)\s*:/gu)) {
    const key = match[1];
    const value = css.getPropertyValue(key).trim();
    if (value) style[key] = value;
  }
  // 部分浏览器只序列化长属性，或省略不完整简写。
  if (!Object.keys(style).length) for (const key of Array.from(css)) {
    const value = css.getPropertyValue(key).trim();
    if (value) style[key] = value;
  }
  return style;
}

function supported(name: string, value: string) {
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') return CSS.supports(name, value);
  const declaration = globalThis.document?.createElement?.('span').style;
  // 扩展后台没有 CSSOM。保留已通过结构校验的声明，页面应用前再由浏览器判断语法和支持度。
  if (!declaration?.setProperty) return true;
  declaration.setProperty(name, value);
  return declaration.length > 0 || !!declaration.getPropertyValue(name);
}

export function styleOf(raw: unknown): Style {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length) throw new Error('样式对象至少要有一个属性。');
  const style: Style = {};
  for (const [input, v] of Object.entries(raw)) {
    const { key, name } = propertyOf(input);
    const value = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : '';
    if (!safeValue(name, value)) throw new Error(`${name} 需要单个 CSS 值，不支持外部资源、属性读取或 !important。`);
    if (!supported(name, value)) throw new Error(`浏览器不支持 ${name} 属性或其取值。`);
    if (Object.hasOwn(style, key)) delete style[key];
    style[key] = value;
  }
  return style;
}
