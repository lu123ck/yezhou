import { MAX_RULES, mergeStyle, checkedDomActions, plainLabel, selectorOf, updateRules, type DomAction, type DomRule } from './dom';
import { checkedCommands, itemId, MAX_EFFECTS, MAX_GROUP_NAME, MAX_GROUPS, type Batch, type DomCommand, type Effect } from './program';
import { blockIdentity, blockSize, MAX_BLOCKS, MAX_PAGE_TEXT, mergeContent } from './content';
import { MAX_SCENES, sceneFor } from './scene';

export type SaveScope = 'page' | 'temporary' | 'site';
export interface Locator {
  tag: string; hash: string; id?: string; parent?: string; prev?: string; next?: string; repeated?: boolean;
  range?: { start: number; end: number };
}
// 不存查询 ref、网页节点或执行过的代码。触发器另存原文位置，不存开关、确认等运行状态。
export interface SavedItem {
  id: string;
  at: Locator;
  effect: Omit<Effect, 'target' | 'when'>;
  when?: { event: 'hover' | 'click' | 'dblclick'; at: Locator };
}
export interface SavedGroup { name: string; items: SavedItem[] }
export interface Layer { version: 1; groups: SavedGroup[]; rules: DomRule[]; except: string[] }
export interface LayerMeta {
  id: string; revision: string; site: string; title: string; scope: 'page' | 'site'; count: number; updated: number; size: number;
}
export interface StoredLayer { id: string; revision: string; data: Layer }
export interface PageMemory {
  saved: boolean; paused: boolean; pending: number; warning?: string; site?: boolean; pageId?: string; temporary?: boolean;
}
export interface ItemPage { items: { id: string; label: string; pending?: boolean }[]; next: number | null }
export const emptyLayer = (): Layer => ({ version: 1, groups: [], rules: [], except: [] });
export const layerCount = (data: Layer) => data.groups.reduce((n,g) => n + g.items.length, data.rules.length);
export const hasLayer = (data: Layer) => !!(data.groups.length || data.rules.length || data.except.length);
export function effectOf({ effect, id, when }: SavedItem): Effect {
  return { ...effect, target: id, ...(when && { when: { event: when.event, trigger: 'trigger' } }) };
}
export function checkCapacity(groups: number, ordinary: number, blocks: number, text: number) {
  if (groups > MAX_GROUPS || ordinary > MAX_EFFECTS) throw new Error(`本页最多保留 ${MAX_GROUPS} 组、${MAX_EFFECTS} 项普通改动。`);
  if (blocks > MAX_BLOCKS || text > MAX_PAGE_TEXT) throw new Error(`本页最多保留 ${MAX_BLOCKS} 个正文块、200 万字。之前完成的批次仍保留。`);
}
function requireValid(test: unknown): asserts test {
  if (!test) throw new Error('本地网页记录格式不兼容。');
}
function keys(value: unknown, allowed: string[]) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => allowed.includes(k)));
}
function checkLocator(at: Locator) {
  keys(at, ['tag','hash','id','parent','prev','next','repeated','range']);
  requireValid(typeof at.tag === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(at.tag) && typeof at.hash === 'string');
  for (const hash of [at.hash, at.id, at.parent, at.prev, at.next]) {
    requireValid(hash === undefined || (typeof hash === 'string' && /^[a-f0-9]{16}$/.test(hash)));
  }
  requireValid(at.repeated === undefined || typeof at.repeated === 'boolean');
  if (at.range !== undefined) {
    keys(at.range, ['start','end']);
    const { start, end } = at.range;
    requireValid(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= 1_000_000 && end - start <= 8192);
  }
}
export const persistentRule = (r: DomAction) => r.op !== 'events' && r.op !== 'allowCopy';
export const siteAction = (r: DomCommand) => r.op === 'style' || r.op === 'theme' || r.op === 'untheme' || r.op === 'restore';

