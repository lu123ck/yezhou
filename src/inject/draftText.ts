import { MAX_DRAFT, validSpan, type Span } from '@/core/drafts/protocol';

const MAX_NODES = 50_000;
const inline = 'span,a,font,b,strong,i,em,u,s,strike,small,big,mark,code,kbd,samp,var,sub,sup,abbr,cite,q,ins,del,bdi,bdo,tt';
const blocked = `[hidden],[inert],[aria-hidden="true" i],[aria-disabled="true" i],[aria-readonly="true" i],[draggable="true" i],
  [data-yezhou-ignore],[data-yezhou-toolbar],[data-node-view-wrapper],[data-mention],[data-mention-id],[data-attachment],
  [data-attachment-id],[data-file-id],[data-upload-id],[data-type="file" i],[data-type="attachment" i],[data-type="mention" i],
  [data-node-type="mention" i],[data-node-type="attachment" i],[class*="mention" i],[class*="attachment" i]`;
const block = (n: Node | null) => n instanceof HTMLDivElement || n instanceof HTMLParagraphElement;
// 内联包装本身不是行首/行尾（例如 甲<span> <b>乙</b> </span>丙）。
function edge(n: Node, side: 'previousSibling' | 'nextSibling', host: HTMLElement) {
  while (!n[side] && n.parentNode && n.parentNode !== host && !block(n.parentNode)) n = n.parentNode;
  return !n[side] || block(n[side]) || n[side] instanceof HTMLBRElement;
}

function plainBlock(n: HTMLElement) {
  if (!block(n) || n.attributes.length || n.childNodes.length > MAX_NODES) return '';
  for (let c = n.firstElementChild; c; c = c.nextElementSibling) if (!(c instanceof HTMLBRElement)) return '';
  return n.localName;
}

// Range 会覆盖两端之间的嵌入内容，遇到不可读的子树时放弃构建范围。
function styleOf(n: HTMLElement, host = false) {
  if (n.shadowRoot || n.matches(blocked) || (!host && (n.hasAttribute('contenteditable') ||
      n.matches('[role]:not([role="link" i],[role="presentation" i],[role="none" i]),[tabindex]:not(a)'))) ||
      !n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) return;
  const css = getComputedStyle(n);
  if (css.visibility === 'collapse' || css.contentVisibility === 'hidden' || css.fontSize === '0px' ||
      (css.clip && css.clip !== 'auto') || (css.clipPath && css.clipPath !== 'none') ||
      /^(transparent|rgba\(.+, 0\))$/.test(css.webkitTextFillColor || css.color) ||
      css.getPropertyValue('-webkit-user-modify') === 'read-only' || /^(circle|disc|square)$/.test(css.getPropertyValue('-webkit-text-security'))) return;
  if (!host && (css.position === 'absolute' || css.position === 'fixed' || (css.transform && css.transform !== 'none') ||
      (css.filter && css.filter !== 'none') || /^(hidden|clip)$/.test(css.overflowX || css.overflow) || /^(hidden|clip)$/.test(css.overflowY) ||
      (css.display && !(block(n) ? /^(block|flow-root)$/ : /^(inline|inline-block)$/).test(css.display)))) return;
  return css;
}

// Text 以 UTF-16 直接计数；BR 记录它在父元素的下标；空段落以自身的 0 位置作锚点。
interface Part extends Span { node: Text | HTMLElement; parent: HTMLElement; index: number; group: number; source: string }
interface Boundary { node: Node; offset: number; index: number }

