import { multiValue } from '@/core/forms/config';
import { associatedLabel, clean, click, configDocument as foreground, delay, disabled, eligible, genericLabel, hover, labelFor, press, reach, safeText, text,
  type ConfigControl, type ConfigField, type ConfigOp } from './configControl';

// 只认选择控件。搜索式组件的 input 可声明弹层归属，但不是动作目标，也不从中取值。
const shell = '.ant-select,.ant-cascader,.el-select,.el-cascader,.next-select,.next-cascader-select,.react-select__control,.v-select,.select-trigger,.cascader-trigger';
const combo = '[role="combobox" i],[aria-haspopup="listbox" i],[aria-haspopup="tree" i]';
const trigger = `${combo},${shell}`;
const button = '.ant-select-selector,.el-select__wrapper,.el-cascader > .el-input,.next-select-inner,.v-field';
const wrapper = '.ant-select-dropdown,.el-select-dropdown,.next-select-menu,.react-select__menu';
const list = `[role="listbox" i],[role="tree" i],[role="menu" i],${wrapper},.ant-cascader-menu,.el-cascader-menu,.next-cascader-menu,.next-menu,.v-list,.select-options`;
const choice = '[role="option" i],[role="treeitem" i],[role="menuitemradio" i],[role="menuitemcheckbox" i],[role="menuitem" i][aria-haspopup],.ant-select-item-option,.ant-cascader-menu-item,.el-select-dropdown__item,.el-cascader-node,.next-menu-item,.next-cascader-menu-item,.react-select__option,.v-list-item,.select-option';
const editor = 'input,textarea,select,option,[contenteditable],[role="textbox" i],[role="searchbox" i]';
const navigation = 'a,label[for],[role="link" i],[data-route],[routerlink],[formaction]';
const interactive = `${navigation},button,[role="button" i],textarea,select,[contenteditable]`;
const changed = '下拉控件或选项已经变化。';
const unclear = '未找到唯一可操作的下拉菜单或选项。';
const nodes = (el: ParentNode, css: string) => Array.from(el.querySelectorAll<HTMLElement>(css)).filter(n => n instanceof HTMLElement);
const tokens = (el: HTMLElement, attr: string) => clean(el.getAttribute(attr)).split(' ').filter(Boolean);
const refs = (el: HTMLElement) => [...tokens(el, 'aria-controls'), ...tokens(el, 'aria-owns')];
function fail(message = unclear): never { throw new Error(message); }

interface Trigger { el: HTMLElement; target: HTMLElement; sources: HTMLElement[]; label: string }
interface Layer { owner: HTMLElement; panel: HTMLElement; name?: string; before?: WeakSet<HTMLElement> }
interface Row { el: HTMLElement; name: string; locked: boolean; selected?: boolean }
// 多列级联的第二列常在首次展开时就已挂载，切换父项只更新这一列的内容。
const cascadeRoot = '.next-cascader-inner,.ant-cascader-menus,.el-cascader-panel';
const cascadeMenu = '.next-cascader-menu,.ant-cascader-menu,.el-cascader-menu';
const expandedRow = '.next-expanded,.ant-cascader-menu-item-active,.el-cascader-node.in-active-path,[aria-expanded="true" i]';
function branch(el: HTMLElement) {
  return el.matches('[aria-haspopup]:not([aria-haspopup="false"]),[aria-expanded],[aria-controls],[aria-owns],.ant-cascader-menu-item-expand,.el-cascader-node:not(.is-leaf)') ||
    !!el.querySelector(`${list},.next-cascader-menu-icon-expand,.next-cascader-menu-icon-loading`);
}
// 仅保留仍在文档中的弹层关系；每次扫描、每次动作都重新核验，不缓存网页选项或值。
const trails = new WeakMap<HTMLElement, Layer[]>();

