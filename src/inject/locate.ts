import { locationText as fold, locationGap as space, locationGaps as gaps } from '@/shared/locationText';
import { exclude } from './domElements';

// 普通链接和 data-yezhou-mark 内仍是原文；不进入控件、编辑器或页舟生成的宿主。
const skip = `${exclude},[form],datalist,head,script,style,noscript,template,details:not([open]),[hidden],[inert],
  [aria-hidden~="true" i],[data-yezhou-content],[data-yezhou-button],[data-yezhou-scene],.MathJax_Preview`;

function visible(el: HTMLElement) {
  if (el.matches(skip) || el.isContentEditable) return;
  const css = getComputedStyle(el);
  if (css.display === 'none' || css.visibility === 'hidden' || css.visibility === 'collapse' || css.contentVisibility === 'hidden'
    || parseFloat(css.opacity) < .05 || (css.clip && css.clip !== 'auto') || (css.clipPath && css.clipPath !== 'none')
    || /^(circle|disc|square)$/.test(css.getPropertyValue('-webkit-text-security'))) return;
  return css;
}

type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
const unbounded = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
const scrollable = /^(auto|scroll|overlay)$/;
const clipped = /^(hidden|clip)$/;
function intersects(a: Bounds, b: Bounds) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

// 被 overflow 裁掉的文字仍有非零 Range 框。只在不可滚动的轴裁切；内层能滚动时检查容器本身。
function bounds(el: HTMLElement, css: CSSStyleDeclaration, outer: Bounds): Bounds | undefined {
  const limit = css.position === 'fixed' ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : outer;
  const x = css.overflowX || css.overflow, y = css.overflowY || css.overflow;
  if (css.display === 'inline' || css.display === 'contents' || el === document.scrollingElement
    || (!clipped.test(x) && !clipped.test(y) && !scrollable.test(x) && !scrollable.test(y))) return limit;
  const box = el.getBoundingClientRect();
  if (box.width <= 1 || box.height <= 1 || !intersects(box, limit)) return;
  if (limit === unbounded && !clipped.test(x) && !clipped.test(y)) return limit;
  const next = { ...limit };
  if (scrollable.test(x)) { next.left = -Infinity; next.right = Infinity; }
  if (scrollable.test(y)) { next.top = -Infinity; next.bottom = Infinity; }
  if (clipped.test(x)) { next.left = Math.max(box.left, limit.left); next.right = Math.min(box.right, limit.right); }
  if (clipped.test(y)) { next.top = Math.max(box.top, limit.top); next.bottom = Math.min(box.bottom, limit.bottom); }
  return next;
}

interface Run { node: Text; start: number }

