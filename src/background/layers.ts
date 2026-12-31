import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { activeScriptId, loadSettings } from '@/shared/settings';
import { isRestrictedUrl } from '@/core/util/text';
import { checkedLayer, hasLayer, layerCount, type LayerMeta, type StoredLayer } from '@/core/workbench/layer';

// 独立数据库，不升级用户的会话库。目录不含正文；只在地址和文章身份都匹配后取内容。
interface Directory extends LayerMeta { route: string; origin: string }
interface Layers extends DBSchema {
  directory: { key: string; value: Directory; indexes: { route: string } };
  layers: { key: string; value: StoredLayer };
}
let connection: Promise<IDBPDatabase<Layers>> | undefined;
function database() {
  return connection ??= openDB<Layers>('yezhou-reading', 1, {
    upgrade(db) {
      db.createObjectStore('directory', { keyPath: 'id' }).createIndex('route', 'route');
      db.createObjectStore('layers', { keyPath: 'id' });
    },
    terminated() { connection = undefined; },
  }).catch(err => { connection = undefined; throw err; });
}
async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('');
}
// 保留参数顺序、query 和 hash 路由。原地址和用于分辨同址文章的标题只在内存中参与匹配。
export function routeKey(href: string, section = false) {
  const url = new URL(href);
  if (isRestrictedUrl(href) || !/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('此地址不支持保存网页改动。');
  if (section) url.hash = '';
  return digest(url.href);
}
const conflict = '另一标签页已更新这条记录。';
const unavailable = '本机存储出错，本次改动未保存。';
const quota = '网页改动已达保存上限。';
function notify(origin: string, skip?: number, href?: string) {
  void chrome.runtime.sendMessage({ type: 'layers:updated' }).catch(() => {});
  void chrome.tabs.query({ url: ['http://*/*','https://*/*'] }).then(tabs => {
    for (const t of tabs) {
      if (t.id == null || t.id === skip || t.discarded || !t.url || new URL(t.url).origin !== origin) continue;
      if (href && href.split('#')[0] !== t.url.split('#')[0]) continue;
      void chrome.tabs.sendMessage(t.id, { type: 'layers:refresh' }, { frameId: 0 }).catch(() => {});
    }
  }).catch(() => {});
}
async function manage(msg: { type: string; id: string; revision: string }) {
  const db = await database();
  if (msg.type === 'layers:list') {
    const entries = await db.getAll('directory');
    return entries.sort((a,b) => b.updated - a.updated).map(({ route: _route, origin: _origin, ...meta }) => meta);
  }
  const tx = db.transaction(['directory','layers'], 'readwrite');
  const index = tx.objectStore('directory');
  const item = await index.get(msg.id);
  if (!item || item.revision !== msg.revision) return { ok: false, error: '记录已变化。' };
  await Promise.all([index.delete(msg.id), tx.objectStore('layers').delete(msg.id), tx.done]);
  notify(item.origin);
  return { ok: true };
}
interface Request {
  type: 'layers:probe' | 'layers:read' | 'layers:write'; href: string; heading: string; ready?: boolean; section?: boolean;
  scriptId?: string; windowId?: number; scope: 'site' | 'page'; revision: string | null; data: unknown;
}
async function layers(msg: Request, sender: chrome.runtime.MessageSender) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id == null || !sender.documentId
    || !sender.url || isRestrictedUrl(sender.url) || sender.tab.incognito || typeof msg.href !== 'string') return null;
  const { origin, host } = new URL(msg.href);
  if (new URL(sender.url).origin !== origin) return null;
  const scriptId = activeScriptId(await loadSettings());
  const automatic = msg.type === 'layers:probe' && msg.scriptId === undefined;
  if (!scriptId || (!automatic && msg.scriptId !== scriptId)) return null;
  const [db, route, domain] = await Promise.all([database(), routeKey(msg.href, msg.section === true), digest(origin)]);
  const siteKey = `s:${domain}`;
  const site = msg.scope === 'site';
  const tabId = sender.tab.id;
  if (msg.type === 'layers:probe') {
    if (!await db.getKey('directory', siteKey) && !await db.getKeyFromIndex('directory','route',route)) return { empty: true };
    // 从侧栏补接的只能是眼前这篇。正常随文档加载的常驻脚本也可在后台恢复。
    if (!automatic) {
      const tab = await chrome.tabs.get(tabId);
      if (!tab.active || tab.discarded || tab.frozen || tab.pendingUrl || tab.url !== msg.href
        || (msg.windowId != null && tab.windowId !== msg.windowId)) return null;
    }
    // 没有适用记录的普通网页不注入阅读引擎。根目录升级和独立 dist 安装共用此路径。
    const prefix = chrome.runtime.getManifest().side_panel?.default_path.startsWith('dist/') ? 'dist/' : '';
    if (!msg.ready) await chrome.scripting.executeScript({ target: { tabId, documentIds: [sender.documentId] }, files: [prefix + 'inject/extractor.js'] });
    return { scriptId };
  }
  if (typeof msg.heading !== 'string' || msg.heading.length > 180) return null;
  const id = `p:${route}:${await digest(msg.heading)}`;
  const tab = await chrome.tabs.get(tabId);
  if (tab.url !== msg.href || tab.discarded || (tab.pendingUrl && tab.pendingUrl !== msg.href)) return null;
  if (msg.type === 'layers:read') {
    const tx = db.transaction(['layers','directory']);
    const content = tx.objectStore('layers');
    const [page, site, any] = await Promise.all([content.get(id), content.get(siteKey), tx.objectStore('directory').index('route').getKey(route)]);
    return { ok: true, page, site, waiting: !page && !!any };
  }
  if (msg.scope !== 'page' && !site) return null;
  let data;
  try { data = checkedLayer(msg.data, site); }
  catch { return { error: '这批改动未通过校验，未保存。' }; }
  const size = new TextEncoder().encode(JSON.stringify(data)).length;
  if (size > 16 * 1024 * 1024) return { error: quota };
  const key = site ? siteKey : id;
  const tx = db.transaction(['directory','layers'], 'readwrite');
  const index = tx.objectStore('directory'), content = tx.objectStore('layers');
  const current = await index.get(key);
  // 同一事务内核对版本再写入，其他标签页的撤销会使旧版本失效。
  if ((current?.revision ?? null) !== msg.revision) return { conflict: true, error: conflict };
  const revision = crypto.randomUUID();
  const remove = !hasLayer(data);
  if (remove) {
    await Promise.all([index.delete(key), content.delete(key), tx.done]);
  } else {
    const entries = await index.getAll();
    const bytes = entries.reduce((sum, e) => e.id !== key ? sum + e.size : sum, size);
    if (bytes > 256 * 1024 * 1024 || (!current && entries.length >= 5000)) return { error: quota };
    const title = site ? '网站阅读样式' : (tab.title || '').replace(/https?:\/\/\S+|[\p{Cc}\p{Bidi_Control}]/gu,' ').trim().slice(0,100) || host;
    const meta: Directory = { id: key, route: site ? siteKey : route, origin, revision, site: host, title,
      count: layerCount(data), scope: msg.scope, updated: Date.now(), size };
    await Promise.all([index.put(meta), content.put({ id: key, revision, data }), tx.done]);
  }
  notify(origin, tabId, site ? undefined : msg.href);
  return { ok: true, id: key, revision: remove ? null : revision };
}
export function registerLayers() {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    const type = message?.type;
    if (type === 'layers:list' || type === 'layers:delete') {
      if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
      void manage(message).then(respond).catch(() => respond({ error: unavailable }));
    } else if (type === 'layers:probe' || type === 'layers:read' || type === 'layers:write') {
      void layers(message, sender).then(respond).catch(e => respond({ error: e?.name === 'QuotaExceededError' ? quota : unavailable }));
    } else return false;
    return true;
  });
}
