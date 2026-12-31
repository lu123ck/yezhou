// 后台和内容脚本共用同一套解析规则；不把原文交给 HTML/XML 解析器，也不从页面解析引用。
interface SceneNode { tag: string; attrs: Record<string, string>; children: (SceneNode | string)[] }
type Check = (value: string) => boolean;
type Rules = Record<string, Check>;
function fail(message: string): never { throw new Error(`SVG 片段：${message}。`); }

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\xa0' };
function decode(raw: string) {
  const value = raw.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});|&/g, (_, name?: string) => {
    if (!name) fail('仅支持 amp、lt、gt、quot、apos、nbsp 实体和数字字符引用，& 对应 &amp;');
    if (name[0] !== '#') return entities[name];
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail('数字字符引用越界');
    return String.fromCodePoint(code);
  });
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff\u{fffe}\u{ffff}\p{Bidi_Control}]/u.test(value)) fail('含无效字符或控制字符');
  return value;
}

const oneOf = (...choices: string[]): Check => value => choices.includes(value);
const number = (s: string, min = -100000, max = 100000) =>
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) && +s >= min && +s <= max;
const unit = (s: string) => number(s, 0, 1);
const percent = (s: string) => s.endsWith('%') && number(s.slice(0, -1), 0, 100);
const opacity = (s: string) => unit(s) || percent(s);
const position = (s: string) => number(s.replace(/(?:px|%)$/, ''));
const size = (s: string) => number(s.replace(/(?:px|%)$/, ''), 0);
const offset = (s: string) => position(s) || (s.endsWith('em') && number(s.slice(0, -2), -100, 100));
const parts = (s: string) => s.trim().split(/\s*,\s*|\s+/);
function list(s: string, check: Check, min: number, max = min) {
  const values = parts(s);
  return values.length >= min && values.length <= max && values.every(check);
}

