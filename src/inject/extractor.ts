// 按需注入：侧栏通过 chrome.scripting.executeScript 调用 globalThis.__AISP__.run(cmd, args)。
import { Readability } from '@mozilla/readability';
import { cleanMarkdown, htmlToMarkdown } from '@/core/content/markdown';
import type { TabSnapshot } from '@/core/content/sources';
import { EXCLUDED, FORMULA, formulaText, graphicText, prepareArticle, PRIVATE_INPUT } from '@/core/content/semantics';
import { fileInfo, imageFromPage, listImages, listLinks, visible } from './resources';
import { clearForm, fillForm, inspectForm } from './forms';
import { configure, inspectConfig } from './configure';
import { draftAdapter } from './draft';
import { enableDomBridge } from './dom';
import { runtimeLive } from './pageAddress';
import { clearLocation, locateText } from './locate';

declare const __BUILD_ID__: string;

(() => {
  const g = globalThis as any;
  if (g.__AISP__?.build === __BUILD_ID__ && g.__AISP__.alive?.()) return;
  try { g.__AISP__?.dispose?.(); } catch { /* 旧版本残留 */ }

  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'video', 'audio', 'head', 'link', 'meta']);
  const BLOCK = new Set('p div section article main header footer nav aside ul ol li dl dt dd table tr pre blockquote h1 h2 h3 h4 h5 h6 figure figcaption form fieldset legend details summary address hr center hgroup body'.split(' '));
  const MAX_FULL = 1_500_000;
  // 正文由侧栏按会话保存，失效标记只在当前文档有效，重载后重建。
  let version: ReturnType<typeof freshVersion> & { keepLinks?: boolean; hash?: string } | undefined;
  const observer = new MutationObserver(invalidate);
  function invalidate() {
    version = undefined;
    observer.disconnect();
  }
  function observe(root: Node) {
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
  }
  const login = `${PRIVATE_INPUT},input[autocomplete~="username" i],form[action*="login" i],form[action*="signin" i],a[href*="/logout" i],a[href*="/signout" i]`;
  function freshVersion() {
    return { url: location.href, width: window.innerWidth, height: window.innerHeight,
      revision: crypto.getRandomValues(new Uint32Array(4)).join('-') };
  }
  // 追问只查现有标记，不提取正文、不创建标记。其他已授权工具可在成功后单独标记文档。
  function revision(mark = false) {
    // 关闭再打开侧栏会临时改变视口；只比较核实时的布局尺寸。
    if (observer.takeRecords().length || !version || version.url !== location.href
      || version.width !== window.innerWidth || version.height !== window.innerHeight) invalidate();
    if (mark && !version && document.readyState !== 'loading') {
      const roots: (Document | ShadowRoot)[] = [document];
      for (const root of roots) {
        if (root.querySelector(login)) return;
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
      }
      for (const root of roots) observe(root);
      version = freshVersion();
    }
    return version?.revision;
  }

  function hash(text: string) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  // 不对叶容器直接取 innerText：聊天中的缩写、公式和图片往往都嵌在同一个段落内。
  function fullText() {
    const stats = { formulas: 0, diagrams: 0, files: 0, truncated: false };
    let privateInput = !!document.querySelector(PRIVATE_INPUT);
    let hasLogin = !!document.querySelector(login);
    const lines: string[] = [];
    let line = '';
    let total = 0;
    let pre = false;
    let previousRow = false;
    function append(value: string) {
      const left = MAX_FULL - total - line.length;
      if (value.length > left) stats.truncated = true;
      if (left > 0) line += value.slice(0, left);
    }
    function flush(row = false) {
      const text = pre ? line.replace(/\n+$/, '') : line.replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').trim();
      if (text) {
        const separator = !lines.length ? '' : row && previousRow ? '\n' : '\n\n';
        total += separator.length;
        if (total + text.length > MAX_FULL) stats.truncated = true;
        lines.push(separator, text.slice(0, Math.max(0, MAX_FULL - total)));
        total += text.length;
        previousRow = row;
      }
      line = '';
    }
    function walk(el: Element, depth: number, inRow = false) {
      if (depth > 512) { stats.truncated = true; return; }
      const tag = el.localName;
      if (SKIP.has(tag) || el.matches(EXCLUDED) || el.matches('.MathJax_Preview') || !visible(el)) return;
      if (el.matches(FORMULA)) {
        const tex = formulaText(el);
        if (tex) { stats.formulas++; append(` [公式：${tex}] `); return; }
      }
      if (tag === 'svg' || tag === 'canvas') {
        const text = graphicText(el);
        if (text || tag === 'canvas' || el.getBoundingClientRect().width >= 80) {
          stats.diagrams++;
          append(` [${tag === 'canvas' ? '画布' : '图表'}：${text || '无文字说明'}] `);
        }
        return;
      }
      if (el instanceof HTMLImageElement) {
        const alt = (el.alt || el.title || el.getAttribute('aria-label') || '').trim();
        if (alt) append(` [图片：${alt}] `);
        return;
      }
      if (el instanceof HTMLAnchorElement && el.hasAttribute('href') && !el.querySelector(EXCLUDED)) {
        const file = fileInfo(el);
        if (file) {
          stats.files++;
          if (file.name && !el.innerText.includes(file.name)) append(` [文件：${file.name}] `);
        }
      }
      if (tag === 'br') { append(inRow ? ' ' : '\n'); return; }
      const heading = /^h([1-6])$/.exec(tag);
      const block = BLOCK.has(tag) && !pre && !inRow;
      if (block) flush();
      if (heading) append(`${'#'.repeat(Number(heading[1]))} `);
      if (tag === 'li') append('- ');
      if (tag === 'table') previousRow = false;
      if (tag === 'tr') append('| ');
      const wasPre = pre;
      if (tag === 'pre') { pre = true; append('```\n'); }
      let children: NodeListOf<ChildNode> | Node[] = el.childNodes;
      if (el.shadowRoot) {
        observe(el.shadowRoot);
        privateInput ||= !!el.shadowRoot.querySelector(PRIVATE_INPUT);
        hasLogin ||= !!el.shadowRoot.querySelector(login);
        children = el.shadowRoot.childNodes;
      } else if (el instanceof HTMLSlotElement) children = el.assignedNodes({ flatten: true });
      for (const child of children) {
        if (total + line.length >= MAX_FULL) { stats.truncated = true; break; }
        if (el instanceof HTMLDetailsElement && !el.open && !(child instanceof HTMLElement && child.localName === 'summary')) continue;
        if (child instanceof Text) {
          const text = pre ? child.data : child.data.replace(/\s+/g, ' ');
          append(inRow ? text.replace(/\|/g, '\\|') : text);
        } else if (child instanceof Element) walk(child, depth + 1, inRow || tag === 'tr');
      }
      if (tag === 'pre') append('\n```');
      if (tag === 'td' || tag === 'th') append(' | ');
      if (block && el instanceof HTMLTableRowElement) {
        const header = !previousRow && el.cells.length > 1;
        flush(true);
        if (header) { append(`|${' --- |'.repeat(el.cells.length)}`); flush(true); }
      } else if (block) flush();
      pre = wasPre;
    }
    if (document.body) walk(document.body, 0);
    flush();
    return { full: lines.join('').slice(0, MAX_FULL), stats, privateInput, hasLogin };
  }

  function meta(name: string) {
    return document.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute('content')?.trim() || '';
  }

  function article(keepLinks: boolean) {
    try {
      const clone = document.cloneNode(true) as Document;
      prepareArticle(clone);
      const parsed = new Readability(clone, { charThreshold: 300, keepClasses: false }).parse();
      if (!parsed?.content) return null;
      let md = htmlToMarkdown(parsed.content, { keepLinks });
      if (parsed.title && !/^#\s/.test(md)) md = `# ${parsed.title.trim()}\n\n${md}`;
      return { ...parsed, md: cleanMarkdown(md) };
    } catch { return null; }
  }

  async function snapshot(args: { expected?: string; keepLinks?: boolean; knownHash?: string; revision?: string; refresh?: boolean }) {
    if (document.readyState === 'loading') await new Promise<void>(resolve => {
      document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
      setTimeout(resolve, 3000);
    });
    if (args.expected && args.expected !== location.href) return null;
    const keepLinks = args.keepLinks !== false;
    const prior = !args.refresh && revision() ? version : undefined;
    if (prior?.hash && prior.keepLinks === keepLinks && prior.hash === args.knownHash && prior.revision === args.revision) {
      return { unchanged: true, hash: prior.hash, revision: prior.revision };
    }
    invalidate();
    observe(document);
    const { full, stats, privateInput, hasLogin } = fullText();
    const art = stats.truncated ? null : article(keepLinks);
    const artOk = !!art && art.md.length >= Math.max(200, full.length * 0.2);
    const snap: TabSnapshot = {
      hash: '', title: document.title || art?.title || '', url: location.href,
      contentType: document.contentType || '', lang: document.documentElement.lang || art?.lang || '',
      // 只记录是否存在敏感输入，控件值留在网页中。
      privateInput,
      siteName: art?.siteName || meta('og:site_name'), byline: art?.byline || meta('author'),
      excerpt: art?.excerpt || '', publishedTime: art?.publishedTime || meta('article:published_time'),
      description: meta('description') || meta('og:description'), article: artOk ? art.md : null, full,
      stats: { ...stats, images: document.images.length, links: document.links.length,
        iframes: document.querySelectorAll('iframe').length, canvases: document.querySelectorAll('canvas').length,
        domNodes: document.getElementsByTagName('*').length, readerable: artOk },
    };
    snap.hash = hash(`${snap.url}\n${snap.title}\n${snap.privateInput}\n${JSON.stringify(snap.stats)}\n${snap.article || ''}\n${full}`);
    if (hasLogin || privateInput || stats.truncated) invalidate();
    else {
      const changed = prior && prior.keepLinks === keepLinks && prior.hash !== snap.hash;
      version = { ...(!prior || changed ? freshVersion() : prior), keepLinks, hash: snap.hash };
      snap.revision = version.revision;
    }
    return snap;
  }

  /** 找到真正承载滚动的元素（很多网页应用是内部容器滚动而不是整页） */
  function scroller(): { el: Element | null; isWindow: boolean } {
    const se = document.scrollingElement || document.documentElement;
    if (se.scrollHeight > window.innerHeight + 40) return { el: se, isWindow: true };
    let best: Element | null = null;
    let bestArea = 0;
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const h = el as HTMLElement;
      if (h.scrollHeight <= h.clientHeight + 40 || h.clientHeight < 200) continue;
      const style = getComputedStyle(h);
      if (!/(auto|scroll)/.test(style.overflowY)) continue;
      const area = h.clientWidth * h.clientHeight;
      if (area > bestArea) {
        bestArea = area;
        best = h;
      }
    }
    return { el: best, isWindow: false };
  }

  async function scroll(args: { to?: number | 'top' | 'bottom' | 'next' | 'prev' | 'info' }) {
    const { el, isWindow } = scroller();
    const viewport = isWindow || !el ? window.innerHeight : (el as HTMLElement).clientHeight;
    const height = el ? el.scrollHeight : document.body.scrollHeight;
    const current = isWindow || !el ? window.scrollY : el.scrollTop;
    if (args.to !== undefined && args.to !== 'info') {
      let target = current;
      if (typeof args.to === 'number') target = args.to;
      else if (args.to === 'top') target = 0;
      else if (args.to === 'bottom') target = height;
      else if (args.to === 'next') target = current + viewport * 0.9;
      else if (args.to === 'prev') target = current - viewport * 0.9;
      target = Math.max(0, Math.min(target, height - viewport));
      if (isWindow || !el) window.scrollTo({ top: target, behavior: 'instant' as ScrollBehavior });
      else el.scrollTop = target;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 250));
    }
    const y = isWindow || !el ? window.scrollY : el.scrollTop;
    return { y, height: el ? el.scrollHeight : document.body.scrollHeight, viewport };
  }

  const drafts = draftAdapter();
  async function run(cmd: string, args: any = {}) {
    switch (cmd) {
      case 'snapshot': return args.expected && args.expected !== location.href ? null : snapshot(args);
      case 'images': return listImages(args);
      case 'imageData': return imageFromPage(args);
      case 'links': return listLinks(args);
      case 'inspectForm': return args.config ? inspectConfig(args) : inspectForm(args);
      case 'configure': return configure(args);
      case 'fillForm': return fillForm(args);
      case 'draft': return drafts.run(args);
      case 'scroll': return scroll(args);
      case 'locate':
        if (window !== top || location.href !== args.expected || document.visibilityState !== 'visible') return null;
        return locateText(args.query, args.occurrence);
      case 'ping': return { ok: true, build: __BUILD_ID__ };
      default: throw new Error(`未知命令：${cmd}`);
    }
  }
  // adoptedStyleSheets 的变化不会触发 MutationObserver，隐藏和还原后也要重新提取。
  const bridge = enableDomBridge(invalidate);
  const life = new AbortController();
  const opts = { signal: life.signal };
  window.addEventListener('pagehide', clearForm, opts);
  const leave = () => { clearLocation(); invalidate(); };
  for (const event of ['pagehide', 'popstate', 'hashchange']) window.addEventListener(event, leave, opts);
  (window as Window & { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', leave, opts);
  g.__AISP__ = { build: __BUILD_ID__, alive: () => !life.signal.aborted && runtimeLive(),
    run, revision, hasChanges: bridge.hasChanges, restore: bridge.restore, dispose() {
    life.abort(); bridge.dispose(); drafts.dispose(); leave(); clearForm();
  } };
})();
