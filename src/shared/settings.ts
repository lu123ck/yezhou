// 后台和页面共用设置的默认值、读取、保存与迁移逻辑。
import { CUSTOM_PROVIDER_NAME, DEFAULT_QUICK_PROMPTS } from './constants';
import { TRANSLATION_TARGETS } from './selection';
import type { BuiltinToolName, ModelInfo, ModelRef, ModelToolName, Provider, Settings } from './types';

export const SETTINGS_KEY = 'settings';
export const SETTINGS_SCHEMA = 2;

export function createDefaultSettings(): Settings {
  return {
    schema: SETTINGS_SCHEMA,
    providers: [],
    defaultModel: null,
    selectionModel: null,
    favoriteModels: [],
    temperature: null,
    maxTokens: null,
    useHistory: true,
    preferences: [],
    includeUsage: true,
    customInstructions: '',
    webSearchDefault: false,
    search: {
      provider: 'bing',
      maxResults: 8,
      keys: {},
      searxngUrl: '',
      zhipuEngine: 'search_std',
      bingDomain: 'auto',
    },
    tools: {
      approvalMode: 'read',
      disabled: [],
      maxRounds: 20,
      keepLinks: true,
    },
    mcp: { servers: [] },
    ui: {
      resumeChat: true,
      selectionToolbar: true,
      translationTarget: 'auto',
      theme: 'system',
      fontSize: 'medium',
      sendKey: 'enter',
      trail: 'auto',
      autoTitle: true,
    },
    quickPrompts: DEFAULT_QUICK_PROMPTS.map((p) => ({ ...p })),
  };
}

/** 深度合并：以默认值为骨架，保证新增字段总有值 */
function mergeDefaults<T>(defaults: T, value: unknown): T {
  if (Array.isArray(defaults)) return (Array.isArray(value) ? value : defaults) as T;
  if (defaults && typeof defaults === 'object') {
    const src = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const out: Record<string, unknown> = { ...src };
    for (const [k, dv] of Object.entries(defaults as Record<string, unknown>)) {
      out[k] = k in src ? mergeDefaults(dv, src[k]) : dv;
    }
    return out as T;
  }
  return (value === undefined ? defaults : value) as T;
}

/** 兼容旧版（v0.x 单一 baseUrl/apiKey/model 结构）的设置 */
function migrateLegacy(raw: Record<string, unknown>): Partial<Settings> {
  if (Array.isArray(raw.providers)) return raw as Partial<Settings>;
  const out: Partial<Settings> = {};
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl : '';
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey : '';
  if (baseUrl) {
    const models = Array.isArray(raw.models) ? (raw.models as string[]) : [];
    const current = typeof raw.model === 'string' ? raw.model : '';
    const ids = Array.from(new Set([...models, ...(current ? [current] : [])]));
    const provider: Provider = {
      id: 'provider-legacy',
      name: CUSTOM_PROVIDER_NAME,
      preset: 'custom',
      baseUrl,
      apiKey,
      enabled: true,
      models: ids.map(id => ({ ...guessModelInfo(id), custom: id === current && !models.includes(id) })),
      headers: '',
      extraBody: '',
    };
    out.providers = [provider];
    if (current) out.defaultModel = { providerId: provider.id, modelId: current };
  }
  if (typeof raw.systemPrompt === 'string' && !raw.systemPrompt.startsWith('你是一个浏览器侧边栏AI助手。你可以通过工具读取、检索当前或多个标签页')) out.customInstructions = raw.systemPrompt;
  if (typeof raw.temperature === 'number') out.temperature = raw.temperature;
  return out;
}

// 只改旧版本自动生成的名字，保留用户自取的供应商名称和原有编号。
function renameDefaultProvider(name: string) {
  return typeof name === 'string' ? name.replace(/^中转站(?=\s+\d+$|$)/, CUSTOM_PROVIDER_NAME) : CUSTOM_PROVIDER_NAME;
}

