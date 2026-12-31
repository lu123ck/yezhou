import type { ContentBlock } from '@/core/workbench/content';
import { colorHex, computedColor, measureSurface, readableInk } from '@/core/workbench/contrast';
import { cssKey, interactive, markDisplayHost, protectedRoots } from './domElements';
import { closedDetails, readingExclude } from './readingScope';
import { renderContent } from './richContent';

const sources = new WeakSet<Element>();
const outputs = new WeakMap<Element, HTMLElement>();
export function isBlockSource(el: Element): boolean { return sources.has(el); }

const rendered = '[data-yezhou-ignore],[data-yezhou-toolbar],[data-yezhou-content],[data-yezhou-button],[data-yezhou-scene]';
const hidden = '[hidden],[inert],[aria-hidden="true" i]';
const excluded = `${readingExclude},${rendered},${hidden},[form],datalist,optgroup,frame,frameset,svg,math,[popover]`;
const clickable = '[onclick],[onpointerdown],[onmousedown],[aria-expanded],[aria-haspopup]:not([aria-haspopup="false" i])';
const focusable = '[tabindex]:not([tabindex="-1"])';
const outside = `${interactive},${clickable},summary,[data-yezhou-mark],slot`;
// 这些节点不接受普通子块。有些也是合法的外侧锚点，如列表、整张表格、图片。
const structural = 'ul,ol,dl,menu,table,thead,tbody,tfoot,tr,colgroup,picture,ruby';
const leaf = 'img,hr,br,wbr,col,area,map,track,source,progress,meter,rt,rp';
const inline = 'span,strong,em,b,i,u,s,small,mark,code,kbd,samp,var,sub,sup,abbr,cite,q,ins,del,bdi,bdo,time,data,dfn';
const pairable = `p,h1,h2,h3,h4,h5,h6,li,dt,dd,figcaption,blockquote,pre,td,th,caption,div,address,${inline}`;

