import { clean, click, configDocument, delay, disabled, eligible, hover, labelFor, press, reach, safeText, text,
  type ConfigControl, type ConfigField, type ConfigOp } from './configControl';

const groups = '[role="radiogroup" i],[role="tablist" i]';
const toggles = '[role="switch" i],[role="checkbox" i]';
const numeric = '[role="slider" i],[role="spinbutton" i]';
const buttons = 'button[type="button" i],[role="button" i]';
const navigation = `nav,menu,a,[href],[role="link" i],[role="navigation" i],[role="menu" i],[role="menubar" i],[role="toolbar" i],
  [role="combobox" i],[role="listbox" i],[role="option" i],[aria-current],[aria-haspopup],[data-route],[routerlink],[data-href],[data-url],[data-to]`;
const nested = `${navigation},button,textarea,select,[contenteditable],[role="button" i],[role="textbox" i],label[for],${toggles},${numeric}`;
const selected = /(?:^|[\s_-])(?:active|selected|checked)(?:$|\s)/i;
const choiceClass = /(?:^|[\s_-])(?:radio|cards?|choices?|options?|segments?|segmented)(?:$|[\s_-])/i;
const stale = '配置项已变化或暂不可用。';
const invalid = '选项值须与选项原文一致，数值须符合范围和步长。';

function check(el: HTMLElement, alive: () => boolean) {
  if (!alive() || !reach(el) || !alive() || el.closest(navigation)) throw new Error(stale);
}
function request(op: ConfigOp) {
  if (op.action === 'hover') return op.option;
  if (op.action === 'set' && typeof op.value === 'string' && op.value) return op.value;
  throw new Error('此项只支持悬停或按显示值配置。');
}
function safePart(el: HTMLElement) {
  if (!eligible(el) || el.closest(navigation) || el.querySelector(nested)) return false;
  const caption = text(el);
  return !caption || safeText(caption);
}
function state(el: HTMLElement) {
  const value = el.getAttribute('aria-checked') ?? el.getAttribute('aria-selected') ?? el.getAttribute('aria-pressed') ??
    el.dataset.selected ?? el.dataset.state;
  if (value == null) return selected.test(el.className) ? true : undefined;
  if (/^(true|checked|active|selected|on)$/i.test(value)) return true;
  if (/^(false|unchecked|inactive|unselected|off)$/i.test(value)) return false;
  return null;
}

// label 的默认动作可能转发到任意关联控件。仅放行包在当前选项里的隐藏单选框，不取其 value。
function card(el: HTMLElement) {
  if (!(el instanceof HTMLElement) || el.matches(`${toggles},${numeric}`) || !safePart(el)) return;
  const inputs = el.querySelectorAll('input');
  const radio = inputs[0];
  const linked = el.closest('label')?.control;
  if (linked && linked !== radio || el.matches('label[for]') && !linked) return;
  if (radio) {
    if (inputs.length !== 1 || radio.type !== 'radio' || !radio.name || eligible(radio) || !safeText(radio.name)) return;
    const rect = radio.getBoundingClientRect();
    if (!radio.hidden && radio.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && rect.width >= 3 && rect.height >= 3) return;
    if ([radio.id, radio.getAttribute('aria-label'), radio.title].some(s => s && !safeText(s))) return;
  }
  const name = text(el) || clean(el.getAttribute('aria-label'));
  const chosen = radio ? radio.checked : state(el);
  if (!safeText(name) || chosen === null) return;
  return { el, radio, name, chosen, locked: disabled(el) || !!radio && disabled(radio) };
}

