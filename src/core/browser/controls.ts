import type { TabRef } from '@/shared/types';
import type { Playback } from '@/shared/playback';
import { checkActive, checkTab } from './tabs';

export type ControlAction = 'click' | 'hover' | 'play' | 'pause' | 'scroll';
export interface Control {
  ref: string;
  role: string;
  name: string;
  actions: ControlAction[];
  disabled?: boolean;
  inView?: boolean;
  expanded?: boolean;
  pressed?: boolean;
  selected?: boolean;
  playing?: boolean;
  playbackControl?: boolean;
  time?: number;
  duration?: number;
  rate?: number;
  mode?: 'url' | 'blob' | 'live' | 'protected' | 'unknown';
  scope?: 'shadow' | 'frame' | 'frame-shadow';
}
export interface ControlResult {
  items: Control[];
  partial: boolean;
  nextOffset?: number;
  messages?: string[];
  playback?: Playback;
  detail?: {
    rect: { x: number; y: number; width: number; height: number };
    style: { display: string; position: string; visibility: string; opacity: string; pointerEvents: string; fontSize: string };
    hit: boolean;
  };
  applied?: boolean;
  issue?: string;
  scrollY?: number;
  height?: number;
  viewport?: number;
}
interface Command { ref?: string; action?: ControlAction; query?: string; offset?: number; limit?: number; release?: boolean; implicitPlay?: boolean }

