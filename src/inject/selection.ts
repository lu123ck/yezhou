// 与正文提取器分开，只有用户点击 AI 动作才提交选文。
import style from './selection.css?inline';
import { clampPosition, floatingControls, freePosition } from './floating';
import { CONTEXT_SIDE, MAX_SELECTION, SELECTION_ACTIONS, TRANSLATION_TARGETS, selectionQuote, type SelectionAction, type SelectionPrefs, type SelectionReply, type SelectionOption } from '@/shared/selection';
import type { ModelRef, QuoteContent, TranslationTarget } from '@/shared/types';
import { selectedText } from './selected';
import { installPageSelection } from './pageSelection';
import { watchReading } from './pageAddress';
import { isRestrictedUrl } from '@/core/util/text';

const paths = {
  explain: 'M5 4h14v16H5z M9 9h6 M9 13h4 M9 17h2',
  translate: 'M3 5h12 M9 3v2 M12 5c0 5-4 10-9 12 M5 9c1 2 3 4 6 6 M12 21l5-12 5 12 M14 17h6',
  summarize: 'M4 5h16 M4 10h16 M4 15h10 M4 20h6',
  ask: 'M20 15a3 3 0 0 1-3 3H9l-5 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z M8 9h8 M8 13h5',
  copy: 'M9 8h11v13H9z M15 5V3H4v13h2', close: 'M6 6l12 12 M18 6 6 18',
  back: 'M20 12H4 M11 5l-7 7 7 7', stop: 'M5 5h14v14H5z',
  retry: 'M3 11a9 9 0 1 1 2 7 M3 4v7h7', pin: 'M8 3h8 M9 3v7l-4 4v1h14v-1l-4-4V3 M12 15v6',
  next: 'M6 18 18 6 M6 6h12v12', check: 'm4 12 5 5L20 6', models: 'M6 9l6 6 6-6',
  another: 'M14 4H4v16h16V10M18 1v8M14 5h8',
};
type Icon = keyof typeof paths;
const ship = '<svg class="ship" aria-hidden="true" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#087970"/><path d="M12 17 19 5l8.5 12.5L17 19Z" fill="white"/><path d="m12 17 7-12-2 14Z" fill="#89e6d1"/><path d="m3 14.5 14 3.4-5 7Z" fill="#bbf6e9"/><path d="m12 25 5-7 11-1-5 6Z" fill="white"/><path d="m3 14.5 14 3.4L28 17" fill="none" stroke="#087970"/></svg>';
const icon = (key: Icon) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
const ignore = 'input,textarea,select,option,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[role="textbox"],[role="searchbox"],[contenteditable]:not([contenteditable="false"]),[data-yezhou-ignore]';
const editable = (node: Node | null) => !!(node instanceof Element ? node : node?.parentElement)?.closest(ignore);

const media = matchMedia('(prefers-color-scheme: dark)');
const sheet = new CSSStyleSheet();
sheet.replaceSync(style);
let prefs: SelectionPrefs | undefined;

// 最后一项是最前面的浮窗。用层级而不是反复挂载 DOM，避免拖动时丢失焦点和指针捕获。
const panels: ReturnType<typeof createPanel>[] = [];
function activate(host: HTMLElement) {
  const index = panels.findIndex(p => p.host === host);
  if (index < 0) return;
  if (index !== panels.length - 1) panels.push(...panels.splice(index, 1));
  panels.forEach((p, i) => p.host.style.setProperty('--yz-layer', String(2147483648 - panels.length + i)));
}

function viewport() {
  return { width: document.documentElement.clientWidth, height: innerHeight };
}

function openToolbar(text: string, anchor: DOMRect, edge: DOMRect, context?: QuoteContent['context']) {
  if (!prefs?.enabled) return;
  for (const p of [...panels]) p.outside();
  const next = createPanel(text, anchor, edge, prefs.target, context);
  panels.push(next);
  activate(next.host);
}

