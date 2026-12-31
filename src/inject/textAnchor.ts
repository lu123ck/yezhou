import { exclude, interactive } from './domElements';

export interface TextAnchor {
  readonly container: HTMLElement;
  text: string;
  readonly start: Part;
  readonly end: Part;
  readonly buttonIssue?: string;
  valid: () => boolean;
  paintTarget: HTMLElement;
  mount: (host: HTMLElement) => { attached: () => boolean; undo: () => void };
  mark: () => { spans: HTMLElement[]; attached: () => boolean; undo: () => void };
}

const MAX_CHARS = 8192, MAX_NODES = 2048;
const primary = 'p,h1,h2,h3,h4,h5,h6,li,td,th';
const paragraphs = 'p,h1,h2,h3,h4,h5,h6,blockquote,pre,figcaption,div';
const blocks = `${paragraphs},li,td,th,dt,dd,article,section,aside,figure,main,header,footer,body`;
const inline = 'a,span,strong,em,b,i,u,s,small,mark,code,kbd,samp,var,sub,sup,abbr,cite,q,ins,del,bdi,bdo,time,dfn,br,wbr';
const skip = `${exclude},[form],datalist,head,script,style,noscript,template,details:not([open]),[hidden],[inert],
  [aria-hidden=true i],[aria-haspopup],[popover],[draggable=true i],[role~=link i]:not(a)`;
const clickable = '[aria-expanded],[onclick],[onmousedown],[onpointerdown]';
const focusable = '[tabindex]:not([tabindex="-1"])';
const scrollable = /^(auto|scroll|overlay)$/;

// 只记选区及祖先链。容器以外允许末尾追加节点（例如划词工具栏）。不读取注释内容。
function snapshot(node: Node, position: 'inside' | 'block' | 'ancestor') {
  const inside = position === 'inside';
  const { parentNode, previousSibling, nextSibling } = node;
  const data = node instanceof Text ? node.data : undefined;
  const empty = inside && !node.firstChild;
  return () => {
    if (node.parentNode !== parentNode || (inside && (node.previousSibling !== previousSibling
      || node.nextSibling !== nextSibling || (empty && node.firstChild)))) return false;
    if (node instanceof Text) {
      if (!node.parentElement || node.data !== data) return false;
      const css = getComputedStyle(node.parentElement);
      return css.fontSize !== '0px' && !/^(transparent|rgba\(.+, 0\))$/.test(css.webkitTextFillColor || css.color);
    }
    if (!(node instanceof HTMLElement)) return node instanceof Comment;
    if (node.matches(skip) || node.isContentEditable || node.shadowRoot) return false;
    const css = getComputedStyle(node);
    const link = node.closest('a');
    if (position !== 'ancestor' && node.localName !== 'a' && (node.matches(clickable) || (node.matches(focusable)
      && ![css.overflowX, css.overflowY, css.overflow].some(value => scrollable.test(value))))) return false;
    if (inside && css.display && !/^(inline|inline-block|block|contents)$/.test(css.display)) return false;
    if (css.visibility === 'hidden' || css.visibility === 'collapse' || css.contentVisibility === 'hidden'
      || css.opacity === '0'
      || (css.clip && css.clip !== 'auto') || (css.clipPath && css.clipPath !== 'none')
      || /^(circle|disc|square)$/.test(css.getPropertyValue('-webkit-text-security'))
      || (!link && css.cursor === 'pointer') || (css.pointerEvents === 'none' && positions.get(node) !== parentNode)) return false;
    return css.display === 'contents' || node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true });
  };
}

interface Part { node: Text; from: number; to: number }

// 划词和重挂载来自不同注入脚本，在本页隔离世界共享还原点。不在 DOM 属性中存放原词。
declare global {
  var __yezhouTextSlots: {
    fragments: WeakMap<Text, symbol>;
    positions: WeakMap<Node, Node>;
    originals: WeakMap<Text, string>;
  } | undefined;
}
const { fragments, positions, originals } = globalThis.__yezhouTextSlots ??= {
  fragments: new WeakMap<Text, symbol>(), positions: new WeakMap<Node, Node>(), originals: new WeakMap<Text, string>(),
};
// 只在我们撤去外层包装时更新位置，不跟随网站搬移或改写的节点。
export function originalText(node: Text) {
  return node.data || (node.parentNode === positions.get(node) ? originals.get(node) : undefined) || '';
}
function split(node: Text, offset: number) {
  const tail = node.splitText(offset);
  const id = fragments.get(node) ?? Symbol();
  fragments.set(node, id);
  fragments.set(tail, id);
  return tail;
}
// 同一原始节点可能先后被多组选文切分。只合并由我们拆出的相邻片段，不碰网站原有的相邻节点。
function join(node: Text) {
  const id = fragments.get(node);
  if (!id || positions.has(node)) return;
  const sibling = (el: Node | null): el is Text => el instanceof Text && fragments.get(el) === id && !positions.has(el);
  while (sibling(node.previousSibling)) node = node.previousSibling;
  while (sibling(node.nextSibling)) {
    const right = node.nextSibling;
    node.appendData(right.data);
    right.remove();
  }
}

