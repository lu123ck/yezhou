import type { Locator } from '@/core/workbench/layer';
import { readingExclude as exclude, closedDetails } from './readingScope';
import { isBlockSource } from './readingBlock';
import { anchorFromRange, originalText, type TextAnchor } from './textAnchor';

const skip = `${exclude},head,script,style,noscript,template,datalist,[hidden],[inert],[aria-hidden=true i]`;
const tagName = /^[a-z][a-z0-9-]{0,39}$/;
const roots = new Set(['html', 'body', 'main']);

// 两路 32 位非加密文本指纹。只比较 DOM 原字符，不依赖排版、节点拆分或 CSS text-transform。
function fingerprint(text: string) {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca77);
    b ^= b >>> 13;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
const idOf = (el: HTMLElement) => el.id ? fingerprint(el.id) : undefined;
const rootHash = (tag: string) => fingerprint('root:' + tag);
const wrapper = (el: HTMLElement) => el.hasAttribute('data-yezhou-mark') || isBlockSource(el);

function visibleStyle(el: HTMLElement) {
  if (el.matches(skip) || (el.parentElement?.localName === 'details' && closedDetails(el)) || el.isContentEditable || (el.shadowRoot && !isBlockSource(el))) return;
  const css = getComputedStyle(el);
  if (css.visibility === 'hidden' || css.visibility === 'collapse' || css.opacity === '0' || css.contentVisibility === 'hidden'
    || (css.clip && css.clip !== 'auto') || (css.clipPath && css.clipPath !== 'none')
    || /^(circle|disc|square)$/.test(css.getPropertyValue('-webkit-text-security'))) return;
  if (css.display === 'contents' || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) return css;
}
function available(target: HTMLElement) {
  if (window.top !== window || document.designMode === 'on' || target.getRootNode() !== document || wrapper(target)) return false;
  for (let el = target.parentElement; el; el = el.parentElement) if (!visibleStyle(el)) return false;
  return true;
}

// 图片单独建索引，不把 alt、地址或占位符混入原文、相邻段落和选文偏移。
function imageInfo(img: HTMLImageElement, budget?: { left: number }) {
  const { complete, naturalWidth, naturalHeight } = img;
  const loaded = complete && naturalWidth > 0 && naturalHeight > 0;
  if (!loaded && !budget) return;
  const { currentSrc, src, srcset, sizes, alt } = img;
  // 切图时 currentSrc 可能仍是上一张图；只有响应式图片允许它与 src 不同。
  const same = currentSrc === src;
  const ready = loaded && !!currentSrc && (same || !!srcset || img.parentElement?.localName === 'picture');
  if (!ready && (!budget || !(currentSrc || src || srcset))) return;
  const length = currentSrc.length + (same ? 0 : src.length) + srcset.length + sizes.length + alt.length;
  // data:image 比较完整载荷，包括中间字节；超限不采样、不解码，也不保留原串做缓存。
  if (length > 8_000_000 || (budget && (budget.left -= length) < 0)) return;
  const source = currentSrc && fingerprint(currentSrc), fallback = same ? source : src && fingerprint(src);
  const label = fingerprint(alt), variants = srcset && fingerprint(srcset);
  const key = source && source + label;
  const hash = ready ? fingerprint([key, naturalWidth, naturalHeight, fallback, variants, fingerprint(sizes)].join(':')) : '';
  return { key, hash, fallback: fallback && fallback + label, candidates: variants && variants + label };
}

export function imageSignature(img: HTMLImageElement): string {
  return imageInfo(img)?.hash ?? '';
}

