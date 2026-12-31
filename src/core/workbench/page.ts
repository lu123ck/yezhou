import type { TabRef } from '@/shared/types';
import { MAX_COMMANDS } from './dom';
import { checkTab } from '@/core/browser/tabs';
import { fileAccess, pageAccess, pageTitle } from '@/core/browser/pageAccess';
import { attachmentPath } from '@/core/browser/publicUrl';
import { redactLinks } from '@/core/content/pageRead';
import type { PageAction, PageData, PageRow, PlaybackChange } from './protocol';

export interface Snapshot {
  page: PageData;
  documentId: string;
  selectors: string[];
  // 原始地址只在宿主内用于比对和准备工作文件，不提供给脚本或模型。
  assets: string[];
  mediaUrls: string[];
}

export function queryGroups(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 8 || !value.every(v => typeof v === 'string' && v.trim() && v.length <= 120 && /^[\p{L}\p{N}_*#.\- ,>+~]+$/u.test(v))) {
    throw new Error('selectors 最多 8 项，每项 1–120 字符，限标签、类、ID 及其层级组合。输入框与聊天编辑器查询接口：dom.fields()、inspect_form。');
  }
  return value;
}

// 只注入固定的投影函数，模型代码在 QuickJS 内运行。
function inspectPage(expected: string, selectors: string[], links: boolean, images: boolean, startId: number, metadata: boolean, attachmentPattern:string) {
  if (location.href !== expected || window.top !== window) return null;
  const attachmentPath = new RegExp(attachmentPattern,'i');
  const assets: string[] = [];
  function asset(raw: string, attachment = false) {
    if (!(raw.startsWith('https://') || (attachment && raw.startsWith('http://'))) || raw.length > 4096 || assets.length >= 200) return;
    return `asset:${startId + assets.push(raw) - 1}`;
  }
  const elements = Array.from(document.querySelectorAll<HTMLMediaElement>('video,audio')).slice(0, 24);
  const mediaUrls = elements.map(el => el.currentSrc || el.src);
  const media = elements.map((el, index) => ({
    index, kind: el.localName, playing: !el.paused && !el.ended, rate: el.playbackRate, time: el.currentTime,
    duration: Number.isFinite(el.duration) ? el.duration : null, volume: el.volume, muted: el.muted, loop: el.loop,
    width: el.clientWidth, height: el.clientHeight,
    source: el.mediaKeys || el.srcObject ? undefined : asset(mediaUrls[index]),
  }));
  let remaining = 500000;
  let truncated = false;
  const groups = selectors.map(css => {
    const rows: PageRow[] = [];
    const matches = document.querySelectorAll(css);
    for (const el of matches) {
      if (remaining <= 0 || rows.length >= 1500) { truncated = true; break; }
      if (!(el instanceof HTMLElement) || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible'
        || el.closest('input,textarea,select,option,script,style,template,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable],[role=textbox],[role=searchbox],[data-yezhou-toolbar],[data-yezhou-ignore]')) continue;
      const text = el.querySelector('textarea,select,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable],[role=textbox],[role=searchbox]') ? '' : el.innerText.trim();
      const row: PageRow = { tag: el.localName, text: text.slice(0, Math.min(remaining, 16000)) };
      if (/^[a-z_][\w-]{0,60}$/i.test(el.id)) row.id = el.id;
      const classes = [...el.classList].filter(s => /^[a-z_][\w-]{0,48}$/i.test(s)).slice(0, 6);
      if (classes.length) row.classes = classes;
      if (row.text.length < text.length) truncated = true;
      if (el instanceof HTMLTableRowElement) {
        if (el.cells.length > 100) truncated = true;
        row.cells = Array.from(el.cells).slice(0, 100).map(cell => {
          if (!cell.getClientRects().length || getComputedStyle(cell).visibility !== 'visible' || cell.querySelector('input,textarea,select,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable],[role=textbox],[role=searchbox]')) return '';
          const value = cell.innerText.trim();
          if (value.length > 2000) truncated = true;
          return value.slice(0, 2000);
        });
      }
      if (links && el instanceof HTMLAnchorElement && /^https?:/.test(el.href)) {
        const url = new URL(el.href);
        if (!url.username && !url.password) {
          row.href = (url.origin + url.pathname).slice(0, 1000);
          row.source = asset(el.href,attachmentPath.test(url.pathname) && !el.closest('form') && !el.querySelector('input,textarea,select,[contenteditable]'));
        }
      }
      if (images && el instanceof HTMLImageElement) { row.alt = el.alt.slice(0, 300); row.source = asset(el.currentSrc); }
      remaining -= 32 + JSON.stringify(row).length;
      rows.push(row);
    }
    return rows;
  });
  const playback = globalThis.__yezhouMedia?.playback(metadata);
  return { page: { title: document.title.slice(0, 240), scrollY, height: document.documentElement.scrollHeight, groups, media, playback, truncated }, assets, mediaUrls };
}

export async function snapshot(ref: TabRef, documentId: string, selectors: string[], links: boolean, images: boolean, startId: number, signal: AbortSignal, metadata = false): Promise<Snapshot> {
  await checkTab(ref, signal);
  const [entry] = await chrome.scripting.executeScript({ target: { tabId: ref.tabId, documentIds: [documentId] }, func: inspectPage, args: [ref.url, selectors, links, images, startId, metadata, attachmentPath.source] });
  if (!entry?.result || entry.documentId !== documentId) throw new Error('网页已刷新或未返回快照。');
  const live = await checkTab(ref, signal);
  const { page, assets } = entry.result;
  if (live.audible) page.playback = {...page.playback,audible:true};
  // 快照中的标题、自引用链接和文本均按标签页地址脱敏。
  page.title = pageTitle(page.title,ref.url);
  for (const group of page.groups) for (const row of group) {
    const index = row.source ? Number(row.source.slice(6)) - startId : -1;
    const raw = assets[index];
    if (raw?.startsWith('http:') && (raw===ref.url || fileAccess(new URL(raw),true)!=='auto')) {
      assets[index]='';
      delete row.source;
    }
    if (row.href && (!raw || pageAccess(raw).network !== 'auto' || redactLinks(raw,ref.url) !== raw)) delete row.href;
    if (row.text) row.text = redactLinks(row.text,ref.url);
    if (row.alt) row.alt = redactLinks(row.alt,ref.url);
    if (row.cells) row.cells = row.cells.map(cell => redactLinks(cell,ref.url));
  }
  return { ...entry.result, selectors, documentId: entry.documentId };
}

function indexOf(value: unknown, count: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= count) throw new Error('指定的网页项目编号不在当前快照中。');
  return value;
}
function range(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`参数应在 ${min} 到 ${max} 之间。`);
  return value;
}
export function checkedActions(raw: unknown[], page: PageData): PageAction[] {
  if (raw.length > MAX_COMMANDS) throw new Error(`每次最多应用 ${MAX_COMMANDS} 个网页操作。`);
  return raw.map(value => {
    if (!value || typeof value !== 'object') throw new Error('网页操作格式错误。');
    const a = value as PageAction;
    if (a.kind === 'scroll') return { kind: 'scroll', y: range(a.y, 0, page.height) };
    if (a.kind === 'highlight') {
      const group = indexOf(a.group, page.groups.length);
      return { kind: 'highlight', group, index: indexOf(a.index, page.groups[group].length) };
    }
    if (a.kind !== 'media' || !a.patch || typeof a.patch !== 'object' || !Object.keys(a.patch).length) throw new Error('未知网页操作。');
    const index = indexOf(a.index, page.media.length);
    const patch: PlaybackChange = {};
    for (const [key, v] of Object.entries(a.patch)) {
      if (key === 'time') patch.time = range(v, 0, page.media[index].duration ?? 86400);
      else if (key === 'rate') patch.rate = range(v, 0.25, 4);
      else if (key === 'volume') patch.volume = range(v, 0, 1);
      else if ((key === 'playing' || key === 'muted' || key === 'loop') && typeof v === 'boolean') patch[key] = v;
      else throw new Error('播放器可设置 rate、time、volume、playing、muted、loop。');
    }
    return { kind: 'media', index, patch };
  });
}

