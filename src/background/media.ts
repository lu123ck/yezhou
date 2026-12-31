import { assetPath } from '@/core/browser/tabs';
import { loadSettings, modelToolEnabled } from '@/shared/settings';
import type { Settings } from '@/shared/types';

const id = 'yezhou-media';
const matches = ['https://*/*', 'http://*/*'];
let pending = Promise.resolve();

export function mediaEnabled(settings: Settings) {
  return modelToolEnabled(settings,'stage_file') && !settings.tools.disabled.includes('list_links') && !settings.tools.disabled.includes('fetch_url');
}

// 动态入口只为已允许查找并导入文件的主模型准备。串行重读设置，避免较迟完成的注册盖过撤权。
export function syncMedia() {
  pending = pending.then(async () => {
    const [settings, scripts] = await Promise.all([loadSettings(), chrome.scripting.getRegisteredContentScripts({ids:[id]})]);
    const enabled = mediaEnabled(settings), path = assetPath('inject/media.js');
    if (scripts.length && (!enabled || scripts[0].js?.[0] !== path)) {
      await chrome.scripting.unregisterContentScripts({ids:[id]});
    } else if (scripts.length) return;
    if (enabled) await chrome.scripting.registerContentScripts([{id, matches, js:[path], world:'MAIN', runAt:'document_start'}]);
  }).catch(() => { console.warn('未能更新脚本播放器关联，仍可查询页面播放器和媒体会话。'); });
  return pending;
}