function imageAvailable(img: HTMLImageElement) {
  // 页舟可能遮盖原图。只要求原节点仍参与布局，不检查透明度、遮挡或是否在视口内。
  return window.top === window && document.designMode !== 'on' && img.getRootNode() === document
    && !wrapper(img) && !img.isContentEditable && !img.closest(skip) && img.checkVisibility();
}
function imageParent(img: HTMLImageElement) {
  const parent = img.parentElement?.closest('[id]');
  return parent?.id ? fingerprint(`${parent.localName}:id:${parent.id}`) : undefined;
}
function indexImages() {
  const images = document.querySelectorAll('img');
  if (images.length > 20_000) return;
  const budget = { left: 32_000_000 };
  const hashes = new Map<HTMLImageElement, string>(), keys = new Map<string, { key: string; candidates: string }>();
  const unique = new Map<string, HTMLImageElement | null>();
  function add(key: string, img: HTMLImageElement) {
    unique.set(key, unique.has(key) ? null : img);
  }
  for (const img of images) {
    if (!(img instanceof HTMLImageElement) || !imageAvailable(img)) continue;
    const info = imageInfo(img, budget);
    if (budget.left < 0) return; // 不用截断的索引判定唯一。
    if (!info) continue;
    const { key, hash, candidates } = info;
    const id = idOf(img), parent = imageParent(img);
    function record(base: string) {
      add(base, img);
      if (id) add(base + '#' + id, img);
      if (parent) add(base + '@' + parent, img);
    }
    if (key) record(key);
    if (hash) { hashes.set(img, hash); keys.set(hash, info); }
    else {
      // 未加载的副本只参与消歧。
      if (info.fallback && info.fallback !== key) record(info.fallback);
      if (candidates) record('?' + candidates);
    }
  }
  function match({ hash, id, parent, repeated, range }: Locator) {
    const info = keys.get(hash);
    if (!info || range || (repeated && !id && !parent)) return;
    const suffix = id ? '#' + id : parent ? '@' + parent : '';
    if (info.candidates && unique.has('?' + info.candidates + suffix)) return;
    const img = unique.get(info.key + suffix);
    if (img && hashes.get(img) === hash) return img;
  }
  function locate(img: HTMLImageElement) {
    const hash = hashes.get(img);
    if (!hash) return;
    const at: Locator = { tag: 'img', hash };
    if (img.id) at.id = idOf(img);
    // 同图同 alt 不靠顺序猜。即使重载后只剩一张，也必须满足原来的消歧证据。
    if (!match({ tag: 'img', hash })) {
      at.repeated = true;
      if (!at.id) at.parent = imageParent(img);
    }
    if (match(at) === img) return at;
  }
  return { match, locate };
}

interface Run { node: Text; start: number }
interface Source { text: string; runs: Run[] }
interface Row {
  target: HTMLElement;
  start: number;
  end: number;
  hash: string;
  id?: string;
  parent?: Row;
  prev?: Row;
  next?: Row;
  last?: Row;
}