function search(needle: string, wanted: number) {
  const runs: Run[] = [];
  let raw = '', count = 0, visited = 0, length = 0;
  let first: Range | undefined, selected: Range | undefined;
  let limit: Bounds = unbounded;
  const probe = document.createRange();
  function flush() {
    if (!runs.length) { raw = ''; return; }
    const text = fold(raw);
    let pos = text.indexOf(needle);
    if (pos >= 0) {
      // 只在命中的行内片段换算原始偏移，两个游标均单向前进，不建整页逐字索引。
      const spaces = raw.matchAll(gaps);
      let next = spaces.next(), delta = 0, part = 0;
      function at(i: number) {
        while (!next.done && next.value.index <= i + delta) {
          const gap = next.value;
          delta += gap[0].length - space(gap[0], gap.index, raw).length;
          next = spaces.next();
        }
        const offset = i + delta;
        while (part + 1 < runs.length && runs[part + 1].start <= offset) part++;
        return { node: runs[part].node, offset: offset - runs[part].start };
      }
      // 同一个未裁切的 Text 已核实有布局后，后续同词只计数，不为每处都测量行框。
      let measured: Text | undefined;
      for (; pos >= 0; pos = text.indexOf(needle, pos + needle.length)) {
        const start = at(pos), end = at(pos + needle.length - 1);
        if (measured === start.node && measured === end.node && count + 1 !== wanted) { count++; continue; }
        probe.setStart(start.node, start.offset);
        probe.setEnd(end.node, end.offset + 1);
        const rect = probe.getBoundingClientRect();
        if (!rect.width || !rect.height || !intersects(rect, limit)) continue;
        if (limit === unbounded && start.node === end.node) measured = start.node;
        count++;
        if (count === wanted) selected = probe.cloneRange();
        else if (count === 1) first = probe.cloneRange();
      }
    }
    runs.length = 0;
    raw = '';
  }
  function walk(el: HTMLElement, depth: number) {
    const css = visible(el), outer = limit;
    const box = css && bounds(el, css, outer);
    if (!css || !box || depth > 256) { flush(); return; }
    if (el.localName === 'br') { raw += '\n'; return; }
    const slot = el instanceof HTMLSlotElement && el.getRootNode() instanceof ShadowRoot;
    const boundary = box !== outer || el.shadowRoot || slot || el.matches('td,th') || (css.display && !/^(inline|inline-block|contents|ruby)$/.test(css.display));
    if (boundary) flush();
    limit = box;
    const ink = css.fontSize !== '0px' && !/^(transparent|rgba\(.+, 0\))$/.test(css.webkitTextFillColor || css.color);
    const assigned = slot && el.assignedNodes();
    const children = assigned && assigned.length ? assigned : (el.shadowRoot ?? el).childNodes;
    let previous: Node | undefined;
    for (const n of children) {
      if (++visited > 200_000 || length > 16_000_000) return;
      // 投影节点在原树中若被其他插槽的控件隔开，分别构建 Range。
      if (slot && previous && previous.nextSibling !== n) flush();
      previous = n;
      if (n instanceof Text) {
        if (!ink) { flush(); continue; }
        if (!n.length) continue;
        length += n.length;
        if (length > 16_000_000) return;
        runs.push({ node: n, start: raw.length });
        raw += n.data;
      } else if (n instanceof HTMLElement) walk(n, depth + 1);
      else if (n instanceof Element) flush();
    }
    if (boundary) flush();
    limit = outer;
  }
  walk(document.body, 0);
  if (visited > 200_000 || length > 16_000_000) return { count: 0 };
  flush();
  return { count, range: selected ?? first };
}

function parent(node: Node): Element | null {
  if ((node instanceof Text || node instanceof Element) && node.assignedSlot) return node.assignedSlot;
  const root = node.parentNode;
  return root instanceof ShadowRoot ? root.host : node.parentElement;
}

// 有的网页用固定页眉，却没有声明 scroll-padding。只沿目标列最上方的命中链检查，不全页找页眉。
function header(range: Range, top: number, rect: DOMRect) {
  if (top < 0 || top >= innerHeight) return 0;
  const x = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2));
  for (let el = document.elementFromPoint(x, top + 1); el && !el.contains(range.startContainer); el = parent(el)) {
    if (/^(fixed|sticky)$/.test(getComputedStyle(el).position)) return el.getBoundingClientRect().bottom - top;
  }
  return 0;
}

