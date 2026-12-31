// 浏览器标签页相关能力：列出标签页、按需注入提取脚本、截图、后台打开页面
import type { TabRef } from '@/shared/types';
import { CONTEXT_SIDE } from '@/shared/selection';
import { selectedText } from '@/inject/selected';
import { sleep } from '@/core/util/async';
import { isRestrictedUrl } from '@/core/util/text';
import { pageTitle } from './pageAccess';
import { addressKey } from './tabIndex';

declare const __BUILD_ID__: string;

// 原路径升级版的资源在 dist 下；单独加载发行版则在扩展根目录。
export function assetPath(file: string) {
  const entry = chrome.runtime.getManifest().side_panel?.default_path || '';
  return (entry.startsWith('dist/') ? 'dist/' : '') + file;
}

export class BrowserError extends Error {
  constructor(message: string, readonly unavailable = false) {
    super(message);
    this.name = 'BrowserError';
  }
}

export function toTabRef(tab: chrome.tabs.Tab): TabRef {
  const url = tab.url || tab.pendingUrl || '';
  return { tabId: tab.id ?? -1, windowId: tab.windowId, title: pageTitle(tab.title || '', url), url };
}

/** 侧边栏所在窗口的当前标签页 */
export async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) return tab;
  const [fallback] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return fallback ?? null;
}

export async function getTab(tabId: number): Promise<chrome.tabs.Tab> {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    throw new BrowserError('该标签页已关闭或不存在。');
  }
}

export async function listTabs(): Promise<chrome.tabs.Tab[]> {
  return chrome.tabs.query({ currentWindow: true });
}

// 无需注入脚本也能识别同址重载，只观察本轮可选的标签页，不跟踪新开的页面。
export function watchNavigation(tabs: TabRef[], close?: (id: number) => void) {
  const ids = new Set(tabs.map(t => t.tabId));
  const changed = new Set<number>();
  const update = (id: number, change: chrome.tabs.OnUpdatedInfo) => {
    if (ids.has(id) && (change.status === 'loading' || change.url || change.discarded)) {
      changed.add(id);
      close?.(id);
    }
  };
  chrome.tabs.onUpdated.addListener(update);
  return {
    check(id: number) {
      if (changed.has(id)) throw new BrowserError('提问后网页已刷新或跳转。');
    },
    dispose: () => chrome.tabs.onUpdated.removeListener(update),
  };
}

function friendlyScriptError(err: unknown, url?: string): BrowserError {
  if (err instanceof BrowserError) return err;
  const msg = String((err as Error)?.message || err);
  if (/^file:\/\//i.test(url || '')) {
    return new BrowserError('本地文件读取失败。访问本地文件需要“允许访问文件 URL”权限。');
  }
  if (/error page|showing error/i.test(msg)) return new BrowserError('网页加载失败。');
  if (/cannot be scripted|cannot access|chrome:\/\/|edge:\/\/|extensions gallery|missing host permission/i.test(msg)) {
    return new BrowserError('浏览器限制了此页的访问和截图权限。', true);
  }
  if (/No tab with id/i.test(msg)) return new BrowserError('标签页已关闭。');
  if (/No document|document with (?:the )?id|frame .*removed|frame .*not found/i.test(msg)) return new BrowserError('原网页已刷新或关闭。');
  if (/^(?:Abort|Timeout)Error$/.test((err as Error)?.name)) return new BrowserError('读取已中止。');
  return new BrowserError('页面内容提取失败。', true);
}

