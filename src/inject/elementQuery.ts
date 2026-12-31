import { MAX_SCAN, MAX_QUERY_CHARS, MAX_REFS, checkedQuery, itemQuery, type ElementRow, type ManagedItem, type QueryResult } from '@/core/workbench/program';
import { readingExclude as exclude, closedDetails } from './readingScope';
import { imageSignature } from './locator';
import { graphicIndex } from './resources';
import type { FigureView } from '@/core/workbench/program';
import { blockSupport, isBlockSource } from './readingBlock';
import { readingSurface } from './contrast';
import type { TextAnchor } from './textAnchor';

const skip = `${exclude},[hidden],[inert],[aria-hidden=true i],script,style,template,noscript,head`;
const visible = (el: Element): el is HTMLElement => el instanceof HTMLElement && el.isConnected && el.getRootNode() === document
  && !el.closest(skip) && !closedDetails(el) && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  && !/^(circle|disc|square)$/.test(getComputedStyle(el).getPropertyValue('-webkit-text-security'));

const nativeRoles: Record<string, string> = {
  html: 'document', main: 'main', nav: 'navigation', article: 'article', aside: 'complementary', header: 'banner', footer: 'contentinfo',
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', p: 'paragraph', blockquote: 'blockquote',
  ul: 'list', ol: 'list', li: 'listitem', dt: 'term', dd: 'definition', table: 'table', tr: 'row', th: 'columnheader', td: 'cell',
  img: 'img', figure: 'figure', code: 'code', hr: 'separator', time: 'time', mark: 'mark',
};
const roles = new Set([...Object.values(nativeRoles), 'region', 'link', 'note', 'group', 'rowgroup', 'rowheader', 'feed', 'log',
  'search', 'status', 'alert', 'math', 'generic', 'none', 'presentation', 'listbox', 'toolbar', 'grid', 'gridcell', 'menubar', 'menu']);
// 只取元素自身的短标签，不追踪 aria 引用、网址、data-* 或任意属性。过滤明显的凭据、长标识和控制符。
function label(value: string | null) {
  if (!value || value.length > 160 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]|[a-z0-9_+/=-]{28}|:\/\/|bearer\s|(?:token|secret|password|api[-_ ]?key|csrf|令牌|密钥|密码)\s*[:=_-]/iu.test(value)) return;
  return value.replace(/\s+/g, ' ').trim() || undefined;
}
function semantics(el: HTMLElement) {
  const explicit = el.getAttribute('role')?.slice(0, 80).toLowerCase().split(/\s+/).find(role => roles.has(role));
  const title = label(el.getAttribute('title')), ariaLabel = label(el.getAttribute('aria-label'));
  const role = explicit ?? (el.matches('a[href]') ? 'link' : el.matches('section') && ariaLabel ? 'region'
    : el.matches('th[scope=row]') ? 'rowheader' : Object.hasOwn(nativeRoles, el.localName) ? nativeRoles[el.localName] : undefined);
  const level = role === 'heading' ? el.getAttribute('aria-level') || el.localName[1] : '';
  const lang = el.closest('[lang]')?.getAttribute('lang');
  return { role, title, ariaLabel, level: /^[1-9]$/.test(level) ? Number(level) : undefined,
    lang: lang && /^[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-\d{3})?$/i.test(lang) ? lang : undefined };
}

