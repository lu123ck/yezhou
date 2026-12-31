import type { AbortException, PageViewport, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { TextContent, TextItem, TextStyle } from 'pdfjs-dist/types/src/display/api';
import { assetPath } from '@/core/browser/tabs';
import { abortError } from '@/core/util/async';
import { measurePage, type MathChar, type PdfLine, type TextPiece } from './geometry';

/** box 和 crop 均为旋转后整页左上角起算的 [x, y, 宽, 高] 百分比。 */
export interface PdfBlock {
  id: string;
  text: string;
  box: number[];
  lines: PdfLine[];
  math?: { start: number; end: number }[];
}
export interface PdfPage {
  page: number;
  width: number;
  height: number;
  blocks: PdfBlock[];
  /** 仅重分块页保留完整旧版分块，供已有译文、笔记按原 id 定位。 */
  legacyBlocks?: PdfBlock[];
  images?: number[][];
  vectorImages?: number[][];
  /** 仅详情页：Form、透明绘图组的边界和未归组的路径边界（含零高横线）。 */
  forms?: number[][];
  paths?: number[][];
  displayMath?: number[][];
  /** 仅详情页，和 TextPiece 一样用页面单位；原始字码可区分空格和数学伸缩符。 */
  mathChars?: MathChar[];
}

export function detailedPage(book: PdfBook, n: number) {
  return book.detail?.(n) ?? book.page(n);
}
export interface BackgroundInk {keepText:Set<number>; hidePaths:Set<number>}
export interface PdfBook {
  /** 仅用于本机识别原件，不随正文或目录输出。 */
  key: string;
  pages: number;
  title?: string;
  page(n: number): Promise<PdfPage>;
  detail?(n: number): Promise<PdfPage>;
  paper?(n: number): Promise<{ width: number; height: number }>;
  render(n: number, canvas: HTMLCanvasElement, options: { width: number; signal?: AbortSignal; crop?: number[]; backgroundOnly?: boolean; ink?:BackgroundInk }): Promise<void>;
  outline(): Promise<{ title: string; page: number; level?: 1 | 2 | 3 }[]>;
  close(): void;
}

const CACHE_PAGES = 12;
const MAX_ITEMS = 20_000;
const MAX_CHARS = 120_000;
const MAX_SIDE = 4096;
const MAX_PIXELS = 12_000_000;

async function loadPdfjs() {
  // Chromium 120 尚无 Promise.try、Uint8Array.toHex 等，主线程与 worker 使用同一兼容版。
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  }
  return pdfjs;
}

function localAssets() {
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return { useWorkerFetch: false };
  const root = chrome.runtime.getURL(assetPath('pdfjs/'));
  return {
    cMapUrl: root + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: root + 'standard_fonts/',
    wasmUrl: root + 'wasm/', iccUrl: root + 'iccs/',
    // PDF.js 默认不把 chrome-extension: 视作可 fetch 的 URL，ICC 解码须在 worker 中读取。
    useWorkerFetch: true,
  };
}

type Rect = { left: number; top: number; right: number; bottom: number };
type Run = Rect & { text: string; angled: boolean; pieces: TextPiece[] };
const height = (r: Rect) => r.bottom - r.top;
const middle = (r: Rect) => (r.top + r.bottom) / 2;

function extend(r: Rect, part: Rect) {
  r.left = Math.min(r.left, part.left);
  r.top = Math.min(r.top, part.top);
  r.right = Math.max(r.right, part.right);
  r.bottom = Math.max(r.bottom, part.bottom);
}