function concealed(target: Element): string | undefined {
  const style = getComputedStyle(target);
  if (/^(circle|disc|square)$/.test(style.getPropertyValue('-webkit-text-security'))) return '原文位于密码遮蔽区域。';
  if (style.contentVisibility === 'hidden' || (style.clip && style.clip !== 'auto') || (style.clipPath && style.clipPath !== 'none')
    || !target.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return '原文当前不可见。';
}

function blocked(target: HTMLElement, css: boolean): string | undefined {
  if (!(target instanceof HTMLElement) || !target.isConnected || target.getRootNode() !== document || window.top !== window) return '目标不在当前网页的正文树中。';
  if (target.matches('html,body')) return '页面根节点不是正文位置。';
  if (isBlockSource(target)) return '这是原文的排版包装。';
  if (document.designMode === 'on' || target.isContentEditable) return '原文位于编辑区。';
  const guard = target.closest(excluded);
  if (guard) {
    if (guard.matches(rendered)) return '这是页舟展示层，不是网页原文。';
    if (guard.matches(hidden)) return '原文已隐藏或停用。';
    if (guard.matches('input[type="password" i]')) return '目标是密码框。';
    if (guard.matches('dialog,[popover],[role~="dialog" i],[role~="alertdialog" i]')) return '原文位于对话框或弹出层。';
    if (guard.matches('form,fieldset,[form],[role~="form" i]')) return '原文位于表单内。';
    if (guard.matches('[contenteditable],.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[role~="textbox" i]')) return '原文位于编辑区。';
    if (guard.matches('script,style,template,head,noscript,meta,link,base')) return '脚本、模板和页面元数据不是正文。';
    return '目标是输入框、控件或受保护区域。';
  }
  if (closedDetails(target)) return '折叠区域已收起。';
  if (css) return concealed(target);
}

type Site = { kind: 'inside' | 'outside' | 'cell'; anchor: HTMLElement } | { kind: 'row'; anchor: HTMLTableRowElement };
// 只在可写的局部追加。整段含控件不妨碍追加，目标自己在交互区内时则越过最外层交互边界。
function position(target: HTMLElement, before: boolean, css: boolean): Site | string {
  const reason = blocked(target, css);
  if (reason) return reason;
  let anchor: HTMLElement | undefined;
  for (let el: HTMLElement | null = target; el; el = el.parentElement) {
    if (isBlockSource(el)) return '这里已有对照或替换，原段落仍可排版。';
    if (outputs.has(el)) return '这是页舟展示层，不是网页原文。';
    if (el.shadowRoot || el.matches(outside) || (el === target && el.matches(focusable))) anchor = el;
    if (el.localName === 'summary' && el.parentElement?.localName === 'details') anchor = el.parentElement;
  }
  if (!anchor && target instanceof HTMLTableRowElement) {
    const group = target.parentElement;
    if (!target.cells.length || !group?.matches('thead,tbody,tfoot,table')) return '此表格行没有可排版的单元格。';
    if (!group.querySelector('td[rowspan]:not([rowspan="1"]),th[rowspan]:not([rowspan="1"])')) return { kind: 'row', anchor: target };
    // 新增一行会改变 rowspan 覆盖范围。优先选这一行本身的单元格，不进入交互或隐藏单元格。
    const cells = Array.from(target.cells);
    if (!before) cells.reverse();
    let spanning: HTMLTableCellElement | undefined;
    for (const cell of cells) {
      if (cell.shadowRoot || cell.matches(outside) || blocked(cell, true)) continue;
      if (cell.rowSpan === 1) return { kind: 'cell', anchor: cell };
      spanning ??= cell;
    }
    return spanning ? { kind: 'cell', anchor: spanning } : '跨行表格中没有可用的可见单元格。';
  }
  if (!anchor && target.matches(`${structural},${leaf},details`)) anchor = target;
  if (!anchor) return { kind: 'inside', anchor: target };
  while (anchor.parentElement?.matches(structural)) anchor = anchor.parentElement;
  if (!anchor.parentElement || anchor.matches('html,body')) return '交互区域外没有可用的正文位置。';
  return { kind: 'outside', anchor };
}

// 并排和替换需要搬动原节点。只对单段、简单行内内容这样做；普通链接仍保留原节点和事件。
function pairIssue(target: HTMLElement, site: Site, css: boolean, mounted = false): string | undefined {
  if (site.kind === 'row' || site.kind === 'cell') return '整行表格只支持上下排版，可选择单元格进行对照。';
  if (site.kind === 'outside') return '这里只能在原元素外侧上下排版。';
  if (target.matches(protectedRoots) || !target.matches(pairable)) return '这是容器，单段正文支持对照。';
  if (target.hasAttribute('slot')) return '原文有插槽，只支持上下排版。';
  if (!mounted) {
    const pinned = globalThis.__yezhouAnchors?.pinned?.();
    const selection = window.getSelection();
    if ((pinned && (pinned.contains(target) || target.contains(pinned)))
      || (selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(target))) return '原文有选区，只支持上下排版。';
  }
  // 更新同一段已有的展示时，检查它包住的原文，不把自己的输出插槽算作网站插槽。
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_ELEMENT);
  let count = 0;
  for (let n = walker.nextNode() as Element | null; n; n = walker.nextNode() as Element | null) {
    if (outputs.get(n) === target || (isBlockSource(n) && n.parentElement === target)) continue;
    if (n.matches('[data-yezhou-mark],[data-yezhou-button]')) return '原文有选文标记或按钮，只支持上下排版。';
    if (n.matches('slot,[slot]')) return '原文含插槽，只支持上下排版。';
    if (n.matches(`${excluded},${clickable},${focusable},[draggable="true" i],[role~="link" i]:not(a),summary`)) return '原文含控件或受保护内容，只支持上下排版。';
    if (++count > 512 || n.shadowRoot || !n.matches(`${inline},a,br,wbr`)) return '原文结构复杂，只支持上下排版。';
    if (css && concealed(n)) return '原文含隐藏或遮蔽内容，只支持上下排版。';
  }
}

export function blockSupport(target: HTMLElement): { after: boolean; before: boolean; beside: boolean; replace: boolean; reason?: string } {
  const denied = { after: false, before: false, beside: false, replace: false };
  try {
    const site = position(target, false, true);
    if (typeof site === 'string') return { ...denied, reason: site };
    const reason = pairIssue(target, site, true);
    return { after: true, before: true, beside: !reason, replace: !reason, ...(reason && { reason }) };
  } catch { return { ...denied, reason: '原文位置已失效。' }; }
}

function plan(target: HTMLElement, block: ContentBlock, css: boolean, strict = false) {
  const before = block.placement === 'before' || block.placement === 'prepend';
  const site = position(target, before, css);
  if (typeof site === 'string') throw new Error(site);
  if (block.placement === 'beside' || block.placement === 'replace') {
    const reason = pairIssue(target, site, css);
    if (reason) {
      if (strict) throw new Error(reason);
      block = { ...block, placement: 'after' };
    }
  }
  return { site, block, before };
}

export function fitBlock(target: HTMLElement, block: ContentBlock): ContentBlock {
  return plan(target, block, true).block;
}