// 整个函数在原文档的隔离世界执行。只记录对象身份和本地比较所需的签名，不把编号写进 DOM。
async function inspect(expected: string, scope: string, command: Command): Promise<ControlResult | null> {
  if (window !== window.top || location.href !== expected) return null;
  const { ref, action } = command;
  const reject = (issue: string): ControlResult => ({ items: [], partial: false, issue, ...(action && { applied: false }) });
  const expired = '控件已变化、已隐藏或编号失效。';
  interface Target {
    el: WeakRef<HTMLElement>;
    parent: WeakRef<Node>;
    frame?: WeakRef<HTMLIFrameElement>;
    child?: WeakRef<Document>;
    signature: string;
    state: string;
  }
  interface Table { refs: Map<string, Target>; ids: WeakMap<HTMLElement, string>; until: number; timer: number }
  const key = Symbol.for('yezhou.controlRefs');
  const world = globalThis as typeof globalThis & { [key]?: { next: number; scopes: Map<string, Table> } };
  // 序号在文档内单调递增，跨回合释放、过期和淘汰保持唯一。
  const registry = world[key] ??= { next: 1, scopes: new Map<string, Table>() };
  const { scopes } = registry;
  function drop(id: string) {
    const old = scopes.get(id);
    if (old) { window.clearTimeout(old.timer); scopes.delete(id); }
  }
  const now = Date.now();
  for (const [id, table] of scopes) if (table.until <= now) drop(id);
  if (command.release) { drop(scope); return { items: [], partial: false }; }
  if (action !== undefined && !ref) return reject('缺少本轮的控件编号。');
  if (ref !== undefined && !scopes.get(scope)?.refs.has(ref)) return reject(expired);
  const table: Table = scopes.get(scope) ?? { refs: new Map(), ids: new WeakMap(), until: 0, timer: 0 };
  drop(scope);
  if (scopes.size >= 8) drop(scopes.keys().next().value!);
  const ttl = 10 * 60_000;
  table.until = now + ttl;
  table.timer = window.setTimeout(() => scopes.delete(scope), ttl);
  scopes.set(scope, table);

  const formRoles = ['form', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'listbox', 'option', 'checkbox', 'radio', 'radiogroup', 'switch', 'slider'];
  const privateArea = 'form,[form],fieldset,label,input,textarea,select,option,datalist,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable],[data-yezhou-ignore],[data-yezhou-toolbar],'
    + formRoles.map(role => `[role~="${role}" i]`).join(',');
  const hidden = 'head,script,style,template,noscript,[hidden],[inert],[aria-hidden="true" i]';
  const link = 'a[href],area,[role~="link" i],[download],[target],[ping],[usemap],[ismap],[data-href],[data-url],[data-link],[data-redirect],[data-download],[data-route],[data-to]';
  const forbidden = `${privateArea},${hidden},${link},object,embed,[for],[formaction],[formtarget],[command],[commandfor],[onclick],[role~="alertdialog" i]`;
  const controls = 'button,summary,audio,video,[role="button" i],[role="tab" i]';
  const candidates = `${controls},h1,h2,h3,h4,h5,h6,[role="heading" i],:is(div,span,i,a):is([title],[aria-label],[tabindex],[class*="play" i],[class*="pause" i])`;
  const notices = '[role="status" i],[role="alert" i],[role="tooltip" i],output:not([for]),[aria-live="polite" i]';
  const visibility = { checkOpacity: true, checkVisibilityCSS: true };
  const sensitive = /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f@?#%=\\&]|:\/\/|(?:https?|blob|data|javascript|file|tel|mailto):|www\.|[\w-]+\.[a-z]{2,}\b|[a-z\d_-]{26}|(?:\d[\s-]*){7}|密码|口令|令牌|密钥|私钥|助记词|凭据|验证码|动态码|安全码|身份证|银行卡|手机号|邮箱|签名|token|secret|bearer|credential|cookie|session|pass(?:word|code|phrase|wd)|api[ _-]?key|csrf|signature|authorization|\b(?:otp|pin|cvv|cvc|ssn)\b/iu;
  const dangerous = /[购購]|[买買]入|下[单單]|[订訂][单單]|[结結]算|支付|付款|付[费費]|充值|续费|转账|打赏|订阅|预订|开通|提现|出售|交易|[发發][帖贴文布表送信出]|投稿|分享|转发|回复|评论|举报|关注|收藏|点赞|投票|提交|登[录錄陆出]|[注註][册冊销]|退出|授[权權]|同意|接受|允[许許]|确[认定]|確認|批准|签署|拒绝|隐私|协议|条款|[删刪]除|移除|清空|清除|重置|保存|修改|上传|下[载載]|导出|安装|复制|跳转|打开应用|buy|purchase|cart|(?<!b)order|checkout|pay|billing|transfer|donate|subscribe|deposit|withdraw|sell|post(?!er)|publish|send|submit|share|reply|comment|follow|like|vote|sign(?:in|out|up)|log(?:in|out|on)|register|authorize|consent|agree|accept|allow|confirm|approve|deny|reject|privacy|terms|delete|remove|erase|clear|reset|save|upload|download|export|install|copy|redirect|openapp|^(?:ok|yes|continue|继续|是)$/i;
  const playName = /^(?:(?:开始|继续|重新|点击)?播放(?:视频|音频|音乐|示例|\/暂停)?|暂停(?:播放)?|play(?: video| audio| music|\/pause)?|pause|resume|replay|[▶►⏸])(?:\s*\((?:[a-z ]+|空格键?)\))?$/iu;
  const plain = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const risky = (s: string) => dangerous.test(s.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, ''));
  const unsafe = (s: string) => sensitive.test(s) || (s.includes('/') && !playName.test(s));
  const concealed = (s: CSSStyleDeclaration) => s.visibility === 'hidden' || s.visibility === 'collapse' || s.display === 'none' ||
    parseFloat(s.opacity) < 0.05 || (s.clipPath && s.clipPath !== 'none') || (s.clip && s.clip !== 'auto') ||
    /^(circle|disc|square)$/.test(s.getPropertyValue('-webkit-text-security'));

  // 不追踪 aria 引用，不读取 value、整个容器的 textContent、链接、编辑区或隐藏标签。
  function caption(el: Element, notice = false) {
    const doc = el.ownerDocument;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let text = '', count = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++count > 96 || text.length > 160) return;
      const child = node.nodeType === Node.ELEMENT_NODE ? node as Element : null;
      if (child && (child.matches(`${privateArea},${controls},iframe,object,embed,[onclick]`) || child.shadowRoot || (!notice && child.matches(link)))) return;
      if (child && child.localName !== 'img') continue;
      const parent = child ?? node.parentElement;
      if (!parent || parent.closest(`${hidden},${link}`) || !parent.checkVisibility(visibility) || concealed(doc.defaultView!.getComputedStyle(parent))) continue;
      const part = child ? child.getAttribute('alt') : node.nodeValue;
      if (part && part.length > 256) return;
      if (part) text += ' ' + part;
    }
    if (notice) text = text.replace(/(?:https?:\/\/|www\.)\S+/giu, ' ');
    const value = plain(text);
    if (value.length <= 120 && !unsafe(value)) return value;
  }

  // 每次沿真实父链越过开放的 shadow root，点击前执行遮挡命中测试。
  function context(el: Element) {
    if (!el.isConnected || el.ownerDocument.designMode === 'on') return;
    let disabled = false, shadow = false;
    for (let node: Element | null = el, depth = 0; node && depth < 80; depth++) {
      if (node.matches(forbidden) || (node !== el && node.matches(controls)) || node.assignedSlot) return;
      if (node !== el && concealed(node.ownerDocument.defaultView!.getComputedStyle(node))) return;
      disabled ||= node.matches('[disabled],[aria-disabled="true" i]');
      if (node.parentElement) { node = node.parentElement; continue; }
      const root = node.getRootNode();
      if (root === el.ownerDocument) return { disabled, shadow };
      if ((root as ShadowRoot).mode !== 'open') return;
      shadow = true;
      node = (root as ShadowRoot).host;
    }
  }
  function hit(el: Element, x: number, y: number) {
    let node = el;
    for (let i = 0; i < 16; i++) {
      const root = node.getRootNode() as ShadowRoot | Document;
      const found = root.elementFromPoint?.(x, y);
      if (!found || (node === el ? !node.contains(found) : node !== found)) return false;
      if (!('host' in root)) return true;
      node = root.host;
    }
    return false;
  }
  function box(el: Element, frame?: HTMLIFrameElement) {
    const view = el.ownerDocument.defaultView!;
    const rect = el.getBoundingClientRect(), style = view.getComputedStyle(el);
    if (rect.width < 3 || rect.height < 3 || rect.right + view.scrollX <= 0 || rect.bottom + view.scrollY <= 0 ||
      !el.checkVisibility(visibility) || concealed(style)) return;
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    const right = Math.min(view.innerWidth, rect.right), bottom = Math.min(view.innerHeight, rect.bottom);
    const inView = right - left >= 3 && bottom - top >= 3;
    if (!inView && style.position === 'fixed') return;
    const x = (left + right) / 2, y = (top + bottom) / 2;
    let reachable = inView && style.pointerEvents !== 'none' && hit(el, x, y);
    if (frame && reachable) {
      const outer = frame.getBoundingClientRect();
      reachable = hit(frame, outer.left + frame.clientLeft + x, outer.top + frame.clientTop + y);
    }
    return { rect, style, inView, reachable, x, y };
  }
  function childOf(frame: HTMLIFrameElement) {
    const path = context(frame);
    if (!path || path.disabled || frame.ownerDocument !== document || !box(frame)?.reachable) return;
    try {
      const doc = frame.contentDocument;
      if (doc?.defaultView && (doc.location.origin === location.origin || /^about:(?:blank|srcdoc)$/.test(doc.location.href))) return doc;
    } catch { /* 浏览器不允许访问的嵌入页不读取。 */ }
    return null;
  }
  function describe(el: HTMLElement, frame?: HTMLIFrameElement) {
    if (el.ownerDocument !== (frame ? childOf(frame) : document) || !el.matches(candidates)) return;
    const path = context(el);
    if (!path || el.shadowRoot || el.isContentEditable || el.matches('[aria-labelledby],[href],[popovertarget],[aria-describedby],[draggable="true" i]')) return;
    const tag = el.localName, type = el.getAttribute('type'), role = el.getAttribute('role')?.toLowerCase();
    const media = tag === 'audio' || tag === 'video' ? el as HTMLMediaElement : null;
    const heading = role === 'heading' || (!role && /^h[1-6]$/.test(tag));
    const summary = tag === 'summary';
    if (role && !['button', 'tab', 'heading'].includes(role) && !media) return;
    if (!media && type != null && type.toLowerCase() !== 'button') return;
    if (tag === 'button' && (el as HTMLButtonElement).form) return;
    // 有明确状态的分组选项由核对填写流程负责，不同时列为普通按钮。
    if (!media && !heading && (el.closest('[aria-haspopup="listbox" i],[aria-haspopup="tree" i],.ant-select,.next-select,.next-number-picker,.el-select,.select-trigger,.cascader-trigger') ||
        role==='tab' && el.closest('[role="tablist" i]') && !el.hasAttribute('aria-controls') ||
        el.hasAttribute('aria-pressed') && (el.parentElement?.querySelectorAll(':scope > [aria-pressed]').length ?? 0) > 1)) return;
    if (summary && (el.parentElement?.localName !== 'details' || el.parentElement.firstElementChild !== el)) return;
    const bounds = box(el, frame);
    // audio 没有原生 controls 时常无布局框，隐藏播放器仅报告播放状态。
    const audioOnly = !bounds && tag === 'audio' && !media!.controls;
    if (!bounds && !audioOnly) return;
    const aria = el.getAttribute('aria-label') || '', title = el.getAttribute('title') || '';
    if (aria.length > 120 || title.length > 120) return;
    const text = media ? '' : caption(el);
    if (text == null) return;
    const labels = [plain(aria), text, plain(title)];
    if (labels.some(unsafe)) return;
    const name = (!audioOnly && labels.find(Boolean)) || (media ? tag === 'audio' ? '音频' : '视频' : '');
    if (!/[\p{L}\p{N}]/u.test(name) && !playName.test(name)) return;
    const hints = ['id', 'class', 'name', 'data-action', 'data-command', 'data-testid', 'aria-controls', 'aria-description'].map(k => el.getAttribute(k) ?? '');
    if (hints.some(s => s.length > 256) || (!heading && !media && [...labels, ...hints].some(s => risky(s) || sensitive.test(s)))) return;
    if (!heading && !el.matches(controls) && !playName.test(name)) return;
    const state = (attr: string) => {
      const value = el.getAttribute(attr)?.toLowerCase();
      return value === 'true' ? true : value === 'false' ? false : undefined;
    };
    const item: Control = { ref: '', role: media ? tag : heading ? 'heading' : role || (summary ? 'summary' : 'button'), name,
      actions: [], inView: !!bounds?.inView, disabled: path.disabled || undefined,
      expanded: summary ? el.parentElement!.hasAttribute('open') : state('aria-expanded'), pressed: state('aria-pressed'), selected: state('aria-selected'),
      scope: frame ? path.shadow ? 'frame-shadow' : 'frame' : path.shadow ? 'shadow' : undefined };
    if (!media && !heading && labels.some(label=>playName.test(label))) item.playbackControl = true;
    const sources: string[] = [];
    if (media) {
      // 切源时 currentSrc 可能暂时仍指向旧文件，同时核对 src 声明及直接的 source 子节点。
      sources.push(media.currentSrc, media.src);
      if (media.childElementCount > 32) return;
      for (const child of media.children) if (child.localName === 'source') sources.push((child as HTMLSourceElement).src);
      if (sources.some(s => s.length > 4096 || /^https?:\/\/[^/]*@/i.test(s)) || sources.reduce((n, s) => n + s.length, 0) > 12_000) return;
      const source = media.currentSrc || media.src || sources[2] || '';
      item.mode = media.mediaKeys ? 'protected' : media.srcObject ? 'live' : source.startsWith('blob:') ? 'blob' : /^https?:/.test(source) ? 'url' : 'unknown';
      item.playing = !media.paused && !media.ended;
      if (Number.isFinite(media.currentTime)) item.time = media.currentTime;
      if (Number.isFinite(media.duration)) item.duration = media.duration;
      if (Number.isFinite(media.playbackRate)) item.rate = media.playbackRate;
    }
    if (!path.disabled && bounds) {
      if (bounds.reachable && !heading) {
        if (!media) item.actions.push('click', 'hover');
        else if (item.mode !== 'protected' && item.mode !== 'live') item.actions.push(item.playing ? 'pause' : 'play');
      }
      if (bounds.reachable || !bounds.inView || heading) item.actions.push('scroll');
    }
    // 仅隔离世界内比较，不把来源、属性或页面提供的任意样式带回扩展。
    const signature = JSON.stringify([tag, type, role, labels, hints, item.scope, item.disabled, item.mode, sources, media?.controls, audioOnly]);
    const toggle = JSON.stringify([item.expanded, item.pressed, item.selected]);
    return { item, bounds, signature, toggle };
  }
  type View = NonNullable<ReturnType<typeof describe>>;
  function remember(el: HTMLElement, frame: HTMLIFrameElement | undefined, view: View, applied = false) {
    const previous = table.ids.get(el), old = previous && table.refs.get(previous);
    if (previous && old && old.parent.deref() === el.parentNode && old.signature === view.signature && old.frame?.deref() === frame &&
      (!frame || old.child?.deref() === el.ownerDocument) && (applied || old.state === view.toggle)) {
      old.state = view.toggle;
      view.item.ref = previous;
      return;
    }
    // 重新列举遇到语义变化时发新号，不覆盖等待确认的旧签名。
    if (previous) table.refs.delete(previous);
    if (table.refs.size >= 512) table.refs.delete(table.refs.keys().next().value!);
    view.item.ref = 'e' + registry.next++;
    table.ids.set(el, view.item.ref);
    table.refs.set(view.item.ref, { el: new WeakRef(el), parent: new WeakRef(el.parentNode!),
      frame: frame && new WeakRef(frame), child: frame && new WeakRef(el.ownerDocument), signature: view.signature, state: view.toggle });
  }
  const position = () => ({ playback: globalThis.__yezhouMedia?.playback(true), scrollY: Math.round(window.scrollY), height: document.documentElement.scrollHeight, viewport: window.innerHeight });
  function single(view: View): ControlResult {
    const result: ControlResult = { items: [view.item], partial: false, ...position() };
    if (view.bounds) {
      const { rect, style, reachable } = view.bounds;
      const { display, position, visibility, opacity, pointerEvents, fontSize } = style;
      result.detail = { rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
        style: { display, position, visibility, opacity, pointerEvents, fontSize }, hit: reachable };
    }
    return result;
  }

  if (ref) {
    const saved = table.refs.get(ref)!, el = saved.el.deref(), frame = saved.frame?.deref();
    if (!el || el.parentNode !== saved.parent.deref() || (saved.frame && (!frame || saved.child?.deref() !== el.ownerDocument))) return reject(expired);
    const before = describe(el, frame);
    if (!before || before.signature !== saved.signature || before.toggle !== saved.state) return reject(expired);
    before.item.ref = ref;
    if (action === undefined) return single(before);
    if (document.visibilityState !== 'visible' || !before.item.actions.includes(action)) {
      return { ...single(before), applied: false, issue: '控件当前不可操作。' };
    }
    if (command.implicitPlay) {
      const state = globalThis.__yezhouMedia?.playback(false);
      if (state?.state === 'playing' || state?.detached?.length || state?.partial) return reject('网页正在播放或播放状态不完整，未重播。');
    }
    // 核对至发出调用之间不让出执行权。只调用固定的浏览器原型方法，不读取页面自定义方法。
    let issue: string | undefined;
    try {
      if (action === 'click') HTMLElement.prototype.click.call(el);
      else if (action === 'hover') {
        const view = el.ownerDocument.defaultView!;
        const { x: clientX, y: clientY } = before.bounds!;
        // 仅派发进入和移动，不按键、不点击；同步处理器可能在序列中途替换或遮挡原控件。
        for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
          const pointer = type.startsWith('pointer'), enter = type.endsWith('enter');
          if (pointer && !view.PointerEvent) continue;
          const init = { view, clientX, clientY, bubbles: !enter, cancelable: !enter, composed: !enter };
          const event = pointer
            ? new view.PointerEvent(type, { ...init, pointerType: 'mouse', pointerId: 1, isPrimary: true, button: -1 })
            : new view.MouseEvent(type, init);
          EventTarget.prototype.dispatchEvent.call(el, event);
          if (type === 'mousemove' || document.visibilityState !== 'visible' || location.href !== expected || el.parentNode !== saved.parent.deref()) break;
          const next = describe(el, frame);
          if (next?.signature !== before.signature || !next.item.actions.includes('hover')) break;
        }
      } else if (action === 'scroll') Element.prototype.scrollIntoView.call(el, { behavior: 'instant', block: 'center', inline: 'nearest' });
      else if (action === 'pause') HTMLMediaElement.prototype.pause.call(el);
      else {
        const request = HTMLMediaElement.prototype.play.call(el);
        let timer = 0;
        try {
          issue = await Promise.race([request.then(() => undefined), new Promise<string>(resolve => {
            timer = window.setTimeout(() => resolve('已请求播放，尚未确认播放状态。'), 1500);
          })]);
        } catch { issue = '浏览器或播放器拒绝了播放请求。'; }
        finally { window.clearTimeout(timer); }
      }
    } catch { return reject('浏览器未能执行此操作。'); }
    // applied 记录调用已发出，操作目标固定为原节点。
    try {
      const after = location.href === expected && scopes.get(scope) === table && describe(el, frame);
      if (after) {
        remember(el, frame, after, true);
        return { ...single(after), applied: true, issue };
      }
    } catch { /* 回读异常时保留已发出的操作状态，页面异常仅留在本地。 */ }
    return { items: [], partial: true, applied: true, issue: issue || '操作已发出，暂时读不到原控件的状态。' };
  }

  const result: ControlResult = { items: [], partial: false, ...position() };
  const query = plain(command.query ?? '').toLowerCase();
  const limit = Math.max(1, Math.min(40, Math.floor(command.limit ?? 20)));
  const offset = Math.max(0, Math.floor(command.offset ?? 0));
  const roots: { root: Document | ShadowRoot; frame?: HTMLIFrameElement }[] = [{ root: document }];
  const messages = new Set<string>();
  let index = 0, nodes = 0, checks = 0, frames = 0;
  walk: for (const { root, frame } of roots) {
    const walker = (root.ownerDocument ?? document).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++nodes > 32_000 || roots.length > 256 || checks > 2000) { result.partial = true; break walk; }
      const el = node as HTMLElement;
      if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
      if (el.shadowRoot?.mode === 'open') roots.push({ root: el.shadowRoot, frame });
      if (el.localName === 'iframe') {
        if (frame || ++frames > 12) { result.partial = true; continue; }
        const child = childOf(el as HTMLIFrameElement);
        if (child) roots.push({ root: child, frame: el as HTMLIFrameElement });
        else if (child === null) result.partial = true;
        continue;
      }
      if (messages.size < 6 && el.matches(notices)) {
        checks++;
        if (context(el) && !el.shadowRoot && box(el, frame)?.reachable) {
          const message = caption(el, true);
          if (message) messages.add(message);
        }
      }
      if (result.nextOffset != null || !el.matches(candidates)) continue;
      checks++;
      const view = describe(el, frame);
      if (!view || (query && !view.item.name.toLowerCase().includes(query) && !view.item.role.includes(query))) continue;
      if (index++ < offset) continue;
      if (result.items.length === limit) { result.partial = true; result.nextOffset = index - 1; continue; }
      remember(el, frame, view);
      result.items.push(view.item);
    }
  }
  if (messages.size) result.messages = [...messages];
  return result;
}