// 数据库存入和读出均通过与实时命令相同的值校验。永远不把旧记录当任意 DOM 命令队列处理。
export function checkedLayer(value: unknown, site = false): Layer {
  keys(value, ['version','groups','rules','except']);
  const data = value as Layer;
  requireValid(data.version === 1 && Array.isArray(data.groups) && data.groups.length <= MAX_GROUPS && Array.isArray(data.rules)
    && data.rules.length <= MAX_RULES && Array.isArray(data.except) && data.except.length <= MAX_RULES);
  if (site) requireValid(!data.groups.length && !data.except.length);
  const out = emptyLayer();
  for (const rule of data.rules) {
    const [r] = checkedDomActions([rule]);
    requireValid(r.op !== 'restore' && r.op !== 'off' && r.op !== 'untheme' && persistentRule(r) && (!site || siteAction(r)));
    out.rules = updateRules(out.rules, [r]);
  }
  out.except = data.except.map(s => s === ':theme' ? s : selectorOf(s));
  const names = new Set<string>(), ids = new Set<string>();
  // 旧版允许多个组在同一原文位置重复保存同一份译文。仅合并定位证据完全一致的跨组副本。
  const owners = new Map<string,string>();
  let ordinary = 0, blocks = 0, text = 0, scenes = 0;
  for (const group of data.groups) {
    keys(group, ['name','items']);
    const name = plainLabel(group.name, MAX_GROUP_NAME, '操作组名');
    requireValid(!names.has(name) && Array.isArray(group.items) && group.items.length && group.items.length <= MAX_BLOCKS + MAX_EFFECTS);
    names.add(name);
    const items: SavedItem[] = [];
    for (const entry of group.items) {
      keys(entry, ['id','at','effect','when']);
      const { id, at, when } = entry;
      requireValid(typeof id === 'string' && itemId.test(id) && !ids.has(id));
      ids.add(id);
      checkLocator(at);
      if (when !== undefined) {
        keys(when, ['event','at']); checkLocator(when.at);
        requireValid(!at.range && !when.at.range);
      }
      keys(entry.effect, ['content','style','note','hide','button','scene']);
      if (entry.effect.scene) requireValid(++scenes <= MAX_SCENES);
      const [group] = checkedCommands([{ op: 'batch', name, items: [effectOf(entry)] }], new Set([id,'trigger'])) as Batch[];
      const { target: _target, when: _when, ...effect } = group.items[0];
      requireValid(!at.range || effect.button || (effect.style && !effect.note));
      if (effect.scene) effect.scene = sceneFor(effect.scene, at.tag === 'img');
      if (effect.content) {
        blocks++; text += blockSize(effect.content);
        const key = JSON.stringify([at.tag, at.hash, at.id, at.parent, at.prev, at.next, at.repeated, blockIdentity(effect.content)]);
        const owner = owners.get(key);
        if (owner && owner !== name) continue;
        owners.set(key, name);
      } else ordinary++;
      items.push({ id, at, effect, ...(when && { when }) });
    }
    if (items.length) out.groups.push({ name, items });
  }
  checkCapacity(names.size, ordinary, blocks, text);
  return out;
}

// 站点只存通用外观，具体页可覆盖同属性，也可单独排除一条站点样式。
export function pageRules(site: Layer, page: Layer, extra: DomAction[] = []) {
  const base = site.rules.filter(r => !page.except.includes(r.op === 'theme' ? ':theme' : r.selector));
  return updateRules(base, [...page.rules, ...extra]);
}
export function changeRules(page: Layer, site: Layer, actions: DomAction[]): Layer {
  const skip = new Set(page.except);
  for (const a of actions) {
    if (a.op === 'restore' || a.op === 'untheme') {
      for (const r of site.rules) {
        if (a.op === 'untheme' ? r.op === 'theme' : !a.selector || a.selector === r.selector) skip.add(r.op === 'theme' ? ':theme' : r.selector);
      }
    } else if (a.op === 'theme') skip.delete(':theme');
    else if (a.op === 'style') skip.delete(a.selector);
  }
  return { ...page, rules: updateRules(page.rules, actions.filter(persistentRule)), except: [...skip] };
}

// 只合并本次真正提交的条目；不把上一次的临时内容或未匹配的旧页面快照写回。
export function changeGroups(previous: SavedGroup[], actions: DomCommand[], changed: Map<string, SavedItem[]>, patches?: Map<string, Effect>) {
  const groups = new Map(previous.map(g => [g.name, g.items]));
  for (const a of actions) {
    if (a.op === 'restore' && !a.selector) groups.clear();
    if (a.op === 'remove') {
      const items = a.item ? groups.get(a.name)?.filter(i => i.id !== a.item) : undefined;
      if (items?.length) groups.set(a.name, items); else groups.delete(a.name);
    }
    if (a.op === 'batch' && !a.items.some(i => i.content) && !groups.get(a.name)?.some(i => i.effect.content)) groups.delete(a.name);
  }
  for (const [name, entries] of changed) {
    if (!entries.length) continue;
    const items = new Map(groups.get(name)?.map(i => [i.id, i]));
    for (const entry of entries) {
      const patch = patches?.get(entry.id);
      const old = items.get(entry.id);
      // 临时译文的字号调整仅作用于当前展示，已保存的文章保持原样。
      if (!patch) items.set(entry.id, entry);
      else if (!old) {
        if (patch.content?.text) items.set(entry.id, { ...entry, effect: { content: mergeContent(undefined, patch.content) } });
      } else if (patch.scene && old.effect.scene) {
        items.set(entry.id, { ...old, effect: { scene: { ...old.effect.scene, ...patch.scene } } });
      } else if (patch.content) {
        items.set(entry.id, { ...old, effect: { content: mergeContent(old.effect.content, patch.content) } });
      } else if (patch.style) {
        items.set(entry.id, { ...old, effect: { style: mergeStyle(old.effect.style, patch.style) } });
      } else if (patch.button) {
        const { label, info, confirm, title } = patch.button;
        const prior = old.effect.button ?? {};
        const button = confirm ? { label: label ?? prior.label, confirm }
          : info ? { label: label ?? prior.label, info, title: title ?? prior.title }
          : { ...prior, ...(label && {label}), ...(title && prior.info && {title}) };
        items.set(entry.id, { ...old, effect: { button } });
      }
    }
    if (items.size) groups.set(name, [...items.values()]);
  }
  return [...groups].map(([name, items]) => ({ name, items }));
}
