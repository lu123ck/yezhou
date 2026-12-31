import { describeDom, isLayoutStyle, needsContrast, type DomAction, type DomRule, type NativeEvent } from '@/core/workbench/dom';
import { siteAction, type SaveScope } from '@/core/workbench/layer';
import { pageMemory } from './pageMemory';
import { checkedCommands, groupLabel, groupSummary, MAX_EFFECTS, readingChanges, type LayoutIssue, type DomCommand } from '@/core/workbench/program';
import { createNote, declarations, exclude, interactive, nestedControls, outside, protectedRoots } from './domElements';
import { createProgram } from './program';
import { createContrastGuard } from './contrast';
import { claimDisplay } from './displayLifecycle';
import { runtimeLive, watchReading } from './pageAddress';
import { unwrap } from './readingBlock';
import { issueText } from '@/core/workbench/formatBatch';

const readingEvents: NativeEvent[] = ['copy', 'copyShortcut', 'selectstart', 'contextmenu', 'mousedown'];
function elementOf(node: Node | null) {
  return node instanceof Element ? node : node?.parentElement ?? null;
}
function targetOf(event: Event) {
  if (event.composedPath().some(n => n instanceof Element && n.matches(exclude))) return null;
  const node = event.target;
  return node instanceof Node ? elementOf(node) : null;
}
function inScope(el: Element | null, selector: string) {
  return !!el && !el.closest(exclude) && !!el.closest(selector);
}
function nativeMatch(event: Event, name: NativeEvent, selector: string) {
  if (name === 'copy' || name === 'copyShortcut') {
    if (document.activeElement?.closest(exclude) || event.composedPath().some(n => n instanceof Element && n.matches(exclude))) return false;
    const selection = window.getSelection();
    return !!selection && !selection.isCollapsed && inScope(elementOf(selection.anchorNode), selector) && inScope(elementOf(selection.focusNode), selector);
  }
  const target = targetOf(event);
  if (!target || !inScope(target, selector)) return false;
  if (name === 'mousedown' || name === 'dragstart') {
    if (target.closest(interactive)) return false;
    if (name === 'mousedown' && (!(event instanceof MouseEvent) || event.button !== 0)) return false;
  }
  return true;
}

