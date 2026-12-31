import { changesFont, checkedDomActions, MAX_COMMANDS, noteText, plainLabel, selectorOf, styleOf, type DomAction, type Style } from './dom';
import { blockSize, checkedContent, MAX_BLOCKS, MAX_PAGE_TEXT, type ContentBlock } from './content';
import { checkedScene, MAX_SCENES, type Scene, type SceneDrawing } from './scene';

// 只在同一条脚本内传递元素编号。宿主和页面各自校验一次，不接受脚本指定文档或任意属性。
export interface DomQuery {
  selector: string;
  within?: string;
  closest?: string;
  offset: number;
  limit: number;
  textLimit: number;
  textOffset?: number;
  missing?: string;
}
export interface FigureInfo {
  index: number;
  rect: { x: number; y: number; width: number; height: number };
  width: number;
  height: number;
  alt?: string;
}
export interface FigureView { width: number; height: number; images: FigureInfo[]; more?: boolean }
export interface ElementRow {
  ref: string;
  tag: string;
  id?: string;
  role?: string;
  title?: string;
  ariaLabel?: string;
  level?: number;
  lang?: string;
  classes: string[];
  children: number;
  text: string;
  truncated?: boolean;
  support?: { after: boolean; before: boolean; beside: boolean; replace: boolean; reason?: string };
  html?: string;
  cells?: string[];
  owner?: string;
  rect: { x: number; y: number; width: number; height: number };
  style: Style;
  surface?: { background: string; theme: 'light' | 'dark'; uncertain: boolean };
  context?: string;
  managed?: ManagedItem;
  image?: Omit<FigureInfo,'rect' | 'index'> & { inViewport: boolean };
}
export interface QueryResult { items: ElementRow[]; next: number | null }
export type PageQuery = DomQuery | { figure: number } | { selection: string } | { items: true; group?: string; selections: boolean; offset?: number; limit?: number; textLimit?: number };
export interface InlineButton { label?: string; confirm?: string; info?: string; title?: string }
// 只返回页舟创建的内容，不读取点击、弹窗开关或确认状态。每次查询重新分配 ref。
export interface ManagedItem {
  group: string;
  index: number;
  kind: 'button' | 'mark' | 'content' | 'scene';
  id?: string;
  scene?: Scene;
  placement?: ContentBlock['placement'] | Scene['placement'];
  key?: string;
  layout?: string;
  issue?: string;
  drawing?: SceneDrawing;
  warning?: string;
  latest?: true;
  button?: InlineButton;
  style?: Style;
}
export interface Effect {
  target: string;
  content?: Partial<ContentBlock>;
  scene?: Scene;
  button?: InlineButton;
  style?: Style;
  hide?: true;
  note?: string;
  when?: { event: 'click' | 'dblclick' | 'hover'; trigger: string };
}
export interface Batch { op: 'batch'; name: string; items: Effect[] }
export interface DomGroup { name: string; count: number; bindings: number; notes: number; hidden: number; styled: number; buttons?: number; infos?: number; marks?: number; contents?: number; scenes?: number; pending?: number }
export interface Update { op: 'update'; items: Effect[] }
export type DomCommand = DomAction | Batch | Update | { op: 'remove'; name: string; item?: string };
export const itemId = /^[a-f0-9]{24}$/;
export const MAX_EFFECTS = 3000;
export const MAX_GROUPS = 128;
export const MAX_GROUP_NAME = 128;
export const MAX_BUTTONS = 240;
export const MAX_BUTTON_LABEL = 240;
export const MAX_QUERY_ROWS = 6000;
export const MAX_REFS = 16000;
export const MAX_QUERY_CHARS = 16_000_000;
export const MAX_SCAN = 100000;
export const MAX_QUERY_TEXT = 256000;
export const MAX_TEXT_OFFSET = 2_000_000;
export interface LayoutIssue { at: number; reason: string; tag?: string; adjusted?: true }
export interface LayoutReply { issues?: LayoutIssue[]; applied?: number; readingChanges?: string }
type Refs = Pick<ReadonlySet<string>, 'has'>;