function identify(el: HTMLElement): Trigger | undefined {
  if (!el.matches(trigger) || el.closest(`${editor},${navigation},${list},${choice}`) || el.parentElement?.closest(trigger) || !eligible(el)) return;
  if (el.querySelector('input[type]:not([type="hidden" i],[type="text" i],[type="search" i]),textarea,select,[contenteditable]')) return;
  // 嵌套 role 位于同一条祖先链时才归为一个组合框。
  const inner = nodes(el, `${combo},${button}`).filter(n => !n.closest(list));
  if (inner.some((n, i) => i && !inner[i - 1].contains(n))) return;
  const sources = [el, ...inner];
  const target = inner.find(n => n.matches(button)) || inner.find(n => !n.matches(editor)) || el;
  if (target.matches(editor) || !eligible(target) || target.querySelector(interactive)) return;
  const labels = sources.map(associatedLabel).filter(Boolean);
  const label = labels[0] || labelFor(el);
  const generic = sources.some(n => genericLabel(clean(n.getAttribute('aria-label'))));
  if (!labels.every(safeText) || !sources.every(n=>!n.getAttribute('aria-label') || safeText(clean(n.getAttribute('aria-label')))) ||
      (label ? !safeText(label) : !generic)) return;
  return { el, target, sources, label };
}
function locked(t: Trigger) {
  return disabled(t.target) || t.sources.some(n => n.matches(':disabled,[aria-disabled="true" i]'));
}
function expanded(t: Trigger) {
  return t.sources.some(n => n.matches('[aria-expanded="true" i],.ant-select-open,.is-expanded,.is-opened,.next-opened,.react-select__control--menu-is-open'));
}
// 内联子菜单的文字不是上一级的名字，单独读出显示区域。
function caption(el: HTMLElement): string {
  if (!el.querySelector(list)) return text(el);
  return clean(Array.from(el.childNodes, n => {
    if (n.nodeType === Node.TEXT_NODE) return n.nodeValue;
    return n instanceof HTMLElement && !n.matches(`${list},${editor}`) && eligible(n) ? caption(n) : '';
  }).join(' '));
}
function displayed(t: Trigger) {
  const value = t.el.querySelector('.ant-select-selection-item,.el-select__selected-item,.next-select-values,.react-select__single-value,.v-select__selection-text');
  return value && text(value) || caption(t.target);
}
function selected(el: HTMLElement) {
  const flag = el.getAttribute('aria-selected') ?? el.getAttribute('aria-checked');
  if (flag === 'true' || flag === 'false') return flag === 'true';
  if (el.matches('.ant-select-item-option-selected,.is-selected,.selected,.next-selected,.react-select__option--is-selected,.v-list-item--active')) return true;
}
// Fusion 把灰显行从无障碍列表中隐藏。仅在标题与屏幕上的纯文字完全一致时，作为不可选项提示。
function disabledCaption(el: HTMLElement) {
  if (!el.matches('.next-menu-item.next-disabled[role="option" i][aria-disabled="true" i][aria-hidden="true" i]') ||
      !safeText(el.title) || el.matches('[hidden],[inert]') || el.querySelector(`${interactive},${editor},[hidden]`)) return '';
  const label=el.querySelector<HTMLElement>('.next-menu-item-text');
  if (!label || label.childElementCount || label.matches('[aria-hidden="true" i]') || !label.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) ||
      clean(label.innerText)!==el.title) return '';
  const box=label.getBoundingClientRect();
  return box.width>=3 && box.height>=3 && el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)) ? el.title : '';
}
function choices(panel: HTMLElement) {
  const all = nodes(panel, choice).filter(el => el.closest(list) === panel && !el.parentElement?.closest(choice)?.closest(list)?.isSameNode(panel));
  const names = new Set<string>(), duplicates = new Set<string>(), found: Row[] = [];
  let partial = !!panel.closest('[aria-busy="true" i]') || !!panel.querySelector('[aria-busy="true" i],.rc-virtual-list,.el-vl__window');
  if (all.length > 500) return { rows: [], partial: true };
  for (const el of all) {
    const inactive=disabledCaption(el);
    const name = inactive || caption(el);
    if (!safeText(name)) { partial = true; continue; }
    if (names.has(name)) duplicates.add(name);
    names.add(name);
    if (inactive) { found.push({el,name,locked:true}); continue; }
    if (!eligible(el) || el.closest(`${navigation},${editor}`) || el.querySelector(`${interactive},${editor}`) || el.matches('[aria-busy="true" i]')) { partial = true; continue; }
    if (Number(el.getAttribute('aria-setsize')) > all.length || el.getAttribute('aria-setsize') === '-1') partial = true;
    const off = disabled(el) || Array.from(el.classList).some(c => c.endsWith('-disabled'));
    found.push({ el, name, locked: off, selected: selected(el) });
  }
  return { rows: found.filter(r => !duplicates.has(r.name)), partial: partial || duplicates.size > 0 };
}