// 标签页可以在后台。文档身份另由 documentIds 或绑定该文档的 Port 保证。
export async function checkTab(ref: TabRef, signal: AbortSignal) {
  signal.throwIfAborted();
  const tab = await getTab(ref.tabId);
  signal.throwIfAborted();
  if (ref.windowId != null && tab.windowId !== ref.windowId) throw new BrowserError('标签页已移到其他窗口。');
  if (tab.discarded) throw new BrowserError('浏览器已释放这个标签页。');
  if (tab.frozen) throw new BrowserError('浏览器已冻结这个标签页。');
  if (tab.pendingUrl || tab.url !== ref.url) throw new BrowserError('目标网页已跳转。');
  if (!/^https?:\/\//i.test(ref.url) || isRestrictedUrl(ref.url)) throw new BrowserError('此页受浏览器保护。');
  return tab;
}

export async function checkActive(ref: TabRef, signal: AbortSignal) {
  const tab = await checkTab(ref, signal);
  if (!tab.active) throw new BrowserError('标签页已切换。');
  return tab;
}

/** 确保页面里有最新版本的提取脚本 */
async function ensureExtractor(tabId: number, url?: string, documentId?: string): Promise<void> {
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
  try {
    const [probe] = await chrome.scripting.executeScript({
      target,
      func: () => {
        const reader = (globalThis as any).__AISP__;
        return reader?.alive?.() ? reader.build : null;
      },
    });
    if (probe?.result === __BUILD_ID__) return;
    await chrome.scripting.executeScript({ target, files: [assetPath('inject/extractor.js')] });
  } catch (err) {
    throw friendlyScriptError(err, url);
  }
}

export async function runExtractor<T = any>(tabId: number, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  return (await runDocumentExtractor<T>(tabId, cmd, args)).result;
}

export async function runDocumentExtractor<T>(tabId: number, cmd: string, args: Record<string, unknown>, documentId?: string, signal?: AbortSignal) {
  const tab = await getTab(tabId);
  if (isRestrictedUrl(tab.url)) throw friendlyScriptError('cannot access', tab.url);
  if (!documentId) {
    if (tab.status === 'loading') await waitForTabComplete(tabId, 8000).catch(() => {});
    if ((cmd === 'snapshot' || cmd === 'locate') && args.expected) {
      const live = await getTab(tabId);
      if (live.url !== args.expected || live.pendingUrl || live.discarded || live.frozen) throw new BrowserError('原页面已跳转或不可用。');
      if (cmd === 'locate' && (!live.active || live.windowId !== args.windowId)) throw new BrowserError('标签页已切换。');
    }
    await ensureExtractor(tabId, tab.url);
  } else {
    if (cmd !== 'ping' && !tab.active) throw new BrowserError('提问页不在前台。');
    if (tab.pendingUrl || tab.url !== args.expected) {
      throw new BrowserError('原网页已跳转，操作已停止。');
    }
    if (cmd === 'ping' || cmd === 'inspectForm' || (cmd === 'draft' && args.action === 'list')) await ensureExtractor(tabId, tab.url, documentId);
  }
  signal?.throwIfAborted();
  try {
    const [res] = await chrome.scripting.executeScript({
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
      func: (c: string, a: Record<string, unknown>) => (globalThis as any).__AISP__.run(c, a),
      args: [cmd, args],
    });
    if (!res) throw new Error('页面没有返回结果');
    if ((res as any).error) throw new Error(String((res as any).error?.message || (res as any).error));
    return { result: res.result as T, documentId: res.documentId };
  } catch (err) {
    throw friendlyScriptError(err, tab.url);
  }
}

/** 仅响应侧栏点击，通过原窗口、标签页和地址键定位原文。 */
export async function locateInTab(ref: TabRef, query: string, occurrence: number, signal: AbortSignal) {
  const original = await getTab(ref.tabId);
  const url = original.url;
  if (ref.windowId == null || !ref.urlKey || !url || await addressKey(url) !== ref.urlKey) {
    throw new BrowserError('原标签页已跳转。');
  }
  const target = { ...ref, url };
  const live = await checkTab(target, signal);
  if ((await chrome.windows.getCurrent()).id !== ref.windowId) throw new BrowserError('当前窗口与原网页所在窗口不一致。');
  signal.throwIfAborted();
  if (!live.active) await chrome.tabs.update(ref.tabId, { active: true });
  await checkActive(target, signal);
  const { result } = await runDocumentExtractor<{ count: number; index: number } | null>(ref.tabId, 'locate', {
    expected: url, windowId: ref.windowId, query, occurrence,
  }, undefined, signal);
  if (!result) throw new BrowserError('原网页不可见或已变化。');
  if (!result.count) throw new BrowserError('当前页未找到这段原文。');
  return result;
}

/** 读取选中文字：遍历所有框架，取第一个非空结果（选中内容可能在 iframe 里） */
export async function readSelection(tabId: number): Promise<NonNullable<ReturnType<typeof selectedText>> & { mainFrame?: boolean }> {
  const tab = await getTab(tabId);
  if (isRestrictedUrl(tab.url)) throw friendlyScriptError('cannot access', tab.url);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: selectedText, args: [CONTEXT_SIDE],
    });
    const hit = results.find(r => r.result?.text);
    return hit?.result ? { ...hit.result, mainFrame: hit.frameId === 0 || undefined }
      : { text: '', title: tab.title || '', url: tab.url || '' };
  } catch (err) {
    throw friendlyScriptError(err, tab.url);
  }
}

export function waitForTabComplete(tabId: number, timeoutMs = 20000): Promise<chrome.tabs.Tab> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      fn();
    };
    const onUpdated = (id: number, info: { status?: string }, tab: chrome.tabs.Tab) => {
      if (id === tabId && info.status === 'complete') finish(() => resolve(tab));
    };
    const timer = setTimeout(() => {
      chrome.tabs.get(tabId).then((t) => finish(() => resolve(t))).catch(() => finish(() => reject(new BrowserError('页面加载超时'))));
    }, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => {
      if (t.status === 'complete') finish(() => resolve(t));
    }).catch(() => finish(() => reject(new BrowserError('标签页已关闭'))));
  });
}

/**
 * 在后台标签页打开网址、执行操作后关闭。
 * 用于需要 JavaScript 渲染的网页（单页应用）和 Google 搜索。
 */