function fields(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) {
    throw new Error('网页查询或改动的参数无效。');
  }
  return value as Record<string, unknown>;
}
function number(value: unknown, min: number, max: number, fallback: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(`需要 ${min}–${max} 范围内的整数。`);
  return value;
}
function reference(value: unknown, refs: Refs) {
  if (typeof value !== 'string' || !refs.has(value)) throw new Error('ref 仅在返回它的脚本内有效。await dom.items() 返回已有按钮和标记的 ref。');
  return value;
}
export function checkedQuery(raw: unknown, refs: Refs): DomQuery {
  const q = fields(raw, ['selector','within','closest','limit','offset','textLimit','textOffset','missing']);
  return {
    selector: selectorOf(q.selector),
    ...(q.missing !== undefined && { missing: plainLabel(q.missing, MAX_GROUP_NAME, '操作组名') }),
    ...(q.textOffset !== undefined && { textOffset: number(q.textOffset, 0, MAX_TEXT_OFFSET, 0) }),
    within: q.within === undefined ? undefined : reference(q.within, refs),
    closest: q.closest === undefined ? undefined : selectorOf(q.closest),
    offset: number(q.offset, 0, MAX_SCAN, 0), limit: number(q.limit, 1, MAX_QUERY_ROWS, 60), textLimit: number(q.textLimit, 0, MAX_QUERY_TEXT, 512),
  };
}
export function itemQuery(raw: unknown, selections: boolean) {
  const q = fields(raw, ['items','group','offset','limit','textLimit']);
  if (q.items !== true) throw new Error('已有内容查询接口：await dom.items(group?,options?)。');
  return { items: true as const, group: q.group === undefined ? undefined : plainLabel(q.group, MAX_GROUP_NAME, '操作组名'), selections,
    ...(q.offset !== undefined && { offset: number(q.offset, 0, MAX_REFS, 0) }),
    ...(q.limit !== undefined && { limit: number(q.limit, 1, MAX_QUERY_ROWS, 60) }),
    ...(q.textLimit !== undefined && { textLimit: number(q.textLimit, 0, MAX_QUERY_TEXT, 1000) }) };
}

function buttonOf(value: unknown, previous?: InlineButton): InlineButton {
  const b = fields(value, ['label','confirm','title','info']);
  const button: InlineButton = {};
  if (b.label !== undefined) button.label = plainLabel(b.label, MAX_BUTTON_LABEL, '按钮文字');
  if (b.title !== undefined) button.title = plainLabel(b.title, MAX_BUTTON_LABEL, '介绍标题');
  if (b.info !== undefined) {
    if (b.confirm !== undefined) throw new Error('介绍弹窗 info 和确认框 confirm 二选一。');
    if (typeof b.info !== 'string' || b.info.length > 16000 || !b.info.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(b.info)) {
      throw new Error('介绍正文应为 1–16000 个字符的普通文字，可分段。');
    }
    button.info = b.info.trim().replace(/\r\n?/g, '\n');
  } else if (b.title !== undefined) {
    if (!previous?.info || b.confirm !== undefined) throw new Error('介绍标题须搭配 info 正文。');
  } else if (b.confirm !== undefined) button.confirm = plainLabel(b.confirm, 500, '确认提示');
  return button;
}