/** 页面持有改动。任务连接不依赖前台状态，断开后仍可接管并手动还原。 */
function documentEffects(href: string, scriptId: string, invalidate: () => void) {
  let port: chrome.runtime.Port | undefined, managing = false;
  let token = '';
  function announce() {
    token = crypto.getRandomValues(new Uint32Array(3)).join('-');
    // 仅作失效通知。其他窗口不需要知道改动内容、地址或授权编号。
    if (runtimeLive()) void chrome.runtime.sendMessage({ type: 'layers:display' }).catch(() => {});
  }
  let rules: DomRule[] = [];
  let reset = () => {};
  let disposed = false, paused = false;
  let pausedRules: DomRule[] = [];
  let timer = 0;
  let observer: MutationObserver | undefined;
  const dirty = new Set<Node>();
  const branches = new Set<Element>();
  let queue = Promise.resolve();
  const enqueue = (job: () => Promise<void>) => {
    queue = queue.then(() => live() ? job() : undefined).catch(() => {});
    return queue;
  };
  // 专属标记配合可撤销的样式表；同一元素的 !important 阅读样式优先于普通动画。
  const marker = `data-yezhou-toggle-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
  const toggled = new Map<HTMLElement, string>();
  function untoggle(el: HTMLElement) {
    el.removeAttribute(marker);
    toggled.delete(el);
  }
  const life = new AbortController();
  const early = globalThis.__yezhouNative;
  const live = () => !disposed && location.href === href && window.top === window;
  const interactiveNow = () => live() && document.visibilityState === 'visible';
  const contrast = createContrastGuard();
  let colored: HTMLElement[] = [], fixes = 0;
  function adjust() {
    if (!disposed) fixes = contrast.sync(rules, colored, toggled);
  }
  const program = createProgram(interactiveNow, {
    before: () => contrast.beforePaint(),
    // 空连接结束也会触发 paint([])。实际节点和行内样式改动已由提取器观察。
    after(targets) { colored = targets; adjust(); },
    closeScene(name, item) {
      void enqueue(async () => {
        if (paused || memory.identityChanged()) return;
        const action = {op:'remove' as const, name, item};
        const {saveResult} = memory.plan([action], [], 'page', rules);
        const {written, unsaved} = program.prepare(undefined, [action])();
        try { await saveResult(written, unsaved); }
        finally { notifyChanges(); port?.postMessage({ type:'status', ...status() }); }
      });
    },
  });
  function detach() {
    const previous = port;
    port = undefined;
    program.detach();
    if (previous && runtimeLive()) previous.disconnect();
    if (previous && !managing && !disposed) announce();
    managing = false;
  }
  function end() {
    if (disposed) return;
    disposed = true;
    detach();
    clearTimeout(timer); observer?.disconnect(); dirty.clear(); branches.clear();
    life.abort(); program.dispose(); contrast.dispose(); reset();
    reset = () => {};
    for (const el of toggled.keys()) untoggle(el);
    announce();
  }
  function hasChanges(displayOnly = false) {
    return live() && ((paused ? pausedRules : rules).length > 0 || program.hasGroups(displayOnly && !paused) || (!displayOnly && memory.invalid()));
  }
  function display(displayOnly: boolean) {
    if (hasChanges(displayOnly)) return { token, paused, busy: !!port && !managing };
  }
  function suspend() {
    if (hasChanges() || (live() && memory.waiting())) detach();
    else end();
  }
  function intercept(event: Event) {
    if (!interactiveNow()) return;
    let name = event.type as NativeEvent;
    if (event.type === 'keydown') {
      if (!rules.some(r => r.op === 'allowCopy' || (r.op === 'events' && r.events.includes('copyShortcut')))) return;
      if (!(event instanceof KeyboardEvent) || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'c') return;
      name = 'copyShortcut';
    }
    for (const r of rules) {
      const events = r.op === 'allowCopy' ? readingEvents : r.op === 'events' ? r.events : undefined;
      if (events?.includes(name) && nativeMatch(event, name, r.selector)) {
        // 保留默认行为；不读取、改写剪贴板，也不记录输入。
        event.stopImmediatePropagation();
        if (name === 'contextmenu') early?.menu?.(event);
        return;
      }
    }
  }
  function install(next: DomRule[], previewing = false) {
    const sheet = new CSSStyleSheet();
    const css: string[] = [], hover: string[] = [], double: string[] = [], copy: string[] = [];
    const selectors: string[] = [];
    for (const rule of next) {
      const guard = rule.op === 'hide' || rule.op === 'on' ? `:not(${protectedRoots}):not(:has(${nestedControls}))` : '';
      const scope = `:is(${rule.selector})${outside}${guard}`;
      if (rule.op === 'style') {
        const append = (ruleText:string) => css.push(rule.media ? `@media ${rule.media}{${ruleText}}` : ruleText);
        const entries = Object.entries(rule.style);
        const basic = Object.fromEntries(entries.filter(([k])=>!isLayoutStyle(k)));
        const layout = Object.fromEntries(entries.filter(([k])=>isLayoutStyle(k)));
        if (Object.keys(basic).length) append(`${scope}{${declarations(basic)}}`);
        if (Object.keys(layout).length) append(`${scope}:not(${protectedRoots}):not(:has(${nestedControls})){${declarations(layout)}}`);
      }
      if (rule.op === 'hide') css.push(`${scope}{display:none!important}`);
      if (rule.op === 'on' && rule.event === 'hover') hover.push(`${scope}:hover{${declarations(rule.style)}}`);
      if (rule.op === 'on' && rule.event === 'dblclick') {
        double.push(`${scope}[${marker}="${selectors.length}"]{${declarations(rule.style)}}`);
        selectors.push(rule.selector);
      }
      if (rule.op === 'allowCopy') copy.push(`${scope},${scope} *${outside}{user-select:text!important}`);
    }
    // !important 在先声明的层优先：文字选择、双击、悬停，再到普通阅读样式。
    const layers = [copy, double, hover, css].filter(group => group.length);
    sheet.replaceSync(layers.map(group => `@layer {${group.join('\n')}}`).join('\n'));
    if (sheet.cssRules.length !== layers.length || layers.some((group, i) => (sheet.cssRules[i] as CSSGroupingRule).cssRules.length !== group.length)) {
      throw new Error('浏览器不支持这条样式或选择器。');
    }
    contrast.beforePaint();
    reset();
    const events = new AbortController();
    const notes: HTMLElement[] = [];
    const overrides = new Map<HTMLElement, [string, string]>();
    reset = () => {
      events.abort();
      if (early?.handle === intercept) delete early.handle;
      if (next.length) invalidate();
      for (const n of notes) unwrap(n);
      for (const [el, [value, priority]] of overrides) {
        if (el.style.userSelect === 'text' && el.style.getPropertyPriority('user-select') === 'important') {
          el.style.setProperty('user-select', value, priority);
        }
      }
      const sheets = document.adoptedStyleSheets;
      if (sheets.includes(sheet)) document.adoptedStyleSheets = sheets.filter(s => s !== sheet);
      rules = [];
    };
    rules = next;
    try {
      for (const [el, selector] of toggled) {
        if (previewing) { el.removeAttribute(marker); continue; }
        const index = selectors.indexOf(selector);
        if (index < 0 || !el.isConnected || !el.matches(selector) || el.closest(exclude) || el.matches(protectedRoots) || el.querySelector(nestedControls)) untoggle(el);
        else el.setAttribute(marker, String(index));
      }
      if (!next.length) return;
      invalidate();
      if (sheet.cssRules.length) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      if (rules.some(r => r.op === 'allowCopy' || r.op === 'events')) {
        if (early) early.handle = intercept;
        else for (const name of ['copy', 'selectstart', 'contextmenu', 'dragstart', 'mousedown', 'keydown']) {
          window.addEventListener(name, intercept, { capture: true, passive: true, signal: events.signal });
        }
      }
      for (const rule of rules) {
        if (rule.op === 'allowCopy') {
          // 内联 !important 的优先级高于样式表；只覆盖 user-select: none 并保留原值。
          for (const el of document.querySelectorAll<HTMLElement>(`[style]:is(${rule.selector}),:is(${rule.selector}) [style]`)) {
            if (!(el instanceof HTMLElement) || el.closest(exclude) || el.style.userSelect !== 'none' || overrides.has(el)) continue;
            overrides.set(el, [el.style.userSelect, el.style.getPropertyPriority('user-select')]);
            el.style.setProperty('user-select', 'text', 'important');
          }
        }
        if (rule.op === 'note') {
          for (const el of noteTargets(rule.selector)) {
            const note = createNote(rule.text, el);
            notes.push(note); el.after(note);
          }
        }
      }
      if (selectors.length) window.addEventListener('dblclick', event => {
        if (!event.isTrusted || !interactiveNow()) return;
        const target = targetOf(event);
        if (!target || target.closest(interactive)) return;
        for (const [i, selector] of selectors.entries()) {
          const el = target.closest(selector);
          if (!(el instanceof HTMLElement) || el.closest(exclude) || el.matches(protectedRoots) || el.querySelector(nestedControls)) continue;
          contrast.beforePaint();
          if (toggled.has(el)) untoggle(el);
          else if (toggled.size < 200) {
            el.setAttribute(marker, String(i));
            toggled.set(el, selector);
          }
          adjust();
          break;
        }
      }, { capture: true, signal: events.signal });
    } catch (err) { reset(); throw err; }
  }
  function noteTargets(selector: string) {
    const targets: HTMLElement[] = [];
    for (const el of document.querySelectorAll(selector)) {
      if (!(el instanceof HTMLElement) || !el.matches('p,h1,h2,h3,h4,h5,h6,pre,blockquote,figure,figcaption,li,dt,dd,div,section,article,aside,header,footer,code,span,strong,em') || el.closest(`${exclude},${interactive}`) || el.matches(protectedRoots) || !el.getClientRects().length) continue;
      targets.push(el);
      if (targets.length === MAX_EFFECTS) break;
    }
    return targets;
  }
  const check = () => { if (!live()) suspend(); };
  window.addEventListener('pagehide', end, { signal: life.signal });
  window.addEventListener('popstate', check, { signal: life.signal });
  window.addEventListener('hashchange', check, { signal: life.signal });
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('currententrychange', check, { signal: life.signal });

  const memory = pageMemory(href, scriptId, live, value => {
    if (paused) pausedRules = value.rules;
    else install(value.rules);
    if (value.groups) program.load(value.groups, paused);
    adjust(); program.refresh();
  });
  function status() {
    const groups = program.groups();
    const pending = groups.reduce((n,g) => n + (g.pending ?? 0), 0);
    return { rules: paused ? pausedRules : rules, groups, memory: memory.info(paused, pending) };
  }
  function reconcile() {
    if (!dirty.size) return;
    try {
      if (!program.needsWatch() || !program.related(dirty, branches)) return;
      const changed = program.reconcile(dirty);
      contrast.flush(); program.refresh();
      if (changed) { announce(); port?.postMessage({ type: 'status', ...status() }); }
    } finally { dirty.clear(); branches.clear(); }
  }
  function schedule() {
    if (timer || !dirty.size) return;
    timer = window.setTimeout(() => {
      timer = 0;
      void enqueue(async () => {
        if (memory.identityChanged()) await reload();
        if (paused) { dirty.clear(); branches.clear(); return; }
        reconcile();
      });
    }, 160);
  }
  function watch() {
    if (!live() || !(program.needsWatch() || memory.waiting() || memory.info(false, 0).saved)) {
      observer?.disconnect(); observer = undefined; dirty.clear(); branches.clear(); return;
    }
    if (observer) return;
    observer = new MutationObserver(records => {
      for (const r of records) {
        let el = r.target instanceof Element ? r.target : r.target.parentElement;
        if (!el || el.closest('[data-yezhou-toolbar]')) continue;
        if (r.type === 'attributes') branches.add(el);
        if (el.closest('head')) branches.add(document.documentElement);
        if (r.type === 'childList') for (const n of r.addedNodes) if (n instanceof Element) branches.add(n);
        while (el && !dirty.has(el)) { dirty.add(el); el = el.parentElement; }
      }
      schedule();
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true,
      attributeFilter: ['class','style','hidden','id','open','contenteditable','data-theme','data-color-mode','aria-hidden','inert','role','src','srcset','sizes','alt','slot','draggable','aria-haspopup','rowspan','colspan'] });
  }
  // 用 load 和 error 捕获属性未变时的懒加载和 picture 响应式选源。
  const imageChanged = (event: Event) => {
    const el = event.target;
    if (!observer || paused || !(el instanceof HTMLImageElement)) return;
    dirty.add(el);
    schedule();
  };
  for (const event of ['load','error']) document.addEventListener(event,imageChanged,{capture:true,signal:life.signal});
  async function reload() {
    await memory.load(memory.identityChanged());
    if (!live()) return;
    notifyChanges();
    port?.postMessage({ type: 'status', ...status() });
  }
  function notifyChanges() {
    // 在原文预览中撤销最后一项后，自动退出预览。
    if (paused && !hasChanges(true)) preview(false);
    watch(); announce();
  }
  function preview(value: boolean) {
    if (value === paused) return;
    if (value) {
      pausedRules = rules;
      program.preview(true); install([], true);
    } else {
      try { install(pausedRules); program.preview(false); }
      catch (error) { install([], true); adjust(); program.refresh(); throw error; }
      pausedRules = [];
    }
    paused = value;
    adjust(); program.refresh(); watch();
  }
  async function setDisplay(expected: string, value: boolean) {
    let applied = false;
    await enqueue(async () => {
      if (!interactiveNow() || (port && !managing) || expected !== token || !hasChanges(true)) return;
      if (memory.identityChanged()) { await reload(); return; }
      preview(value);
      announce(); applied = true;
      port?.postMessage({ type: 'status', ...status() });
    });
    return applied;
  }
  async function receive(source: chrome.runtime.Port, message: { type: string; scope: string; id: number; query?: unknown; actions: unknown[];
    name: string; offset: number; save?: SaveScope }) {
    if (port !== source || disposed) return;
    if (!live() || (managing && !interactiveNow())) return suspend();
    if (message?.type === 'close') return end();
    try {
      if (message.type === 'release') return program.release(message.scope);
      if (memory.identityChanged()) {
        await reload();
        if (port !== source || !live()) return;
        if (message.type !== 'query') throw new Error('页面内容刚刚切换，已停止对旧文章的操作。');
      }
      if (message.type === 'details') {
        port.postMessage({ type: 'details', id: message.id, result: program.details(message.name, message.offset) });
        return;
      }
      if (message.type === 'query') {
        reconcile();
        contrast.flush();
        const result = program.query(message.scope, message.query);
        port.postMessage({ type: 'rows', id: message.id, result });
        return;
      }
      if (message.type !== 'change') throw new Error('无效的页面操作。');
      const requested = checkedCommands(message.actions, program.refs(message.scope), program.managed(message.scope));
      reconcile();
      const save = message.save ?? 'page';
      if (save !== 'page' && save !== 'temporary' && (save !== 'site' || !requested.every(siteAction))) {
        throw new Error('整站仅允许通用主题和样式。');
      }
      if (paused && !requested.every(a => ['remove','restore','off','untheme'].includes(a.op))) {
        throw new Error('当前显示原网页，改动已暂停。');
      }
      const issues: LayoutIssue[] = [], positions = new Map<object,number>();
      const resultsByRule = new Map<DomCommand,string>();
      let cursor = 0;
      const liveActions = requested.filter(action => {
        if ('items' in action) {
          for (const item of action.items) positions.set(item,cursor++);
          return true;
        }
        const at = cursor++;
        if (action.op === 'remove') return true;
        if (action.op === 'restore' || action.op === 'off' || action.op === 'theme' || action.op === 'untheme') {
          resultsByRule.set(action,describeDom(action));return true;
        }
        const selector = action.selector;
        try {
          let count = 0, protectedCount = 0;
          const keys = action.op === 'style' ? Object.keys(action.style) : [];
          const layout = keys.some(isLayoutStyle), onlyLayout = layout && keys.every(isLayoutStyle);
          if (action.op === 'note') count = noteTargets(selector).length;
          else {
            const probe = action.op === 'style' ? selector.replace(/:hover\b/gi, ':is(*)') : selector;
            for (const el of document.querySelectorAll(probe)) {
              if (!(el instanceof HTMLElement) || el.closest(exclude)) continue;
              if ((layout || action.op === 'hide' || action.op === 'on') && (el.matches(protectedRoots) || el.querySelector(nestedControls))) {
                if (layout) protectedCount++;
                if (!layout || onlyLayout) continue;
              }
              count++;
            }
          }
          if (!count && !protectedCount && save === 'site' && action.op === 'style') {
            resultsByRule.set(action, `${describeDom(action).slice(0,320)} · 当前页无匹配，已保留为站点规则。`);
            return true;
          }
          if (!count) throw new Error(protectedCount ? '页面根节点或含控件的容器保留原布局。' : `没有匹配的可操作元素：${selector}。`);
          if (protectedCount) issues.push({at,reason:`${protectedCount} 处根节点或控件容器保留原布局。`,adjusted:true});
          resultsByRule.set(action,`${describeDom(action).slice(0,320)} · 匹配 ${count} 个元素`);
          return true;
        } catch(err) {
          issues.push({at,reason:issueText(err)});return false;
        }
      });
      const commit = program.prepare(message.scope, save === 'site' ? [] : liveActions, issues, positions);
      const actions=liveActions.filter(action=>!('items' in action) || action.items.length);
      if (issues.some(i=>!i.adjusted) && actions.some(a=>a.op==='restore' || a.op==='remove')) {
        throw new Error(`${issues.find(i=>!i.adjusted)!.reason} 已保留原有改动。`);
      }
      const results = actions.map(action => {
        if (action.op === 'batch') return `「${action.name}」已应用 ${action.items.length} 项 · ${groupLabel(groupSummary(action))}`;
        if (action.op === 'update') {
          const infos = action.items.filter(item => item.button?.info || item.button?.title).length;
          return `已原位更新 ${action.items.length} 项${infos ? `（介绍弹窗 ${infos}）` : ''}，保留原分组和位置。`;
        }
        if (action.op === 'remove') return `已撤销「${action.name}」${action.item ? '中的一项' : ''}`;
        return resultsByRule.get(action)!;
      });
      const previous = paused ? pausedRules : rules;
      const changes = actions.filter((a): a is DomAction => a.op !== 'batch' && a.op !== 'remove' && a.op !== 'update');
      const { next, saveResult } = memory.plan(actions, changes, save, previous);
      let committed;
      try {
        if (changes.length && !paused) install(next);
        committed = commit();
        if (paused) pausedRules = next;
        if (!committed.repaint && changes.length) adjust();
      } catch (err) {
        if (!paused && changes.length && (rules === next || !rules.length)) install(previous);
        adjust();
        throw err;
      }
      program.refresh();
      let skipped = 0;
      for (const [group,n] of committed.duplicates) {
        skipped+=n;
        const i=actions.findIndex(a=>a.op==='batch' && a.name===group);
        const current=actions[i];
        const count=current && 'items' in current ? current.items.length : 0;
        const detail=`「${group}」新增或更新 ${count} 段，${n} 段已有相同内容，沿用原组。`;
        if (i>=0) results[i]=detail; else results.push(detail);
      }
      let layoutWarning = '';
      if (committed.blocks.length) {
        const layout = committed.blocks.map(b => b.measure());
        const issues = layout.filter(r => r.issue);
        const sample = committed.blocks[0].host.getBoundingClientRect();
        if (issues.length) layoutWarning = `${issues.length} 段排版异常：${issues[0].issue}`;
        results.push(`实测 ${layout.length} 段，首段 ${Math.round(sample.width)}×${Math.round(sample.height)}px，排版 ${[...new Set(layout.map(r => r.layout))].join('、')}`
          + (layoutWarning ? `；${layoutWarning}` : '。'));
      }
      for (const scene of committed.scenes) {
        const {layout, width, height, steps, seconds, issue, drawing, warning} = scene.measure();
        const ink = drawing ? ` · ${drawing.fitted ? '自动适配' : '画幅'} [${drawing.viewBox.join(',')}]，图元范围约 ${drawing.width}×${drawing.height}px`
          + (drawing.minTextPx != null ? `，最小字约 ${drawing.minTextPx}px` : '') : '';
        if (warning) layoutWarning = [layoutWarning, warning].filter(Boolean).join(' ');
        results.push(`网页演示 ${layout} · 实测 ${width}×${height}px · ${seconds ? `${steps} 步 ${seconds} 秒` : '静态'} · ${scene.mode}${issue ? `；${issue}` : '，已挂载'}${ink}${warning ? `；${warning}` : ''}`);
      }
      const applied = actions.reduce((n,a)=>n+('items' in a ? a.items.length : 1),0);
      const receipt = applied ? await saveResult(committed.written, committed.unsaved, committed.patches) : undefined;
      if (!live()) return;
      if (applied) notifyChanges();
      if (receipt) results[results.length - 1] += ` · ${receipt}`;
      if (port !== source) return;
      const checkedContrast = actions.some(a => 'items' in a ? a.items.some(item => !item.when && needsContrast(item.style))
        : (a.op === 'style' || a.op === 'theme') && needsContrast(a.style));
      const state = status();
      const warning = [state.memory.warning, layoutWarning].filter(Boolean).join(' ') || undefined;
      port.postMessage({ type: 'done', id: message.id, ...state, results, warning, skipped, applied, issues,
        readingChanges: readingChanges(actions), contrastFixes: checkedContrast && fixes ? fixes : undefined });
    } catch (err) {
      if (port === source) port.postMessage({ type: 'error', id: message.id, error: (err as Error).message.slice(0, 240) });
    }
  }
  const anchors = globalThis.__yezhouAnchors;
  if (anchors) {
    anchors.onRelease = () => {
      if (paused || !program.groups().some(g => g.pending)) return;
      void enqueue(async () => {
        if (!program.reconcile()) return;
        program.refresh(); announce(); port?.postMessage({ type: 'status', ...status() });
      });
    };
    life.signal.addEventListener('abort', () => { delete anchors.onRelease; });
  }
  // 必须先退出旧展示，再根据原节点和标题匹配本机记录；不在普通提取任务里清理页面。
  claimDisplay(end, life.signal);
  watchReading(false);
  void enqueue(reload);
  return {
    end, display, setDisplay, scriptId,
    refresh: () => enqueue(reload),
    ready: () => queue,
    receive: (source: chrome.runtime.Port, message: Parameters<typeof receive>[1]) => enqueue(() => receive(source, message)),
    accepts(id: string) { return live() && scriptId === id; },
    attach(next: chrome.runtime.Port, id: number, menu: boolean, pin: boolean) {
      if (menu && port && !managing) return next.disconnect();
      detach();
      port = next; managing = menu;
      if (!menu) announce();
      next.onDisconnect.addListener(() => { if (next === port) suspend(); });
      void enqueue(async () => {
        if (port === next) next.postMessage({ type: 'ready', id, ...status(), figures: pin && !menu ? program.pin() : undefined });
      });
    },
  };
}

export function enableDomBridge(invalidate: () => void) {
  let page: ReturnType<typeof documentEffects> | undefined;
  function connect(port: chrome.runtime.Port) {
    if (port.name !== 'yezhou:dom' || port.sender?.id !== chrome.runtime.id || window.top !== window) return;
    let bound: typeof page;
    port.onMessage.addListener(message => {
      if (bound) return bound.receive(port, message);
      if (message?.type !== 'enable' || message.expected !== location.href
        || !/^https?:$/.test(location.protocol)) return port.disconnect();
      const { scriptId } = message;
      if (typeof scriptId !== 'string' || !/^js-[a-z0-9]{8,32}$/.test(scriptId)) return port.disconnect();
      if (!page?.accepts(scriptId)) {
        if (message.menu) return port.disconnect();
        page?.end();
        page = documentEffects(message.expected, scriptId, invalidate);
      }
      bound = page;
      bound.attach(port, message.id, !!message.menu, message.pin === true);
    });
  }
  function listen(message: { type?: string; id: string; expected: string; scriptId: string; token: string; paused: boolean },
    sender: chrome.runtime.MessageSender, respond: (applied: boolean) => void) {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === 'script:revoke' && !sender.tab && page && message.id === page.scriptId) page.end();
    if (message?.type !== 'layers:preview' || !sender.url?.startsWith(chrome.runtime.getURL(''))
      || message.expected !== location.href || !page?.accepts(message.scriptId)
      || typeof message.paused !== 'boolean' || typeof message.token !== 'string') return;
    void page.setDisplay(message.token, message.paused).then(respond, () => respond(false));
    return true;
  }
  chrome.runtime.onConnect.addListener(connect);
  chrome.runtime.onMessage.addListener(listen);
  return {
    async restore(href: string, id?: string) {
      if (location.href !== href || window.top !== window) return;
      if (page?.accepts(id ?? page.scriptId)) return page.refresh();
      if (!id || !/^js-[a-z0-9]{8,32}$/.test(id)) return;
      page?.end();
      page = documentEffects(href, id, invalidate);
      await page.ready();
    },
    async hasChanges(id: string, displayOnly = false) {
      const current = page;
      if (!current?.accepts(id)) return;
      await current.ready();
      return current.display(displayOnly);
    },
    dispose() {
      page?.end();
      if (runtimeLive()) {
        chrome.runtime.onConnect.removeListener(connect);
        chrome.runtime.onMessage.removeListener(listen);
      }
    },
  };
}
