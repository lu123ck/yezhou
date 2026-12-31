import { serviceUrl } from '@/core/browser/fetch';
import { chatCompletion } from '@/core/llm/chat';
import { LlmError } from '@/core/llm/errors';
import { isRestrictedUrl } from '@/core/util/text';
import { pageAccess, pageTitle } from '@/core/browser/pageAccess';
import { activeScriptId, loadSettings, normalizeSettings, providerLabel, resolveModel, resolveSelectionModel, SETTINGS_KEY } from '@/shared/settings';
import { MAX_SELECTION, selectionInstruction, selectionMaterial, selectionPrefs, selectionQuote, validQuote, validSelection, type SelectionReply } from '@/shared/selection';
import type { PendingAction, QuoteContent } from '@/shared/types';
import { registerLayers } from './layers';
import { mediaEnabled, syncMedia } from './media';

registerLayers();
// 关闭标签后释放会话地址；保留同标签后退、前进和刷新的能力，持久层仅按内容指纹管理。
chrome.tabs.onRemoved?.addListener(id => {
  void chrome.storage.session.get('pdf-tab:'+id).then(async values=>{
    const ticket = values['pdf-tab:'+id];
    if (typeof ticket === 'string') await chrome.storage.session.remove(['pdf-tab:'+id,'pdf-reader:'+ticket]);
  });
});
const commands = {
  explain: '解释选中文字', translate: '翻译成中文', summarize: '总结此页', ask: '引用到页舟',
};

// 后台每次启动都按已保存的授权同步媒体脚本，覆盖原路径重载。
void syncMedia();
chrome.runtime.onStartup.addListener(() => { void syncMedia(); });
chrome.runtime.onInstalled.addListener(async () => {
  void syncMedia();
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  await chrome.contextMenus.removeAll();
  for (const [id, title] of Object.entries(commands)) {
    chrome.contextMenus.create({ id, title, contexts: id === 'summarize' ? ['page'] : ['selection'] });
  }
});

function show(tab: chrome.tabs.Tab, type?: PendingAction['type'], content?: QuoteContent, fromMenu = false) {
  // 在用户手势的同步回调里打开，等打开成功再向对应窗口投递一次性草稿。
  return chrome.sidePanel.open({ windowId: tab.windowId }).then(async () => {
    if (!type) return;
    const id = crypto.randomUUID();
    const action: PendingAction = { id, type, tabId: tab.id, createdAt: Date.now() };
    if (content) {
      const site = pageAccess(tab.url).site;
      let context = content.context;
      if (fromMenu && (type === 'explain' || type === 'ask') && tab.id != null && !content.originalLength) {
        const saved = await chrome.tabs.sendMessage(tab.id, { type: 'selection:context', text: content.text }, { frameId: 0 }).catch(() => null);
        if (saved && validQuote({ ...content, context: saved })) context = saved;
      }
      action.quote = { id, site, title: pageTitle(tab.title || '',tab.url || ''),
        text: content.text, context, originalLength: content.originalLength, result: content.result };
    }
    await chrome.storage.session.set({ [`action-${tab.windowId}`]: action });
  });
}

chrome.action.onClicked.addListener(tab => { void show(tab).catch(() => {}); });
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const name = String(info.menuItemId);
  if (!tab || !Object.hasOwn(commands, name)) return;
  const text = info.selectionText?.trim();
  void show(tab, name as PendingAction['type'], text && name !== 'summarize' ? selectionQuote(text, null, '') : undefined,
    !info.editable && !info.frameId && !isRestrictedUrl(tab.url)).catch(() => {});
});
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'summarize-page' && tab) void show(tab, 'summarize').catch(() => {});
});

function webpage(sender?: chrome.runtime.MessageSender): sender is chrome.runtime.MessageSender & { tab: chrome.tabs.Tab } {
  return !!sender?.tab && sender.id === chrome.runtime.id && sender.frameId === 0 && /^https?:\/\//i.test(sender.url || '') && !isRestrictedUrl(sender.url);
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!webpage(sender)) return false;
  if (msg?.type === 'media:enabled') {
    void loadSettings().then(s => respond(!sender.tab.incognito && mediaEnabled(s))).catch(() => respond(false));
    return true;
  }
  if (msg?.type === 'selection:preferences') {
    void loadSettings().then(s => respond(selectionPrefs(s.ui))).catch(() => respond(null));
    return true;
  }
  if (msg?.type === 'selection:models') {
    // 仅用户展开切换器时传递可选名称和 ID，地址、密钥和请求头始终留在后台。
    void loadSettings().then(s => {
      if (!s.ui.selectionToolbar) return respond([]);
      respond(s.providers.filter(p => p.enabled).flatMap(p => {
        const providerName = providerLabel(s, p);
        return p.models.filter(m => m.enabled).map(m => ({ providerId: p.id, providerName, modelId: m.id }));
      }));
    }).catch(() => respond([]));
    return true;
  }
  if (msg?.type === 'selection:ask' && validQuote(msg.quote)) {
    void show(sender.tab, 'ask', msg.quote).then(() => respond(true)).catch(() => respond(false));
    return true;
  }
  return false;
});