// 逐个文本节点提取可见文字，跳过隐藏字段和编辑区。
function content(el: HTMLElement, limit: number) {
  if (!limit) return { text: '' };
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let text = '', visited = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (++visited > 5000 || text.length > limit) return { text: text.slice(0, limit), truncated: true };
    const parent = n.parentElement;
    if (!parent) continue;
    if (parent instanceof MathMLElement) {
      if (parent.closest(`${skip},annotation,annotation-xml`) || !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        || /^(circle|disc|square)$/.test(getComputedStyle(parent).getPropertyValue('-webkit-text-security'))) continue;
    } else if (!visible(parent)) continue;
    const part = (n.nodeValue || '').slice(0, limit + 1).replace(/\s+/g, ' ').trim();
    if (part) text += (text ? ' ' : '') + part;
    if ((n.nodeValue?.length || 0) > limit) return { text: text.slice(0, limit), truncated: true };
  }
  return { text: text.slice(0, limit), truncated: text.length > limit || undefined };
}
function row(el: HTMLElement, ref: string, textLimit: number, offset = 0): ElementRow {
  const rect = el.getBoundingClientRect();
  const slice = content(el, textLimit ? textLimit + offset : 0);
  if (offset) slice.text = slice.text.slice(offset);
  const css = getComputedStyle(el);
  const result: ElementRow = {
    ref, tag: el.localName, support: blockSupport(el), ...semantics(el),
    classes: Array.from(el.classList).filter(c => /^[\p{L}_][\p{L}\p{N}_-]{0,48}$/u.test(c) && label(c)).slice(0, 6),
    children: el.childElementCount, ...slice,
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    surface: readingSurface(el),
    style: { display: css.display, color: css.webkitTextFillColor || css.color, backgroundColor: css.backgroundColor, fontSize: css.fontSize, fontWeight: css.fontWeight,
      lineHeight: css.lineHeight, letterSpacing: css.letterSpacing, maxWidth: css.maxWidth, textAlign: css.textAlign, whiteSpace: css.whiteSpace,
      overflowWrap: css.overflowWrap, userSelect: css.userSelect, marginInline: css.marginInline, fontStyle: css.fontStyle,
      textDecorationLine: css.textDecorationLine, textDecorationColor: css.textDecorationColor, borderRadius: css.borderRadius,
      paddingBlock: css.paddingBlock, paddingInline: css.paddingInline, wordSpacing: css.wordSpacing, fontFamily: label(css.fontFamily) || '',
      position: css.position, width: css.width, height: css.height, overflowX: css.overflowX, overflowY: css.overflowY, marginBlock: css.marginBlock,
      gap: css.gap, flexDirection: css.flexDirection, alignItems: css.alignItems, justifyContent: css.justifyContent },
  };
  if (/^[\p{L}_][\p{L}\p{N}_-]{0,60}$/u.test(el.id) && label(el.id)) result.id = el.id;
  if (el instanceof HTMLImageElement) {
    result.image = { width: el.naturalWidth, height: el.naturalHeight, alt: label(el.alt),
      inViewport: rect.bottom > 0 && rect.right > 0 && rect.left < innerWidth && rect.top < innerHeight };
  }
  if (textLimit && el instanceof HTMLTableRowElement) {
    result.cells = [];
    let remaining = textLimit;
    for (const cell of el.cells) {
      if (result.cells.length >= 300 || remaining <= 0) { result.truncated = true; break; }
      const part = visible(cell) ? content(cell, Math.min(remaining, 8192)) : { text: '' };
      if (part.truncated) result.truncated = true;
      result.cells.push(part.text); remaining -= part.text.length;
    }
  }
  return result;
}

export interface InlineTarget {
  target: HTMLElement;
  element: HTMLElement;
  last?: HTMLElement;
  anchor?: TextAnchor;
  meta: ManagedItem;
  measure?: () => { layout: string; issue?: string };
  attached: () => boolean;
}

// 以真实选区或已经挂载的按钮为中心，不取长段开头的另一个同名词。表格允许读到同一行的释义。
function context(el: HTMLElement, anchor?: TextAnchor, mounted?: InlineTarget) {
  const block = el.closest('tr') ?? el;
  if (!visible(block)) return;
  if (!anchor) return content(block, 360).text;
  const { start, end, text } = anchor;
  if (text.length >= 358) return;
  const budget = Math.floor((360 - text.length - 2) / 2);
  function around(before: boolean) {
    const node = mounted ? (before ? mounted.element : mounted.last ?? mounted.element) : (before ? start.node : end.node);
    if (!block.contains(node)) return '';
    let value = mounted ? '' : before ? start.node.substringData(Math.max(0, start.from - budget), Math.min(start.from, budget))
      : end.node.substringData(end.to, budget);
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    walker.currentNode = node;
    for (let i = 0; i < 120 && value.length < budget; i++) {
      const n = before ? walker.previousNode() : walker.nextNode();
      if (!(n instanceof Text)) break;
      if (!n.parentElement || !visible(n.parentElement) || !n.length || node.contains(n)) continue;
      const part = before ? n.data.slice(-budget) : n.data.slice(0, budget);
      value = before ? part + (value ? ' ' + value : '') : (value ? value + ' ' : '') + part;
    }
    return (before ? value.slice(-budget) : value.slice(0, budget)).replace(/\s+/g, ' ').trim();
  }
  return `${around(true)}【${text}】${around(false)}`;
}

