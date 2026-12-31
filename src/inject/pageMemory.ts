import { checkedLayer, changeGroups, changeRules, emptyLayer, hasLayer, pageRules, persistentRule,
  type Layer, type PageMemory, type SaveScope, type SavedGroup, type SavedItem, type StoredLayer } from '@/core/workbench/layer';
import { updateRules, type DomAction, type DomRule } from '@/core/workbench/dom';
import type { DomCommand, Effect } from '@/core/workbench/program';
import { headingLabel } from './locator';
import { sectionLink } from './pageAddress';

const unavailable = '改动未保存，仅本次打开时有效。';
function identity() {
  const heading = headingLabel();
  return heading ? `h:${heading}` : `t:${document.title.trim().slice(0, 160)}`;
}
interface Version { id?: string; data: Layer; revision: string | null }
const empty = (): Version => ({ revision: null, data: emptyLayer() });
function read(value?: StoredLayer, site = false): Version {
  if (!value) return empty();
  if (typeof value.id !== 'string' || !value.revision || typeof value.revision !== 'string') throw new Error('记录损坏');
  return { id: value.id, revision: value.revision, data: checkedLayer(value.data, site) };
}
interface Presentation { rules: DomRule[]; groups?: SavedGroup[] }

/** 每个文档持有上一次真正落盘的版本；临时预览、表单、设备操作不进入这份快照。 */
export function pageMemory(href: string, scriptId: string, live: () => boolean, show: (value: Presentation) => void) {
  let page = empty(), site = empty();
  let warning = '', heading = '', waiting = false, blocked = false, invalid = false, temporary = false;
  const section = sectionLink();
  const send = (type: string, data?: object) => chrome.runtime.sendMessage({ type, href, scriptId, heading, section, ...data }).catch(() => null);
  async function load(force = false, retry = true): Promise<void> {
    const key = heading && !identityChanged() ? heading : identity();
    const result = await send('layers:read', { heading: key });
    if (!live()) return;
    if (!result?.ok) { warning = unavailable; blocked = true; return; }
    if (identity() !== key && (!heading || identityChanged())) {
      if (retry) return load(force, false);
      heading = key; waiting = blocked = true;
      warning = '页面仍在变化，已暂停保存。';
      return;
    }
    try {
      const p = read(result.page), s = read(result.site, true);
      waiting = result.waiting;
      const changed = force || invalid || p.revision !== page.revision;
      heading = key; blocked = false; invalid = false;
      if (!changed && s.revision === site.revision) return;
      const rules = pageRules(s.data, p.data);
      show({ rules, groups: changed ? p.data.groups : undefined });
      page = p; site = s; warning = ''; temporary = false;
    } catch {
      blocked = invalid = true;
      warning = '本机记录与当前页面不兼容，已跳过。';
    }
  }
  function identityChanged() {
    if (!heading) return false;
    const next = identity();
    // 隐藏标题后 h1 节点仍在，沿用原文章标识以免反复触发恢复。
    if (heading.startsWith('h:') && next.startsWith('t:') && document.querySelector('h1')) return false;
    return next !== heading;
  }
  function plan(actions: DomCommand[], changes: DomAction[], save: SaveScope, current: DomRule[]) {
    const wholeSite = save === 'site';
    const owner = wholeSite ? site : page;
    const layer = changeRules(owner.data, wholeSite ? emptyLayer() : site.data, changes);
    // 当前页已有整站样式的局部例外时，新的一次显式设色要恢复站点底色后再合并。
    const rejoining = !wholeSite && save === 'page' && page.data.except.some(key => !layer.except.includes(key));
    const next = wholeSite ? pageRules(layer, page.data, current.filter(r => !persistentRule(r)))
      : rejoining ? pageRules(site.data, layer, updateRules(current, changes).filter(r => !persistentRule(r))) : updateRules(current, changes);
    // 先验证保存后的叠加结果，避免两组分别合法的规则重开后超过上限。
    if (!wholeSite && save !== 'temporary' && changes.length) pageRules(site.data, layer);
    async function saveResult(written: Map<string, SavedItem[]>, unsaved: number, patches?: Map<string, Effect>) {
      if (save === 'temporary') { temporary = true; return '仅本次显示。'; }
      if (actions.some(a => a.op === 'restore' && !a.selector) && !wholeSite) temporary = false;
      if (unsaved || changes.some(r => !persistentRule(r))) temporary = true;
      if (blocked) return warning;
      if (!live()) return;
      const nativeOnly = !written.size && actions.every(a => a.op === 'events' || a.op === 'allowCopy');
      if (nativeOnly) return '浏览器事件设置仅在本次打开时有效。';
      if (!wholeSite) layer.groups = changeGroups(layer.groups, actions, written, patches);
      const skipped = patches && [...patches].some(([id,p]) => p.scene && !layer.groups.some(g => g.items.some(i => i.id === id)))
        ? '演示更新仅本次显示。' : '';
      if (!hasLayer(layer) && !owner.id) {
        warning = unsaved ? '原文位置未保存，改动仅本次显示。' : skipped;
        return warning || undefined;
      }
      const response = await send('layers:write', { scope: save, revision: owner.revision, data: layer });
      if (!live()) return;
      if (response?.conflict) {
        await load(true);
        throw new Error(response.error);
      }
      if (!response?.ok) {
        temporary = true;
        warning = response?.error || unavailable;
        if (actions.some(a => ['remove','restore','untheme','off'].includes(a.op))) {
          await load(true);
          throw new Error('本地记录未能删除。');
        }
        return warning;
      }
      owner.data = layer; owner.revision = response.revision; owner.id = owner.revision ? response.id : undefined;
      warning = unsaved ? `${unsaved} 项未保存原文位置，仅本次显示。` : skipped;
      return warning || (wholeSite ? '已更新本机的网站样式。' : owner.id ? '已在本机保存本页改动。' : '已移除本页记录。');
    }
    return { next, saveResult };
  }
  return {
    load, plan,
    invalid: () => invalid,
    waiting: () => waiting,
    identityChanged,
    info(paused: boolean, pending: number): PageMemory {
      return { saved: !!(site.id || page.id), pageId: page.id, site: !!site.id, paused, pending, temporary, warning: warning || undefined };
    },
  };
}