// 沿滚动容器从内到外重新测量目标文字，按命中行的位置居中。
function center(range: Range) {
  const root = document.scrollingElement ?? document.documentElement;
  for (let el = parent(range.startContainer); el; el = parent(el)) {
    const css = getComputedStyle(el), page = el === root;
    const y = page || (scrollable.test(css.overflowY || css.overflow) && el.scrollHeight > el.clientHeight);
    const x = page || (scrollable.test(css.overflowX || css.overflow) && el.scrollWidth > el.clientWidth);
    if (x || y) {
      const box = el.getBoundingClientRect(), rect = range.getBoundingClientRect();
      const top = page ? 0 : box.top + el.clientTop, left = page ? 0 : box.left + el.clientLeft;
      const height = page ? innerHeight : el.clientHeight, width = page ? innerWidth : el.clientWidth;
      const padding = Math.min(height / 2, Math.max(parseFloat(css.scrollPaddingTop) || 0, header(range, top, rect)));
      const dy = rect.top + Math.min(rect.height, height - padding) / 2 - (top + (height + padding) / 2);
      const dx = rect.left < left || rect.right > left + width ? rect.left + Math.min(rect.width, width) / 2 - (left + width / 2) : 0;
      (page ? window : el).scrollBy({ top: y ? dy : 0, left: x ? dx : 0, behavior: 'instant' });
    }
    if (page || css.position === 'fixed') break;
  }
}

let remove: (() => void) | undefined;
export function clearLocation(): void {
  remove?.();
  remove = undefined;
}

function flash(range: Range) {
  const root = range.startContainer.getRootNode() as Document | ShadowRoot;
  const sheet = new CSSStyleSheet();
  const name = `yezhou-locate-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
  const registry = CSS.highlights;
  const highlight = registry && typeof Highlight !== 'undefined' && !registry.has(name) ? new Highlight(range) : undefined;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let paint: (color: string) => void;
  if (highlight) {
    highlight.priority = -1;
    // 深色网页常用浅色字，提示期间同时指定字色和底色，避免黄底白字。
    paint = color => sheet.replaceSync(`::highlight(${name}){color:#291e08;background-color:${color};text-decoration:underline #b36800}`);
  } else {
    // 旧环境只借用空闲的根伪元素，按 Range 行框绘制，不插入任何会触发快照失效的节点。
    const pseudo = ['::after','::before'].find(p => /^(none|normal|)$/.test(getComputedStyle(document.documentElement, p).content));
    if (!pseudo) return;
    paint = color => {
      const bg = Array.from(range.getClientRects()).filter(r => r.width && r.height && r.bottom > 0 && r.top < innerHeight)
        .map(r => `linear-gradient(${color},${color}) ${r.left}px ${r.top}px/${r.width}px ${r.height}px no-repeat`);
      sheet.replaceSync(bg.length ? `:root${pseudo}{all:initial!important;content:""!important;position:fixed!important;inset:0!important;pointer-events:none!important;background:${bg.join(',')}!important}` : '');
    };
  }
  const owner = highlight ? root : document;
  const resting = highlight ? '#ffe3a1' : 'rgba(255,190,30,.42)';
  const draw = () => paint(resting);
  paint(reduced ? resting : highlight ? '#ffc347' : 'rgba(255,190,30,.68)');
  owner.adoptedStyleSheets.push(sheet);
  if (highlight) registry.set(name, highlight);
  else window.addEventListener('scroll', draw, true);
  const dim = reduced ? undefined : window.setTimeout(draw, 400);
  const timer = window.setTimeout(clearLocation, 2100);
  remove = () => {
    window.clearTimeout(timer); window.clearTimeout(dim);
    window.removeEventListener('scroll', draw, true);
    if (highlight && registry.get(name) === highlight) registry.delete(name);
    owner.adoptedStyleSheets = owner.adoptedStyleSheets.filter(s => s !== sheet);
  };
}

export function locateText(query: string, occurrence = 1): { count: number; index: number } {
  clearLocation();
  const none = { count: 0, index: 0 };
  const needle = typeof query === 'string' && fold(query.trim()).trim();
  if (!needle || !document.body || document.designMode === 'on' || !visible(document.documentElement)) return none;
  const wanted = Number.isSafeInteger(occurrence) && occurrence > 0 ? occurrence : 1;
  const { count, range } = search(needle, wanted);
  if (!range) return none;
  const index = (wanted - 1) % count + 1;
  const target = wanted > count && index !== 1 ? search(needle, index).range! : range;
  center(target);
  flash(target);
  return { count, index };
}