export function describeAction(action: PageAction) {
  if (action.kind === 'scroll') return `滚动到页面纵坐标 ${action.y} 像素`;
  if (action.kind === 'highlight') return `临时高亮第 ${action.group + 1} 组、第 ${action.index + 1} 项`;
  const p = action.patch;
  const changes = [p.rate != null && `${p.rate} 倍速`, p.time != null && `跳至 ${p.time} 秒`,
    p.volume != null && `音量 ${Math.round(p.volume * 100)}%`, p.muted != null && (p.muted ? '静音' : '取消静音'),
    p.loop != null && (p.loop ? '开启循环' : '取消循环'), p.playing != null && (p.playing ? '播放' : '暂停')];
  return `播放器 ${action.index + 1}：${changes.filter(Boolean).join('，')}`;
}

async function applyPage(expected: string, actions: PageAction[], urls: string[], selectors: string[], targets: string[]) {
  const results: string[] = [];
  for (const [i, action] of actions.entries()) {
    if (location.href !== expected || window.top !== window) return { results, error: '页面已变更，停止操作。' };
    if (action.kind === 'scroll') {
      window.scrollTo({ top: action.y, behavior: 'instant' }); results.push(`滚动到 ${scrollY}`);
    } else if (action.kind === 'highlight') {
      const el = Array.from(document.querySelectorAll(selectors[action.group])).filter(node => node instanceof HTMLElement
        && node.getClientRects().length && getComputedStyle(node).visibility === 'visible'
        && !node.closest('input,textarea,select,option,script,style,template,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable],[role=textbox],[role=searchbox],[data-yezhou-toolbar],[data-yezhou-ignore]'))[action.index];
      if (!(el instanceof HTMLElement) || el.innerText.trim().slice(0, 16000) !== targets[i]) return { results, error: '高亮目标已消失或文字与快照不符。' };
      el.animate([{ outline: '3px solid #0d9587' }, { outline: '3px solid transparent' }], { duration: 5500 });
      results.push(`已临时标注第 ${action.index + 1} 项`);
    } else {
      const el = document.querySelectorAll<HTMLMediaElement>('video,audio')[action.index];
      if (!el || (el.currentSrc || el.src) !== urls[action.index]) return { results, error: '播放器已消失或来源与快照不符。' };
      const p = action.patch;
      if (p.rate !== undefined) el.playbackRate = p.rate;
      if (p.time !== undefined) el.currentTime = p.time;
      if (p.volume !== undefined) el.volume = p.volume;
      if (p.muted !== undefined) el.muted = p.muted;
      if (p.loop !== undefined) el.loop = p.loop;
      if (p.playing === false) el.pause();
      if (p.playing === true) {
        try { await Promise.race([el.play(), new Promise((_, reject) => setTimeout(reject, 3000))]); }
        catch { return { results, error: '播放器未开始播放。' }; }
      }
      results.push(`播放器 ${action.index}：${el.playbackRate}×，${el.paused ? '暂停' : '播放'}，${el.currentTime.toFixed(1)} 秒，音量 ${el.volume}，静音 ${el.muted}，循环 ${el.loop}`);
    }
  }
  return { results };
}

export async function applyActions(ref: TabRef, snap: Snapshot, actions: PageAction[], signal: AbortSignal) {
  await checkTab(ref, signal);
  const targets = actions.map(a => a.kind === 'highlight' ? snap.page.groups[a.group][a.index].text : '');
  const [entry] = await chrome.scripting.executeScript({ target: { tabId: ref.tabId, documentIds: [snap.documentId] }, func: applyPage,
    args: [ref.url, actions, snap.mediaUrls, snap.selectors, targets] });
  await checkTab(ref, signal);
  if (!entry?.result) throw new Error('网页未返回操作结果。');
  if (entry.result.error) throw new Error([...entry.result.results, entry.result.error].join('；'));
  return entry.result.results;
}