// 演示等需要真正替换的调用者严格校验。
export function checkBlock(target: HTMLElement, block: ContentBlock): void {
  plan(target, block, true, true);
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
  renderContent(shadow, block);
  const tight = block.placement === 'beside' || block.placement === 'replace';
  const margin = tight ? '0' : before ? '0 0 .38em' : '.38em 0 0';
  const flow = block.html ? 'white-space:normal!important;' : '';
  shadow.adoptedStyleSheets = [sheet(`${base}${flow}margin:${margin}!important}${pseudo}`), ...shadow.adoptedStyleSheets];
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
  for (const [key, value] of Object.entries(block.style ?? {})) set(cssKey(key), value);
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
    outputs.delete(host);
    unwrap(host);
    unwrap(source);
  }
  try {
    sources.add(source);
    outputs.set(host, target);
    const children = Array.from(target.childNodes);
    target.prepend(source);
    for (const node of children) if (node.parentNode === target) move(source, node, null);
    source.append(host);
    return { original, addition, source, undo };
  } catch (error) { undo(); throw error; }
}

const columns = (row: HTMLTableRowElement) => Math.min(1000, Array.from(row.cells).reduce((n, c) => n + c.colSpan, 0));
function rowFor(target: HTMLTableRowElement, host: HTMLElement, before: boolean) {
  const row = document.createElement('tr'), cell = document.createElement('td');
  row.setAttribute('data-yezhou-ignore', '');
  row.style.cssText = 'all:unset!important;display:table-row!important';
  cell.style.cssText = 'all:unset!important;display:table-cell!important';
  cell.colSpan = columns(target);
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

// 同一批已通过 fitBlock 的节点只复检结构，避免每插入一段就强制全页重新布局。
export function mountBlock(target: HTMLElement, input: ContentBlock, prechecked = false) {
  const { site, block, before } = plan(target, input, !prechecked);
  const { anchor } = site;
  const owner = target.parentElement, parent = anchor.parentElement;
  const { host, correct } = makeHost(block, before);
  let pairBox: ReturnType<typeof pair> | undefined;
  let rowBox: ReturnType<typeof rowFor> | undefined;
  function attached(): boolean {
    if (!active.has(item) || target.parentElement !== owner || anchor.parentElement !== parent || !host.isConnected
      || !host.matches('[data-yezhou-ignore][data-yezhou-content]')) return false;
    const current = position(target, before, true);
    if (typeof current === 'string' || current.kind !== site.kind || current.anchor !== anchor) return false;
    if (pairBox) return pairBox.source.parentElement === target && host.parentElement === pairBox.source
      && host.slot === 'yezhou-content' && !pairIssue(target, site, true, true);
    if (rowBox || site.kind === 'outside') {
      const sibling = rowBox?.row ?? host;
      if (sibling.parentElement !== parent || !(anchor.compareDocumentPosition(sibling)
        & (before ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING))) return false;
      if (rowBox) return site.kind === 'row' && rowBox.cell.parentElement === sibling && host.parentElement === rowBox.cell
        && rowBox.row.hasAttribute('data-yezhou-ignore') && rowBox.cell.colSpan === columns(site.anchor);
      return true;
    }
    return host.parentElement === anchor;
  }
  function dispose() {
    if (!active.delete(item)) return;
    if (pairBox) pairBox.undo();
    else { outputs.delete(host); unwrap(host); }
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
    if (site.kind === 'cell') layout = before ? 'cell-prepend' : 'cell-append';
    if (site.kind === 'outside') layout = before ? 'before' : 'after';
    if (pairBox) {
      if (block.placement === 'replace') layout = 'replace';
      else layout = pairBox.original.offsetTop === pairBox.addition.offsetTop ? 'beside' : 'stacked';
    }
    const box = pairBox?.addition ?? rowBox?.cell ?? (site.kind === 'outside' ? parent! : anchor);
    const issue = attached() ? problem(host, box, block.style) : '原文或正文块已失效。';
    return issue ? { layout, issue } : { layout };
  }
  const item: Block = { host, style: block.style, attached, correct };
  active.add(item);
  try {
    if (block.placement === 'replace' || block.placement === 'beside') pairBox = pair(target, host, block.placement === 'replace');
    else {
      outputs.set(host, target);
      if (site.kind === 'row') rowBox = rowFor(site.anchor, host, before);
      else if (site.kind === 'outside') {
        if (before) anchor.before(host);
        else anchor.after(host);
      } else if (before) anchor.prepend(host);
      else anchor.append(host);
    }
    watch(); schedule();
    return { host, attached, dispose, measure };
  } catch (error) { dispose(); throw error; }
}