// 文字矩阵的原点在基线上，不在字框左上角。沿基线及其法向投影，兼顾竖排、
// /Rotate、非零 CropBox 与 /UserUnit；只给实际落在可见页内的字串建框。
function textRun(item: TextItem, style: TextStyle | undefined, view: PageViewport): Run | undefined {
  const text = item.str.replace(/[\r\n\t]+/g, ' ');
  if (!text.trim()) return;
  const [a, b, c, d, e, f] = item.transform;
  const [x, y] = view.convertToViewportPoint(e, f);
  const angle = (view.rotation + (style?.vertical ? 90 : 0)) * Math.PI / 180 - Math.atan2(b, a);
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const em = Math.hypot(c, d) * view.userUnit;
  const advance = Math.abs(style?.vertical ? item.height : item.width) * view.userUnit;
  const ascent = style?.ascent && style.ascent > 0 && style.ascent <= 1.2 ? style.ascent : 0.8;
  const cx = x + dx * advance / 2 + dy * em * (ascent - 0.5);
  const cy = y + dy * advance / 2 - dx * em * (ascent - 0.5);
  const w = (Math.abs(dx) * advance + Math.abs(dy) * em) / 2;
  const h = (Math.abs(dy) * advance + Math.abs(dx) * em) / 2;
  const left = Math.max(0, cx - w), right = Math.min(view.width, cx + w);
  const top = Math.max(0, cy - h), bottom = Math.min(view.height, cy + h);
  if (right > left && bottom > top) return { left, top, right, bottom, text, angled: dx < 0.98,
    pieces: [{ start: 0, end: text.length, font: item.fontName, x, y, advance, em, horizontal: dx > .9999 && item.dir === 'ltr' }] };
}

// 先按行心聚集不同字号及上下标。保留未拼接字串，窄栏缝可能比同行合并阈值小。
function bandsOf(runs: Run[]) {
  runs.sort((a, b) => middle(a) - middle(b) || a.left - b.left);
  const bands: Run[][] = [];
  for (let i = 0; i < runs.length;) {
    const first = runs[i++];
    const band = [first];
    while (i < runs.length && !first.angled && !runs[i].angled &&
      middle(runs[i]) - middle(first) <= 0.48 * Math.max(height(first), height(runs[i]))) {
      band.push(runs[i++]);
    }
    bands.push(band.sort((a, b) => a.left - b.left));
  }
  return bands;
}

const marker = /^(?:[•●◦▪‣*–—-]|\(?\d{1,2}[.)])$/;
const numeric = /^[+−-]?\d[\d.,:/%‰\s−-]*$/;

function rowOf(band: Run[], split?: number) {
  const row: Run[] = [];
  for (const run of band) {
    const line = row.at(-1);
    const gap = line ? run.left - line.right : Infinity;
    const h = line ? Math.max(height(run), height(line)) : height(run);
    const cross = split != null && line && line.right <= split && run.left >= split && gap >= h * .45;
    if (!line || cross || (gap > 1.15 * h && !(split != null && gap < 2.5 * h && marker.test(line.text.trim())))) {
      row.push({ ...run, pieces: run.pieces.map(p => ({ ...p })) });
      continue;
    }
    if (gap > 0.14 * Math.min(height(run), height(line)) && !/\s$/.test(line.text) && !/^\s/.test(run.text)) line.text += ' ';
    for (const p of run.pieces) line.pieces.push({ ...p, start: p.start + line.text.length, end: p.end + line.text.length });
    line.text += run.text;
    extend(line, run);
  }
  for (const line of row) {
    const skip = line.text.length - line.text.trimStart().length;
    line.text = line.text.trim();
    for (const p of line.pieces) { p.start = Math.max(0, p.start - skip); p.end = Math.min(line.text.length, p.end - skip); }
  }
  return row;
}

// 在页中三分之一内找两侧都反复出现的空隙。右栏首行可缩进，两栏基线可错开。
function columnSplit(bands: Run[][], original: Run[][], width: number) {
  let best = 0, split: number | undefined;
  const body = bands.filter((b, i) => !b[0].angled && !numeric.test(original[i].at(-1)!.text) &&
    (original[i].length <= 2 || original[i].some(r => marker.test(r.text))));
  if (body.length < 2 || !body.some(b => b.some(r => r.left >= width / 3 && r.left <= width * .75))) return;
  const sizes = body.map(b => height(b[0])).sort((a, b) => a - b);
  const heading = sizes[Math.floor(sizes.length / 2)] * 1.3;
  for (let i = -32; i <= 32; i++) {
    const x = width * (.5 + i / 200);
    let left = 0, right = 0;
    for (const band of body) {
      if (height(band[0]) >= heading) continue;
      const j = band.findIndex(r => r.left >= x);
      const before = j < 0 ? band.at(-1) : band[j - 1], after = band[j];
      if (before && before.right > x) continue;
      if (before && band[0].left < width / 3) left++;
      if (after && after.left - x <= width * .075 && (!before || after.left - before.right >= height(after) * .45)) right++;
    }
    const pairs = Math.min(left, right);
    const score = pairs / (1 + Math.abs(i) / 24); // 同等证据优先靠近页心，避免被居中标题拉偏。
    if (pairs >= 2 && score > best) { best = score; split = x; }
  }
  if (split != null) return { split, heading };
}

