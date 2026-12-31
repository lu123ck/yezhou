import { colorHex, computedColor, measureSurface, readableInk } from '@/core/workbench/contrast';
import { needsContrast, type DomRule, type Style } from '@/core/workbench/dom';
import { exclude } from './domElements';
import { createPageTheme } from './theme';

export { readingSurface } from '@/core/workbench/contrast';

const blocked = `${exclude},[hidden],[inert],[aria-hidden=true i],head,script,style,template,noscript`;

/** 按每处文字的实际字色和底色分别计算校正值。 */
function corrections(roots: Set<HTMLElement>, previous: Map<HTMLElement, string>) {
  const cache = new Map<Element, ReturnType<typeof measureSurface>>();
  const seen = new Set<HTMLElement>();
  const fixes = new Map<HTMLElement, string>();
  const walkerFilter = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) return /\S/.test(node.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    return node instanceof HTMLElement && !node.matches(blocked) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
  };
  for (const root of roots) {
    if (root.closest(blocked)) continue;
    // 重叠选择器、精确元素和事件可能命中同一子树。
    let p = root.parentElement;
    while (p && !roots.has(p)) p = p.parentElement;
    if (p) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, walkerFilter);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement!;
      if (seen.has(el)) continue;
      // 限制单次测量的元素数，控制长表格和无限滚动列表的更新开销。
      if (seen.size >= 5000) return fixes;
      seen.add(el);
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) continue;
      const { css, background, layer, opacity, uncertain } = measureSurface(el, cache);
      if (uncertain || el.style.getPropertyPriority('-webkit-text-fill-color') === 'important') continue;
      // transition: all 可能仍在显示撤下前的校正值。只处理由本标记填色延迟的读数，
      // 不取消网站的动画，也不改 transition 声明。默认 currentColor 按本次实际 color 取值。
      const was = previous.get(el);
      const transitioning = was && css.transitionDuration !== '0s' && el.getAnimations().some(a =>
        a instanceof CSSTransition && a.transitionProperty === '-webkit-text-fill-color');
      const fill = transitioning && was.endsWith('currentColor') ? css.color : css.webkitTextFillColor || css.color;
      const ink = computedColor(fill);
      if (!ink) continue;
      const fixed = readableInk(ink, background, layer, opacity);
      if (fixed) fixes.set(el, `${colorHex(fixed)} ${fill === css.color ? 'currentColor' : colorHex(ink)}`);
    }
  }
  return fixes;
}