export function storedModelLabel(label?: string) {
  if (!label) return label;
  const split = label.indexOf(' · ');
  return split < 0 ? label : renameDefaultProvider(label.slice(0, split)) + label.slice(split);
}

export function isModelTool(name: BuiltinToolName): name is ModelToolName {
  return name === 'run_script' || name === 'stage_file' || name === 'run_ffmpeg';
}

// 旧工作台只允许本地计算或临时改一页时，不自动扩大到所有网页。
function normalizeModel(m: ModelInfo & { workbench?: boolean; domAccess?: { id?: string; autoRestore?: boolean } }, disabled: BuiltinToolName[], legacy: boolean) {
  if (!('workbench' in m || 'domAccess' in m || 'scriptId' in m || 'importFiles' in m || 'ffmpeg' in m)) return m;
  const { workbench, domAccess, scriptId, importFiles, ffmpeg, ...model } = m;
  if (model.tools !== true) return model;
  const old = legacy && workbench === true;
  let id = workbench === undefined ? scriptId : undefined;
  if (old && typeof domAccess?.autoRestore === 'boolean' && typeof domAccess.id === 'string' && /^dom-[a-z0-9]{8,32}$/.test(domAccess.id)) {
    id = `js-${domAccess.id.slice(4)}`;
  }
  return {
    ...model,
    ...(!disabled.includes('run_script') && typeof id === 'string' && /^js-[a-z0-9]{8,32}$/.test(id) ? { scriptId: id } : {}),
    ...(!disabled.includes('stage_file') && (old || importFiles === true) ? { importFiles: true } : {}),
    ...(!disabled.includes('run_ffmpeg') && (old || ffmpeg === true) ? { ffmpeg: true } : {}),
  };
}

export function normalizeSettings(raw: unknown): Settings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return defaults;
  const migrated = migrateLegacy(raw as Record<string, unknown>);
  const merged = mergeDefaults(defaults, migrated);
  merged.schema = SETTINGS_SCHEMA;
  // PDF 快捷入口按内置提示原文识别；只升级未编辑过的旧默认项。
  merged.quickPrompts = merged.quickPrompts.map(item => {
    const original = item?.id === 'qp-summary' ? '总结当前页面的主要内容：先用一两句话概括，再列出关键要点。'
      : item?.id === 'qp-zh' ? '把当前页面的正文翻译成中文，保留标题层级和列表格式。内容很长时先翻译前半部分，并告诉我还剩多少。' : undefined;
    if (!original || item.prompt !== original) return item;
    const current = defaults.quickPrompts.find(p => p.id === item.id);
    return current && current.name === item.name && current.autoSend === item.autoSend ? { ...item, prompt: current.prompt } : item;
  });
  const legacy = merged as Settings & { contextMessages?: unknown };
  if ((raw as { contextMessages?: number }).contextMessages === 0) merged.useHistory = false;
  delete legacy.contextMessages;
  merged.useHistory = merged.useHistory === true;
  merged.preferences = merged.preferences.filter(p => typeof p === 'string' && p.trim()).slice(0, 20).map(p => p.trim().slice(0, 500));
  delete (merged.ui as { explainContext?: boolean }).explainContext;
  if (!Object.hasOwn(TRANSLATION_TARGETS, merged.ui.translationTarget)) merged.ui.translationTarget = 'auto';
  if (!['read', 'all', 'ask'].includes(merged.tools.approvalMode)) merged.tools.approvalMode = 'ask';
  merged.providers = merged.providers.map(p => {
    const provider = mergeDefaults<Provider>({ id: p.id, name: '', baseUrl: '', apiKey: '', enabled: true, models: [], headers: '', extraBody: '' }, p);
    if (!provider.preset || provider.preset === 'custom') provider.name = renameDefaultProvider(provider.name);
    if (typeof provider.transcriptionModel !== 'string' || !provider.transcriptionModel.trim()) delete provider.transcriptionModel;
    provider.models = provider.models.map(m => normalizeModel(m, merged.tools.disabled, (migrated.schema ?? 1) < 2));
    return provider;
  });
  // 旧全局禁用项已经折入每个模型。对比回答的临时限制仅在运行时添加。
  merged.tools.disabled = merged.tools.disabled.filter(name => !isModelTool(name));
  return merged;
}

