import type { ContentBlock } from '@/core/workbench/content';
import { colorHex, computedColor, measureSurface, readableInk } from '@/core/workbench/contrast';
import { cssKey, exclude, interactive, markDisplayHost, nestedControls, protectedRoots } from './domElements';

const prose = 'p,h1,h2,h3,h4,h5,h6,li,dt,dd,figcaption,blockquote,pre,code,td,th,tr,caption,div,section,article,aside,figure,header,footer,address,span,strong,em';
const skip = `${exclude},${interactive},head,script,style,noscript,template,[hidden],[inert],[aria-hidden=true i],details:not([open]),[aria-haspopup]`;
const sources = new WeakSet<Element>();
export function isBlockSource(el: Element): boolean { return sources.has(el); }

function eligible(target: HTMLElement) {
  // exclude 已含所有 contenteditable 祖先。挂载期只读 DOM，不读取样式和可见性。
  return target.getRootNode() === document && !target.closest(skip) && !target.shadowRoot
    && !target.matches(protectedRoots) && !target.querySelector(nestedControls) && document.designMode !== 'on';
}

export function checkBlock(target: HTMLElement, block: ContentBlock): void {
  if (!target.matches(prose) || !eligible(target)) throw new Error('排版目标限于正文段落、标题、列表项、图注、代码或表格内容。');
  const paired = block.placement === 'beside' || block.placement === 'replace';
  if (target instanceof HTMLTableRowElement) {
    if (!target.cells.length || !target.parentElement?.matches('thead,tbody,tfoot,table')) throw new Error('此表格行没有可排版的单元格。');
    if (paired) throw new Error('整行表格支持上下排版。左右对照或替换仅支持单元格。');
    if (target.parentElement.querySelector('td[rowspan]:not([rowspan="1"]),th[rowspan]:not([rowspan="1"])')) {
      throw new Error('表格含跨行单元格，仅支持按单元格排版。');
    }
  }
  if (paired && target.querySelector(':scope > [slot],[data-yezhou-button]')) throw new Error('原文含插槽或按钮，仅支持上下排版。');
}

// 在影子树内定义宿主的 !important 规则，隔绝网站对 span、伪元素及代码高亮的样式。
// 不把 style 节点混入正文，shadowRoot.textContent 就是可以回读的原文案。
const sheets = new Map<string, CSSStyleSheet>();
function sheet(css: string) {
  let value = sheets.get(css);
  if (!value) {
    value = new CSSStyleSheet(); value.replaceSync(css);
    sheets.set(css, value);
  }
  return value;
}
const pseudo = ':host::before,:host::after{content:none!important;display:none!important}';
const base = `:host{all:initial!important;display:block!important;box-sizing:border-box!important;
  width:100%!important;max-width:100%!important;min-width:0!important;grid-column:1/-1!important;flex:none!important;
  direction:inherit!important;unicode-bidi:plaintext!important;white-space:pre-wrap!important;overflow-wrap:anywhere!important;
  contain:inline-size!important;
  font-family:inherit!important;font-size:clamp(14px,1em,32px)!important;line-height:1.65!important;
  color:inherit!important;-webkit-text-fill-color:currentColor!important;user-select:text!important;
  cursor:text!important;text-align:start!important;background:transparent!important;`;