// 一次遍历只拼一份原文；每个候选记录区间。扩展的宿主整棵跳过，包住原文的 span 则视为透明。
function read(target: HTMLElement, rows?: Row[]): Source | undefined {
  if (!available(target)) return;
  const chunks: string[] = [], runs: Run[] = [];
  let length = 0, ink = 0, visited = 0;
  function walk(el: HTMLElement, depth: number, parent?: Row): boolean {
    const css = visibleStyle(el);
    if (!css) return depth > 0;
    // 子元素仍可能自行设回正常字号/颜色，只跳过这一级的直接文字。
    const textVisible = css.fontSize !== '0px' && !/^(transparent|rgba\(.+, 0\))$/.test(css.webkitTextFillColor || css.color);
    const row: Row | undefined = rows && !wrapper(el) ? { target: el, start: length, end: length, hash: '', parent } : parent;
    for (let n = el.firstChild; n; n = n.nextSibling) {
      // 同名段落或文章差异可能出现在末尾，遍历超限时放弃整份索引。
      if (++visited > 200_000 || depth > 256) return false;
      if (n instanceof Text && textVisible) {
        const data = originalText(n);
        if (!data) continue;
        runs.push({ node: n, start: length });
        chunks.push(data);
        length += data.length;
        if (length > 16_000_000) return false;
        if (/\S/.test(data)) ink = length;
      } else if (n instanceof MathMLElement && n.localName === 'math' && !n.matches(skip) && !n.querySelector(exclude)
        && n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        // 公式的段内位置和可见字符也参与原文匹配。
        const math = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
        for (let t = math.nextNode(); t; t = math.nextNode()) {
          if (++visited > 200_000) return false;
          const parent = t.parentElement;
          if (!parent || parent.closest('annotation,annotation-xml,script,style,[hidden],[aria-hidden=true i]')
            || !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          const data = t.nodeValue || '';
          chunks.push(data); length += data.length;
          if (length > 16_000_000) return false;
          if (/\S/.test(data)) ink = length;
        }
      } else if (n instanceof HTMLElement && !walk(n, depth + 1, row)) return false;
    }
    if (rows && row && row !== parent && (ink > row.start || roots.has(el.localName))) {
      row.end = length;
      row.id = idOf(el);
      if (parent) {
        row.prev = parent.last;
        if (parent.last) parent.last.next = row;
        parent.last = row;
      }
      rows.push(row);
    }
    return true;
  }
  if (!walk(target, 0)) return;
  return { text: chunks.join(''), runs };
}

export function headingLabel(): string {
  for (const heading of document.querySelectorAll('h1')) {
    const text = read(heading)?.text.replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 160).replace(/[\ud800-\udbff]$/, '');
  }
  return '';
}

const context = ['parent', 'prev', 'next'] as const;
function hint(row: Row, key: typeof context[number]) {
  const other = row[key];
  if (!other) return;
  return fingerprint(other.target.localName + (other.id ? ':id:' + other.id : ':text:' + other.hash));
}
// 相邻同文缺少 id 时，移除第一段后，第二段会继承它的前文。
function adjacent(row: Row) {
  return [row.prev, row.next].some(other => other?.hash === row.hash && other.target.localName === row.target.localName);
}
interface Bucket { first: Row; clues?: Map<string, Row | null> }
function addClues(clues: Map<string, Row | null>, row: Row) {
  function put(key: string, value?: string) {
    if (!value) return;
    const k = key + value;
    clues.set(k, clues.has(k) ? null : row);
  }
  put('id', row.id);
  const prev = hint(row, 'prev'), next = hint(row, 'next');
  put('parent', hint(row, 'parent'));
  put('prev', prev);
  put('next', next);
  if (prev && next) put('pair', prev + next);
}
function indexPage() {
  if (!document.documentElement) return;
  const rows: Row[] = [];
  const source = read(document.documentElement, rows);
  if (!source) return;
  const byElement = new Map<HTMLElement, Row>(), groups = new Map<string, Bucket>();
  // 深层单子树常有大量相同区间。限制祖先重复计入的工作量，不在极端页面上阻塞主线程。
  let budget = 64_000_000;
  for (const row of rows) {
    const child = row.last;
    if (child && row.start === child.start && row.end === child.end) row.hash = child.hash;
    else {
      if ((budget -= row.end - row.start) < 0) return;
      row.hash = fingerprint(source.text.slice(row.start, row.end));
    }
    byElement.set(row.target, row);
  }
  // 仅有重复项的桶才需要二级索引。即使整页都是同名段落，恢复时也不逐项遍历候选。
  function add(key: string, row: Row) {
    const bucket = groups.get(key);
    if (!bucket) { groups.set(key, { first: row }); return; }
    if (!bucket.clues) addClues(bucket.clues = new Map(), bucket.first);
    addClues(bucket.clues, row);
  }
  for (const row of rows) {
    const tag = row.target.localName;
    add(tag + ':' + row.hash, row);
    if (roots.has(tag)) add(tag + ':root', row);
  }
  return { source, byElement, groups };
}