function inventory() {
  // 组件外壳与其内部的 ARIA 列表只计一次。级联的各列是不同的候选面板。
  const visible = nodes(document, list).filter(eligible);
  const panels = visible.filter(p => !visible.some(q => p !== q && p.contains(q) && !q.parentElement?.closest(choice)));
  const columns=new Map<Element,HTMLElement[]>();
  for (const panel of panels) {
    const root=panel.matches(cascadeMenu) && panel.closest(cascadeRoot);
    if (!root) continue;
    if (!columns.has(root)) columns.set(root,[]);
    columns.get(root)!.push(panel);
  }
  const submenus=new Set([...columns.values()].flatMap(group=>group.slice(1)));
  const roots=panels.filter(p=>!submenus.has(p));
  return { panels, roots, columns, owners: nodes(document, '[aria-controls],[aria-owns]') };
}
type Inventory = ReturnType<typeof inventory>;
function controls(el: HTMLElement, panel: HTMLElement) {
  return refs(el).some(id => {
    const box = document.getElementById(id);
    // 虚拟列表常把零高的 ARIA 镜像和可见选项放在同一选择弹层中。
    return box === panel || box?.contains(panel) && !panel.parentElement?.closest(choice) ||
      (panel.matches('.ant-select-dropdown') && box?.matches('[role="listbox" i]') && panel.contains(box));
  });
}
function nextColumn(owner:HTMLElement, inv:Inventory) {
  const menu=owner.closest<HTMLElement>(cascadeMenu), root=menu?.closest(cascadeRoot);
  if (!menu || !root || owner.closest(list)!==menu) return;
  const columns=inv.columns.get(root);
  const index=columns?.indexOf(menu) ?? -1;
  if (!columns || index<0 || !branch(owner) || !owner.matches(expandedRow)) return;
  const expanded=choices(menu).rows.filter(r=>r.el.matches(expandedRow));
  if (expanded.length!==1 || expanded[0].el!==owner || expanded[0].locked) fail();
  return columns[index+1];
}
function link(t: Trigger, owner: HTMLElement, inv: Inventory, before?: WeakSet<HTMLElement>, later: HTMLElement[] = []) {
  const sources = owner === t.el ? t.sources : [owner];
  const column=owner!==t.el && nextColumn(owner,inv);
  const possible = inv.roots.filter(p => !later.includes(p));
  const direct = possible.filter(p => sources.some(s => controls(s, p) || (s.id && tokens(p, 'aria-labelledby').includes(s.id)) ||
    (s.contains(p) && (owner !== t.el || !p.parentElement?.closest(choice)))));
  const declared = new Set(sources.flatMap(refs));
  if (declared.size > 1 || direct.length > 1) fail();
  if (owner!==t.el && owner.closest(cascadeMenu)?.closest(cascadeRoot)) {
    // 已知并排菜单的下一级只能是同一组内、属于该父项的相邻列。
    if (!column) return;
    if (direct.length || declared.size && !controls(owner,column) || before && possible.some(p=>!before.has(p))) fail();
  }
  let panel = column || direct[0];
  if (!panel) {
    // 不依据位置或同名文字认领旧 portal。仅接受本次动作后新增的唯一选择面板。
    if (declared.size || !before) return;
    const added = possible.filter(p => !before.has(p));
    if (added.length > 1) fail();
    if (!added.length) return;
    panel = added[0];
    if (owner === t.el && !expanded(t) && !t.el.matches(shell)) return;
    if (panel.hasAttribute('aria-labelledby') || panel.matches('[role="menu" i]') && !panel.querySelector('[role="option" i],[role="menuitemradio" i],[role="menuitemcheckbox" i]')) return;
  }
  if (inv.owners.some(other => !sources.includes(other) && !t.el.contains(other) && controls(other, panel))) fail();
  if (panel.id && inv.panels.some(p => p !== panel && p.id === panel.id)) fail();
  return panel;
}
function layers(t: Trigger, inv: Inventory): Layer[] {
  const kept: Layer[] = [];
  for (const [index, item] of (trails.get(t.el) || []).entries()) {
    if (!inv.panels.includes(item.panel)) break;
    if (index && !choices(kept[index - 1].panel).rows.some(r => r.el === item.owner && r.name === item.name && !r.locked)) fail();
    const later = trails.get(t.el)!.slice(index + 1).map(s => s.panel);
    if (link(t, item.owner, inv, item.before, later) !== item.panel) fail();
    kept.push(item);
  }
  if (!kept.length) {
    const panel = link(t, t.el, inv);
    if (panel) kept.push({ owner: t.el, panel });
  }
  if (kept.length) trails.set(t.el, kept);
  else trails.delete(t.el);
  return kept;
}
function describe(t: Trigger, inv: Inventory): ConfigField | undefined {
  const value = displayed(t);
  if (value && !safeText(value)) return;
  const field: ConfigField = { label: t.label, kind: 'select', control: 'dropdown', current: value || undefined,
    expanded: expanded(t), disabled: locked(t) || undefined };
  let path: Layer[];
  try { path = layers(t, inv); } catch { return { ...field, partial: true, disabled: true, hint: unclear }; }
  const panel = path.at(-1)?.panel;
  if (panel) {
    field.expanded = true;
    if (path.length > 1) field.path = path.slice(1).map(s => s.name!);
    const { rows, partial } = choices(panel);
    field.options = rows.filter(r => !r.locked).map(r => r.name);
    const branches = rows.filter(r => !r.locked && branch(r.el)).map(r => r.name);
    if (branches.length) field.branches=branches;
    const unavailable = rows.filter(r => r.locked).map(r => r.name);
    if (unavailable.length) field.unavailable = unavailable;
    if (partial) field.partial = true;
    const picked = rows.filter(r => r.selected);
    if (panel.matches('[aria-multiselectable="true" i]') || t.el.matches('.ant-select-multiple,[aria-multiselectable="true" i]')) {
      field.control = 'multi';
      if (!rows.length || rows.some(r => r.selected === undefined || r.locked && r.selected)) field.partial = true;
      field.current = field.partial ? undefined : JSON.stringify(picked.map(r => r.name));
    } else if (!value && picked.length === 1) field.current = picked[0].name;
  } else if (t.el.matches('.ant-select-multiple,[aria-multiselectable="true" i]')) {
    field.control = 'multi';
    const tags = nodes(t.el, '.ant-select-selection-item-content,.el-tag__content,.react-select__multi-value__label').map(text);
    field.current = tags.length && tags.every(safeText) ? JSON.stringify(tags) : undefined;
  }
  return field;
}