function cards(root: HTMLElement): ConfigControl | undefined {
  if (root.matches('html,body,[aria-multiselectable="true" i]') || root.closest(navigation) ||
      /(?:^|[\s_-])(?:nav|navigation|pagination|breadcrumb|menu)(?:$|[\s_-])/i.test(root.className)) return;
  const tabs = root.matches('[role="tablist" i]');
  const role = tabs ? '[role="tab" i]' : '[role="radio" i]';
  const named = root.matches(groups);
  const explicit = named && root.querySelector(role);
  const heading = root.querySelector<HTMLElement>(':scope > legend,:scope > .label,:scope > .group-label');
  // 行内 radiogroup 包块级子项时，容器可能没有可点的中心；始终以各选项判断可见性与命中。
  const nodes = (explicit ? Array.from(root.querySelectorAll<HTMLElement>(role)).filter(el => el.closest(groups) === root)
    : Array.from(root.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el !== heading))
    .filter(el => !el.closest('[hidden],[aria-hidden="true" i],[inert]') && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
  if (nodes.length < 2 || nodes.length > 100 || tabs && (!explicit || nodes.some(el => el.hasAttribute('aria-controls'))) ||
      nodes.some(el => el.matches('input,select,textarea') || el.querySelector(groups))) return;
  const label = text(heading) || labelFor(root) || (!nodes[0].matches('label,[aria-label],[aria-labelledby]') ? labelFor(nodes[0]) : '');
  if (!safeText(label) || /导航|分页|目录|菜单|\b(?:navigation|pagination|menu)\b/i.test(label)) return;
  const items = nodes.map(card);
  if (!items.every(item => !!item) || items.some(item => item.name === label)) return;
  const first = items[0].radio;
  if (first) {
    if (!items.every(i => i.radio && i.radio.name === first.name && i.radio.form === first.form)) return;
    if (Array.from(document.getElementsByName(first.name)).some(n => n instanceof HTMLInputElement && n.type === 'radio' &&
        n.form === first.form && !items.some(i => i.radio === n))) return;
  } else if (items.some(i => i.radio)) return;
  const radio = nodes.every(el => el.matches('[role="radio" i]'));
  const chosen = items.filter(i => i.chosen);
  if (chosen.length > 1 || !chosen.length && !(radio && items.every(i => i.chosen === false) || first)) return;
  if (!explicit && !radio && !first) {
    const marked = choiceClass.test(root.className) || nodes.every(el => choiceClass.test(el.className));
    const pressed = nodes.every(el => el.matches(buttons) && el.hasAttribute('aria-pressed'));
    const labelled = root.matches('[role="group" i],[aria-label],[aria-labelledby],fieldset');
    const tiles = nodes.every(el => el.matches('div,span,li,label') && !el.hasAttribute('role'));
    if (!((pressed && (labelled || marked)) || marked && nodes.every(el => el.matches(buttons)) ||
          tiles && (marked || labelled || nodes.every(el => el.matches('label'))))) return;
  }
  if (new Set(items.map(i => i.name)).size !== items.length) return;
  const options = items.filter(i => !i.locked).map(i => i.name);
  const unavailable = items.filter(i => i.locked).map(i => i.name);
  const field: ConfigField = {label, kind:'radio', control:'cards', current:chosen[0]?.name, options,
    unavailable:unavailable.length ? unavailable : undefined, disabled:!options.length || undefined};
  return {el:root, field, signature:JSON.stringify(items.map(i => [i.el.id, i.el.getAttribute('role'), i.radio?.id, i.radio?.name])),
    act(op, alive) {
      const value = request(op) ?? (chosen[0] && !chosen[0].locked ? chosen[0].name : options[0]);
      const item = items.find(i => i.name === value && !i.locked);
      if (!item) throw new Error(invalid);
      check(item.el, alive);
      const fresh = card(item.el);
      if (!root.contains(item.el) || !fresh || fresh.locked || fresh.name !== value || fresh.radio !== item.radio || fresh.chosen !== item.chosen) throw new Error(stale);
      if (op.action === 'hover') hover(item.el);
      else if (!item.chosen) click(item.el);
    }};
}

function toggle(el: HTMLElement): ConfigControl | undefined {
  if (!(el instanceof HTMLElement) || el.matches('input,select,textarea,[required],[aria-required="true" i]') || !safePart(el) || el.querySelector('input')) return;
  const linked = el.closest('label')?.control;
  if (linked && linked !== el) return;
  const value = state(el);
  const label = el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? labelFor(el) : text(el) || labelFor(el);
  const context = text(el.closest('label'));
  if (typeof value !== 'boolean' || !safeText(label) || context && !safeText(context)) return;
  const options = ['勾选','不勾选'];
  const field: ConfigField = {label, kind:'checkbox', control:'switch', options, current:options[value ? 0 : 1], disabled:disabled(el) || undefined};
  return {el, field, act(op, alive) {
    const target = request(op);
    if (target !== undefined && !options.includes(target)) throw new Error(invalid);
    check(el, alive);
    if (state(el) !== value || !safePart(el)) throw new Error(stale);
    if (op.action === 'hover') hover(el);
    else if (target !== field.current) click(el);
  }};
}

const decimal = /^-?(?:0|[1-9]\d{0,7})(?:\.\d{1,6})?$/;
function sign(el: HTMLElement) {
  const name = text(el) || clean(el.getAttribute('aria-label'));
  if (/^(?:[+＋]|增加|加一|增大|plus|increment|increase)$/i.test(name)) return 1;
  if (/^(?:[-−－]|减少|减一|减小|minus|decrement|decrease)$/i.test(name)) return -1;
  return 0;
}
function pair(root: HTMLElement) {
  const parts = Array.from(root.children).filter((n): n is HTMLElement => n instanceof HTMLElement && n.matches(buttons));
  if (parts.length !== 2 || !parts.every(safePart)) return;
  const plus = parts.find(n => sign(n) === 1), minus = parts.find(n => sign(n) === -1);
  if (!plus || !minus || !eligible(root) || root.querySelector('a,textarea,select,input:not([role="spinbutton" i]),[contenteditable]')) return;
  const values = Array.from(root.children).filter((n): n is HTMLElement => n instanceof HTMLElement && !parts.includes(n) &&
    (n.matches('[role="spinbutton" i]') || decimal.test(text(n))) && eligible(n));
  if (values.length > 1 || !values.length && !root.matches('[role="spinbutton" i]')) return;
  return {root, plus, minus, display:root.matches('[role="spinbutton" i]') ? root : values[0]};
}
type Pair = NonNullable<ReturnType<typeof pair>>;
function bounds(el: HTMLElement, root: HTMLElement) {
  const get = (name: string) => el.getAttribute('aria-value' + name) ?? el.getAttribute(name) ?? el.getAttribute('data-' + name);
  const attr = (name: string) => get(name) ?? root.getAttribute('aria-value' + name) ?? root.getAttribute(name) ?? root.getAttribute('data-' + name) ?? undefined;
  return {min:attr('min'), max:attr('max'), step:attr('step')};
}

// 只向原滑块发事件；不把任意父容器当作轨道，不接受调用方提供的坐标。
function drag(el: HTMLElement, from: number, to: number, vertical: boolean, reverse: boolean, alive: () => boolean) {
  const size = (box: DOMRect) => vertical ? box.height : box.width;
  const box = el.getBoundingClientRect();
  const track = size(box) >= 48 ? el : el.parentElement;
  if (!track || !eligible(track) || track !== el && (!/(?:^|[\s_-])(?:slider|track|rail)(?:$|[\s_-])/i.test(track.className) ||
      track.querySelectorAll('[role="slider" i]').length !== 1 || track.querySelector('button,a,input,select,textarea,[role="button" i]'))) throw new Error(stale);
  const r = track.getBoundingClientRect();
  if (size(r) < 48 || size(r) < 2 * (vertical ? r.width : r.height)) throw new Error(stale);
  const point = (ratio: number) => {
    const d = 1 + (size(r) - 2) * (reverse ? 1 - ratio : ratio);
    return {clientX:vertical ? r.left + r.width/2 : r.left + d, clientY:vertical ? r.top + d : r.top + r.height/2};
  };
  const start = point(from), end = point(to);
  if (!el.contains(document.elementFromPoint(start.clientX, start.clientY)) ||
      !track.contains(document.elementFromPoint(end.clientX, end.clientY))) throw new Error(stale);
  for (const type of ['pointerdown','mousedown','pointermove','mousemove','pointerup','mouseup']) {
    check(el, alive);
    const p = type.endsWith('down') ? start : end;
    if (!track.contains(document.elementFromPoint(p.clientX, p.clientY)) || !safePart(el)) throw new Error(stale);
    const init = {...p, view:window, bubbles:true, composed:true, cancelable:true, buttons:type.endsWith('up') ? 0 : 1};
    el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type,{...init,pointerId:1,pointerType:'mouse',isPrimary:true}) : new MouseEvent(type,init));
  }
}