function effect(raw: unknown, refs: Refs, managed?: ReadonlyMap<string, ManagedItem>): Effect {
  const a = fields(raw, ['target','style','note','hide','when','button','content','scene']);
  const item: Effect = { target: reference(a.target, refs) };
  if (a.scene !== undefined) {
    if (Object.keys(a).length !== 2) throw new Error('演示项仅含 target 和 scene。');
    item.scene = checkedScene(a.scene, managed?.get(item.target)?.kind === 'scene');
    return item;
  }
  if (a.content !== undefined) {
    if (Object.keys(a).length !== 2) throw new Error('内容块项仅含 target 和 content，样式字段为 content.style。');
    item.content = checkedContent(a.content, managed?.get(item.target)?.kind === 'content');
    return item;
  }
  if (a.button !== undefined) {
    if (Object.keys(a).length !== 2) throw new Error('按钮项仅含 target 和 button。');
    item.button = buttonOf(a.button, managed?.get(item.target)?.button);
    return item;
  }
  if (a.style !== undefined) item.style = styleOf(a.style);
  if (a.note !== undefined) item.note = noteText(a.note);
  if (a.hide !== undefined) {
    if (a.hide !== true || item.note || item.style) throw new Error('hide 仅接受 true，与同项的 style、note 互斥。');
    item.hide = true;
  }
  if (!item.style && !item.note && !item.hide) throw new Error('每项至少包含 style、content、note、hide、button 或 scene 之一。');
  if (a.when !== undefined) {
    const { event, trigger } = fields(a.when, ['event','trigger']);
    if (event !== 'click' && event !== 'dblclick' && event !== 'hover') throw new Error('仅支持 click、dblclick 或 hover 触发。');
    item.when = { event, trigger: reference(trigger, refs) };
    if (item.hide && trigger === item.target) throw new Error('隐藏目标和触发器必须是不同元素。');
  }
  return item;
}
export function checkedCommands(raw: unknown[], refs: Refs, managed?: ReadonlyMap<string, ManagedItem>): DomCommand[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_COMMANDS) throw new Error(`每次允许 1–${MAX_COMMANDS} 个网页操作或组。`);
  let ordinary = 0, blocks = 0, buttons = 0, scenes = 0;
  const names = new Set<string>(), updated = new Map<string, string>();
  function uniqueName(name: string) {
    if (names.has(name)) throw new Error('同一批内操作组名重复。');
    names.add(name);
    return name;
  }
  const actions = raw.map((value, index): DomCommand => {
    const op = (value as { op?: unknown } | null)?.op;
    if (op !== 'batch' && op !== 'remove' && op !== 'update') {
      const action = checkedDomActions([value])[0];
      if (action.op === 'restore' && !action.selector && index) throw new Error('还原全部的 dom.restore() 仅在本批首项有效。');
      return action;
    }
    const data = fields(value, op === 'update' ? ['op','items'] : op === 'batch' ? ['op','name','items'] : ['op','name','item']);
    const name = op !== 'update' ? plainLabel(data.name, MAX_GROUP_NAME, '操作组名') : '';
    if (op !== 'remove') {
      if (!Array.isArray(data.items) || !data.items.length || data.items.length > MAX_BLOCKS + MAX_EFFECTS) {
        throw new Error(`操作组需要有效项目，普通标记每页最多 ${MAX_EFFECTS} 项，正文最多 ${MAX_BLOCKS} 块。`);
      }
      const items = data.items.map(raw => {
        const item = effect(raw, refs, managed);
        if (item.scene && ++scenes > MAX_SCENES) throw new Error(`一次最多 ${MAX_SCENES} 个演示。`);
        if (item.content ? ++blocks > MAX_BLOCKS : ++ordinary > MAX_EFFECTS) throw new Error(`本页最多 ${MAX_EFFECTS} 项普通改动、${MAX_BLOCKS} 块正文。`);
        return item;
      });
      buttons += items.filter(i => i.button).length;
      if (buttons > MAX_BUTTONS) throw new Error(`一次脚本最多创建或更新 ${MAX_BUTTONS} 个按钮。`);
      if (items.some(i => i.when && managed?.has(i.when.trigger))) throw new Error('触发器仅支持网页原有元素。');
      // 兼容同轮 selection + apply 写法，已挂载对象按原位更新处理，保留原组。
      if (op === 'update' || items.some(i => managed?.has(i.target))) {
        for (const item of items) {
          const prior = managed?.get(item.target);
          if (!prior) throw new Error('原位更新仅接受本次 dom.items() 或已改选区的 ref，更新组仅含已有项。');
          if (updated.has(item.target)) throw new Error('同一批内每个对象仅可更新一次。');
          if (prior.kind === 'scene') {
            if (!item.scene) throw new Error('演示更新格式为 dom.update(ref,{scene:属性对象})，支持局部更新。');
          } else if (prior.kind === 'content') {
            if (!item.content) throw new Error('正文更新格式为 dom.update(ref,{content:{text,style,placement}})，支持局部更新。');
          } else if (prior.kind === 'button' ? !item.button || !Object.keys(item.button).length : !item.style || item.hide || item.note || item.when) {
            throw new Error('按钮仅更新 button（label、title、info 或 confirm），选文标记仅更新 style。');
          }
          updated.set(item.target, prior.group);
        }
        return { op: 'update', items };
      }
      return { op, name: uniqueName(name), items };
    }
    if (data.item !== undefined) {
      if (typeof data.item !== 'string' || !itemId.test(data.item)) throw new Error('单项撤销格式为 dom.remove(组名,id)，id 是已创建对象的编号。');
      return { op, name: uniqueName(name), item: data.item };
    }
    return { op, name: uniqueName(name) };
  });
  let characters = 0;
  for (const a of actions) if ('items' in a) for (const item of a.items) if (item.content) characters += blockSize(item.content);
  if (characters > MAX_PAGE_TEXT) throw new Error('本页正文最多 200 万字符。');
  if (updated.size && (actions.some(a => a.op === 'restore' && !a.selector) || actions.some(a =>
    (a.op === 'remove' || (a.op === 'batch' && !a.items.some(i=>i.content))) && [...updated.values()].includes(a.name)))) {
    throw new Error('同一批内，原位更新与还原全部、撤销或替换同组互斥。');
  }
  return actions;
}
export function groupSummary({ name, items }: Pick<Batch, 'name' | 'items'>): DomGroup {
  const scenes = items.filter(i => i.scene).length;
  const contents = items.filter(i => i.content).length;
  const buttons = items.filter(i => i.button).length;
  const infos = items.filter(i => i.button?.info).length;
  return { name, ...(contents && { contents }), ...(scenes && { scenes }), count: items.length, bindings: items.filter(i => i.when).length, notes: items.filter(i => i.note).length,
    hidden: items.filter(i => i.hide).length, styled: items.filter(i => i.style).length, ...(buttons ? { buttons } : {}), ...(infos ? { infos } : {}) };
}
export function groupLabel(g: DomGroup) {
  const confirmations = (g.buttons ?? 0) - (g.infos ?? 0);
  return [g.scenes && `网页演示 ${g.scenes} 处`, g.contents && `正文 ${g.contents} 段`, g.infos && `介绍按钮 ${g.infos}`, confirmations && `确认按钮 ${confirmations}`, g.styled && `样式 ${g.styled}`, g.hidden && `隐藏 ${g.hidden}`, g.notes && `批注 ${g.notes}`, g.bindings && `交互 ${g.bindings}`].filter(Boolean).join(' · ');
}
// 工具收起后也能看见本次修改了什么，不在历史提示里重复网页原文或脚本参数。
export function readingChanges(actions: DomCommand[]) {
  const changed = new Set<string>();
  function record(style?: Style, note?: string) {
    if (style) {
      if (changesFont(style)) changed.add('字体');
      if (Object.keys(style).some(k => !changesFont({[k]:style[k]}) && !['color','backgroundColor','textDecorationColor','textDecorationLine'].includes(k))) changed.add('布局');
      if (style.color || style.backgroundColor || style.textDecorationColor) changed.add('配色');
      if (style.textDecorationLine) changed.add('文字装饰');
    }
    if (note) changed.add('批注');
  }
  for (const action of actions) {
    if ('items' in action) {
      for (const item of action.items) if (!item.when) {
        if (item.content) changed.add('正文排版');
        if (item.scene) changed.add(item.scene.placement === 'float' ? '网页浮窗' : '网页演示');
        record(item.content?.style ?? item.style, item.note);
        if (item.button?.info || item.button?.title) changed.add('介绍弹窗');
      }
    } else if (action.op === 'style' || action.op === 'theme') record(action.style);
    else if (action.op === 'note') record(undefined, action.text);
  }
  return [...changed].join('、') || undefined;
}