interface Target { el: HTMLElement; parent: Element | null; signature: string }
function signature(el: HTMLElement) {
  // 异步加载正文不改变页面壳身份。仍核对原节点、所属文档、父节点和语义。
  const container = el.matches('html,body,main,[role~=main i]');
  return JSON.stringify([el.id, el.className, el.getAttribute('role'), semantics(el), container ? null : content(el, 2000),
    el instanceof HTMLImageElement ? imageSignature(el) : undefined]);
}

// 按提问时的可见面积排序，本轮连接内固定图片节点和签名。
export function pinFigures() {
  const width = innerWidth, height = innerHeight;
  const candidates = [];
  let scanned = 0;
  for (const el of document.images) {
    if (++scanned > 10000) break;
    if (!el.complete || el.naturalWidth < 48 || el.naturalHeight < 32) continue;
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left), top = Math.max(0, r.top);
    const w = Math.min(width, r.right) - left, h = Math.min(height, r.bottom) - top;
    if (w < 48 || h < 32 || !visible(el)) continue;
    if (![.5,.22,.78].some(t => {
      const hit = document.elementFromPoint(left + w*t, top + h*t);
      return hit === el || (hit === el.parentElement && getComputedStyle(el).pointerEvents === 'none');
    })) continue;
    candidates.push({ el, area: w*h, rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } });
  }
  candidates.sort((a,b) => b.area - a.area);
  const entries = candidates.slice(0, 48).map(({el,rect}) => ({el, index:graphicIndex(el), rect, parent:el.parentElement, key:imageSignature(el)}));
  const view: FigureView = { width, height, more: candidates.length > entries.length || scanned > 10000 || undefined,
    images: entries.map(({el,rect,index}) => ({index, rect, width:el.naturalWidth, height:el.naturalHeight, alt:label(el.alt)})) };
  return { view, get(index: number) {
    if (index === -1 && (entries.length > 1 || view.more)) throw new Error('可见区域有多张图，需指定本轮图号。');
    const found = index === -1 ? entries[0] : entries.find(e => e.index === index);
    if (!found?.key || !visible(found.el) || found.el.parentElement !== found.parent || imageSignature(found.el) !== found.key) {
      throw new Error('原图已更换或未找到。');
    }
    return found.el;
  } };
}