function numberControl(display: HTMLElement, pair?: Pair): ConfigControl | undefined {
  if (!(display instanceof HTMLElement)) return;
  const slider = display.matches('[role="slider" i]');
  const root = pair?.root ?? display;
  const input = display instanceof HTMLInputElement;
  if (input && (slider || display.type !== 'text' || !display.hasAttribute('aria-valuenow') || display.autocomplete && display.autocomplete !== 'off')) return;
  if (!eligible(display) || display.closest(navigation) || display.matches('textarea,select') ||
      (display !== pair?.root && (!safePart(display) || display.querySelector('input')))) return;
  const label = (display.matches(numeric) && labelFor(display)) || labelFor(root);
  if (pair && (!safeText(text(root)) || pair.plus.closest('label') || pair.minus.closest('label'))) return;
  const read = () => display.getAttribute('aria-valuenow') ?? (input ? '' : text(display));
  const current = read();
  const range = bounds(display,root);
  const {min,max,step} = range;
  if (!safeText(label) || [current,min,max,step].some(s => s !== undefined && (!decimal.test(s) || !safeText(s))) ||
      min && +current < +min || max && +current > +max || step && +step <= 0 || slider && (!min || !max || +max <= +min) ||
      /^\d{4,8}$/.test(current) && (!max || +max >= 1000000)) return;
  const field: ConfigField = {label, kind:'number', control:slider ? 'slider' : 'stepper', current, ...range,
    disabled:disabled(display) || !!pair && disabled(pair.plus) && disabled(pair.minus) || undefined};
  return {el:display.matches(numeric) ? display : root, field, async act(op, alive) {
    const value = request(op);
    if (op.action === 'hover') {
      if (value !== undefined) throw new Error(invalid);
      check(display, alive);
      return hover(display);
    }
    if (!value || !decimal.test(value) || min && +value < +min || max && +value > +max) throw new Error(invalid);
    const delta = +value - +current, unit = +(step || '1');
    const count = Math.round(Math.abs(delta) / unit);
    if (Math.abs(count * unit - Math.abs(delta)) > 1e-7 || count > 40 && !slider) throw new Error(invalid);
    const up = delta > 0;
    const target = pair ? up ? pair.plus : pair.minus : display;
    const vertical = display.getAttribute('aria-orientation') === 'vertical';
    const reverse = vertical || getComputedStyle(display).direction === 'rtl';
    const key = !slider || vertical ? up ? 'ArrowUp' : 'ArrowDown' : up !== reverse ? 'ArrowRight' : 'ArrowLeft';
    const guard = () => {
      check(target, alive);
      if (!root.contains(display) || !eligible(display) || disabled(display) || !root.contains(target) ||
          pair && sign(target) !== (up ? 1 : -1) || JSON.stringify(bounds(display,root)) !== JSON.stringify(range)) throw new Error(stale);
    };
    guard();
    if (read() !== current) throw new Error(stale);
    const slide = () => {
      const ratio = (n: string) => (+n - +min!) / (+max! - +min!);
      drag(display, ratio(current), ratio(value), vertical, reverse, alive);
    };
    if (count > 40) return slide();
    // 每次只走一步，等页面回写。按键未生效时只允许在同一有界滑块上做一次定位拖动。
    for (let i = 1; i <= count; i++) {
      if (pair) click(target); else press(display, key);
      if (i === count && (!slider || read() !== current)) return;
      await delay(slider && i === 1 ? 85 : 40);
      guard();
      const now = read();
      if (slider && i === 1 && now === current) return slide();
      if (!decimal.test(now) || Math.abs(+now - (+current + (up ? 1 : -1) * unit * i)) > 1e-7) throw new Error(stale);
    }
  }};
}