export function draftText(el: HTMLElement): { text: string; selection?: Span; range(from: number, to: number): Range | null } | null {
  if (el.getRootNode() !== document || (!el.isContentEditable && el.getAttribute('contenteditable') !== '')) return null;
  const style = styleOf(el, true);
  if (!style) return null;
  const active = document.getSelection();
  const selected = active?.rangeCount === 1 ? active.getRangeAt(0) : null;
  const points: Boundary[] = selected && el.contains(selected.commonAncestorContainer) ? [
    { node: selected.startContainer, offset: selected.startOffset, index: -1 },
    { node: selected.endContainer, offset: selected.endOffset, index: -1 },
  ] : [];
  const parts: Part[] = [], chunks: string[] = [];
  let visited = 0, raw = 0, length = 0, nextGroup = 0, newBlock = false;
  function mark(node: Node, offset?: number) {
    for (const p of points) if (p.node === node && (offset === undefined || p.offset === offset)) p.index = parts.length;
  }
  function add(node: Part['node'], parent: HTMLElement, index: number, group: number, value = '') {
    const last = parts.at(-1);
    // 见到后续行内内容才把前一个 BR 记作换行。段尾 BR 仅占位，块边界本身只算一次。
    if (last && (newBlock || last.node instanceof HTMLBRElement)) {
      if (!newBlock) last.to++;
      chunks.push('\n'); length++;
    }
    newBlock = false;
    const from = length;
    if (value) { chunks.push(value); length += value.length; }
    parts.push({ node, parent, index, group, from, to: length, source: node instanceof Text ? node.data : '' });
  }
  function walk(parent: HTMLElement, css: CSSStyleDeclaration, isBlock: boolean, depth: number, group: number): boolean {
    if (depth > 64 || parent.childNodes.length > MAX_NODES - visited) return false;
    const begin = parts.length;
    if (isBlock) newBlock = true;
    const collapses = parent.firstElementChild && !/^(pre|pre-wrap|pre-line|break-spaces)$/.test(css.whiteSpace);
    let previousPlain = '', i = 0;
    for (let n = parent.firstChild; n; n = n.nextSibling, i++) {
      if (++visited > MAX_NODES) return false;
      mark(parent, i);
      if (n instanceof Text) {
        mark(n);
        if ((raw += n.length) > MAX_DRAFT) return false;
        if (!n.length) continue;
        const whitespace = collapses && /^[\t \r\n]+$/.test(n.data);
        if (whitespace && (edge(n, 'previousSibling', el) || edge(n, 'nextSibling', el))) continue;
        // 内联元素之间的排版换行在普通空白模式下只显示一个空格，不引入伪段落。
        add(n, parent, 0, group, whitespace && /[\r\n]/.test(n.data) ? ' ' : n.data);
      } else if (n instanceof HTMLElement) {
        const childBlock = block(n);
        if (childBlock ? !isBlock : !(n instanceof HTMLBRElement || n.matches(inline))) return false;
        const style = styleOf(n);
        if (!style) return false;
        if (n instanceof HTMLBRElement) {
          mark(n);
          add(n, parent, i, group);
        } else {
          // 进出格式标签都断开可编辑范围。只有相邻、同类、无属性的简单段落可跨段合并。
          const plain = plainBlock(n);
          const childGroup = plain && plain === previousPlain ? parts.at(-1)!.group : ++nextGroup;
          if (!walk(n, style, childBlock, depth + 1, childGroup)) return false;
          group = ++nextGroup;
          previousPlain = plain;
          continue;
        }
      } else if (n instanceof Comment) group = ++nextGroup;
      else return false;
      previousPlain = '';
    }
    mark(parent, i);
    if (isBlock) {
      if (parts.length === begin) add(parent, parent, 0, group);
      newBlock = true;
    }
    return length <= MAX_DRAFT;
  }
  if (!walk(el, style, true, 0, nextGroup)) return null;
  const text = chunks.join('');

  // 元素边界可能恰好位于两段之间：起点靠右，终点靠左；段内的首尾则留在本段。
  function position({ node, offset, index }: Boundary, end: boolean) {
    const left = parts[index - 1], right = parts[index];
    if (right?.node === node) return node instanceof Text ? Math.min(right.to, right.from + offset) : right.from;
    if (left && node.contains(left.node) && (end || !right || !node.contains(right.node))) return left.to;
    return right?.from ?? length;
  }
  let selection: Span | undefined;
  if (points.length && points.every(p => p.index >= 0)) {
    const span = { from: position(points[0], false), to: position(points[1], !selected!.collapsed) };
    if (validSpan(text, span)) selection = span;
  }

  function at(pos: number, end: boolean) {
    let lo = 0, hi = parts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (end ? parts[mid].to < pos : parts[mid].from <= pos) lo = mid + 1; else hi = mid;
    }
    return parts[end ? lo : lo - 1];
  }
  function range(from: number, to: number): Range | null {
    if (!validSpan(text, { from, to }) || el.getRootNode() !== document) return null;
    let start = at(from, false), end = at(to, true);
    if (from === to) {
      // 正文和链接共用一个偏移时，插入点留在外层。
      if (start.parent.contains(end.parent)) end = start;
      else if (end.parent.contains(start.parent)) start = end;
      else return null;
    }
    if (start.group !== end.group) return null;
    for (const p of [start, end]) {
      if (!el.contains(p.node) || (p.node !== p.parent && p.node.parentElement !== p.parent) ||
          (p.node instanceof Text ? p.node.data !== p.source : p.node !== p.parent && p.parent.childNodes[p.index] !== p.node)) return null;
    }
    const offset = (p: Part, pos: number) => p.source && pos === p.to ? p.source.length : p.index + pos - p.from;
    const r = document.createRange();
    r.setStart(start.node instanceof Text ? start.node : start.parent, offset(start, from));
    r.setEnd(end.node instanceof Text ? end.node : end.parent, offset(end, to));
    return from !== to && r.collapsed ? null : r;
  }
  return { text, selection, range };
}