function isolate({ node, from, to }: Part) {
  const slot = from ? split(node, from) : node;
  if (to - from < slot.length) split(slot, to - from);
  return slot;
}

// 每个行内标签只包住选中的文字，保留原有加粗、链接边界和网站后续的文字更新。
function mark(parts: Part[]) {
  const spans: HTMLElement[] = [];
  const checks: (() => boolean)[] = [];
  const restore: (() => void)[] = [];
  function undo() { while (restore.length) restore.pop()!(); }
  try {
    for (const part of parts) {
      const slot = isolate(part);
      const span = document.createElement('span');
      span.setAttribute('data-yezhou-mark', '');
      // 链接仍由原来的 a 或其行内子元素接收鼠标事件，站点的委托点击目标不变。
      const link = slot.parentElement!.closest('a');
      if (link) span.style.setProperty('pointer-events', 'none', 'important');
      slot.before(span);
      span.append(slot);
      positions.set(span, span.parentNode!);
      spans.push(span);
      const original = slot.data;
      checks.push(() => positions.get(span) === span.parentNode && span.firstChild === slot && !slot.nextSibling && slot.data === original
        && span.closest(interactive) === link && !span.closest(skip));
      restore.push(() => {
        const parent = positions.get(span);
        positions.delete(span);
        if (!span.parentNode) return;
        const children = Array.from(span.childNodes);
        for (const child of children) {
          if (parent === span.parentNode && positions.get(child) === span) positions.set(child, parent);
          span.before(child);
        }
        span.remove();
        for (const child of children) if (child instanceof Text && child.isConnected) join(child);
      });
    }
    return { spans, attached: () => checks.every(check => check()), undo };
  } catch (err) { undo(); throw err; }
}

function replace(parts: Part[], host: HTMLElement) {
  const restore: (() => void)[] = [];
  let first: Text;
  const checks: (() => boolean)[] = [];
  function undo() {
    host.remove();
    while (restore.length) restore.pop()!();
  }
  try {
    for (const part of parts) {
      // 留下独立的空文本节点作为还原点。前后内容被另一个按钮或网站改写也不会丢掉原词。
      const slot = isolate(part);
      const data = slot.data;
      positions.set(slot, slot.parentNode!);
      originals.set(slot, data);
      slot.data = '';
      checks.push(() => slot.isConnected && slot.parentNode === positions.get(slot) && !slot.data);
      restore.push(() => {
        const parent = positions.get(slot);
        positions.delete(slot);
        originals.delete(slot);
        if (slot.parentNode !== parent) return;
        if (!slot.data) slot.data = data;
        join(slot);
      });
      if (restore.length === 1) {
        first = slot;
        slot.after(host);
      }
    }
    const attached = () => first.nextSibling === host && checks.every(check => check());
    return { attached, undo };
  } catch (error) {
    undo();
    throw error;
  }
}

export function captureTextAnchor(): TextAnchor | undefined {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  return anchorFromRange(selection.getRangeAt(0), selection);
}

