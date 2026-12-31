import type { BuiltinToolName, ChatMessage, ModelRef, Settings } from '@/shared/types';
import { enabledModel, resolveModel, sameModel } from '@/shared/settings';
import { runAgent, type RunOptions } from './run';

// 对比回答独立生成。仅主模型执行外部动作，避免重复打开页面、发出 MCP 写入或弹出互相覆盖的授权框。
const primaryOnly: BuiltinToolName[] = ['list_tabs', 'inspect_form', 'fill_form', 'screenshot', 'view_image', 'fetch_url', 'open_url', 'web_search', 'run_script', 'stage_file', 'run_ffmpeg'];

export function comparisonTargets(settings: Settings, extra: ModelRef[]) {
  const main = resolveModel(settings);
  if (!main) throw new Error('尚未选择对话模型。');
  const refs: ModelRef[] = [{ providerId: main.provider.id, modelId: main.model.id }];
  for (const ref of extra) {
    if (refs.some(x => sameModel(x, ref))) continue;
    if (!enabledModel(settings, ref)) throw new Error('对比模型已停用。');
    refs.push(ref);
  }
  if (refs.length > 3) throw new Error('一次最多对比三个模型。');
  return refs;
}

export async function runComparison(options: RunOptions, extra: ModelRef[]) {
  if (!extra.length) return runAgent(options);
  const targets = comparisonTargets(options.settings, extra);
  const responses: ChatMessage[] = [];
  const snapshot = (): ChatMessage => ({ ...responses[0], alternatives: responses.slice(1) });
  await Promise.all(targets.map((ref, i) => {
    const settings = i === 0 ? options.settings : {
      ...options.settings, defaultModel: ref,
      tools: { ...options.settings.tools, disabled: [...options.settings.tools.disabled, ...primaryOnly] },
    };
    return runAgent({ ...options, settings, comparison: i !== 0, connectPage: i ? undefined : options.connectPage, windowTabs: i ? undefined : options.windowTabs,
      reviewDraft: i ? undefined : options.reviewDraft, reviewForm: i ? undefined : options.reviewForm, mcp: !i && options.mcp, web: !i && options.web,
      update(message) {
        responses[i] = message;
        options.update(snapshot());
      },
    });
  }));
  return snapshot();
}