function resolve(bucket: Bucket, locator: Locator) {
  const { first, clues } = bucket;
  if (locator.id) return clues ? clues.get('id' + locator.id) : first.id === locator.id ? first : undefined;
  if (!clues && !locator.repeated) return first;
  let match: Row | undefined;
  const { prev, next } = locator;
  if (prev && next) {
    match = clues ? clues.get('pair' + prev + next) ?? undefined
      : hint(first, 'prev') === prev && hint(first, 'next') === next ? first : undefined;
  }
  for (const key of context) {
    const value = locator[key];
    if (!value || (locator.repeated && prev && next && key !== 'parent')) continue;
    const candidate = clues ? clues.get(key + value) : hint(first, key) === value ? first : undefined;
    if (!candidate) continue;
    if (match && match !== candidate) return;
    match = candidate;
  }
  if (match && !adjacent(match)) return match;
}

function validRange({ start, end }: NonNullable<Locator['range']>, length: number) {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= length
    && end <= 1_000_000 && end - start <= 8192;
}

// 限本次同步提交复用。下一批或挂载以后必须重新取快照。
export function createLocator(): (target: HTMLElement, anchor?: TextAnchor) => Locator | undefined {
  let index: ReturnType<typeof indexPage> | null, offsets: Map<Text, number> | undefined;
  let images: ReturnType<typeof indexImages> | null;
  return (target, anchor) => {
    const tag = target.localName;
    if (tag === 'img') {
      if (anchor || !(target instanceof HTMLImageElement)) return;
      if (images === undefined) images = indexImages() ?? null;
      return images?.locate(target);
    }
    if (!tagName.test(tag) || (anchor && (anchor.container !== target || !anchor.valid()))) return;
    if (index === undefined) index = indexPage() ?? null;
    const row = index?.byElement.get(target);
    if (!index || !row) return;
    const root = !anchor && roots.has(tag);
    const locator: Locator = { tag, hash: root ? rootHash(tag) : row.hash };
    const bucket = index.groups.get(tag + ':' + (root ? 'root' : row.hash))!;
    if (bucket.clues) locator.repeated = true;
    if (row.id) locator.id = row.id;
    else if (!root) {
      // 只记录原来就能消歧的证据；两侧合用才唯一时，恢复也必须同时满足。
      for (const key of context) {
        const value = hint(row, key);
        if (value && (!bucket.clues || bucket.clues.get(key + value) === row)) locator[key] = value;
      }
      if (bucket.clues && !locator.prev && !locator.next) {
        const prev = hint(row, 'prev'), next = hint(row, 'next');
        if (prev && next && bucket.clues.get('pair' + prev + next) === row) {
          locator.prev = prev; locator.next = next;
        }
      }
    }
    if (resolve(bucket, locator) !== row) return;
    if (anchor) {
      offsets ??= new Map(index.source.runs.map(run => [run.node, run.start]));
      const left = offsets.get(anchor.start.node), right = offsets.get(anchor.end.node);
      if (left === undefined || right === undefined) return;
      const start = left + anchor.start.from - row.start, end = right + anchor.end.to - row.start;
      if (!validRange({ start, end }, row.end - row.start) || index.source.text.slice(row.start + start, row.start + end) !== anchor.text) return;
      locator.range = { start, end };
    }
    return locator;
  };
}
function restoreRange(target: HTMLElement, source: Source, offset: number, range: NonNullable<Locator['range']>) {
  function at(position: number) {
    let low = 0, high = source.runs.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (source.runs[mid].start <= position) low = mid + 1; else high = mid;
    }
    return source.runs[low - 1];
  }
  const start = offset + range.start, end = offset + range.end;
  const first = at(start), last = at(end - 1);
  // 空槽参与全文指纹和偏移计算，替换范围的两端都要落在实际文本中。
  if (!first || !last || start - first.start >= first.node.length || end - last.start > last.node.length) return;
  const probe = document.createRange();
  probe.setStart(first.node, start - first.start);
  probe.setEnd(last.node, end - last.start);
  const anchor = anchorFromRange(probe);
  if (anchor?.container === target && anchor.text === source.text.slice(start, end)) return anchor;
}