// 设置变化只下发无敏感信息的偏好，不刷新页面也可以立即停用工具条。
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  const { newValue, oldValue } = changes[SETTINGS_KEY];
  const next = normalizeSettings(newValue), previous = normalizeSettings(oldValue);
  const stopMedia = mediaEnabled(previous) && !mediaEnabled(next);
  if (stopMedia || mediaEnabled(next)) void syncMedia();
  const prefs = selectionPrefs(next.ui);
  const refreshToolbar = JSON.stringify(prefs) !== JSON.stringify(selectionPrefs(previous.ui));
  const oldId = activeScriptId(previous);
  const revoked = oldId && oldId !== activeScriptId(next);
  const before = resolveModel(previous), after = resolveModel(next);
  const resetForm = before?.provider.id !== after?.provider.id || before?.provider.baseUrl !== after?.provider.baseUrl
    || before?.model.id !== after?.model.id || before?.model.tools !== after?.model.tools || oldId !== activeScriptId(next)
    || previous.tools.approvalMode !== next.tools.approvalMode
    || (['inspect_form', 'fill_form','read_content'] as const).some(name => next.tools.disabled.includes(name) && !previous.tools.disabled.includes(name));
  if (!refreshToolbar && !revoked && !resetForm && !stopMedia) return;
  void chrome.tabs.query({ url: ['https://*/*', 'http://*/*'] }).then(tabs => {
    for (const t of tabs) if (t.id != null && !t.discarded) {
      const send = (message: object) => void chrome.tabs.sendMessage(t.id!, message, { frameId: 0 }).catch(() => {});
      if (refreshToolbar) send({ type: 'selection:update', prefs });
      if (stopMedia) send({ type: 'media:stop' });
      // 只通知旧文档清理，不下发模型、地址、密钥或新编号。
      if (revoked) send({ type: 'script:revoke', id: oldId });
      if (resetForm) void chrome.tabs.sendMessage(t.id, { type: 'form:reset' }).catch(() => {});
    }
  });
});

// 解释使用划词时的局部语境，翻译和总结只发选文；不带对话历史、整页文字或工具。
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'selection:run' || !webpage(port.sender)) { port.disconnect(); return; }
  const controller = new AbortController();
  let started = false;
  const post = (value: SelectionReply) => {
    if (!controller.signal.aborted) {
      try { port.postMessage(value); } catch { controller.abort(); }
    }
  };
  port.onDisconnect.addListener(() => controller.abort());
  port.onMessage.addListener(async (request: unknown) => {
    if (started) return;
    started = true;
    if (!validSelection(request)) {
      post({ type: 'error', text: `请选中 1 到 ${MAX_SELECTION} 个字符。` });
      return;
    }
    try {
      const settings = await loadSettings();
      if (!settings.ui.selectionToolbar) return post({ type: 'error', text: '划词工具已关闭。' });
      const selected = resolveSelectionModel(settings, request.model);
      if (!selected) return post({ type: 'error', text: '请在「设置 → 通用 → 划词默认模型」中重新选一个模型。' });
      const { provider, model } = selected;
      post({ type: 'model', label: `${providerLabel(settings, provider)} · ${model.id}`, withContext: !!request.context });
      serviceUrl(provider.baseUrl);
      controller.signal.throwIfAborted();
      const reply = await chatCompletion({
        provider, model: model.id, temperature: settings.temperature, maxTokens: settings.maxTokens,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
        messages: [{ role: 'system', content: selectionInstruction(request) }, { role: 'user', content: selectionMaterial(request) }],
        callbacks: { onText: text => post({ type: 'delta', text }) },
      });
      if (!reply.text.trim()) return post({ type: 'error', text: '模型回复为空。' });
      post({ type: 'done', text: reply.text, truncated: reply.finishReason === 'length' });
    } catch (err) {
      // 服务端错误可能包含请求头或私有地址，不将原始报错交给网页。
      const code = err instanceof LlmError ? err.status : 0;
      const text = code === 401 || code === 403 ? `认证失败（HTTP ${code}）。`
        : code === 429 ? '请求过多或额度不足（HTTP 429）。'
        : `请求未完成${code ? `（HTTP ${code}）` : ''}。`;
      post({ type: 'error', text });
    }
  });
});