// 恢复时使用独立 Range，复用正文、长度、可见性和位置校验，不读取或清除用户当前选区。
export function anchorFromRange(range: Range, selection?: Selection): TextAnchor | undefined {
  // 焦点刚移入子框架时，顶层仍可能保留原正文选区；只验证本 document 的 Range，不进入子框架。
  const focus = document.activeElement;
  if (window.top !== window || range.collapsed || (!(focus instanceof HTMLIFrameElement) && focus?.closest(exclude))) return;
  const common = range.commonAncestorContainer;
  const container = (common instanceof Element ? common : common.parentElement)?.closest(blocks);
  if (!(container instanceof HTMLElement) || container.getRootNode() !== document) return;

  const checks = new Map<Node, () => boolean>();
  for (let el: HTMLElement | null = container; el; el = el.parentElement) {
    if (checks.size >= 128 || el.matches(skip)) return;
    checks.set(el, snapshot(el, el === container ? 'block' : 'ancestor'));
  }
  // 直接从 Range 起点向前走，不从段首找同名词，也不遍历选区外的子树。
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const first = startContainer instanceof Text ? startContainer : startContainer.childNodes[startOffset];
  if (!first || first.parentElement?.closest(skip)) return;
  const walker = document.createTreeWalker(container);
  walker.currentNode = first;
  const chunks: Part[] = [];
  let raw = '', rendered = '', visited = 0;
  let previous: Element | undefined, multiline = false, linked = !!container.closest('a');
  for (let n: Node | null = first; n && range.intersectsNode(n); n = walker.nextNode()) {
    if (++visited > MAX_NODES || (n instanceof Text && n.length > 1_000_000)) return;
    for (let p: Node | null = n; p && !checks.has(p); p = p.parentElement) {
      if (checks.size >= MAX_NODES + 128) return;
      if (p instanceof HTMLElement) {
        if (!p.matches(`${inline},${paragraphs}`) || p.matches(skip)) return;
        if (p.localName === 'a') linked = true;
        if (p.localName === 'br') { rendered += '\n'; multiline = true; }
      } else if (!(p instanceof Text || p instanceof Comment)) return;
      checks.set(p, snapshot(p, 'inside'));
    }
    if (!(n instanceof Text)) continue;
    const from = n === startContainer ? startOffset : 0;
    const to = n === endContainer ? endOffset : n.length;
    if (to <= from) continue;
    if (raw.length + to - from > MAX_CHARS) return;
    const block = n.parentElement!.closest(blocks)!;
    if (previous && previous !== block) { rendered += '\n'; multiline = true; }
    previous = block;
    const value = n.substringData(from, to - from);
    if (/[\ud800-\udfff]/u.test(value)) return; // 不在代理对中间拆分 Text。
    chunks.push({ node: n, from, to });
    raw += value;
    rendered += value;
  }
  const text = raw.trim();
  if (!text || /[\u0000-\u0008\u000b\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(text)) return;
  let left = raw.length - raw.trimStart().length, right = left + text.length;
  const parts = chunks.map(({ node, from, to }) => {
    const part = { node, from: from + Math.max(0, left), to: Math.min(to, from + right) };
    left -= to - from; right -= to - from;
    return part;
  }).filter(p => p.from < p.to);

  // DOM 原文用于保存、还原和定位。浏览器复制时会压缩普通空白并在段落之间自动加换行，
  // 只在确实存在段落或 br 的位置接受这种差异，不做模糊搜索或对字符串重新定位。
  const start = parts[0], end = parts[parts.length - 1];
  const probe = document.createRange();
  probe.setStart(start.node, start.from);
  probe.setEnd(end.node, end.to);
  if (probe.toString() !== text) return;
  if (selection) {
    const selected = selection.toString().trim();
    const fold = (s: string) => s.trim().replace(/[\t\r\n\f ]+/g,' ');
    if (selected !== text && fold(selected) !== fold(rendered)) return;
  }
  // 浏览器可能把末端放在下一段开头。裁去首尾空白后，重新用实际端点确定同一保存容器。
  const root = probe.commonAncestorContainer;
  const block = (root instanceof Element ? root : root.parentElement)?.closest<HTMLElement>(blocks);
  if (!block) return;
  const owner = block.closest<HTMLElement>(primary) ?? block;
  const buttonIssue = linked ? '选区含链接，仅支持标记文字。'
    : multiline ? '选区跨段或换行，仅支持标记文字。' : undefined;
  const valid = () => {
    if (container.getRootNode() !== document || document.designMode === 'on') return false;
    for (const check of checks.values()) if (!check()) return false;
    const test = document.createRange();
    return parts.every(({ node, from, to }) => {
      if (!/\S/.test(node.substringData(from, to - from))) return true;
      test.setStart(node, from);
      test.setEnd(node, to);
      const rect = test.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
  };
  if (!valid()) return;
  const captured = !!selection;
  return {
    container: owner, paintTarget: start.node.parentElement!, text, valid, buttonIssue, start, end,
    mark() {
      if (!valid()) throw new Error('选文已失效。');
      // 只清除仍覆盖原位置的浏览器选区，保留用户新选的内容。
      const current = captured ? window.getSelection() : null;
      const range = current?.rangeCount === 1 ? current.getRangeAt(0) : undefined;
      const same = range?.startContainer === startContainer && range.startOffset === startOffset
        && range.endContainer === endContainer && range.endOffset === endOffset;
      // 段落间常有缩进文本；包装它会给块容器多插入一个行内元素。
      const result = mark(multiline ? parts.filter(({node,from,to}) => /\S/.test(node.substringData(from,to-from))) : parts);
      if (same) current?.removeAllRanges();
      return result;
    },
    mount(host) {
      if (buttonIssue) throw new Error(buttonIssue);
      if (!valid() || !(host instanceof HTMLSpanElement) || host.parentNode) throw new Error('选文已失效或嵌入元素无效。');
      return replace(parts, host);
    },
  };
}