function sameTarget(target: HTMLElement, locator: Locator) {
  return target.localName === locator.tag && (!locator.id || idOf(target) === locator.id);
}
function sameSource(target: HTMLElement, locator: Locator) {
  if (!sameTarget(target, locator)) return;
  const source = read(target);
  if (source && (!locator.range || validRange(locator.range, source.text.length)) && fingerprint(source.text) === locator.hash) return source;
}
export function stillMatches(target: HTMLElement, locator: Locator): boolean {
  if (locator.tag === 'img') {
    return target instanceof HTMLImageElement && !locator.range && !!locator.hash && sameTarget(target, locator)
      && (!locator.parent || imageParent(target) === locator.parent) && imageAvailable(target) && imageSignature(target) === locator.hash;
  }
  if (!locator.range && roots.has(locator.tag)) return sameTarget(target, locator) && locator.hash === rootHash(locator.tag) && available(target) && !!visibleStyle(target);
  return !!sameSource(target, locator);
}

// 同一批恢复的第二个选区可能刚被第一个切分了 Text。只有本批在同一目标成功挂载过，才允许从
// 相同原文重建未挂载的锚点，且必须重新通过完整 Range 校验。用户手动划词的锚点不走这条路径。
function staged(initial: TextAnchor, locator: Locator, batch: { revision: number }): TextAnchor {
  const target = initial.container;
  let current = initial, revision = batch.revision, mounted = false;
  function ready() {
    if (mounted) return false;
    if (revision === batch.revision) return true;
    const source = sameSource(target, locator);
    const next = source && restoreRange(target, source, 0, locator.range!);
    if (!next || next.text !== initial.text) return false;
    current = next;
    revision = batch.revision;
    return true;
  }
  function attach<T>(apply: (anchor: TextAnchor) => T) {
    if (!ready()) throw new Error('原选文已失效。');
    const result = apply(current);
    mounted = true;
    batch.revision++;
    return result;
  }
  return {
    container: target, text: initial.text,
    get start() { return current.start; }, get end() { return current.end; },
    get buttonIssue() { return current.buttonIssue; }, get paintTarget() { return current.paintTarget; },
    valid: () => ready() && current.valid(),
    mark: () => attach(a => a.mark()), mount: host => attach(a => a.mount(host)),
  };
}

export function matchLocators(locators: Locator[]): Map<Locator, { target: HTMLElement; anchor?: TextAnchor }> {
  const results = new Map<Locator, { target: HTMLElement; anchor?: TextAnchor }>();
  const images = locators.some(at => at.tag === 'img') && indexImages();
  const index = locators.some(at => at.tag !== 'img') && indexPage();
  const batches = new Map<HTMLElement, { revision: number }>();
  for (const locator of locators) {
    const { tag, hash, range } = locator;
    if (tag === 'img') {
      const target = images && images.match(locator);
      if (target) results.set(locator, { target });
      continue;
    }
    if (!index) continue;
    const root = !range && roots.has(tag);
    if (!tagName.test(tag) || (root && hash !== rootHash(tag))) continue;
    const bucket = index.groups.get(tag + ':' + (root ? 'root' : hash));
    const row = bucket && resolve(bucket, locator);
    if (!row) continue;
    const { target, start, end } = row;
    if (!range) { results.set(locator, { target }); continue; }
    if (!validRange(range, end - start)) continue;
    const anchor = restoreRange(target, index.source, start, range);
    if (!anchor) continue;
    const batch = batches.get(target) ?? { revision: 0 };
    batches.set(target, batch);
    results.set(locator, { target, anchor: staged(anchor, locator, batch) });
  }
  return results;
}