export function groupControls(): ConfigControl[] {
  if (!configDocument()) return [];
  const controls: ConfigControl[] = [];
  const roots = new Set<HTMLElement>(), paired = new Set<HTMLElement>();
  const add = (c?: ConfigControl) => { if (c) controls.push(c); };
  const candidates = `${groups},[role="radio" i],[aria-pressed],[aria-selected="true" i],[data-selected="true" i],input[type="radio" i],
    [data-state="active" i],[data-state="checked" i],[data-state="selected" i],[class*="active" i],[class*="selected" i],[class*="checked" i]`;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(candidates)).slice(0,800)) {
    const root = el.closest<HTMLElement>(groups) || (el.matches('input') ? el.closest('label')?.parentElement : el.parentElement);
    if (root) roots.add(root);
  }
  for (const root of roots) add(cards(root));
  for (const el of document.querySelectorAll<HTMLElement>(toggles)) add(toggle(el));
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(buttons)).slice(0,600)) {
    const root = el.parentElement;
    if (!root || paired.has(root) || root.childElementCount > 8 || sign(el) !== 1) continue;
    const parts = pair(root);
    if (parts) {
      add(numberControl(parts.display,parts));
      paired.add(root);
      paired.add(parts.display);
    }
  }
  for (const el of document.querySelectorAll<HTMLElement>(numeric)) if (!paired.has(el)) add(numberControl(el));
  return controls;
}