// 从成对出现的行推断栏间空隙，兼容两栏不等宽、装订边留白不同的页面。
function gutter(rows: Run[][], width: number) {
  let left = width / 3, right = width * 2 / 3, pairs = 0;
  for (const row of rows) {
    if (row.length !== 2 || row[0].right > width * 2 / 3 || row[1].left < width / 3) continue;
    left = Math.max(left, row[0].right);
    right = Math.min(right, row[1].left);
    pairs++;
  }
  return pairs >= 2 && left < right ? Math.max(left, Math.min(width / 2, right)) : width / 2;
}

// 多格表通常跨栏。只有对侧单独一行正文紧靠已确认的栏边，才视为栏内表。
function innerTable(row: Run[], split: number) {
  const j = row.findIndex(r => r.left >= split);
  if (j < 1 || row[j].left - split > height(row[j]) * 3) return false;
  const prose = j === 1 ? row[0] : j === row.length - 1 ? row[j] : undefined;
  return prose && /\p{L}{2,}\s+\p{L}{2,}|\p{Script=Han}{5,}/u.test(prose.text);
}

// 只有两侧均有连续且纵向重叠的行才改为先左后右。
function readingOrder(rows: Run[][], split: number, repair?: { original: Run[][]; pageHeight: number }) {
  const result: Run[][] = [];
  let start = 0;
  for (let i = 0; i <= rows.length; i++) {
    const row = rows[i], next = rows[i + 1];
    // 页尾孤立数字、双列数值表（含紧挨的表头）独立于两栏正文。
    const separate = repair && row && (row.length === 1 ?
      row[0].top > repair.pageHeight * .9 && numeric.test(row[0].text) :
      row.length === 2 && (numeric.test(row[1].text) || (next?.length === 2 && numeric.test(next[1].text) &&
        next[0].top - row[0].bottom < height(row[0]) && Math.abs(next[0].left - row[0].left) < height(row[0]))));
    if (row && !separate && !row.some(r => r.angled || (r.left < split && r.right > split)) &&
      (row.length === 1 || (row.length === 2 ? row[0].right <= split && row[1].left >= split :
        repair && innerTable(row, split)))) continue;
    const region = rows.slice(start, i);
    const left = region.map(r => r.filter(l => l.right <= split)).filter(r => r.length);
    const right = region.map(r => r.filter(l => l.left >= split)).filter(r => r.length);
    // 旧版按整段鉴别双列数值表，保留这一路径以恢复既有锚点。
    const table = region.every(r => r.length === 2) && right.some(r => numeric.test(r[0].text));
    if (!table && left.length >= 2 && right.length >= 2 && left[0][0].top < right.at(-1)![0].bottom && right[0][0].top < left.at(-1)![0].bottom) {
      result.push(...left, ...right);
    } else result.push(...(repair ? repair.original.slice(start, i) : region));
    if (row) result.push(repair?.original[i] ?? row);
    start = i + 1;
  }
  return result;
}

function continues(previous: Run, next: Run) {
  const h = height(previous);
  return !previous.angled && !next.angled && height(next) >= h * 0.75 && height(next) <= h * 1.3 &&
    next.top > previous.top + h * 0.45 && next.top - previous.bottom <= h * 0.8 &&
    next.left - previous.left <= h * 1.5 && previous.left - next.left <= h * 2.5;
}