function makeHost(block: ContentBlock, before: boolean) {
  const host = document.createElement('span');
  host.setAttribute('data-yezhou-ignore', '');
  host.setAttribute('data-yezhou-content', '');
  markDisplayHost(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.textContent = block.text;
  const tight = block.placement === 'beside' || block.placement === 'replace';
  const margin = tight ? '0' : before ? '0 0 .38em' : '.38em 0 0';
  shadow.adoptedStyleSheets = [sheet(`${base}margin:${margin}!important}${pseudo}`)];
  let rule: CSSStyleDeclaration | undefined;
  function set(key: string, value: string) {
    if (!rule) {
      const overrides = new CSSStyleSheet();
      overrides.replaceSync(':host{}');
      rule = (overrides.cssRules[0] as CSSStyleRule).style;
      shadow.adoptedStyleSheets.push(overrides);
    }
    rule.setProperty(key, value, 'important');
  }
  for (const [key, value] of Object.entries(block.style ?? {})) {
    set(cssKey(key), key === 'maxWidth' && value !== 'none' ? `min(100%, ${value})` : value);
  }
  let correction: string | undefined;
  function correct(ink?: string) {
    if (correction === ink) return;
    correction = ink;
    set('color', ink ?? block.style?.color ?? 'inherit');
  }
  return { host, correct };
}

// 只搬动现存节点，不复制节点、还原 innerHTML 或重放原来的 childNodes 快照。
function move(parent: Element, node: Node, before: Node | null) {
  if (parent.moveBefore && parent.isConnected && node.isConnected) parent.moveBefore(node, before);
  else parent.insertBefore(node, before);
}

// 网站可能在展示期间往包装里插入、移动或改写节点。只拆掉我们自己的外壳，
// 既不覆盖后来渲染的内容，也不从已经脱离网页的旧包装里找回过期正文。
export function unwrap(wrapper: Element, keep?: Element) {
  const parent = wrapper.parentElement;
  if (!parent) return;
  for (const node of Array.from(wrapper.childNodes)) {
    if (node !== keep && node.parentNode === wrapper && wrapper.parentElement === parent) move(parent, node, wrapper);
  }
  if (!keep) wrapper.remove();
}

export function pair(target: HTMLElement, host: HTMLElement, replace: boolean) {
  const source = document.createElement('span');
  source.setAttribute('data-yezhou-source', '');
  const shadow = source.attachShadow({ mode: 'open' });
  const original = document.createElement('div'), addition = document.createElement('div');
  const output = document.createElement('slot');
  output.name = host.slot = 'yezhou-content';
  original.append(document.createElement('slot'));
  addition.append(output);
  shadow.append(original, addition);
  original.inert = replace;
  // 裁剪只在影子树内：站点克隆或序列化原文时不会带走隐藏样式。目标本身仍可见、可定位。
  const columns = replace ? 'minmax(0,1fr)' : 'repeat(auto-fit,minmax(min(100%, 265px),1fr))';
  shadow.adoptedStyleSheets = [sheet(`:host{all:unset!important;display:grid!important;position:relative!important;
    box-sizing:border-box!important;min-width:0!important;width:100%!important;grid-column:1/-1!important;flex:none!important;
    grid-template-columns:${columns}!important;align-items:start!important;gap:.38em 1.25em!important}
    div{min-width:0;overflow-wrap:anywhere}slot{display:contents}
    ${replace ? 'div:first-child{position:absolute;inset:0 0 auto;height:1px;contain:strict;overflow:clip;clip-path:inset(50%)}' : ''}${pseudo}`)];
  function undo() {
    sources.delete(source);
    unwrap(host);
    unwrap(source);
  }
  try {
    sources.add(source);
    const children = Array.from(target.childNodes);
    target.prepend(source);
    for (const node of children) if (node.parentNode === target) move(source, node, null);
    source.append(host);
    return { original, addition, source, undo };
  } catch (error) { undo(); throw error; }
}

function rowFor(target: HTMLTableRowElement, host: HTMLElement, before: boolean) {
  const row = document.createElement('tr'), cell = document.createElement('td');
  row.setAttribute('data-yezhou-ignore', '');
  row.style.cssText = 'all:unset!important;display:table-row!important';
  cell.style.cssText = 'all:unset!important;display:table-cell!important';
  cell.colSpan = Array.from(target.cells).reduce((n, c) => n + c.colSpan, 0);
  cell.append(host); row.append(cell);
  if (before) target.before(row);
  else target.after(row);
  return { row, cell };
}

export function removeEmptyRow(row: HTMLTableRowElement, cell: HTMLTableCellElement) {
  if (!cell.hasChildNodes()) cell.remove();
  if (!row.hasChildNodes()) row.remove();
  else row.removeAttribute('data-yezhou-ignore');
}

interface Block {
  host: HTMLElement;
  style?: ContentBlock['style'];
  attached: () => boolean;
  correct: (color?: string) => void;
}
const active = new Set<Block>();
// 原段落本身有时是一行 flex（例如编号 + 标题）。只让这种行容纳完整的下一行，
// 不改它所在的网格或旁栏；随最后一个正文块撤销，不覆盖网站自己的内联声明。
const wrapKey = `data-yezhou-wrap-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
const wrapped = new Set<HTMLElement>();
let wrapSheet: CSSStyleSheet | undefined;
function syncWrap(rows: Set<HTMLElement>) {
  for (const el of wrapped) if (!rows.has(el)) { el.removeAttribute(wrapKey); wrapped.delete(el); }
  if (!rows.size) {
    if (wrapSheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== wrapSheet);
    wrapSheet = undefined;
    return;
  }
  if (!wrapSheet) {
    wrapSheet = sheet(`[${wrapKey}]{flex-wrap:wrap!important}`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, wrapSheet];
  }
  for (const el of rows) if (!wrapped.has(el)) { el.setAttribute(wrapKey,''); wrapped.add(el); }
}
let events: AbortController | undefined;
let frame = 0;
function schedule() {
  if (!frame) frame = requestAnimationFrame(refreshBlocks);
}
function watch() {
  if (events) return;
  events = new AbortController();
  const { signal } = events;
  window.addEventListener('resize', schedule, { signal });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', schedule, { signal });
}

/** 按指定字色或父级字色计算对比度，整批测量完成后再写入校正值。 */
export function refreshBlocks(): void {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  const cache = new Map<Element, ReturnType<typeof measureSurface>>();
  const next = new Map<Block, string | undefined>(), rows = new Set<HTMLElement>();
  for (const item of active) {
    if (!item.attached()) continue;
    const { host, style } = item;
    const { background, layer, opacity, uncertain } = measureSurface(host, cache);
    const parent = host.parentElement!, css = cache.get(parent)!.css;
    if (css.display.includes('flex') && css.flexDirection.startsWith('row')) rows.add(parent);
    const ink = computedColor(style?.color ?? css.color);
    const fixed = !uncertain && ink && readableInk(ink, background, layer, opacity);
    next.set(item, fixed ? colorHex(fixed) : undefined);
  }
  syncWrap(rows);
  for (const [item, color] of next) item.correct(color);
}

function problem(host: HTMLElement, box: HTMLElement, style?: ContentBlock['style']) {
  const rect = host.getBoundingClientRect();
  if (!rect.width || !rect.height || !host.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return '正文块不可见。';
  if (host.scrollWidth > host.clientWidth + 2 || host.scrollHeight > host.clientHeight + 2) return '文字超出正文块。';
  const css = getComputedStyle(box);
  const width = box.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
  if (width && (host.offsetWidth > width + 3 || (!style?.width && !style?.maxWidth && host.offsetWidth < width - 3))) return '正文块与原文可用宽度不符。';
  for (let p = host.parentElement; p && p !== document.body; p = p.parentElement) {
    const parent = getComputedStyle(p);
    const x = /^(hidden|clip)$/.test(parent.overflowX), y = /^(hidden|clip)$/.test(parent.overflowY);
    if (!x && !y) continue;
    const bounds = p.getBoundingClientRect();
    if ((x && (rect.left < bounds.left - 2 || rect.right > bounds.right + 2))
      || (y && (rect.top < bounds.top - 2 || rect.bottom > bounds.bottom + 2))) return '正文块超出上层容器的裁切边界。';
  }
}

export function mountBlock(target: HTMLElement, block: ContentBlock) {
  checkBlock(target, block);
  const owner = target.parentElement;
  const before = block.placement === 'before' || block.placement === 'prepend';
  const { host, correct } = makeHost(block, before);
  let pairBox: ReturnType<typeof pair> | undefined;
  let rowBox: ReturnType<typeof rowFor> | undefined;
  if (target instanceof HTMLTableRowElement) rowBox = rowFor(target, host, before);
  else if (block.placement === 'replace' || block.placement === 'beside') pairBox = pair(target, host, block.placement === 'replace');
  else if (before) target.prepend(host);
  else target.append(host);
  const box = pairBox?.addition ?? rowBox?.cell ?? target;
  function attached(): boolean {
    if (!active.has(item) || target.parentElement !== owner || !eligible(target)) return false;
    if (pairBox) return pairBox.source.parentElement === target && host.parentElement === pairBox.source;
    if (rowBox) return rowBox.row.parentElement === owner && rowBox.cell.parentElement === rowBox.row && host.parentElement === rowBox.cell;
    return host.parentElement === target;
  }
  function dispose() {
    if (!active.delete(item)) return;
    if (pairBox) pairBox.undo();
    else unwrap(host);
    if (rowBox) removeEmptyRow(rowBox.row, rowBox.cell);
    if (!active.size) {
      if (wrapped.size) syncWrap(new Set());
      events?.abort(); events = undefined;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  function measure(): { layout: string; issue?: string } {
    let layout = before ? 'prepend' : 'append';
    if (rowBox) layout = before ? 'row-before' : 'row-after';
    if (pairBox) {
      if (block.placement === 'replace') layout = 'replace';
      else layout = pairBox.original.offsetTop === pairBox.addition.offsetTop ? 'beside' : 'stacked';
    }
    const issue = attached() ? problem(host, box, block.style) : '原文或正文块已失效。';
    return issue ? { layout, issue } : { layout };
  }
  const item: Block = { host, style: block.style, attached, correct };
  active.add(item);
  watch(); schedule();
  return { host, attached, dispose, measure };
}
