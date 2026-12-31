import { MAX_BUTTON_LABEL, groupSummary, type LayoutIssue, type DomCommand, type DomGroup, type Effect } from '@/core/workbench/program';
import { blockIdentity, blockSize, mergeContent } from '@/core/workbench/content';
import { checkCapacity, effectOf, type ItemPage, type SavedGroup, type SavedItem } from '@/core/workbench/layer';
import { createLocator, matchLocators, stillMatches } from './locator';
import { fitBlock, mountBlock, refreshBlocks, unwrap } from './readingBlock';
import { isLayoutStyle, mergeStyle, needsContrast } from '@/core/workbench/dom';
import { createNote, cssKey, declarations, exclude, interactive, nestedControls, protectedRoots } from './domElements';
import { elementQuery, pinFigures, type InlineTarget } from './elementQuery';
import { checkScene, mountScene } from './scene';
import { MAX_SCENES } from '@/core/workbench/scene';
import { createInlineButton } from './inlineButton';
import type { TextAnchor } from './textAnchor';
import { previewSelection } from './previewSelection';
import { issueText } from '@/core/workbench/formatBatch';

interface Entry {
  id: string;
  saved?: SavedItem;
  block?: ReturnType<typeof mountBlock>;
  scene?: ReturnType<typeof mountScene>;
  target: HTMLElement;
  trigger?: HTMLElement;
  effect: Effect;
  active: boolean;
  note?: HTMLElement;
  anchor?: TextAnchor;
  marks?: HTMLElement[];
  widget?: ReturnType<typeof createInlineButton>;
  attached?: () => boolean;
  unmount?: (pause?: boolean) => void;
  selection?: ReturnType<typeof previewSelection>;
  inactive?: boolean;
}
interface Group { entries: Entry[]; waiting: SavedItem[] }
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('');
const hostOf = (e: Entry) => e.scene?.host ?? e.block?.host ?? e.widget?.host ?? e.marks?.[0];
function toSaved(entry: Entry, locate: ReturnType<typeof createLocator>): SavedItem | undefined {
  const { id, effect, target, trigger, anchor } = entry;
  const at = locate(target, anchor);
  if (!at) return;
  const { target: _ref, when, ...data } = effect;
  if (!trigger || !when) return { id, at, effect: data };
  const position = locate(trigger);
  if (position) return { id, at, effect: data, when: { event: when.event, at: position } };
}
interface Original { value: string; priority: string; applied: string; requested: string }
const usable = (el: HTMLElement) => el.isConnected && el.getRootNode() === document && !el.closest(exclude);
const ordinary = (el: HTMLElement) => usable(el) && !el.matches(protectedRoots) && !el.closest(interactive) && !el.querySelector(nestedControls);
function canApply(target: HTMLElement, effect: Effect) {
  // 这里和每次重绘使用同一边界。纯样式不遍历后代，也不会把权限扩展给事件、隐藏或批注。
  return effect.style && !effect.note && !effect.when && !effect.hide && !effect.button ? usable(target) : ordinary(target);
}

function prepareEntry(effect: Effect, resolve: (ref: string) => HTMLElement, anchor?: TextAnchor, id = newId()): Entry {
  const target = resolve(effect.target);
  const trigger = effect.when && resolve(effect.when.trigger);
  if (effect.scene) {
    if (anchor) throw new Error('演示目标为段落 owner 或 img 的 ref。');
    const scene = checkScene(target, effect.scene);
    return { id, target, effect: { ...effect, scene }, active: true };
  }
  if (effect.content) {
    if (anchor) throw new Error('选区的正文块目标为所在段落的 owner。');
    const content = fitBlock(target, mergeContent(undefined, effect.content));
    return { id, target, effect: { ...effect, content }, active: true };
  }
  if (anchor && !effect.button) {
    if (!effect.style || effect.note || trigger) throw new Error('选区 ref 仅用于文本样式或按钮。整段批注或事件的目标为 owner。');
    return { id, target, effect, anchor, active: true };
  }
  if (effect.button) {
    if (anchor && !anchor.valid()) throw new Error('原选区已失效。');
    if (anchor?.buttonIssue) throw new Error(anchor.buttonIssue);
    if (anchor && !effect.button.label && anchor.text.length > MAX_BUTTON_LABEL) {
      effect = {...effect,button:{...effect.button,label:effect.button.info ? '查看介绍' : '确认'}};
    }
    if (!anchor && (!target.matches('p,h1,h2,h3,h4,h5,h6,li,td,th,dt,dd,blockquote,pre,figcaption,div,span,strong,em,code,section,article')
      || !ordinary(target))) throw new Error('按钮位置限于交互控件以外的普通正文或选区。');
    return { id, target, effect, anchor, active: true };
  }
  if (!canApply(target, effect)) throw new Error('页面根节点、主内容区或含控件的容器只支持阅读样式。');
  if (trigger && !ordinary(trigger)) throw new Error('事件触发目标限于局部正文。');
  if (trigger && effect.hide && target.contains(trigger)) throw new Error('触发元素位于要隐藏的区域内。');
  if (effect.note && (target.matches('table,thead,tbody,tfoot,ul,ol,dl')
    || (target instanceof HTMLTableRowElement && !target.cells.length))) throw new Error('批注支持普通内容、列表项或表格行。');
  return { id, target, trigger, effect, active: !trigger };
}