export async function withBackgroundTab<T>(url: string, fn: (tabId: number) => Promise<T>, opts: { settleMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id!;
  try {
    await chrome.tabs.update(tabId, { muted: true }).catch(() => {});
    await waitForTabComplete(tabId, 25000);
    await sleep(opts.settleMs ?? 1200, opts.signal);
    return await fn(tabId);
  } finally {
    chrome.tabs.remove(tabId).catch(() => {});
  }
}

// ---------------- 截图 ----------------

let lastCaptureAt = 0;

async function captureVisible(tab: chrome.tabs.Tab, signal?: AbortSignal, lossless = false): Promise<string> {
  const wait = lastCaptureAt + 600 - Date.now();
  if (wait > 0) await sleep(wait, signal);
  const check = async () => {
    const [current] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    signal?.throwIfAborted();
    if (!current || current.id !== tab.id || current.url !== tab.url || current.pendingUrl) throw new BrowserError('页面已切换，截图已取消。');
  };
  await check();
  lastCaptureAt = Date.now();
  const image = await chrome.tabs.captureVisibleTab(tab.windowId, lossless ? { format: 'png' } : { format: 'jpeg', quality: 85 });
  await check();
  return image;
}

/** 压缩图片到合适的尺寸，减少 token 消耗 */
export async function downscaleImage(dataUrl: string, maxSide = 1600, quality = 0.82): Promise<string> {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1 && blob.size < 1_500_000) {
      bitmap.close();
      return dataUrl;
    }
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return await blobToDataUrl(out);
  } catch {
    return dataUrl;
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

type ViewportCrop = [number, number, number, number];

// 从无损原图按整像素向内裁剪后缩放，失败时终止发送。
async function cropViewport(dataUrl: string, crop: ViewportCrop, signal: AbortSignal) {
  let bitmap: ImageBitmap | undefined;
  try {
    if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error();
    bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    signal.throwIfAborted();
    const [left, top, width, height] = crop;
    const x = Math.ceil(bitmap.width * left / 100), y = Math.ceil(bitmap.height * top / 100);
    const right = Math.floor(bitmap.width * (left + width) / 100), bottom = Math.floor(bitmap.height * (top + height) / 100);
    const w = right - x, h = bottom - y;
    if (!(x >= 0 && y >= 0 && w > 0 && h > 0 && right <= bitmap.width && bottom <= bitmap.height)) {
      throw new BrowserError('裁剪区域越界或不足一个像素。');
    }
    let canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d')!.drawImage(bitmap, x, y, w, h, 0, 0, w, h);
    const scale = Math.min(1, 1600 / Math.max(w, h));
    if (scale < 1) {
      const small = new OffscreenCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
      small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height);
      canvas = small;
    }
    const image = await blobToDataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.91 }));
    if (!/^data:image\/jpeg;base64,.+/.test(image)) throw new Error();
    return { images: [image], note: `当前视口 ${bitmap.width}×${bitmap.height} 像素，局部 [${crop.join(',')}]%，裁剪 ${w}×${h} 像素，输出 ${canvas.width}×${canvas.height} 像素。` };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof BrowserError) throw error;
    throw new BrowserError('本机裁剪失败，未发送整张截图。');
  } finally { bitmap?.close(); }
}

/** captureVisibleTab 截取当前标签页，保留标签选择。 */
export async function captureTab(ref: TabRef, fullPage: boolean, signal: AbortSignal, viewportCrop?: ViewportCrop) {
  if (viewportCrop !== undefined) {
    if (fullPage) throw new BrowserError('viewportCrop 与 fullPage 互斥。');
    const tab = await checkActive(ref, signal);
    const result = await cropViewport(await captureVisible(tab, signal, true), viewportCrop, signal);
    await checkActive(ref, signal);
    return result;
  }
  const { tabId, url } = ref;
  const tab = await getTab(tabId);
  if (!tab.active || tab.url !== url || tab.pendingUrl || isRestrictedUrl(tab.url)) throw new BrowserError('截图页面已切换或不可用。');
  const images: string[] = [];
  if (!fullPage) return { images: [await downscaleImage(await captureVisible(tab, signal))], note: '当前可视区域' };
  const info = await runExtractor<{ y: number; height: number; viewport: number }>(tabId, 'scroll', { to: 'info' });
  const step = Math.max(200, Math.floor(info.viewport * 0.9));
  const total = Math.ceil(Math.max(info.height - info.viewport, 0) / step) + 1;
  try {
    for (let i = 0; i < Math.min(total, 5); i++) {
      signal.throwIfAborted();
      await runExtractor(tabId, 'scroll', { to: i * step });
      images.push(await downscaleImage(await captureVisible(tab, signal)));
    }
  } finally {
    const current = await chrome.tabs.get(tabId).catch(() => null);
    if (current?.active && current.url === tab.url && !current.pendingUrl) await runExtractor(tabId, 'scroll', { to: info.y }).catch(() => {});
  }
  return { images, note: `已截取前 ${images.length} 屏，共约 ${total} 屏` };
}