export async function loadSettings(): Promise<Settings> {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(data[SETTINGS_KEY]);
}

// 包括暂未选用的模型：另一个窗口可能在编辑旧的供应商目录。
export function modelToolsKey(settings: Settings) {
  const current = resolveModel(settings);
  const grants = settings.providers.flatMap(p => p.models.flatMap(m => m.scriptId || m.importFiles || m.ffmpeg
    ? [[p.id, p.baseUrl, m.id, m.scriptId, !!m.importFiles, !!m.ffmpeg]] : []));
  const windows = settings.providers.flatMap(p => p.models.flatMap(m => m.contextWindow || m.compressAt || m.reportedWindow
    ? [[p.id, m.id, m.contextWindow, m.compressAt, m.reportedWindow]] : []));
  return JSON.stringify([current?.provider.id, current?.provider.baseUrl, current?.model.id, current?.model.tools, grants, settings.tools.disabled, settings.tools.approvalMode, settings.tools.keepLinks,
    windows, settings.useHistory, settings.preferences, settings.maxTokens,
    settings.providers.filter(p => p.transcriptionModel).map(p => [p.id, p.transcriptionModel])]);
}

export async function saveSettings(settings: Settings, previous: Settings, editModelTools = false): Promise<void> {
  // 在同一把锁内核对最新授权和草稿，再保存工具设置。
  await navigator.locks.request(SETTINGS_KEY, async () => {
    const latest = await loadSettings();
    const conflict = '其他窗口已更新设置，本次修改未保存。';
    if (modelToolsKey(previous) !== modelToolsKey(latest)) throw new Error(conflict);
    const current = resolveModel(latest);
    for (const p of settings.providers) for (const m of p.models) {
      if (!(m.scriptId || m.importFiles || m.ffmpeg)) continue;
      const saved = findModel(latest, { providerId: p.id, modelId: m.id });
      if (!saved || saved.provider.baseUrl !== p.baseUrl) throw new Error(conflict);
      if (editModelTools && saved.model === current?.model) continue;
      if ((m.scriptId && saved.model.scriptId !== m.scriptId) || (m.importFiles && !saved.model.importFiles)
        || (m.ffmpeg && !saved.model.ffmpeg)) throw new Error(conflict);
    }
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  });
}

// ---------------- 模型能力推断 ----------------

const VISION_RE = /(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|o1(?!-mini)|o3|o4|chatgpt-4o|claude|gemini|gemma-3|qwen.*vl|qvq|qwen3\.5|qwen-?omni|glm-4(\.\d)?v|glm-4\.5v|glm-5v|vision|pixtral|llava|internvl|minicpm-v|doubao.*(vision|1\.5|1-5|seed)|step-1v|yi-vision|kimi-k2\.5|moonshot-v1-.*-vision|grok-(2-vision|4)|llama-?4|mistral-(medium|small)-3)/i;
const NO_TOOLS_RE = /(deepseek-reasoner|deepseek-r1(?!.*0528)|-r1-distill|qwq-32b-preview|o1-mini|o1-preview|embedding|whisper|tts|dall-e|gpt-image|stable-diffusion|flux|rerank|moderation)/i;
const REASONING_RE = /(reasoner|-r1|thinking|think|qwq|qvq|o1|o3|o4|gpt-5|grok-[34]|kimi-k2\.5|glm-4\.[5-9]|glm-5|claude-.*(sonnet-4|opus-4)|gemini-(2\.5|3))/i;
const NON_CHAT_RE = /(embedding|embed|whisper|tts|dall-e|gpt-image|stable-diffusion|flux|rerank|moderation|speech|audio-|transcribe)/i;

export function guessModelInfo(id: string, ownedBy?: string): ModelInfo {
  return {
    id,
    enabled: !NON_CHAT_RE.test(id),
    vision: VISION_RE.test(id),
    tools: !NO_TOOLS_RE.test(id),
    reasoning: REASONING_RE.test(id),
    ownedBy,
  };
}