function blocksOf(rows: Run[][], page: number, view: PageViewport): PdfBlock[] {
  const { width, height } = view;
  function box(r: Rect) {
    const x = r.left / width * 100, y = r.top / height * 100;
    return [x, y, r.right / width * 100 - x, r.bottom / height * 100 - y];
  }
  const groups: { lines: Run[]; cells: boolean }[] = [];
  for (const row of rows) {
    const prev = groups.at(-1);
    if (prev && !prev.cells && row.length === 1 && continues(prev.lines.at(-1)!, row[0])) prev.lines.push(row[0]);
    else groups.push({ lines: row.slice(), cells: row.length > 1 });
  }
  return groups.map(({ lines, cells }, index) => {
    const bounds = { ...lines[0] };
    for (const line of lines) extend(bounds, line);
    return {
      id: `p${page}b${index + 1}`,
      text: lines.map(l => l.text).join(cells ? '\t' : '\n'), box: box(bounds),
      lines: lines.map(l => ({ text: l.text, box: box(l), pieces: l.pieces })),
    };
  });
}

function layout(runs: Run[], page: number, view: PageViewport) {
  const bands = bandsOf(runs);
  const original = bands.map(b => rowOf(b));
  const legacyBlocks = blocksOf(readingOrder(original, gutter(original, view.width)), page, view);
  const columns = columnSplit(bands, original, view.width);
  if (!columns) return { blocks: legacyBlocks };
  const { split, heading } = columns;
  const rows = bands.map((b, i) => height(b[0]) >= heading ? original[i] : rowOf(b, split));
  const ordered = readingOrder(rows, split, { original, pageHeight: view.height });
  // 段号按文字和位置持久化。纯换序只调数组，重分块从旧号之后续编。
  const key = (b: PdfBlock) => JSON.stringify([b.text, b.lines.map(l => l.box)]);
  const byContent = new Map<string, PdfBlock[]>();
  for (let i = legacyBlocks.length - 1; i >= 0; i--) {
    const block = legacyBlocks[i], k = key(block);
    if (!byContent.has(k)) byContent.set(k, []);
    byContent.get(k)!.push(block);
  }
  let last = legacyBlocks.length;
  const blocks = blocksOf(ordered, page, view).map(block =>
    byContent.get(key(block))?.pop() ?? { ...block, id: `p${page}b${++last}` });
  return last === legacyBlocks.length ? { blocks } : { blocks, legacyBlocks };
}

function viewport(page: PDFPageProxy) {
  const view = page.getViewport({ scale: 1 });
  if (![view.width, view.height].every(n => Number.isFinite(n) && n > 0)) throw new RangeError('PDF 页面尺寸无效。');
  return view;
}

async function extract(page: PDFPageProxy, signal: AbortSignal, Abort: typeof AbortException): Promise<PdfPage> {
  const view = viewport(page);
  const runs: Run[] = [];
  const styles: TextContent['styles'] = Object.create(null);
  // 不先拼出整页 getTextContent()，超限时停止 worker 的文字流，仍可单独渲染本页。
  const reader = (page.streamTextContent() as ReadableStream<TextContent>).getReader();
  const stop = () => { void reader.cancel(new Abort('已取消')).catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  let count = 0, chars = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      Object.assign(styles, value.styles);
      for (const item of value.items) {
        if (!('str' in item)) continue;
        chars += item.str.length;
        if (++count > MAX_ITEMS || chars > MAX_CHARS) throw new RangeError(`第 ${page.pageNumber} 页文字层过大。`);
        const run = textRun(item, styles[item.fontName], view);
        if (run) runs.push(run);
      }
    }
    return { page: page.pageNumber, width: view.width, height: view.height, ...layout(runs, page.pageNumber, view) };
  } catch (error) {
    // 最后一批恰好超限时，先让 PDF.js 结束该批的流控应答，再取消剩余数据。
    if (!signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 0));
      stop();
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
    page.cleanup();
  }
}