function createPanel(text: string, anchor: DOMRect, edge: DOMRect, target: TranslationTarget, context?: QuoteContent['context']) {
  let action: SelectionAction | null = null;
  let override: ModelRef | undefined;
  let options: SelectionOption[] = [];
  let answer = '';
  let pinned = false;
  let position: { x: number; y: number } | null = null;
  let port: chrome.runtime.Port | null = null;
  let frame = 0;
  let partial = false;
  let dragged = false;
  const host = document.createElement('div');
  host.setAttribute('data-yezhou-toolbar', '');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.adoptedStyleSheets = [sheet];
  // 仅固定的图标和按钮使用 HTML。原文、模型名称和结果均写入 textContent。
  const button = (key: Icon, title: string, label = '', hint = title) => `<button type="button" class="${label ? key : 'icon'}" data-cmd="${key}" data-tip="${hint}" aria-label="${title}">${icon(key)}${label}</button>`;
  shadow.innerHTML = `<div class="panel" lang="zh-CN">
    <div class="bar" role="toolbar" aria-label="页舟划词工具">
      <span class="grip" data-tip="拖动工具栏">${ship}</span>${button('explain','解释','解释',context ? '结合选文前后文解释' : '解释所选内容')}${button('translate','翻译','翻译','翻译所选内容')}${button('summarize','总结','总结','提炼选文要点')}
      <span class="rule"></span>${button('copy','复制选文')}${button('ask','引用到侧栏')}${button('close','关闭')}
    </div>
    <div class="sheet" role="dialog" aria-label="页舟划词结果" hidden>
      <div class="head">${button('back','返回划词工具')}${ship}<b aria-description="拖动悬浮窗"></b><select aria-label="翻译目标语言"></select>${button('pin','取消固定')}${button('close','关闭')}</div>
      <button class="model" type="button" data-cmd="models" data-tip="临时切换划词模型" aria-expanded="false"><span></span>${icon('models')}</button>
      <div class="menu" hidden><input type="search" autocomplete="off" aria-label="搜索划词模型" placeholder="搜索模型或供应商"><div class="options"></div><small>切换后仅重做本条。默认模型在「设置 → 通用」中修改。</small></div>
      <div class="excerpt"><div class="quote" dir="auto"></div><button class="context" type="button" data-cmd="context" aria-controls="passage" aria-expanded="false" hidden>含上下文${icon('models')}</button></div>
      <div class="passage" id="passage" dir="auto" tabindex="0" hidden></div>
      <div class="answer" tabindex="0"></div>
      <div class="foot">${button('another','另开划词工具','另开','保留此窗，用同一段选文另开窗口')}<span class="status" role="status"></span>${button('stop','停止生成')}${button('retry','重新生成')}${button('copy','复制结果')}${button('next','侧栏追问','侧栏追问')}</div>
    </div>
  </div><div class="tip" role="tooltip" hidden></div>`;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => shadow.querySelector<T>(selector)!;
  const panel = get('.panel');
  const bar = get('.bar');
  const result = get('.sheet');
  const output = get('.answer');
  const contextButton = get<HTMLButtonElement>('.context');
  const passage = get('.passage');
  function showContext(expand: boolean) {
    passage.hidden = !expand;
    contextButton.setAttribute('aria-expanded', String(expand));
    if (!expand || !context) { passage.replaceChildren(); return; }
    const mark = document.createElement('mark');
    mark.textContent = text;
    passage.replaceChildren(context.before, mark, context.after);
    passage.scrollTop = Math.max(0, mark.offsetTop - passage.clientHeight / 3);
  }
  const status = get('.status');
  const choose = get<HTMLSelectElement>('select');
  for (const [key, title] of Object.entries(TRANSLATION_TARGETS)) choose.add(new Option(title, key));
  const pin = get('[data-cmd=pin]');
  const menu = get('.menu');
  const search = get<HTMLInputElement>('.menu input');
  const cycle = get('.model');
  const controls = floatingControls(panel, get('.tip'), (x, y) => {
    dragged = true;
    move({ x, y });
  });
  function theme() {
    panel.dataset.dark = String(prefs?.theme === 'dark' || (prefs?.theme === 'system' && media.matches));
  }
  function disconnect() {
    const old = port;
    port = null;
    old?.disconnect();
  }
  function hideMenu() {
    menu.hidden = true;
    cycle.setAttribute('aria-expanded', 'false');
    options = [];
    get('.options').replaceChildren();
  }
  function dismiss() {
    const index = panels.findIndex(p => p.host === host);
    if (index < 0) return;
    panels.splice(index, 1);
    cancelAnimationFrame(frame);
    observer.disconnect(); disconnect();
    controls.release(); hideMenu(); host.remove();
    text = answer = output.textContent = get('.quote').textContent = '';
  }
  function setPinned(value: boolean) {
    pinned = value;
    pin.setAttribute('aria-pressed', String(value));
    pin.dataset.tip = value ? '已固定，点击取消固定' : '固定后，点击窗外也会保留结果';
    pin.setAttribute('aria-label', value ? '取消固定' : '固定结果');
  }
  function move(point: { x: number; y: number }) {
    position = clampPosition(point, host.getBoundingClientRect(), viewport());
    host.style.setProperty('--yz-x', `${position.x}px`);
    host.style.setProperty('--yz-y', `${position.y}px`);
  }
  function place() {
    if (host.isConnected && position) move(position);
  }
  function arrange() {
    const box = host.getBoundingClientRect();
    const left = (edge.left + edge.right - box.width) / 2;
    let top = anchor.bottom + 8;
    if (top + box.height > innerHeight - 8 && anchor.top > innerHeight - anchor.bottom) top = anchor.top - 8 - box.height;
    const occupied = panels.filter(p => p.host !== host).map(p => p.host.getBoundingClientRect());
    const point = freePosition({ x: left, y: top }, box, viewport(), occupied);
    panel.dataset.anchor = point.y < anchor.top ? 'above' : 'below';
    move(point);
  }
  const schedulePlace = () => {
    if (!host.isConnected) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(place);
  };
  const observer = new ResizeObserver(schedulePlace);
  function showBar() {
    disconnect(); hideMenu(); controls.clear();
    action = null; answer = '';
    contextButton.hidden = true; showContext(false);
    output.textContent = get('.quote').textContent = '';
    setPinned(false);
    result.hidden = true; bar.hidden = false;
    if (position) move(position);
    else arrange();
  }
  function state(value: 'loading' | 'done' | 'error' | 'stopped', message: string) {
    output.dataset.state = value;
    status.textContent = value === 'loading' ? '生成中…' : value === 'stopped' ? '已停止' : value === 'error' ? '未完成' : message;
    if (value === 'loading' || value === 'error') output.textContent = message;
    if (value === 'stopped' && !answer) output.textContent = '已停止生成。';
    get('[data-cmd=stop]').hidden = value !== 'loading';
    get('[data-cmd=retry]').hidden = !action || value === 'loading' || text.length > MAX_SELECTION;
    get('.foot [data-cmd=copy]').hidden = !answer || value === 'loading';
    schedulePlace();
  }
  function run(next: SelectionAction) {
    disconnect(); hideMenu(); controls.clear();
    const opening = !bar.hidden;
    if (opening) setPinned(true);
    action = next; answer = ''; partial = true;
    bar.hidden = true; result.hidden = false;
    get('.head b').textContent = SELECTION_ACTIONS[next];
    get('.model span').textContent = override?.modelId || '划词模型';
    choose.hidden = next !== 'translate'; choose.value = target;
    get('.quote').textContent = text.slice(0, 220);
    const nearby = next === 'explain' ? context : undefined;
    contextButton.hidden = true; showContext(false);
    output.scrollTop = 0;
    if (text.length > MAX_SELECTION) state('error', '选文超过 12,000 字符。');
    else state('loading', `正在${SELECTION_ACTIONS[next]}…`);
    if (opening && !dragged) arrange();
    if (text.length > MAX_SELECTION) return;
    try {
      const connection = chrome.runtime.connect({ name: 'selection:run' });
      port = connection;
      connection.onMessage.addListener((reply: SelectionReply) => {
        if (connection !== port) return;
        if (reply.type === 'model') {
          get('.model span').textContent = reply.label;
          contextButton.hidden = !reply.withContext || !nearby;
          return;
        }
        if (reply.type === 'delta') {
          if (!answer) { output.textContent = ''; output.dataset.state = 'streaming'; }
          answer += reply.text; output.append(reply.text);
        } else {
          disconnect();
          if (reply.type === 'done') {
            answer = reply.text; partial = reply.truncated;
            if (output.textContent !== answer) output.textContent = answer;
            state('done', reply.truncated ? '达到输出上限' : '');
          } else { answer = ''; state('error', reply.text); }
        }
      });
      connection.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (connection !== port) return;
        port = null; answer = '';
        state('error', '划词连接已中断。');
      });
      connection.postMessage({ action, target, text, model: override, context: nearby });
    } catch { disconnect(); state('error', '划词连接失败。'); }
  }
  function showOptions() {
    const list = get('.options');
    list.replaceChildren();
    const add = (label: string, index: number) => {
      const b = document.createElement('button');
      b.textContent = label; b.dataset.cmd = 'pick'; b.dataset.index = String(index);
      const selected = index < 0 ? !override : override?.providerId === options[index].providerId && override.modelId === options[index].modelId;
      b.setAttribute('aria-pressed', String(selected));
      list.append(b);
    };
    add('使用默认划词模型', -1);
    const q = search.value.trim().toLowerCase();
    for (let i = 0; i < options.length && list.childElementCount <= 100; i++) {
      const label = `${options[i].providerName} · ${options[i].modelId}`;
      if (label.toLowerCase().includes(q)) add(label, i);
    }
    if (list.childElementCount === 1) list.append('没有匹配的模型');
  }
  async function showMenu() {
    if (!menu.hidden) return hideMenu();
    menu.hidden = false; cycle.setAttribute('aria-expanded', 'true');
    search.value = ''; search.focus({ preventScroll: true });
    try {
      const items = await chrome.runtime.sendMessage({ type: 'selection:models' });
      if (menu.hidden || !host.isConnected) return;
      options = items || []; showOptions();
    } catch { get('.options').textContent = '模型列表加载失败。'; }
  }
  search.addEventListener('input', showOptions);
  async function copy(el: HTMLButtonElement, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      el.innerHTML = icon('check');
      setTimeout(() => { el.innerHTML = icon('copy'); }, 1400);
    } catch {
      el.dataset.tip = '请选中文字后按 Ctrl+C';
      if (action) status.textContent = '请按 Ctrl+C 复制';
    }
  }
  async function ask() {
    const quote = selectionQuote(text, action, answer, partial, context);
    try {
      const opened = await chrome.runtime.sendMessage({ type: 'selection:ask', quote });
      if (!host.isConnected) return;
      if (opened) { dismiss(); return; }
    } catch { /* 当前页不支持打开侧栏 */ }
    if (!host.isConnected) return;
    if (!action) { result.hidden = false; bar.hidden = true; setPinned(true); choose.hidden = true; get('.head b').textContent = '页舟'; }
    state('error', '请点击浏览器工具栏中的页舟图标打开侧栏。');
  }
  for (const name of ['pointerdown','pointerup','mouseup','keydown','keyup'] as const) panel.addEventListener(name, e => e.stopPropagation());
  panel.addEventListener('mousedown', e => {
    if ((e.target as Element).closest('button,.grip,.head b')) e.preventDefault();
    e.stopPropagation();
  });
  panel.addEventListener('click', e => {
    e.stopPropagation();
    const el = (e.target as Element).closest('button');
    if (!el || !e.isTrusted || !prefs?.enabled) return;
    const cmd = el.dataset.cmd!;
    if (Object.hasOwn(SELECTION_ACTIONS, cmd)) run(cmd as SelectionAction);
    else if (cmd === 'context') showContext(!!passage.hidden);
    else if (cmd === 'models') void showMenu();
    else if (cmd === 'pick' && action) {
      const item = options[Number(el.dataset.index)];
      override = item ? { providerId: item.providerId, modelId: item.modelId } : undefined;
      run(action);
    } else if (cmd === 'another') {
      setPinned(true);
      const source = host.getBoundingClientRect();
      openToolbar(text, source, source, context);
    } else if (cmd === 'back') showBar();
    else if (cmd === 'close') dismiss();
    else if (cmd === 'copy') void copy(el, action ? answer : text);
    else if (cmd === 'ask' || cmd === 'next') void ask();
    else if (cmd === 'retry' && action) run(action);
    else if (cmd === 'stop') { disconnect(); state('stopped', ''); }
    else if (cmd === 'pin') setPinned(!pinned);
  });
  choose.addEventListener('change', e => {
    if (!e.isTrusted) return;
    target = choose.value as TranslationTarget;
    run('translate');
  });
  document.documentElement.append(host);
  observer.observe(panel);
  theme(); showBar();
  return {
    host, dismiss, theme,
    get isBar() { return !bar.hidden; },
    outside() {
      if (!pinned) dismiss();
      else if (!menu.hidden) hideMenu();
    },
    escape() { if (!menu.hidden) hideMenu(); else dismiss(); },
    resize() { controls.clear(); schedulePlace(); },
  };
}