export function isLikelyChatModel(id: string): boolean {
  return !NON_CHAT_RE.test(id);
}

// ---------------- 查找工具 ----------------

export function findModel(settings: Settings, ref: ModelRef | null | undefined) {
  if (!ref) return null;
  const provider = settings.providers.find((p) => p.id === ref.providerId);
  if (!provider) return null;
  const model = provider.models.find((m) => m.id === ref.modelId);
  if (!model) return null;
  return { provider, model };
}

/** 当前可用的第一个模型（默认模型失效时兜底） */
export function firstAvailableModel(settings: Settings): ModelRef | null {
  for (const p of settings.providers) {
    if (!p.enabled) continue;
    const m = p.models.find((x) => x.enabled);
    if (m) return { providerId: p.id, modelId: m.id };
  }
  return null;
}

export function enabledModel(settings: Settings, ref?: ModelRef | null) {
  const found = findModel(settings, ref);
  return found?.provider.enabled && found.model.enabled ? found : null;
}

export function resolveModel(settings: Settings, preferred?: ModelRef | null) {
  const chosen = enabledModel(settings, preferred) ?? enabledModel(settings, settings.defaultModel);
  if (chosen) return chosen;
  // 主模型退出目录时优先留在原供应商，只有该服务不可用时才沿用全局兜底。
  const provider = settings.providers.find(p => p.enabled && p.id === settings.defaultModel?.providerId);
  const model = provider?.models.find(m => m.enabled);
  return provider && model ? { provider, model } : enabledModel(settings, firstAvailableModel(settings));
}

/** 各模型独立授权，切换时断开旧连接。已保存的展示结果属于本机用户，不包含授权。 */
export function activeScriptId(settings: Settings) {
  const model = resolveModel(settings)?.model;
  return model?.tools && !settings.tools.disabled.includes('run_script') ? model.scriptId : undefined;
}

export function modelToolEnabled(settings: Settings, name: ModelToolName) {
  if (name === 'run_script') return !!activeScriptId(settings);
  const model = resolveModel(settings)?.model;
  return !!model?.tools && !settings.tools.disabled.includes(name) && (name === 'stage_file' ? model.importFiles : model.ffmpeg) === true;
}

// 等待模型回复或操作确认时，其他侧栏可能已经换了主模型或关掉工具。
export async function checkModelTool(settings: Settings, name: ModelToolName) {
  const latest = await loadSettings();
  const before = resolveModel(settings), current = resolveModel(latest);
  if (!before || !current || before.provider.id !== current.provider.id || before.provider.baseUrl !== current.provider.baseUrl
    || before.model.id !== current.model.id || !modelToolEnabled(settings, name) || !modelToolEnabled(latest, name)
    || (name === 'run_script' && before.model.scriptId !== current.model.scriptId)) {
    throw new Error('主模型设置已更改或工具已关闭。');
  }
  return latest;
}

export function resolveSelectionModel(settings: Settings, override?: ModelRef) {
  // 只有未指定划词模型时才使用主模型。
  const ref = override ?? settings.selectionModel;
  return ref ? enabledModel(settings, ref) : resolveModel(settings);
}

export function sameModel(a?: ModelRef | null, b?: ModelRef | null) {
  return !!a && !!b && a.providerId === b.providerId && a.modelId === b.modelId;
}

export function providerLabel(settings: Settings, p: Provider) {
  const sameName = settings.providers.filter(x => x.name === p.name);
  return sameName.length > 1 ? `${p.name} ${sameName.findIndex(x => x.id === p.id) + 1}` : p.name;
}

export function parseJsonObject(text: string): Record<string, unknown> {
  if (!text || !text.trim()) return {};
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请填写 JSON 对象，例如 {"key": "value"}');
  return value as Record<string, unknown>;
}

export function parseHeaders(text: string): Record<string, string> {
  const obj = parseJsonObject(text);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = String(v);
  return out;
}