export async function pageControls(tab: TabRef, documentId: string, scope: string, command: Command, signal: AbortSignal): Promise<ControlResult> {
  const { ref, action, query, offset, limit, release, implicitPlay } = command;
  if (!documentId || !scope || scope.length > 160) throw new Error('原网页或控件编号缺失。');
  if ((query != null && (typeof query !== 'string' || query.length > 160)) || (ref != null && !/^e[1-9]\d{0,15}$/.test(ref)) ||
    (action != null && !['click', 'hover', 'play', 'pause', 'scroll'].includes(action)) || (offset != null && !Number.isFinite(offset)) || (limit != null && !Number.isFinite(limit))) {
    throw new Error('控件查询或操作参数无效。');
  }
  const check = action ? checkActive : checkTab;
  const live = await check(tab, signal);
  if (implicitPlay && live?.audible) throw new Error('标签页已有声音，未启动其他播放器。');
  let entry: chrome.scripting.InjectionResult<ControlResult | null> | undefined;
  try {
    [entry] = await chrome.scripting.executeScript({ target: { tabId: tab.tabId, documentIds: [documentId] }, world: 'ISOLATED',
      func: inspect, args: [tab.url, scope, { ref, action, query, offset, limit, release, implicitPlay }] });
  } catch {
    signal.throwIfAborted();
    throw new Error(action ? '原网页未返回操作结果。' : '读取原网页控件失败。');
  }
  if (!entry?.result || entry.documentId !== documentId || (entry.frameId != null && entry.frameId !== 0)) {
    throw new Error('未从原网页获取有效的控件状态。');
  }
  try {
    const tabState = await check(tab, signal);
    if (!release && tabState?.audible) entry.result.playback = {...entry.result.playback,audible:true};
  } catch (error) {
    signal.throwIfAborted();
    if (entry.result.applied) return { items: [], partial: true, applied: true, issue: '操作已发出，原网页已变化或不可用。' };
    throw error;
  }
  return entry.result;
}