/** 编号只在一次脚本的查询与提交之间有效。页面局部重绘时不按行号或同名元素重新猜测。 */
export function elementQuery(inline: () => Iterable<InlineTarget>, figures?: ReturnType<typeof pinFigures>) {
  const refs = new Map<string, Target>();
  const anchors = new Map<string, TextAnchor>();
  const managed = new Map<string, ManagedItem>();
  const objects = new Map<string, InlineTarget>();
  const objectIds = new WeakMap<HTMLElement, string>();
  const ids = new WeakMap<HTMLElement, string>();
  const prefix = crypto.getRandomValues(new Uint32Array(2)).join('-');
  let remaining = MAX_QUERY_CHARS;
  const refLimit = MAX_REFS;
  function remember(el: HTMLElement) {
    const existing = ids.get(el);
    if (existing) return existing;
    if (refs.size >= refLimit) throw new Error('本次脚本引用的元素过多。');
    const ref = `${prefix}-${refs.size}`;
    ids.set(el, ref);
    refs.set(ref, { el, parent: el.parentElement, signature: signature(el) });
    return ref;
  }
  function resolve(ref: string) {
    const target = refs.get(ref);
    const found = objects.get(ref);
    if (found && (!found.attached() || !found.element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) {
      throw new Error('原按钮或标记已移位或不可见。');
    }
    if (!target || !visible(target.el) || target.el.parentElement !== target.parent || target.signature !== signature(target.el)
      || (anchors.has(ref) && !anchors.get(ref)!.valid())) {
      if (anchors.has(ref)) throw new Error('原选文已失效。');
      throw new Error('目标元素已变更、失效或不再可见。');
    }
    return target.el;
  }
  function existing(entry: InlineTarget, textLimit = 1000) {
    const { target, element, meta, anchor } = entry;
    if (!entry.attached() || !visible(target) || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
    const owner = remember(target);
    let ref = objectIds.get(element);
    if (!ref) {
      if (refs.size >= refLimit) throw new Error('本次脚本引用的元素过多。');
      ref = `${prefix}-item-${refs.size}`;
      objectIds.set(element, ref);
      refs.set(ref, refs.get(owner)!);
      managed.set(ref, meta);
      objects.set(ref, entry);
    }
    const item = row(element, ref, 0);
    delete item.support;
    item.managed = entry.measure ? { ...meta, ...entry.measure() } : meta;
    if (meta.kind === 'content') {
      const text = element.shadowRoot?.textContent ?? '';
      item.text = text.slice(0, textLimit);
      if (text.length > textLimit) item.truncated = true;
    } else item.text = meta.scene?.title ?? anchor?.text ?? meta.button?.label ?? '';
    item.context = context(target, anchor, entry);
    item.owner = owner;
    if ((remaining -= JSON.stringify(item).length) < 0) throw new Error('查询数据过多，已超出本次脚本的查询上限。');
    return item;
  }
  function query(raw: unknown): QueryResult {
    if (raw && typeof raw === 'object' && 'figure' in raw) {
      if (!figures || typeof raw.figure !== 'number' || !Number.isSafeInteger(raw.figure) || Object.keys(raw).length !== 1) {
        throw new Error('本轮没有固定图片或 figure 参数无效。');
      }
      const img = figures.get(raw.figure);
      return { items: [row(img, remember(img), 0)], next: null };
    }
    if (raw && typeof raw === 'object' && 'items' in raw) {
      const { selections, ...input } = raw as Record<string, unknown>;
      if (typeof selections !== 'boolean') throw new Error('无效的操作组查询。');
      const { group, offset = 0, limit = 200, textLimit } = itemQuery(input, selections);
      const rows: ElementRow[] = [];
      let index = 0, size = 0;
      for (const entry of inline()) {
        if ((!selections && entry.anchor) || (group !== undefined && group !== entry.meta.group)) continue;
        if (index++ < offset) continue;
        if (rows.length >= limit || size >= 800000) return { items: rows, next: index - 1 };
        const item = existing(entry, textLimit);
        if (item) { rows.push(item); size += JSON.stringify(item).length; }
      }
      return { items: rows, next: null };
    }
    if (raw && typeof raw === 'object' && 'selection' in raw) {
      const anchor = typeof raw.selection === 'string' && globalThis.__yezhouAnchors?.get(raw.selection);
      if (anchor) {
        // 本轮选文被页舟替换过：只认同一个锚点所挂载的对象，不按当前光标或同名文字重定位。
        for (const entry of inline()) if (entry.anchor === anchor) {
          const item = existing(entry);
          if (!item) throw new Error('原按钮或标记已失效。');
          return { items: [item], next: null };
        }
      }
      if (!anchor || !anchor.valid() || !visible(anchor.container)) throw new Error('原选文已变化或已失效。');
      const owner = remember(anchor.container);
      const ref = `${prefix}-selection`;
      anchors.set(ref, anchor);
      refs.set(ref, refs.get(owner)!);
      const item = row(anchor.paintTarget, ref, 0);
      item.text = anchor.text;
      item.context = context(anchor.container, anchor);
      item.owner = owner;
      return { items: [item], next: null };
    }
    const q = checkedQuery(raw, refs);
    if (q.within && (anchors.has(q.within) || managed.has(q.within))) throw new Error('within 需要元素引用，选区或按钮所在段落的引用为 owner。');
    const root = q.within ? resolve(q.within) : document;
    const items: ElementRow[] = [];
    const done = new Set<HTMLElement>();
    if (q.missing) for (const e of inline()) {
      if (e.meta.group === q.missing && e.meta.kind === 'content' && e.attached()) done.add(e.target);
    }
    let index = 0, scanned = 0, size = 0;
    for (const el of root.querySelectorAll(q.selector)) {
      if (++scanned > MAX_SCAN) throw new Error(`已扫描 ${MAX_SCAN} 个候选元素。`);
      if (!visible(el) || isBlockSource(el) || done.has(el)) continue;
      if (index++ < q.offset) continue;
      if (items.length >= q.limit || size >= 1_500_000) return { items, next: q.offset + items.length };
      const item = row(el, remember(el), q.textLimit, q.textOffset);
      if (q.closest) {
        const owner = el.closest(q.closest);
        if (owner && root.contains(owner) && visible(owner) && !isBlockSource(owner)) item.owner = remember(owner);
      }
      const length = JSON.stringify(item).length;
      if ((remaining -= length) < 0) throw new Error('本次脚本的元素查询数据过多。');
      size += length;
      items.push(item);
    }
    return { items, next: null };
  }
  return { query, resolve, refs, anchors, managed, objects };
}
