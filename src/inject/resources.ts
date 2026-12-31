import { EXCLUDED, FORMULA, graphicText } from '@/core/content/semantics';
import { fold } from '@/core/content/search';

export function visible(el: Element) {
  if (el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return true;
  // display: contents 无自身布局框，但子节点仍然显示。
  const style = getComputedStyle(el);
  return style.display === 'contents' && style.visibility === 'visible';
}

const plain = (value?: string | null) => value?.replace(/\s+/g, ' ').trim() || '';
function filename(url: string) {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || '').slice(0, 180); }
  catch { return ''; }
}
const FILE_RE = /\.(pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|json|tex|xml|zip|rar|7z|epub|srt|vtt)(?:$|[?#\s])/i;

export function fileInfo(a: HTMLAnchorElement) {
  const mime = a.type?.split(';')[0].trim().toLowerCase() || '';
  const name = plain(a.download || a.getAttribute('aria-label') || a.title).slice(0, 180);
  const web = /^https?:/i.test(a.href);
  const path = web ? filename(a.href) : '';
  const ext = FILE_RE.exec(name) || FILE_RE.exec(path) || (web && FILE_RE.exec(a.href)) || FILE_RE.exec(plain(a.innerText).slice(0, 180));
  if (!ext && !a.hasAttribute('download') && !/^(application\/(pdf|msword|vnd\.|zip|json|octet-stream)|text\/(plain|csv|markdown))/.test(mime)) return null;
  const fileName = a.download || FILE_RE.test(name) ? name : FILE_RE.test(path) ? path : name || path;
  return { name: fileName, type: ext?.[1].toLowerCase() || 'file', mime: mime || undefined };
}

export function listLinks(args: { filter?: string; query?: string; limit?: number }) {
  const q = fold(String(args.query || '').trim());
  const seen = new Set<string>();
  const links = [];
  for (const a of document.links) {
    if (!(a instanceof HTMLAnchorElement || a instanceof HTMLAreaElement)) continue;
    const href = a.href;
    if (!/^https?:/i.test(href) || seen.has(href) || a.username || a.password || a.closest(EXCLUDED)) continue;
    if (a instanceof HTMLAnchorElement && (!visible(a) || a.querySelector(EXCLUDED))) continue;
    const file = a instanceof HTMLAnchorElement ? fileInfo(a) : null;
    const text = plain(a.innerText || a.getAttribute('aria-label') || a.title || file?.name).slice(0, 180);
    const type = file?.type || (a.host === location.host ? 'internal' : 'external');
    if (args.filter === 'files' && !file) continue;
    if ((args.filter === 'internal' || args.filter === 'external') && type !== args.filter) continue;
    if (q && !fold(`${text} ${file?.name || ''} ${file?.mime || ''} ${href}`).includes(q)) continue;
    seen.add(href);
    links.push({ text, url: href, type, name: file?.name, mime: file?.mime });
    if (links.length >= (args.limit || 30)) break;
  }
  return { links, total: document.links.length };
}

type Graphic = HTMLImageElement | SVGSVGElement | HTMLCanvasElement;
// 图号绑定元素和图片来源；元素新增或来源变化时分配新号。
const indices = new WeakMap<Graphic, { index: number; src: string }>();
let nextIndex = 0;
export function graphicIndex(el: Graphic) {
  const src = el instanceof HTMLImageElement ? el.currentSrc || el.src : '';
  let entry = indices.get(el);
  if (!entry || entry.src !== src) {
    entry = { index: nextIndex++, src };
    indices.set(el, entry);
  }
  return entry.index;
}
function* graphics() {
  for (const el of document.querySelectorAll<Graphic>('img,svg,canvas')) {
    if (el.closest(EXCLUDED) || el.closest(FORMULA) || el.parentElement?.closest('svg') || !visible(el)) continue;
    const rect = el.getBoundingClientRect();
    const image = el instanceof HTMLImageElement;
    const width = image ? el.naturalWidth : el instanceof HTMLCanvasElement ? el.width : Math.round(rect.width);
    const height = image ? el.naturalHeight : el instanceof HTMLCanvasElement ? el.height : Math.round(rect.height);
    if (width < 48 || height < 32 || (image && !el.complete)) continue;
    const src = image ? el.currentSrc || el.src : '';
    yield { el, index: graphicIndex(el), src, width, height, inViewport: rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth };
  }
}

export function listImages(args: { limit?: number; query?: string; index?: number }) {
  const images = [];
  const q = fold(String(args.query || '').trim());
  let total = 0;
  for (const { el, src, ...info } of graphics()) {
    if (args.index != null && args.index !== info.index) continue;
    const caption = el.closest('figure')?.querySelector<HTMLElement>('figcaption') || el.closest<HTMLElement>('p,li,td,a,div');
    const nearby = caption && !caption.querySelector(EXCLUDED) && visible(caption) ? plain(caption.innerText).slice(0, 220) : '';
    const alt = el instanceof HTMLImageElement ? plain(el.alt || el.title || el.getAttribute('aria-label')) : graphicText(el);
    const name = /^https?:/i.test(src) ? filename(src) : '';
    if (q && !fold(`${alt} ${nearby} ${name}`).includes(q)) continue;
    total++;
    if (images.length < (args.limit || 30)) images.push({ ...info, kind: el.localName, name, alt: alt.slice(0, 500), caption: nearby });
  }
  return { images, total };
}

export function imageFromPage({ index }: { index: number }) {
  for (const { el, index: id, width, height } of graphics()) {
    if (id !== index) continue;
    if (el instanceof SVGSVGElement) return { error: '目标是 SVG，当前接口仅导出图片和画布。' };
    try {
      const scale = Math.min(1, 1600 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
      return { dataUrl: canvas.toDataURL('image/jpeg', 0.85) };
    } catch { return { error: '图片或画布导出失败。' }; }
  }
  return { error: '未找到该图号对应的可见图片。' };
}