/** 按真实元素叠加改动，不用可能因插入新行而漂移的 nth-child。只还原仍由页舟设置的值。 */
interface PaintHooks {
  before: () => void;
  after: (colors: HTMLElement[]) => void;
  closeScene: (name: string, item: string) => void;
}
function painter(hooks: PaintHooks) {
  const originals = new Map<HTMLElement, Map<string, Original>>();
  const addedStyle = new WeakSet<HTMLElement>();
  const scratch = document.createElement('span').style;
  // 变量简写只能在实际元素上计算。用独立样式表保留它，也避免拆坏网页原有的变量简写。
  const marker = `data-yezhou-style-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
  const marked = new Set<HTMLElement>();
  let sheet: CSSStyleSheet | undefined;
  function expand(next: Map<HTMLElement, Map<string,string>>) {
    const rules: string[] = [];
    const previous = new Set(marked);
    marked.clear();
    for (const [el,values] of next) {
      scratch.cssText = '';
      for (const [key,value] of values) scratch.setProperty(key,value,'important');
      const names = Array.from(scratch);
      if (names.some(k => !scratch.getPropertyValue(k)) || (el.style.length && Array.from(el.style).some(k => !el.style.getPropertyValue(k) && names.includes(k)))) {
        const id = String(rules.length);
        if (el.getAttribute(marker) !== id) el.setAttribute(marker,id);
        previous.delete(el); marked.add(el);
        rules.push(`[${marker}="${id}"]{${declarations(Object.fromEntries(values))}}`);
        values.clear();
      } else {
        values.clear();
        for (const key of names) values.set(key,scratch.getPropertyValue(key));
      }
    }
    for (const el of previous) el.removeAttribute(marker);
    if (rules.length) {
      sheet ??= new CSSStyleSheet();
      sheet.replaceSync(`@layer {${rules.join('')}}`);
      if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets];
    } else if (sheet) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
      sheet = undefined;
    }
  }
  const notes = new Set<Entry>();
  function paint(entries: Entry[]) {
    hooks.before();
    const active = entries.filter(e => !e.inactive && !e.effect.button && !e.effect.content && !e.effect.scene && e.active && canApply(e.target, e.effect) && (!e.trigger || ordinary(e.trigger)));
    const next = new Map<HTMLElement, Map<string, string>>();
    const contrastTargets = new Set<HTMLElement>();
    for (const entry of active) {
      const { effect } = entry;
      const guard = !!effect.style && Object.keys(effect.style).some(isLayoutStyle)
        && (entry.target.matches(protectedRoots) || !!entry.target.querySelector(nestedControls));
      for (const target of entry.marks ?? [entry.target]) {
        if (entry.marks && (!usable(target) || target.querySelector(nestedControls))) continue;
        if (needsContrast(effect.style)) contrastTargets.add(target);
        const values = next.get(target) ?? new Map<string, string>();
        if (effect.hide) values.set('display', 'none');
        for (const [key, value] of Object.entries(effect.style || {})) {
          if (guard && isLayoutStyle(key)) continue;
          const name=cssKey(key);
          values.delete(name); values.set(name,value);
        }
        next.set(target, values);
      }
    }
    const show = new Set(active.filter(e => e.effect.note && next.get(e.target)?.get('display') !== 'none'));
    expand(next);
    for (const [el, saved] of originals) {
      for (const [key, prev] of saved) {
        const ours = el.style.getPropertyValue(key) === prev.applied && el.style.getPropertyPriority(key) === 'important';
        if (ours && next.get(el)?.has(key)) continue;
        if (ours) el.style.setProperty(key, prev.value, prev.priority);
        saved.delete(key);
      }
      if (!saved.size) {
        if (addedStyle.delete(el) && el.getAttribute('style') === '') el.removeAttribute('style');
        originals.delete(el);
      }
    }
    for (const [el, values] of next) {
      if (!values.size) continue;
      if (!originals.has(el) && !el.hasAttribute('style')) addedStyle.add(el);
      const saved = originals.get(el) ?? new Map<string, Original>();
      originals.set(el, saved);
      for (const [key, value] of values) {
        const prev = saved.get(key) ?? { value: el.style.getPropertyValue(key), priority: el.style.getPropertyPriority(key), applied: '', requested: '' };
        if (prev.requested === value) continue;
        el.style.setProperty(key, value, 'important');
        prev.requested = value;
        prev.applied = el.style.getPropertyValue(key);
        saved.set(key, prev);
      }
    }
    for (const e of notes) {
      if (show.has(e)) continue;
      if (e.note) unwrap(e.note);
      notes.delete(e);
    }
    for (const e of show) {
      if (notes.has(e)) continue;
      const el = e.target;
      const note = e.note ??= createNote(e.effect.note!, el);
      if (el instanceof HTMLTableRowElement) el.cells[el.cells.length - 1]?.append(note);
      else if (el.matches('td,th,li,dt,dd')) el.append(note);
      else el.after(note);
      notes.add(e);
    }
    hooks.after([...contrastTargets]);
  }
  return paint;
}

export function createProgram(live: () => boolean, hooks: PaintHooks) {
  let figures: ReturnType<typeof pinFigures> | undefined;
  let snapshot: { scope: string; query: ReturnType<typeof elementQuery>; expires: number } | undefined;
  let timer = 0;
  function release(scope?: string) {
    if (scope && scope !== snapshot?.scope) return;
    clearTimeout(timer); snapshot = undefined;
  }
  function query(scope: string, raw: unknown) {
    if (!scope || typeof scope !== 'string') throw new Error('缺少脚本编号。');
    if (scope !== snapshot?.scope) {
      release();
      snapshot = { scope, query: elementQuery(inlineTargets, figures), expires: Date.now() + 300000 };
      timer = window.setTimeout(() => release(scope), 300000);
    }
    return snapshot.query.query(raw);
  }
  function current(scope?: string) {
    return snapshot && snapshot.scope === scope && snapshot.expires > Date.now() ? snapshot.query : undefined;
  }
  const paint = painter(hooks);
  let groups = new Map<string, Group>();
  const mounted = new Set<Entry>();
  let latest: Entry | undefined;
  function* inlineTargets(): Generator<InlineTarget> {
    if (paused) return;
    for (const [group, { entries }] of groups) {
      for (const [index, entry] of entries.entries()) {
        if (!mounted.has(entry)) continue;
        const { target, widget, anchor, marks, attached, effect } = entry;
        const element = hostOf(entry);
        if (!element || !attached) continue;
        yield { target, element, last: marks?.at(-1), anchor, attached, measure: entry.scene?.measure ?? entry.block?.measure, meta: {
          group, index, id: entry.id, kind: entry.scene ? 'scene' : entry.block ? 'content' : widget ? 'button' : 'mark', latest: entry === latest ? true : undefined,
          key:effect.content?.key, scene: effect.scene, placement: effect.scene?.placement ?? effect.content?.placement,
          button: widget?.details(), style: marks ? effect.style : effect.content?.style,
        } };
      }
    }
  }
  function syncInline(entries: Entry[]) {
    // 在同段追加新节点以前先挂载选文，避免自己的正文块改变选文的相邻节点。
    const next = new Set([...entries.filter(e => e.anchor), ...entries.filter(e => e.effect.button || e.effect.content || e.effect.scene)]);
    for (const entry of mounted) if ((entry.block || entry.scene) && !next.has(entry)) {
      entry.unmount?.(); mounted.delete(entry);
    }
    // 新组挂载成功后才撤去旧组，避免失败时丢掉原选文。
    for (const entry of next) {
      if (mounted.has(entry)) continue;
      const { target, effect } = entry;
      // 先前的选文可能已被同段前一项重新切分。只在挂载时解析，不使用脚本传入的旧 ref。
      if (entry.selection) {
        const restored = entry.selection();
        if (!restored) { entry.inactive = true; entry.marks = undefined; continue; }
        entry.anchor = restored;
      } else if (entry.anchor?.valid()) entry.selection = previewSelection(entry.anchor);
      const { anchor } = entry;
      if (effect.scene) {
        const scene = entry.scene = mountScene(target, effect.scene, () => {
          if (!live() || paused || !mounted.has(entry) || !entry.attached?.()) return;
          for (const [name, g] of groups) if (g.entries.includes(entry)) hooks.closeScene(name, entry.id);
        });
        entry.attached = scene.attached;
        entry.unmount = scene.dispose;
        mounted.add(entry);
        continue;
      }
      if (effect.content) {
        const block = entry.block = mountBlock(target, mergeContent(undefined, effect.content), true);
        entry.attached = block.attached;
        entry.unmount = block.dispose;
        mounted.add(entry);
        continue;
      }
      const owner = target.parentNode;
      const sameOwner = () => usable(target) && target.parentNode === owner && !target.closest(interactive);
      if (anchor && !effect.button) {
        const { spans, attached, undo } = anchor.mark();
        entry.marks = spans;
        entry.attached = () => usable(target) && target.parentNode === owner && attached() && spans.every(el => usable(el) && target.contains(el)
          && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
        entry.unmount = undo;
        mounted.add(entry);
        continue;
      }
      const button = effect.button!;
      const label = button.label ?? anchor?.text ?? (button.info ? '查看介绍' : '确认');
      let attached: () => boolean;
      const widget = entry.widget ?? createInlineButton({ ...button, label }, anchor?.paintTarget ?? target,
        (): boolean => live() && !paused && mounted.has(entry) && !!entry.attached?.());
      try {
        let undo: (() => void) | undefined;
        if (anchor) {
          ({ attached, undo } = anchor.mount(widget.host));
        } else {
          if (target.matches('td,th,li,dt,dd')) target.append(widget.host);
          else target.after(widget.host);
          const parent = widget.host.parentElement;
          attached = () => widget.host.parentElement === parent && !target.querySelector(nestedControls);
        }
        entry.widget = widget;
        entry.attached = () => sameOwner() && attached() && widget.host.getRootNode() === document
          && !!widget.host.parentElement && !widget.host.parentElement.closest(`${exclude},${interactive}`)
          && (!anchor || target.contains(widget.host));
        entry.unmount = pause => {
          undo?.();
          if (pause) unwrap(widget.host);
          else { widget.dispose(); entry.widget = undefined; }
        };
        mounted.add(entry);
      } catch (err) { widget.dispose(); throw err; }
    }
    for (const entry of mounted) if (!next.has(entry)) {
      entry.unmount?.(); mounted.delete(entry);
    }
  }
  let listeners = new AbortController();
  function install(next: Map<string, Group>) {
    const entries = [...next.values()].flatMap(g => g.entries.filter(e => !e.inactive));
    const byTrigger = new Map<HTMLElement, Entry[]>();
    for (const e of entries) if (e.trigger) {
      const related = byTrigger.get(e.trigger) ?? [];
      related.push(e); byTrigger.set(e.trigger, related);
    }
    syncInline(entries);
    listeners.abort(); listeners = new AbortController();
    for (const [trigger, related] of byTrigger) {
      const handle = (event: MouseEvent) => {
        if (!event.isTrusted || !live() || !ordinary(trigger)) return;
        if (event.target instanceof Element && event.target.closest(`${exclude},${interactive}`)) return;
        const hover = event.type === 'mouseenter' || event.type === 'mouseleave';
        for (const e of related) {
          if (e.effect.when?.event !== (hover ? 'hover' : event.type)) continue;
          e.active = hover ? event.type === 'mouseenter' : !e.active;
        }
        paint(entries);
      };
      const types = new Set(related.flatMap(e => e.effect.when!.event === 'hover' ? ['mouseenter','mouseleave'] : [e.effect.when!.event]));
      for (const type of types) trigger.addEventListener(type, handle as EventListener, { passive: true, signal: listeners.signal });
    }
    paint(entries);
    groups = next;
  }
  // 跨组按原文节点和完整正文去重，同组更新时跳过原组。
  function existingBlocks(next: Map<string, Group>, except?: string) {
    const index = new Map<HTMLElement, Set<string>>();
    for (const [name, group] of next) if (name !== except) {
      for (const e of group.entries) {
        const text = e.effect.content && blockIdentity(e.effect.content);
        if (!text || e.inactive) continue;
        let known = index.get(e.target);
        if (!known) index.set(e.target, known = new Set());
        known.add(text);
      }
    }
    return index;
  }
  function limits(next: Map<string, Group>) {
    let ordinary = 0, blocks = 0, chars = 0, scenes = 0;
    const layouts = new Map<HTMLElement, boolean>();
    const covers = new Set<HTMLElement>();
    for (const g of next.values()) {
      for (const { effect, target } of g.entries) {
        if (effect.scene) {
          scenes++;
          if (effect.scene.placement === 'overlay' || effect.scene.placement === 'replace') {
            if (covers.has(target)) throw new Error('此处已有演示。');
            covers.add(target);
          }
        }
        if (!effect.content) { ordinary++; continue; }
        const { placement } = effect.content;
        const exclusive = placement === 'beside' || placement === 'replace';
        if (layouts.has(target) && (exclusive || layouts.get(target))) throw new Error('左右对照或替换需要独占这一段。');
        layouts.set(target, exclusive);
        blocks++; chars += blockSize(effect.content);
      }
      for (const item of g.waiting) {
        if (item.effect.scene) scenes++;
        if (!item.effect.content) ordinary++;
        else { blocks++; chars += blockSize(item.effect.content); }
      }
    }
    for (const g of next.values()) for (const e of g.entries) {
      if (e.anchor && layouts.get(e.target)) throw new Error('这一段有原位选文改动，仅支持上下排版。');
      if (covers.has(e.target) && (e.anchor || e.effect.content || e.effect.hide || e.effect.button)) throw new Error('演示位置与选文、正文块、隐藏操作或按钮冲突。');
    }
    if (scenes > MAX_SCENES) throw new Error(`本页最多保留 ${MAX_SCENES} 个演示。`);
    checkCapacity(next.size, ordinary, blocks, chars);
  }
  let paused = false;
  function apply(next: Map<string, Group>) {
    if (paused) groups = next;
    else install(next);
  }
  function prepare(scope: string | undefined, actions: DomCommand[], issues: LayoutIssue[] = [], positions = new Map<object,number>()) {
    const next = new Map(groups);
    // 同一标题可控制几百个元素，仅在本次同步预检中复用身份核对结果。
    const lookup = current(scope);
    const checked = new Map<string, HTMLElement>();
    function checkedElement(ref: string) {
      if (!lookup) throw new Error('查询已失效。');
      const el = checked.get(ref) ?? lookup.resolve(ref);
      checked.set(ref, el);
      return el;
    }
    const edits = new Map<Entry, Effect>();
    const touched: Entry[] = [];
    const writes = new Map<string, Entry[]>();
    const patches = new Map<string, Effect>();
    const duplicates = new Map<string,number>();
    const locate = createLocator();
    let changed = false, selected = false;
    const replaced = new Set(actions.filter(a=>a.op==='remove' && !a.item).map(a=>'name' in a ? a.name : ''));
    const layouts = new Map<HTMLElement,Set<Entry>>();
    const marked = new Set<HTMLElement>(), covers = new Set<HTMLElement>(), occupied = new Set<HTMLElement>();
    for (const a of actions) if ('items' in a) for (const i of a.items) {
      const anchor=lookup?.anchors.get(i.target);
      if (anchor) marked.add(anchor.container);
    }
    const record = (e:Entry) => {
      if (e.anchor) marked.add(e.target);
      if (e.effect.scene?.placement==='overlay' || e.effect.scene?.placement==='replace') covers.add(e.target);
      if (e.anchor || e.effect.button || e.effect.hide || e.effect.content) occupied.add(e.target);
      if (!e.effect.content) return;
      if (!layouts.has(e.target)) layouts.set(e.target,new Set());
      layouts.get(e.target)!.add(e);
    };
    if (!actions.some(a=>a.op==='restore' && !a.selector)) for (const [name,g] of next) {
      if (!replaced.has(name)) for (const e of g.entries) record(e);
    }
    const pair = (e:Entry) => ['beside','replace'].includes(e.effect.content?.placement ?? '');
    function problem(item:Effect, reason:string, adjusted = false) {
      issues.push({at:positions.get(item) ?? 0,reason,tag:lookup?.refs.get(item.target)?.el.localName,...(adjusted && {adjusted:true})});
    }
    function adapt(entry:Entry, item:Effect, old?:Entry) {
      const {target,effect}=entry;
      if (effect.scene?.placement==='overlay' || effect.scene?.placement==='replace') {
        if (occupied.has(target) || (covers.has(target) && !old?.effect.scene)) throw new Error('演示位置已占用。');
      } else if (covers.has(target) && (entry.anchor || effect.button || effect.content || effect.hide)) throw new Error('此处已有覆盖演示。');
      const already=layouts.get(target);
      if (already && (effect.content || entry.anchor) && [...already].some(e=>e!==old && pair(e))) {
        throw new Error('此位置已使用独占的并排或替换布局。');
      }
      if (effect.content) {
        if (pair(entry) && (marked.has(target) || (already && already.size > (old && already.has(old) ? 1 : 0)))) {
          effect.content = {...effect.content, placement:'after'};
        }
        if (item.content?.placement && item.content.placement !== effect.content.placement) {
          problem(item, `已使用 ${effect.content.placement}，保留原文和现有控件。`,true);
        }
        if (old) already?.delete(old);
      }
      if (effect.style && !entry.anchor && (target.matches(protectedRoots) || target.querySelector(nestedControls))) {
        const keys = Object.keys(effect.style).filter(isLayoutStyle);
        if (keys.length) {
          const style = Object.fromEntries(Object.entries(effect.style).filter(([k])=>!isLayoutStyle(k)));
          if (!Object.keys(style).length) throw new Error('页面根节点或含控件的容器保留原布局。');
          entry.effect = {...effect,style};
          item.style = style;
          problem(item,`已保留控件容器的布局：${keys.slice(0,5).join('、')}。`,true);
        }
      }
      record(entry);
    }
    function register(name:string,entry:Entry) {
      const updates = writes.get(name) ?? [];
      updates.push(entry); writes.set(name,updates);
      if (entry.anchor || entry.effect.button || entry.effect.content || entry.effect.scene) touched.push(entry);
    }
    for (const action of actions) {
      if (action.op === 'update') {
        const accepted:Effect[]=[];
        for (const item of action.items) {
          try {
            const object = lookup?.objects.get(item.target);
            const entry = object && groups.get(object.meta.group)?.entries[object.meta.index];
            if (!object || !entry || !mounted.has(entry) || object.element !== hostOf(entry)
              || checkedElement(item.target) !== entry.target) throw new Error('原按钮或标记已失效。');
            const { group, index } = object.meta;
            let current = entry;
            if (item.content || item.scene) {
              const patch = item.scene ? { scene: { ...entry.effect.scene, ...item.scene } } : { content: mergeContent(entry.effect.content, item.content!) };
              current = prepareEntry({ target: item.target, ...patch }, checkedElement, undefined, entry.id);
              if (item.content?.text && existingBlocks(next, group).get(entry.target)?.has(blockIdentity(current.effect.content!))) {
                throw new Error('这段原文下已有相同内容，已保留原有正文。');
              }
              current.saved = entry.saved ?? toSaved(current, locate);
              adapt(current,item,entry);
              const g = next.get(group)!;
              if (g === groups.get(group)) next.set(group, { ...g, entries: g.entries.slice() });
              next.get(group)!.entries[index] = current;
              changed = true;
            } else edits.set(entry, item);
            patches.set(entry.id, item.content?.placement ? {...item,content:{...item.content,placement:current.effect.content?.placement}} : item);
            register(group,current);accepted.push(item);
          } catch(err) { problem(item,issueText(err)); }
        }
        action.items=accepted;
        continue;
      }
      if (action.op === 'batch') {
        const prior=next.get(action.name);
        const known=action.items.some(i=>i.content) ? existingBlocks(next,action.name) : undefined;
        const incremental=!!known || !!prior?.entries.some(e=>e.effect.content) || !!prior?.waiting.some(e=>e.effect.content);
        const entries=incremental && prior ? prior.entries.slice() : [];
        const index=new Map<HTMLElement,Map<string,number>>();
        function remember(e:Entry,i:number) {
          if (!e.effect.content) return;
          if (!index.has(e.target)) index.set(e.target,new Map());
          index.get(e.target)!.set(e.effect.content.key ?? '',i);
        }
        entries.forEach(remember);
        const accepted:Effect[]=[];
        for (const item of action.items) {
          try {
            if (item.when && lookup?.anchors.has(item.when.trigger)) throw new Error('选区所在段落的触发元素为 owner。');
            const target=checkedElement(item.target);
            if (item.content && known?.get(target)?.has(blockIdentity(item.content))) {
              duplicates.set(action.name,(duplicates.get(action.name) ?? 0)+1);continue;
            }
            const anchor=lookup?.anchors.get(item.target);
            if (anchor && selected) throw new Error('同一选区已提交过原位改动。');
            const i=item.content ? index.get(target)?.get(item.content.key ?? '') : undefined;
            const old=i===undefined ? undefined : entries[i];
            const update=old ? {...item,content:mergeContent(old.effect.content,item.content!)} : item;
            const e=prepareEntry(update,checkedElement,anchor,old?.id);
            e.saved=toSaved(e,locate);
            adapt(e,item,old);
            if (anchor) selected=true;
            if (i!==undefined) {
              entries[i]=e;
              patches.set(e.id, item.content?.placement ? {...item,content:{...item.content,placement:e.effect.content?.placement}} : item);
            } else { remember(e,entries.length);entries.push(e); }
            register(action.name,e);accepted.push(item);
          } catch(err) { problem(item,issueText(err)); }
        }
        action.items=accepted;
        if (!accepted.length) continue;
        next.set(action.name,{entries,waiting:incremental ? prior?.waiting ?? [] : []});
      } else if (action.op === 'remove') {
        const g = next.get(action.name);
        if (!g) throw new Error(`没有名为「${action.name}」的操作组。`);
        if (!action.item) next.delete(action.name);
        else {
          const entries = g.entries.filter(e => e.id !== action.item), waiting = g.waiting.filter(i => i.id !== action.item);
          if (entries.length === g.entries.length && waiting.length === g.waiting.length) throw new Error('没有找到要撤销的这一项。');
          if (entries.length || waiting.length) next.set(action.name, { entries, waiting });
          else next.delete(action.name);
        }
      } else if (action.op === 'restore' && !action.selector) next.clear();
      else continue;
      changed = true;
    }
    limits(next);
    return () => {
      const previous = groups;
      const previousStyles = new Map<Entry, Effect['style']>();
      for (const [entry, patch] of edits) if (patch.style) {
        previousStyles.set(entry, entry.effect.style);
        entry.effect.style = mergeStyle(entry.effect.style,patch.style);
      }
      // 先完成可能失败的挂载与样式更新；单纯编辑介绍不重建按钮、不重绑监听器。
      const repaint = changed || !!previousStyles.size;
      if (repaint) {
        try {
          apply(next);
          for (const entry of touched) if (entry.scene) {
            const {issue} = entry.scene.measure();
            if (issue) throw new Error(issue);
          }
        } catch (err) {
          for (const [entry, original] of previousStyles) entry.effect.style = original;
          apply(previous);
          throw err;
        }
      }
      for (const [entry, patch] of edits) if (patch.button) entry.effect.button = entry.widget!.update(patch.button);
      if (touched.length) latest = touched.length === 1 ? touched[0] : undefined;
      if (latest && !mounted.has(latest)) latest = undefined;
      const written = new Map<string, SavedItem[]>();
      let unsaved = 0;
      for (const [name, entries] of writes) {
        const items: SavedItem[] = [];
        for (const entry of entries) {
          if (!entry.saved) { unsaved++; continue; }
          const { target: _ref, when: _when, ...effect } = entry.effect;
          entry.saved = { ...entry.saved, effect };
          items.push(entry.saved);
        }
        written.set(name, items);
      }
      return { repaint, written, unsaved, patches, duplicates, blocks: touched.flatMap(e => e.block ?? []), scenes: touched.flatMap(e => e.scene ?? []) };
    };
  }
  // 新文档中重新核对位置。查不到的保留在原组，等待延迟加载；不向脚本提供未挂载对象的 ref。
  function related(dirty: Set<Node>, branches: Set<Element>) {
    for (const group of groups.values()) {
      if (group.waiting.length) return true;
      for (const e of group.entries) {
        if (e.scene || (e.block && !e.block.attached()) || dirty.has(e.target) || !e.target.isConnected) return true;
        for (let p: Element | null = e.target; p; p = p.parentElement) if (branches.has(p)) return true;
      }
    }
    return false;
  }
  function reconcile(dirty?: Set<Node>) {
    if (paused) return false;
    const next = new Map<string, Group>();
    let changed = false;
    const pending: SavedItem[] = [];
    for (const [name, group] of groups) {
      const entries: Entry[] = [], waiting = [...group.waiting];
      for (const e of group.entries) {
        if (e.inactive) { entries.push(e); continue; }
        // 选区和按钮绑定原节点，只有可重定位的条目才按保存的位置重新匹配。
        const at = !e.anchor && !e.widget && !e.effect.hide && e.saved?.at;
        const stale = (e.scene && !e.scene.attached()) || (e.block && !e.block.attached()) || (at && ((!e.block && !usable(e.target)) || (dirty?.has(e.target)
          && e.target.checkVisibility() && !stillMatches(e.target, at))));
        if (!stale) { entries.push(e); continue; }
        if (e.saved) waiting.push(e.saved);
        changed = true;
      }
      if (!entries.length && !waiting.length) continue;
      pending.push(...waiting);
      next.set(name, { entries, waiting });
    }
    if (changed) apply(next);
    if (!pending.length) return changed;
    const found = matchLocators(pending.flatMap(i => i.when ? [i.at, i.when.at] : [i.at]));
    const restored = new Map<string, Group>();
    const visibleText = existingBlocks(next);
    // 重新授权后，用户可能已在未恢复的正文上重新划词。优先保留提问时的精确选区。
    const pinned = globalThis.__yezhouAnchors?.pinned?.();
    let count = 0;
    for (const [name, group] of next) {
      const entries = [...group.entries], waiting: SavedItem[] = [];
      const occupied = new Map<HTMLElement,Set<string>>();
      function mark(target:HTMLElement,key = '') {
        if (!occupied.has(target)) occupied.set(target,new Set());
        occupied.get(target)!.add(key);
      }
      for (const e of entries) if (e.effect.content) mark(e.target,e.effect.content.key);
      for (const item of group.waiting) {
        const match = found.get(item.at), trigger = item.when && found.get(item.when.at);
        if (!match || (item.when && !trigger) || (item.at.range && !match.anchor) || (item.effect.content && occupied.get(match.target)?.has(item.effect.content.key ?? ''))
          || (pinned && (match.target.contains(pinned) || pinned.contains(match.target)))) { waiting.push(item); continue; }
        try {
          const entry = prepareEntry(effectOf(item), key => key === 'trigger' ? trigger!.target : match.target, match.anchor, item.id);
          entry.saved = item;
          if (entry.effect.content) {
            const text = blockIdentity(entry.effect.content);
            const known = visibleText.get(entry.target) ?? new Set<string>();
            if (known.has(text)) { waiting.push(item); continue; }
            known.add(text); visibleText.set(entry.target, known);
            mark(entry.target,entry.effect.content.key);
          }
          entries.push(entry);
          count++;
        } catch { waiting.push(item); }
      }
      restored.set(name, { entries, waiting });
    }
    if (!count) return changed;
    const previous = groups;
    try { limits(restored); install(restored); }
    catch { install(previous); return changed; }
    return true;
  }
  function load(saved: SavedGroup[], pause = false) {
    release(); latest = undefined;
    install(new Map());
    paused = pause;
    groups = new Map(saved.map(g => [g.name, { entries: [], waiting: g.items.slice() }]));
    if (!paused) reconcile();
  }
  function preview(pause: boolean) {
    if (pause === paused) return;
    release();
    if (pause) {
      // 暂停不是从磁盘重新加载。保留本次的分组、顺序、临时效果和按钮状态；
      // 后挂载的内层选文先撤下，再拆外层，避免丢失空文本还原点。
      listeners.abort();
      for (const entry of [...mounted].reverse()) entry.unmount?.(true);
      mounted.clear(); paint([]);
      paused = true;
      return;
    }
    const next = new Map<string, Group>();
    for (const [name, group] of groups) {
      const entries: Entry[] = [], waiting = [...group.waiting];
      for (const e of group.entries) {
        const { target, effect, saved, trigger } = e;
        // 可重定位的正文需重新比对原文；按钮和划词始终只认原节点。
        if (saved && !e.anchor && (!stillMatches(target, saved.at)
          || (saved.when && (!trigger || !stillMatches(trigger, saved.when.at))))) {
          if (effect.button) { e.inactive = true; entries.push(e); }
          else waiting.push(saved);
          continue;
        }
        try {
          if (!e.anchor) e.effect = prepareEntry(effect, ref => ref === effect.target ? target : trigger!, undefined, e.id).effect;
          e.inactive = false;
        } catch { e.inactive = true; }
        entries.push(e);
      }
      next.set(name, { entries, waiting });
    }
    paused = false;
    try { install(next); reconcile(); }
    catch (error) { preview(true); throw error; }
  }
  function details(name: string, offset: number): ItemPage {
    const g = groups.get(name);
    if (!g || !Number.isInteger(offset) || offset < 0) throw new Error('改动分组或列表偏移无效。');
    const all = [...g.entries, ...g.waiting];
    const items = all.slice(offset, offset + 10).map(e => {
      const f = e.effect;
      const label = f.scene?.title || f.content?.text || f.button?.title || f.button?.label || f.button?.info || f.note
        || ('anchor' in e && e.anchor?.text) || (f.button ? '按钮' : f.hide ? '隐藏' : '文字样式');
      return { id: e.id, label: label.replace(/\s+/g,' ').slice(0,70), pending: !paused && !('target' in e) };
    });
    return { items, next: offset + 10 < all.length ? offset + 10 : null };
  }
  function summaries(): DomGroup[] {
    return [...groups].map(([name, g]) => {
      const summary = groupSummary({ name, items: [...g.entries.map(e => e.effect), ...g.waiting.map(effectOf)] });
      const marks = g.entries.filter(e => e.anchor && !e.effect.button).length + g.waiting.filter(e => e.at.range && !e.effect.button).length;
      if (marks) summary.marks = marks;
      if (!paused && g.waiting.length) summary.pending = g.waiting.length;
      return summary;
    });
  }
  return {
    query, release, prepare, reconcile, related, preview, details, load, groups: summaries,
    hasGroups: (activeOnly = false) => !activeOnly ? groups.size > 0
      : [...groups.values()].some(g => g.entries.some(e => !e.inactive && (hostOf(e) ?? e.target).isConnected)),
    needsWatch: () => !paused && [...groups.values()].some(g => g.waiting.length || g.entries.some(e => e.block || e.scene || (!e.anchor && !e.widget && e.saved && !e.effect.hide))),
    refresh() { refreshBlocks(); for (const e of mounted) e.scene?.refresh(); },
    pin() { figures = pinFigures(); return figures.view; },
    detach() { figures = undefined; release(); },
    refs: (scope?: string) => current(scope)?.refs ?? new Set<string>(),
    managed: (scope?: string) => current(scope)?.managed,
    isSelection: (scope: string | undefined, ref: string) => current(scope)?.anchors.has(ref),
    dispose() { release(); listeners.abort(); syncInline([]); paint([]); groups.clear(); latest = undefined; },
  };
}
