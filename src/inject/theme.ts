import { computedColor, readingBase } from '@/core/workbench/contrast';
import type { Style } from '@/core/workbench/dom';
import { declarations, exclude, interactive } from './domElements';

const skip = `${exclude},${interactive},[hidden],[inert],[aria-hidden=true i],head,script,style,template,noscript,
  img,picture,[role~=img i],mark,code,pre,kbd,samp,[aria-haspopup],[data-yezhou-mark]`;
const prose = 'main,article,section,[role~=main i],[role~=article i],p,blockquote,li,dt,dd,figcaption,h1,h2,h3,h4,h5,h6';
const blocks = `${prose},div,header,footer,aside,nav,ul,ol,table,td,th,figure`;

// 只改背景色，不清空背景图。普通块看实际尺寸，正文即使只有一行也可能自带整行纸面。
function surfaces(background: boolean, text: boolean) {
  const next = new Map<HTMLElement, string>();
  const body = document.body;
  if (!body || body.closest(skip)) return next;
  const minWidth = Math.min(260, innerWidth * 0.55);
  const minHeight = Math.min(90, innerHeight * 0.15);
  const article = body.querySelector('main,[role~=main i],article');
  function consider(el: HTMLElement, root = false) {
    const css = getComputedStyle(el);
    if (!root && (css.display === 'none' || css.display === 'contents' || css.opacity === '0'
      || css.backgroundImage !== 'none' || css.backgroundClip === 'text' || css.mixBlendMode !== 'normal' || css.filter !== 'none')) return;
    const color = !root && background ? computedColor(css.backgroundColor) : undefined;
    const base = background && (root || (color && readingBase(color)));
    if (!base && !text) return;
    if (!root && !el.matches(prose)) {
      const rect = el.getBoundingClientRect();
      if (rect.width < minWidth || (rect.height < minHeight && !el.contains(article) && !el.closest('main,article,[role~=main i]'))) return;
    }
    if (!root && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) return;
    next.set(el, base ? (text ? 'base text' : 'base') : 'text');
  }
  consider(document.documentElement, true);
  consider(body, true);
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT, node =>
    node instanceof HTMLElement && !node.matches(skip) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT);
  // 限制一次测量的规模，不为整页的每个行内标签做布局查询。
  for (let i = 0; i < 10000; i++) {
    const el = walker.nextNode() as HTMLElement | null;
    if (!el) break;
    if (el.matches(blocks)) consider(el);
  }
  return next;
}

/** 标记仅决定哪层有纸面/正文，不保存原样式。撤去样式表就是网站最新状态，不回写旧的内联值。 */
export function createPageTheme() {
  const marker = `data-yezhou-theme-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
  let sheet: CSSStyleSheet | undefined;
  let marked = new Map<HTMLElement, string>();
  let previous = '';
  function dispose() {
    if (sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
    sheet = undefined; previous = '';
    for (const el of marked.keys()) el.removeAttribute(marker);
    marked.clear();
  }
  function sync(style: Style) {
    const { backgroundColor, ...text } = style;
    const ink = declarations(text);
    // 先移开自己的颜色再观察网站；否则同一元素改成彩色或透明后会一直被旧主题盖住。
    if (sheet) sheet.disabled = true;
    const next = surfaces(!!backgroundColor, !!ink);
    for (const el of marked.keys()) if (!next.has(el)) el.removeAttribute(marker);
    marked = next;
    for (const [el, key] of marked) if (el.getAttribute(marker) !== key) el.setAttribute(marker, key);
    const base = backgroundColor ? `[${marker}~=base]{background-color:${backgroundColor}!important}` : '';
    const css = `@layer {${base}${ink ? `[${marker}~=text]{${ink}}` : ''}}`;
    sheet ??= new CSSStyleSheet();
    if (css !== previous) { sheet.replaceSync(css); previous = css; }
    // !important 在先声明的层优先；明确设置的局部样式和事件规则高于整页主题。
    const sheets = document.adoptedStyleSheets;
    if (sheets.at(-1) !== sheet) document.adoptedStyleSheets = [...sheets.filter(s => s !== sheet), sheet];
    sheet.disabled = false;
  }
  return { sync, dispose };
}