/** 校正只作用于文字填色，不写网站 style，也不覆盖精确操作在 color 上保存的 !important。 */
export function createContrastGuard() {
  const marker = `data-yezhou-contrast-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
  let sheet: CSSStyleSheet | undefined;
  let marked = new Map<HTMLElement, string>();
  let observer: MutationObserver | undefined;
  let events: AbortController | undefined;
  let pending = 0, dirty = false;
  let selector = '', hover = '';
  const theme = createPageTheme();
  let themeStyle: Style | undefined;
  let fixed: HTMLElement[] = [];
  const doubles = new Map<HTMLElement, string>();
  const roots = new Set<HTMLElement>(), ancestors = new Set<Element>();

  function beforePaint() {
    if (sheet) sheet.disabled = true;
    if (pending) cancelAnimationFrame(pending);
    pending = 0; dirty = false;
  }
  function apply(next: Map<HTMLElement, string>) {
    for (const el of marked.keys()) if (!next.has(el)) el.removeAttribute(marker);
    marked = next;
    if (!next.size) {
      if (sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
      sheet = undefined;
      return 0;
    }
    const colors = new Set<string>();
    for (const [el, key] of next) {
      if (el.getAttribute(marker) !== key) el.setAttribute(marker, key);
      colors.add(key);
    }
    const rules = Array.from(colors, key => {
      const [ink, original] = key.split(' ');
      const scope = `[${marker}="${key}"]`;
      // 填色可继承。只在首层孩子上恢复未改前的继承值，零优先级不抢它自己的声明。
      return `${scope}{-webkit-text-fill-color:${ink}!important}:where(${scope}>*){-webkit-text-fill-color:${original}}`;
    });
    sheet ??= new CSSStyleSheet();
    sheet.replaceSync(`@layer {${rules.join('')}}`);
    if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    sheet.disabled = false;
    return next.size;
  }
  function update() {
    beforePaint();
    // painter 在本轮同步写入的内联样式和选文包装已包含在下面的测量里。
    observer?.takeRecords();
    if (themeStyle) theme.sync(themeStyle);
    roots.clear(); ancestors.clear();
    for (const el of fixed) if (el.getRootNode() === document) roots.add(el);
    for (const [el, active] of doubles) if (el.getRootNode() === document && el.matches(active)) roots.add(el);
    if (selector) for (const el of document.querySelectorAll(selector)) if (el instanceof HTMLElement) roots.add(el);
    for (const root of roots) {
      for (let p = root.parentElement; p && !ancestors.has(p); p = p.parentElement) ancestors.add(p);
    }
    return apply(corrections(roots, marked));
  }
  function schedule() {
    dirty = true;
    if (!pending && !document.hidden) pending = requestAnimationFrame(update);
  }
  function related(el: Element) {
    if (ancestors.has(el)) return true;
    for (let p: Element | null = el; p; p = p.parentElement) if (p instanceof HTMLElement && roots.has(p)) return true;
    return false;
  }
  function observe() {
    if (events) return;
    events = new AbortController();
    const { signal } = events;
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', schedule, { signal });
    window.addEventListener('resize', schedule, { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && pending) { cancelAnimationFrame(pending); pending = 0; }
      else schedule();
    }, { signal });
    for (const type of ['pointerover', 'pointerout']) window.addEventListener(type, e => {
      // 整页主题只跟踪显式悬停规则，局部主题还跟踪相关元素。
      if (e.target instanceof Element && ((hover && e.target.closest(hover)) ||
        (!roots.has(document.documentElement) && !roots.has(document.body) && related(e.target)))) schedule();
    }, { capture: true, passive: true, signal });
    window.addEventListener('transitionend', e => {
      if (e.target instanceof Element && ['color', 'background-color', 'opacity'].includes(e.propertyName) && related(e.target)) schedule();
    }, { capture: true, signal });
    window.addEventListener('load', e => { if (e.target instanceof HTMLLinkElement) schedule(); }, { capture: true, signal });
    observer = new MutationObserver(records => {
      if (dirty) return;
      for (const r of records) {
        const el = r.target instanceof Element ? r.target : r.target.parentElement;
        if (!el || el.closest('head,style') || related(el) || ((selector || doubles.size) &&
          (r.type === 'childList' || r.attributeName === 'class' || r.attributeName === 'id'))) {
          schedule(); break;
        }
      }
    });
    // 不观察自己的标记；同一帧的主题切换、追加节点和样式更改合并测量。
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'id', 'style', 'hidden', 'inert', 'aria-hidden', 'role', 'contenteditable', 'open', 'media', 'content',
        'data-theme', 'data-mode', 'theme', 'data-color-scheme', 'data-color-mode', 'data-yezhou-ignore'] });
  }
  function dispose() {
    beforePaint();
    events?.abort(); observer?.disconnect();
    events = undefined; observer = undefined;
    selector = hover = ''; fixed = []; doubles.clear(); roots.clear(); ancestors.clear();
    themeStyle = undefined; theme.dispose();
    apply(new Map());
  }
  function sync(rules: DomRule[], targets: HTMLElement[], toggled?: ReadonlyMap<HTMLElement, string>) {
    const styles: string[] = [], hovers: string[] = [];
    fixed = targets.slice(); doubles.clear();
    themeStyle = rules.find(r => r.op === 'theme')?.style;
    if (!themeStyle) theme.dispose();
    for (const rule of rules) {
      if ((rule.op !== 'style' && rule.op !== 'on' && rule.op !== 'theme') || !needsContrast(rule.style)) continue;
      if (rule.op === 'style' || rule.op === 'theme') styles.push(rule.selector);
      else if (rule.event === 'hover') hovers.push(rule.selector);
      else if (toggled) for (const [el, active] of toggled) if (active === rule.selector) doubles.set(el, active);
    }
    hover = hovers.join(',');
    if (hover) styles.push(`:is(${hover}):hover`);
    selector = styles.join(',');
    if (!selector && !fixed.length && !doubles.size) { dispose(); return 0; }
    observe();
    return update();
  }
  // 后台可能暂停动画帧。查询实际样式前才补测一次，不为隐藏的页面开轮询。
  function flush() { if (dirty) update(); }
  return { beforePaint, sync, dispose, flush };
}