function cropRect(crop: number[] = [0, 0, 100, 100]) {
  if (!Array.isArray(crop) || crop.length !== 4) throw new RangeError('PDF 裁剪区域需为 [x, y, 宽, 高]。');
  const [x, y, w, h] = crop;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 100 || y + h > 100) {
    throw new RangeError('PDF 裁剪区域需在整页 0–100% 内，且宽、高须为正数。');
  }
  return { x, y, w, h };
}

async function draw(page: PDFPageProxy, canvas: HTMLCanvasElement, width: number, crop: ReturnType<typeof cropRect>, signal: AbortSignal, background?: typeof import('pdfjs-dist').OPS, ink?:BackgroundInk) {
  const view = viewport(page);
  const w = view.width * (crop.w / 100), h = view.height * (crop.h / 100);
  const scale = Math.min(width / w, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
  if (!(scale > 0) || !Number.isFinite(scale * Math.max(view.width, view.height)) || !(w > 0 && h > 0)) {
    throw new RangeError('PDF 裁剪区域尺寸无效。');
  }
  // 平移绘制原点，只分配目标区域大小的画布，不先放大整页再做位图裁剪。
  const target = view.clone({ scale, offsetX: -view.width * scale * (crop.x / 100), offsetY: -view.height * scale * (crop.y / 100) });
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.min(Math.round(h * scale), Math.floor(MAX_PIXELS / canvas.width)));
  // PDF.js 合并显示流中的相邻操作，getOperatorList() 返回的却是合并前的索引。
  // 清除原字和应用颜色、坐标变换时，均按当前画布实际执行的指令表定位。
  signal.throwIfAborted();
  let operations:number[]|undefined,textIndex=0,pathIndex=0;
  const operationsFilter = background ? (i:number) => {
    const op=operations?.[i];
    if (op===undefined) throw new Error('原页绘制顺序核对失败，未生成译文底板。');
    if (op===background.showText) return ink?.keepText.has(++textIndex) ?? false;
    if (op===background.constructPath && ink) return !ink.hidePaths.has(++pathIndex);
    return true;
  } : undefined;
  const task = page.render({ canvas, viewport: target, operationsFilter });
  if (background) for (const state of page._intentStates.values()) {
    if (state.renderTasks && [...state.renderTasks].some(t=>t.task===task)) {
      operations=state.operatorList.fnArray;
      break;
    }
  }
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
  } finally {
    signal.removeEventListener('abort', cancel);
    page.cleanup();
    signal.throwIfAborted();
  }
}

async function readOutline(doc: PDFDocumentProxy, signal: AbortSignal) {
  const stack = (await doc.getOutline() || []).map(node => ({ node, depth: 1 })).reverse();
  const result: Awaited<ReturnType<PdfBook['outline']>> = [];
  while (stack.length) {
    signal.throwIfAborted();
    const { node, depth } = stack.pop()!;
    for (let i = node.items.length - 1; i >= 0; i--) stack.push({ node: node.items[i], depth: depth + 1 });
    const title = node.title?.trim();
    if (!title || !node.dest || node.url) continue;
    try {
      const dest = typeof node.dest === 'string' ? await doc.getDestination(node.dest) : node.dest;
      const ref = dest?.[0];
      if (ref == null) continue;
      const index = typeof ref === 'number' ? ref : await doc.getPageIndex(ref);
      if (Number.isInteger(index) && index >= 0 && index < doc.numPages) {
        result.push({ title, page: index + 1, ...(depth > 1 && { level: depth === 2 ? 2 : 3 }) });
      }
    } catch { /* 忽略失效的跳转，保留同级和子目录 */ }
  }
  signal.throwIfAborted();
  return result;
}