const colors = new Set(`transparent currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond
  blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue
  darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid
  darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue
  dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green
  greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue
  lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue
  lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue
  mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue
  mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen
  paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
  saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen
  steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(/\s+/));
function color(s: string) {
  if (colors.has(s.toLowerCase()) || /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(s)) return true;
  const fn = /^(rgb|hsl)a?\(([^()]+)\)$/i.exec(s);
  if (!fn) return false;
  const [channels, alpha, extra] = fn[2].split('/'), commas = channels.includes(',');
  if (extra !== undefined || (alpha !== undefined && (commas || !opacity(alpha.trim())))) return false;
  const args = commas ? channels.split(',').map(v => v.trim()) : channels.trim().split(/\s+/);
  if (commas && args.length === 4 && !opacity(args.pop()!)) return false;
  if (args.length !== 3) return false;
  if (fn[1].toLowerCase() === 'hsl') return number(args[0].replace(/deg$/, '')) && percent(args[1]) && percent(args[2]);
  return args.every(v => (!commas || v.endsWith('%') === args[0].endsWith('%')) && (number(v, 0, 255) || percent(v)));
}
const paint = (s: string) => s === 'none' || color(s);

// 逐个读取路径参数，支持省略重复命令、紧邻的负数和圆弧标志；不允许浏览器只绘制非法路径的前半段。
const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
function path(s: string) {
  if (!/^[Mm]/.test(s)) return false;
  const scalar = /\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y, flag = /\s*[01]/y;
  let at = 0, total = 0, commands = 0;
  while (at < s.length) {
    const cmd = s[at++].toUpperCase(), width = arity[cmd];
    if (width === undefined || ++commands > 1024) return false;
    let count = 0;
    while (at < s.length && !/[a-z]/i.test(s[at])) {
      if (/\s/.test(s[at])) { at++; continue; }
      if (!width || ++total > 2048) return false;
      if (count && s[at] === ',') at++;
      const index = count++ % width;
      const token = cmd === 'A' && (index === 3 || index === 4) ? flag : scalar;
      token.lastIndex = at;
      const match = token.exec(s);
      if (!match || Math.abs(+match[0]) > 100000 || (cmd === 'A' && index < 2 && +match[0] < 0)) return false;
      at = token.lastIndex;
    }
    if (width && (!count || count % width)) return false;
  }
  return true;
}
const points = (min: number): Check => s => {
  const nums = parts(s);
  return nums.length >= min && nums.length <= 2048 && nums.length % 2 === 0 && nums.every(v => number(v));
};
function transformArgs(type: string, value: string, matrix = false) {
  const args = parts(value), n = args.length;
  if (!args.every(v => number(v))) return false;
  switch (type) {
    case 'translate': return n === 1 || n === 2;
    case 'scale': return (n === 1 || n === 2) && args.every(v => Math.abs(+v) <= 100);
    case 'rotate': return n === 1 || n === 3;
    case 'skewX': case 'skewY': return n === 1 && Math.abs(+args[0]) < 90;
    case 'matrix': return matrix && n === 6 && args.slice(0, 4).every(v => Math.abs(+v) <= 100);
    default: return false;
  }
}
function transform(s: string) {
  const op = /([a-zA-Z]+)\s*\(([^()]*)\)\s*(?:,\s*)?/y;
  let count = 0;
  while (op.lastIndex < s.length) {
    const match = op.exec(s);
    if (!match || ++count > 12 || !transformArgs(match[1], match[2], true)) return false;
  }
  return !s.endsWith(',');
}

const common: Rules = {
  transform, opacity, color, fill: paint, stroke: paint, 'fill-opacity': opacity, 'stroke-opacity': opacity,
  'fill-rule': oneOf('nonzero', 'evenodd'), 'stroke-width': size, 'stroke-dashoffset': position,
  'stroke-linecap': oneOf('butt', 'round', 'square'), 'stroke-linejoin': oneOf('miter', 'round', 'bevel'),
  'stroke-miterlimit': s => number(s, 1, 100),
  'stroke-dasharray': s => s === 'none' || list(s, size, 1, 64),
  'vector-effect': oneOf('none', 'non-scaling-stroke'), 'paint-order': oneOf('normal', 'stroke', 'fill', 'stroke fill', 'fill stroke'),
  'font-family': s => s.split(',').every(v => /^(system-ui|sans-serif|serif|monospace|cursive|fantasy)$/.test(v.trim())),
  'font-size': s => number(s.replace(/px$/, ''), 0, 1024), 'font-weight': s => /^(?:normal|bold|lighter|bolder|[1-9]00)$/.test(s),
  'font-style': oneOf('normal', 'italic', 'oblique'), 'letter-spacing': offset, 'word-spacing': offset,
  'text-anchor': oneOf('start', 'middle', 'end'), 'text-decoration': oneOf('none', 'underline', 'overline', 'line-through'),
  'dominant-baseline': oneOf('auto', 'middle', 'central', 'hanging', 'alphabetic', 'ideographic', 'text-before-edge', 'text-after-edge'),
  'alignment-baseline': oneOf('auto', 'baseline', 'middle', 'central', 'hanging', 'alphabetic', 'text-before-edge', 'text-after-edge'),
};
const text = { x: position, y: position, dx: offset, dy: offset, textLength: size, lengthAdjust: oneOf('spacing', 'spacingAndGlyphs') };
const pathLength = (s: string) => number(s, 0.001);
const shapes: Record<string, Rules> = {
  g: {}, text, tspan: text,
  rect: { x: position, y: position, width: size, height: size, rx: size, ry: size, pathLength },
  circle: { cx: position, cy: position, r: size, pathLength }, ellipse: { cx: position, cy: position, rx: size, ry: size, pathLength },
  line: { x1: position, y1: position, x2: position, y2: position, pathLength },
  polyline: { points: points(4), pathLength }, polygon: { points: points(6), pathLength }, path: { d: path, pathLength },
};
function rule(tag: string, name: string) {
  return Object.hasOwn(shapes[tag], name) ? shapes[tag][name] : Object.hasOwn(common, name) ? common[name] : undefined;
}

// SMIL 只作用于自己的图元父节点。时间仅按根 SVG 零点与指定的时间偏移计算。
const timing = ['begin', 'dur', 'repeatCount', 'fill', 'calcMode', 'keyTimes', 'keySplines', 'values', 'from', 'to'];
const animation: Record<string, string[]> = {
  animate: [...timing, 'attributeName', 'attributeType'],
  animateTransform: [...timing, 'attributeName', 'attributeType', 'type', 'additive'],
  animateMotion: [...timing, 'path', 'rotate', 'keyPoints'],
};
const animatable = new Set(['x','y','dx','dy','cx','cy','r','rx','ry','x1','y1','x2','y2','width','height','d','points',
  'opacity','color','fill','fill-opacity','stroke','stroke-opacity','stroke-width','stroke-dashoffset','stroke-dasharray','font-size']);
function clock(s: string, min: number) {
  const match = /^((?:\d+(?:\.\d+)?|\.\d+))(ms|s)?$/.exec(s);
  if (!match) return false;
  const seconds = +match[1] / (match[2] === 'ms' ? 1000 : 1);
  return seconds >= min && seconds <= 3600;
}
const frames = (s: string) => s.split(';').map(v => v.trim());
function checkAnimation(tag: string, a: SceneNode['attrs'], parent: string) {
  for (const name of Object.keys(a)) if (!animation[tag].includes(name)) fail(`<${tag}> 不支持 ${name} 属性`);
  if (!clock(a.dur, 0.01) || (a.begin && !clock(a.begin, 0))) fail('动画 dur 必填，范围为 0.01–3600 秒；begin 可选，范围为 0–3600 秒，如 0.5s 或 500ms');
  if (a.repeatCount && a.repeatCount !== 'indefinite' && !number(a.repeatCount, 0.001, 1000)) fail('repeatCount 可选 0.001–1000 或 indefinite');
  if (a.fill && !['freeze', 'remove'].includes(a.fill)) fail('动画 fill 只支持 freeze 或 remove');
  if (a.calcMode && !['discrete','linear','paced','spline'].includes(a.calcMode)) fail('动画 calcMode 可选 discrete、linear、paced 或 spline');
  if (a.attributeType && !['XML','auto'].includes(a.attributeType)) fail('动画 attributeType 可省略，支持 XML 或 auto');
  if (a.additive && !['replace', 'sum'].includes(a.additive)) fail('动画 additive 只支持 replace 或 sum');
  if (a.rotate && !['auto','auto-reverse'].includes(a.rotate) && !number(a.rotate)) fail('运动方向 rotate 可选 auto、auto-reverse 或角度');

  let count = 2;
  if (a.path) {
    if (!path(a.path) || a.values || a.from || a.to) fail('animateMotion 的 path 须为有效路径，且与 values、from、to 互斥');
    if (a.keyPoints) {
      const keys = frames(a.keyPoints);
      if (!a.keyTimes || keys.length < 2 || keys.length > 64 || !keys.every(unit)) fail('keyPoints 须为 2–64 个 0–1 的值，并配合 keyTimes');
      count = keys.length;
    }
  } else {
    let check: Check;
    if (tag === 'animate') {
      const target = animatable.has(a.attributeName) && rule(parent, a.attributeName);
      if (!target) fail(`<${parent}> 的 animate 需要可动画的 attributeName，例如 opacity`);
      check = target;
    } else if (tag === 'animateTransform') {
      if (a.attributeName !== 'transform' || !a.type) fail('animateTransform 须指定 attributeName="transform" 和 type');
      check = v => transformArgs(a.type, v);
    } else {
      if (a.keyPoints) fail('keyPoints 须搭配运动路径 path');
      check = v => list(v, x => number(x), 2);
    }
    const values = a.values ? frames(a.values) : a.from ? [a.from, a.to] : [a.to];
    if (a.values ? (a.from || a.to || values.length < 2 || values.length > 64) : !a.to) {
      fail('动画支持 to（可配 from）或 values（2–64 个值，以分号分隔）');
    }
    if (!values.every(check)) fail(`<${tag}> 的 ${a.attributeName || '坐标'} 动画值或类型无效`);
    count = Math.max(2, values.length);
  }
  if (a.keyTimes) {
    const keys = frames(a.keyTimes);
    if (keys.length !== count || +keys[0] !== 0 || (a.calcMode !== 'discrete' && +keys[count - 1] !== 1)
      || !keys.every((v,i) => unit(v) && (!i || +v >= +keys[i-1]))) fail('keyTimes 须与关键帧一一对应，按 0 到 1 递增');
  }
  if (a.calcMode === 'spline' || a.keySplines) {
    const curves = frames(a.keySplines || '');
    if (a.calcMode !== 'spline' || curves.length !== count - 1 || !curves.every(v => list(v, unit, 4))) {
      fail('calcMode="spline" 须配合 keySplines，每两帧之间用 4 个 0–1 的数');
    }
  }
}

export function parseSceneSvg(source: string): SceneNode[] {
  if (typeof source !== 'string' || source.length > 48000) fail('图元片段为字符串，最多 48000 字符');
  const roots: SceneNode[] = [], stack: SceneNode[] = [];
  let at = 0, nodes = 0, animations = 0;
  function take(pattern: RegExp) {
    pattern.lastIndex = at;
    const match = pattern.exec(source);
    if (match) at = pattern.lastIndex;
    return match;
  }
  function count() { if (++nodes > 320) fail('每个片段最多 320 个节点'); }
  while (at < source.length) {
    const parent = stack.at(-1), inText = parent?.tag === 'text' || parent?.tag === 'tspan';
    if (source[at] !== '<') {
      const value = decode(take(/[^<]+/y)![0]);
      if (inText) { count(); parent.children.push(value); }
      else if (value.trim()) fail('文字仅支持出现在 <text> 或 <tspan> 内');
      continue;
    }
    const close = take(/<\/([a-zA-Z][a-zA-Z0-9-]{0,31})\s*>/y);
    if (close) {
      if (parent?.tag !== close[1]) fail(`结束标签 </${close[1]}> 不匹配`);
      stack.pop();
      continue;
    }
    const tag = take(/<([a-zA-Z][a-zA-Z0-9-]{0,31})/y)?.[1];
    if (!tag) fail('仅支持 SVG 图元，不含声明、注释或其他标记');
    if (tag === 'svg') fail('仅接受内部图元。外层 <svg>、坐标与时间轴由播放器提供');
    const anim = Object.hasOwn(animation, tag);
    if (anim) {
      if (!parent || !Object.hasOwn(shapes, parent.tag)) fail(`<${tag}> 的父节点须为图元或组`);
      if (++animations > 80) fail('每个片段最多 80 个动画');
    } else {
      if (!Object.hasOwn(shapes, tag)) fail(`不支持 <${tag}>，仅接受基本图元、文字或 g 分组`);
      if (tag === 'tspan' ? !inText : parent && parent.tag !== 'g') fail(`<${tag}> 的嵌套位置有误`);
    }
    count();
    if (stack.length >= 16) fail('图元嵌套最多 16 层');
    const attrs: SceneNode['attrs'] = Object.create(null);
    const attr = /\s+([a-zA-Z][a-zA-Z0-9-]{0,31})\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
    let match, fields = 0;
    while ((match = take(attr))) {
      const name = match[1];
      if (++fields > 32 || (match[2] ?? match[3]).length > 8192) fail('每个图元最多 32 个属性，每项最多 8192 字符');
      if (Object.hasOwn(attrs, name)) fail(`<${tag}> 重复指定了 ${name}`);
      const value = decode(match[2] ?? match[3]).trim();
      if (!value) fail(`${name} 缺少属性值`);
      if (!anim && !rule(tag, name)?.(value)) fail(`<${tag}> 的属性 ${name} 或取值无效`);
      attrs[name] = value;
    }
    const end = take(/\s*(\/?)>/y);
    if (!end) fail(`<${tag}> 的属性或结束符无效，属性值须有成对的单引号或双引号`);
    if (anim) checkAnimation(tag, attrs, parent!.tag);
    const node: SceneNode = { tag, attrs, children: [] };
    if (parent) parent.children.push(node); else roots.push(node);
    if (!end[1]) stack.push(node);
  }
  if (stack.length) fail(`缺少 </${stack.at(-1)!.tag}>`);
  return roots;
}

export function appendSceneSvg(parent: SVGSVGElement, source: string): void {
  const nodes = parseSceneSvg(source), doc = parent.ownerDocument;
  function create(node: SceneNode): SVGElement {
    const el = doc.createElementNS('http://www.w3.org/2000/svg', node.tag);
    for (const [name, value] of Object.entries(node.attrs)) el.setAttribute(name, value);
    for (const child of node.children) {
      if (typeof child !== 'string') el.appendChild(create(child));
      else if (!el.firstChild) el.textContent = child;
      else el.appendChild(doc.createTextNode(child));
    }
    return el;
  }
  parent.append(...nodes.map(create));
}