// 每页只监听一次选区变化；每个结果窗单独保留请求端口、模型、语言和拖动坐标。
function toolbar() {
  let timer = 0;
  let selecting = false;
  let beforeSelection: Range | null = null;
  function cancelPending() {
    clearTimeout(timer); timer = 0;
    selecting = false; beforeSelection = null;
  }
  function closeAll() {
    cancelPending();
    for (const p of [...panels]) p.dismiss();
  }
  function apply(next: SelectionPrefs) {
    prefs = next;
    if (!prefs.enabled) closeAll();
    else for (const p of panels) p.theme();
  }
  function selection() {
    timer = 0;
    if (!prefs?.enabled || selecting || !chrome.runtime?.id) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || editable(sel.anchorNode) || editable(sel.focusNode) || editable(document.activeElement)) return;
    const reading = selectedText(CONTEXT_SIDE);
    if (!reading) return;
    const selected = sel.toString().trim();
    const chosen = sel.getRangeAt(0);
    const anchor = chosen.getBoundingClientRect();
    if (chosen.commonAncestorContainer.getRootNode() !== document || !anchor.width || anchor.bottom < 0 || anchor.top > innerHeight) return;
    const rects = chosen.getClientRects();
    openToolbar(selected, anchor, rects[rects.length - 1] || anchor, reading.context);
  }
  function scheduleSelection() {
    clearTimeout(timer); timer = 0;
    if (!window.getSelection()?.isCollapsed) timer = window.setTimeout(selection, 70);
  }
  document.addEventListener('pointerdown', e => {
    if (!e.isTrusted || !prefs?.enabled) return;
    cancelPending();
    const hit = panels.find(p => p.host === e.target);
    const sel = window.getSelection();
    if (!hit && sel?.rangeCount && !sel.isCollapsed) beforeSelection = sel.getRangeAt(0).cloneRange();
    for (const p of [...panels]) if (p !== hit) p.outside();
    if (hit) { activate(hit.host); return; }
    selecting = e.button === 0 && !editable(e.target as Node);
  }, true);
  document.addEventListener('pointerup', e => {
    if (!e.isTrusted) return;
    const previous = beforeSelection;
    beforeSelection = null;
    const selectedOutside = selecting;
    selecting = false;
    if (!selectedOutside || panels.some(p => p.host === e.target) || e.button !== 0) return;
    // 点击不夺走网页选区的控件时，不把原选区当成一次新的划词。
    const sel = window.getSelection();
    if (previous && sel?.rangeCount) {
      const current = sel.getRangeAt(0);
      if (previous.startContainer === current.startContainer && previous.startOffset === current.startOffset
        && previous.endContainer === current.endContainer && previous.endOffset === current.endOffset) return;
    }
    scheduleSelection();
  }, true);
  document.addEventListener('pointercancel', cancelPending, true);
  document.addEventListener('keydown', e => {
    if (!e.isTrusted || e.key !== 'Escape' || (e.target instanceof Element && e.target.closest('[data-yezhou-button]'))) return;
    if (timer) { cancelPending(); return; }
    if (!e.repeat) panels.at(-1)?.escape();
  }, true);
  document.addEventListener('keyup', e => {
    if (!e.isTrusted || !prefs?.enabled || panels.some(p => p.host === e.target)) return;
    if (e.shiftKey || e.key === 'Shift' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a')) scheduleSelection();
  }, true);
  window.addEventListener('resize', () => { for (const p of panels) p.resize(); }, { passive: true });
  window.addEventListener('blur', () => {
    cancelPending();
    for (const p of [...panels]) if (p.isBar) p.dismiss();
  });
  window.addEventListener('pagehide', closeAll);
  media.addEventListener('change', () => { for (const p of panels) p.theme(); });
  let menu: ReturnType<typeof selectedText> = null;
  let menuTimer = 0;
  function rememberMenu(e: Event) {
    if (!e.isTrusted) return;
    clearTimeout(menuTimer);
    menu = editable(e.target as Node) ? null : selectedText(CONTEXT_SIDE);
    if (menu) menuTimer = window.setTimeout(() => { menu = null; }, 60000);
  }
  // 浏览器右键菜单优先时，事件不会再到达 document。
  if (globalThis.__yezhouNative) globalThis.__yezhouNative.menu = rememberMenu;
  window.addEventListener('contextmenu', rememberMenu, true);
  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg?.type === 'selection:update') apply(msg.prefs);
    if (msg?.type === 'selection:context') {
      const saved = menu;
      menu = null;
      clearTimeout(menuTimer);
      respond(saved && saved.url === location.href && saved.text === msg.text ? saved.context : null);
    }
  });
  void chrome.runtime.sendMessage({ type: 'selection:preferences' }).then(p => { if (p && !prefs) apply(p); }).catch(() => {});
}

if (!isRestrictedUrl(location.href) && document.contentType === 'text/html') {
  installPageSelection();
  toolbar();
  if (window.top === window) watchReading();
}
