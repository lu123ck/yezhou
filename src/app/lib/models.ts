import { serviceUrl } from '@/core/browser/fetch';
import { uid } from '@/core/util/id';
import { fetchModels, normalizeBaseUrl, type RemoteModel } from '@/core/llm/chat';
import { validContextWindow } from '@/shared/modelContext';
import { guessModelInfo, isLikelyChatModel, parseHeaders, parseJsonObject, providerLabel, resolveModel } from '@/shared/settings';
import type { ModelInfo, ModelRef, ModelToolName, Provider, Settings } from '@/shared/types';

export function mergeModels(current: ModelInfo[], incoming: RemoteModel[], mode: Provider['modelMode'] = 'all') {
  const previous = new Map(current.map(m => [m.id, m]));
  const result = new Map<string, ModelInfo>();
  for (const model of incoming) {
    if (result.has(model.id)) continue;
    const saved = previous.get(model.id);
    const entry = saved ?? guessModelInfo(model.id, model.ownedBy);
    if (!saved && mode === 'selected') entry.enabled = false;
    const { reportedWindow } = model;
    result.set(model.id, validContextWindow(reportedWindow) ? { ...entry, reportedWindow } : entry);
  }
  for (const model of current) if (model.custom && !result.has(model.id)) result.set(model.id, model);
  return Array.from(result.values());
}

// 模式只决定新增模型的默认值。切换时一次性调整本服务的开关，不复制模型能力或授权。
export function withModelMode(p: Provider, mode: 'all' | 'selected', keep: (ModelRef | null)[], restore?: ReadonlyMap<string, boolean>): Provider {
  if (mode === (p.modelMode ?? 'all')) return p;
  const ids = new Set(keep.flatMap(ref => ref?.providerId === p.id ? [ref.modelId] : []));
  return { ...p, modelMode: mode, models: p.models.map(m => {
    const enabled = restore?.get(m.id) ?? (mode === 'selected'
      ? m.enabled && (!!m.custom || ids.has(m.id)) : m.enabled || isLikelyChatModel(m.id));
    return enabled === m.enabled ? m : { ...m, enabled };
  }) };
}

export function filterModels(models: ModelInfo[], query: string, enabledOnly: boolean, prefix = '') {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return models.filter(m => {
    if (enabledOnly && !m.enabled) return false;
    const text = `${prefix} ${m.id} ${m.ownedBy || ''}`.toLowerCase();
    return terms.every(term => text.includes(term));
  });
}

export function setModelsEnabled(models: ModelInfo[], matches: ModelInfo[], enabled: boolean) {
  const selected = new Set(matches);
  return models.map(m => selected.has(m) && m.enabled !== enabled ? { ...m, enabled } : m);
}

export function verifiedProvider(p: Provider): Provider {
  const baseUrl = normalizeBaseUrl(p.baseUrl);
  const url = serviceUrl(baseUrl);
  if (url.search || url.hash) throw new Error('请去掉 Base URL 中的查询参数和锚点。');
  parseHeaders(p.headers);
  parseJsonObject(p.extraBody);
  return { ...p, name: p.name.trim() || url.hostname, baseUrl, apiKey: p.apiKey.trim() };
}

export async function discover(p: Provider, signal?: AbortSignal): Promise<Provider> {
  const verified = verifiedProvider(p);
  const list = await fetchModels(verified, signal ?? AbortSignal.timeout(18000));
  if (!list.length) throw new Error('模型列表为空。展开「手动添加模型」即可填写 ID。');
  return { ...verified, modelsFetchedAt: Date.now(), models: mergeModels(verified.models, list, verified.modelMode) };
}

export function withProviders(settings: Settings, providers: Provider[], preferred?: ModelRef | null): Settings {
  const selection = resolveModel({ ...settings, providers }, preferred);
  const favoriteModels = settings.favoriteModels.filter(ref => providers.some(p => p.id === ref.providerId));
  return { ...settings, providers, favoriteModels, defaultModel: selection ? { providerId: selection.provider.id, modelId: selection.model.id } : null };
}

export function withModelContext(settings: Settings, patch: Pick<ModelInfo, 'contextWindow' | 'compressAt'>): Settings {
  const current = resolveModel(settings);
  if (!current) return settings;
  return { ...settings, providers: settings.providers.map(p => p !== current.provider ? p : {
    ...p, models: p.models.map(m => m === current.model ? { ...m, ...patch } : m),
  }) };
}

export function withModelTool(settings: Settings, name: ModelToolName, enabled: boolean, savedScriptId?: string): Settings {
  const current = resolveModel(settings);
  if (!current?.model.tools) return settings;
  // 同一份草稿里先关后开，不撤销已保存的网页改动。
  const patch = name === 'run_script' ? { scriptId: enabled ? current.model.scriptId ?? savedScriptId ?? uid('js') : undefined }
    : name === 'stage_file' ? { importFiles: enabled } : { ffmpeg: enabled };
  return { ...settings, providers: settings.providers.map(p => p !== current.provider ? p : {
    ...p, models: p.models.map(m => m === current.model ? { ...m, ...patch } : m),
  }) };
}

export function modelGroups(settings: Settings, query: string, filter: string) {
  return settings.providers.filter(p => p.enabled && (filter === 'all' || filter === 'stars' || filter === p.id)).map(provider => {
    const prefix = `${providerLabel(settings, provider)} ${provider.baseUrl}`;
    let models = filterModels(provider.models, query, true, prefix);
    if (filter === 'stars') {
      const ids = new Set(settings.favoriteModels.filter(f => f.providerId === provider.id).map(f => f.modelId));
      models = models.filter(m => ids.has(m.id));
    }
    return { provider, models };
  }).filter(g => g.models.length);
}