function scrollList(panel: HTMLElement, direction: 'up' | 'down') {
  const hosts = [panel, ...nodes(panel, '*')].filter(n => n.clientHeight > 0 && n.scrollHeight > n.clientHeight + 1 &&
    (n === panel || /auto|scroll|overlay/.test(getComputedStyle(n).overflowY)) && n.querySelector(choice));
  if (hosts.length !== 1 || !reach(hosts[0])) fail('未找到唯一可滚动的菜单。');
  const host = hosts[0];
  host.scrollTop += (direction === 'up' ? -1 : 1) * Math.max(1, Math.floor(host.clientHeight * 0.8));
}

async function act(t: Trigger, field: ConfigField, op: ConfigOp, alive: () => boolean) {
  const { el, target } = t, parent = el.parentElement, id = el.id;
  function check() {
    if (!alive() || !foreground() || el.parentElement !== parent || el.id !== id || el.getRootNode() !== document) fail(changed);
    const now = identify(el);
    if (!now || now.label !== t.label || now.target !== target || locked(t) || now.sources.length !== t.sources.length ||
        now.sources.some((s, i) => s !== t.sources[i])) fail(changed);
    const value = displayed(t);
    if (value && !safeText(value)) fail(changed);
  }
  check();
  if (field.disabled || !reach(target)) fail();
  if (op.action === 'set' && (field.control === 'multi' ? !multiValue(op.value || '')?.every(safeText) : !safeText(op.value || ''))) fail();
  if (op.path && (op.path.length > 6 || !op.path.every(safeText)) || op.option && !safeText(op.option)) fail();
  let inv = inventory(), path = layers(t, inv);
  const panel = () => path.at(-1)?.panel;
  const refresh = () => { check(); inv = inventory(); path = layers(t, inv); };
  if (op.action === 'close' || op.action === 'key') {
    const menu = panel();
    if (!menu) { if (op.action === 'close' && !expanded(t)) return; fail(); }
    const key = op.action === 'close' ? 'Escape' : op.key;
    if (!key || key !== 'Escape' && (choices(menu).partial || !choices(menu).rows.length)) fail();
    const focus = document.activeElement;
    // 可搜索选择框的收起事件由已聚焦的输入节点接收。只转发 Escape，不读取或填写搜索文本。
    const search=key==='Escape' && focus instanceof HTMLInputElement && t.sources.includes(focus) &&
      focus.matches('input[role="combobox" i][aria-expanded="true" i]') && !locked(t) && !disabled(focus) && eligible(focus);
    const dest = focus instanceof HTMLElement && (search || menu.contains(focus) && !focus.matches(editor)) ? focus : target;
    press(dest, key);
    if (op.action === 'close') {
      await delay(150);
      refresh();
      if (panel() === menu && expanded(t)) click(target);
      for (let i=0; i<10; i++) {
        await delay(45);
        refresh();
        if (!panel() && !expanded(t)) return;
      }
      fail('页面没有收起这个菜单。');
    }
    return;
  }
  if (op.action === 'scroll') {
    if (op.direction) scrollList(panel() || fail(), op.direction);
    return;
  }
  // 等待 portal 挂载和延迟填充；只在同一个前台文档、原控件、原父选项上恢复。
  async function reveal(row?: Row) {
    const previous = path, before = new WeakSet(inv.panels), owner = row?.el || el;
    hover(row?.el || target);
    for (let i = 0; i < 24; i++) {
      await delay(i < 2 ? 40 : 65);
      check();
      inv = inventory();
      const next = link(t, owner, inv, before);
      if (next && !previous.some(s => s.panel === next)) {
        if (row && (row.el.matches('[aria-busy="true" i]') || row.el.querySelector('.next-cascader-menu-icon-loading'))) continue;
        trails.set(el, [...previous, { owner, name: row?.name, panel: next, before }]);
        path = layers(t, inv);
        if (path.length !== previous.length + 1 || panel() !== next) fail(changed);
        if (choices(next).rows.length && !next.matches('[aria-busy="true" i]')) return;
      } else if (!row && i === 1 && !expanded(t) && op.action !== 'hover') click(target);
      // 默认仅点击展开的 Next 级联也响应右方向键；点击父项可能直接选中，查看时不点。
      else if (row && i===4 && row.el.matches('.next-cascader-menu-item') && branch(row.el) && !row.el.matches(expandedRow)) {
        if (exact(row.name).el!==row.el) fail(changed);
        press(row.el,'ArrowRight');
      }
    }
    refresh();
    if ((op.action === 'set' || row && branch(row.el)) && path.length <= previous.length) fail();
  }
  if (!panel()) { await reveal(); refresh(); }
  else if (op.action === 'hover' && !op.option) hover(target);
  if (op.action === 'open' || op.action === 'hover' && !op.option) return;
  function exact(name: string) {
    const row = choices(panel() || fail()).rows.find(r => r.name === name && !r.locked) || fail();
    if (!reach(row.el)) fail();
    refresh();
    if (!choices(panel() || fail()).rows.some(r => r.el === row.el && r.name === name && !r.locked)) fail(changed);
    return row;
  }
  if (op.path) {
    if (path.slice(1).some((s, i) => s.name !== op.path![i])) fail();
    for (const name of op.path.slice(path.length - 1)) {
      await reveal(exact(name));
      refresh();
    }
  }
  if (op.action === 'hover') { await reveal(exact(op.option!)); check(); return; }
  if (op.action !== 'set') fail();
  const fresh = describe(t, inv);
  if (!fresh || fresh.disabled || fresh.control !== field.control || !fresh.expanded || !panel() ||
      panel()!.closest('[aria-busy="true" i]') || op.path && JSON.stringify(fresh.path || []) !== JSON.stringify(op.path)) fail();
  if (fresh.control === 'dropdown') {
    const row = exact(op.value!);
    if (branch(row.el)) fail();
    click(row.el);
    return;
  }
  // 多选只处理状态可见的完整列表，每次点击后核对选中项，出现差异即停止。
  const desired = multiValue(op.value!) || fail(), current = new Set(multiValue(fresh.current || '') || fail());
  if (fresh.partial || desired.some(s => !fresh.options?.includes(s))) fail();
  for (const name of fresh.options || []) {
    if (desired.includes(name) === current.has(name)) continue;
    click(exact(name).el);
    if (current.has(name)) current.delete(name); else current.add(name);
    await delay(100);
    refresh();
    const after = describe(t, inv), picked = multiValue(after?.current || '');
    if (!after || after.partial || JSON.stringify(after.options) !== JSON.stringify(fresh.options) || !picked ||
        picked.length !== current.size || !picked.every(v => current.has(v))) fail(changed);
  }
}

export function popupControls(): ConfigControl[] {
  if (!foreground()) return [];
  const inv = inventory(), result: ConfigControl[] = [];
  for (const el of nodes(document, trigger).slice(0, 400)) {
    const t = identify(el);
    if (!t) continue;
    const field = describe(t, inv);
    if (!field) continue;
    result.push({ el, field, act: (op, alive) => act(t, field, op, alive) });
  }
  return result;
}