/** 仅接收调用方已经取得的字节，不以文档地址、链接或书签发起请求。 */
export async function openPdf(data: ArrayBuffer): Promise<PdfBook> {
  const bytes = new Uint8Array(data.slice(0)); // 交给 worker 后这个副本会被转移，与调用方原件隔离。
  const [pdfjs, digest] = await Promise.all([loadPdfjs(), crypto.subtle.digest('SHA-256', bytes)]);
  const key = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const loading = pdfjs.getDocument({
    // 子集字体的码位不固定。文字层缺失 Unicode 时由详情页按原字体的 Differences 核对字形名。
    data: bytes, ...localAssets(), isEvalSupported: false, fontExtraProperties: true,
    // 浏览器使用原件内嵌字体；缺字形时可回退本机中日韩字体。Node 测试只用随包字体。
    disableFontFace: typeof FontFace === 'undefined', useSystemFonts: typeof FontFace !== 'undefined',
    canvasMaxAreaInBytes: MAX_PIXELS * 4,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await loading.promise;
  } catch (error) {
    void loading.destroy().catch(() => {});
    throw error;
  }
  const info = await doc.getMetadata().then(m => m.info).catch(() => undefined);
  const title = info && 'Title' in info && typeof info.Title === 'string' ? info.Title.trim() || undefined : undefined;
  const life = new AbortController();
  const cache = new Map<number, Promise<PdfPage>>();
  const details = new Map<number, Promise<PdfPage>>();
  let outline: ReturnType<typeof readOutline> | undefined;
  function check(n: number) {
    life.signal.throwIfAborted();
    if (!Number.isInteger(n) || n < 1 || n > doc.numPages) throw new RangeError(`PDF 页码须为 1–${doc.numPages} 的整数。`);
  }
  function getPage(n: number, signal: AbortSignal) {
    // PDF.js 5.4 的页数校验共用单例；打开较短附件后，必须在 getPage 同步校验前恢复当前页数。
    pdfjs.PagesMapper.instance.pagesNumber = doc.numPages;
    // 取页请求本身由 PDF.js 复用；只取消本次等待，不打断其他画布或文字层。
    return new Promise<PDFPageProxy>((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      doc.getPage(n).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
  }
  const book: PdfBook = {
    key, pages: doc.numPages, title,
    async page(n) {
      check(n);
      let pending = cache.get(n);
      if (pending) cache.delete(n);
      else {
        pending = getPage(n, life.signal).then(page => {
          life.signal.throwIfAborted();
          return extract(page, life.signal, pdfjs.AbortException);
        }).catch(error => {
          if (cache.get(n) === pending) cache.delete(n);
          throw error;
        });
      }
      cache.set(n, pending);
      if (cache.size > CACHE_PAGES) cache.delete(cache.keys().next().value!);
      return pending;
    },
    async paper(n) {
      check(n);
      const {width,height}=viewport(await getPage(n,life.signal));
      return {width,height};
    },
    async detail(n) {
      check(n);
      let pending = details.get(n);
      if (pending) return pending;
      pending = book.page(n).then(async data => {
        const page = await getPage(n, life.signal);
        try {
          const list = await page.getOperatorList();
          life.signal.throwIfAborted();
          return measurePage(data, page, viewport(page), list, pdfjs);
        } catch {
          life.signal.throwIfAborted();
          return data; // 不可靠的绘制指令不用于高亮或覆盖原文。
        } finally { page.cleanup(); }
      }).catch(error => { if (details.get(n) === pending) details.delete(n); throw error; });
      details.set(n, pending);
      if (details.size > 4) details.delete(details.keys().next().value!);
      return pending;
    },
    async render(n, canvas, { width, signal, crop, backgroundOnly, ink }) {
      check(n);
      const active = signal ? AbortSignal.any([life.signal, signal]) : life.signal;
      active.throwIfAborted();
      if (!Number.isFinite(width) || width <= 0) throw new RangeError('PDF 渲染宽度须为正数。');
      const rect = cropRect(crop);
      const page = await getPage(n, active);
      active.throwIfAborted();
      await draw(page, canvas, width, rect, active, backgroundOnly ? pdfjs.OPS : undefined, ink);
    },
    async outline() {
      life.signal.throwIfAborted();
      return outline ??= readOutline(doc, life.signal);
    },
    close() {
      if (life.signal.aborted) return;
      life.abort(abortError('PDF 已关闭。'));
      cache.clear(); details.clear();
      outline = undefined;
      void doc.destroy().catch(() => {});
    },
  };
  return book;
}
