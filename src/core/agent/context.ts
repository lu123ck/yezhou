import type { ApiMessage, ApiTool } from '@/core/llm/chat';
import type { ContextUsage, ConversationDigest, ModelInfo, Provider, Settings } from '@/shared/types';
import { parseJsonObject } from '@/shared/settings';
import { searchDocs } from '@/core/content/search';
import { modelContext } from '@/shared/modelContext';
import { digestMessage, summarize, type HistoryState } from './digest';
import { estimate, excerpt, messageTokens, toolTokens } from './tokens';

export interface TurnInput {
  current: ApiMessage;
  question: number;
  /** 只以用户本次问题找回被折叠的工具片段，不使用页面索引或引用中的文字。 */
  query?: string;
  // 自动内联的文档可降级为 file: 引用；用户主动附加的网页和图片保留全文。
  fileRefs?: ApiMessage;
  needsReader?: boolean;
}
export interface TaskStep {
  messages: ApiMessage[];
  summary: string;
}
interface RequestPlan {
  model: ModelInfo;
  maxTokens: number | null;
  system: string;
  tools: ApiTool[];
  history: HistoryState;
  input: TurnInput;
  steps: TaskStep[];
  final?: string;
  scale?: number;
  retry?: boolean;
  progress?: string;
}
export interface Plan {
  messages: ApiMessage[];
  usage: ContextUsage;
  digest?: ConversationDigest;
  deferred: boolean;
  shortened: boolean;
  omittedImages?: boolean;
  error?: string;
}
export function requestedOutput(settings: Settings, provider: Provider) {
  try {
    const extra = parseJsonObject(provider.extraBody);
    for (const value of [extra.max_completion_tokens, extra.max_tokens]) {
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
    }
  } catch { /* 与请求体构造一样忽略无效的扩展参数。 */ }
  return settings.maxTokens;
}
export const outputReserve = (window: number, max: number | null) =>
  max && Number.isFinite(max) && max > 0 ? Math.ceil(max) : Math.min(8192, Math.ceil(window * .125));
export const sumTokens = (messages: ApiMessage[]) => messages.reduce((n,m) => n + messageTokens(m), 0);

export function inputBudget(model: ModelInfo, maxTokens: number | null, scale = 1) {
  const { window, percent } = modelContext(model);
  const reserve = outputReserve(window, maxTokens);
  const factor = Math.max(1, Math.min(2, scale));
  const hard = Math.floor((window - reserve) / factor);
  return { window, percent, reserve, hard, threshold: Math.min(hard, Math.floor(window * percent / 100 / factor)) };
}

function fitHistory(history: HistoryState, room: number, goal: number, compress: boolean) {
  const { turns, original, digest: existing } = history;
  const digest = existing && digestMessage(existing);
  const size = turns.reduce((n,t) => n + t.cost, digest ? messageTokens(digest) : 0);
  const whole = () => ({ messages: [...(digest ? [digest] : []), ...turns.flatMap(t => t.messages)], digest: existing, omitted: existing?.count });
  if (!compress || (size <= goal && size <= room)) return whole();
  // 不切开一轮问答。尽可能保留最近的原话，必要时再让出空间给新问题。
  const target = Math.min(room, Math.max(goal, Math.min(room, 320)));
  const buffer = Math.min(2800, Math.floor(target * .32));
  let index = turns.length, remaining = target;
  while (index && remaining - turns[index - 1].cost >= buffer) remaining -= turns[--index].cost;
  const end = turns[index - 1]?.end ?? existing?.count ?? 0;
  const introCost = messageTokens(digestMessage({ count: end, through: '', text: '' }));
  const prefix = existing?.count === end && digest && messageTokens(digest) <= remaining
    ? existing : summarize(original, end, Math.min(3200, remaining - introCost));
  const messages = turns.slice(index).flatMap(t => t.messages);
  if (prefix) messages.unshift(digestMessage(prefix));
  else if (end && size <= room) return whole();
  else if (end) {
    const notice: ApiMessage = { role: 'user', content: `前 ${end} 条历史已省略。` };
    if (messageTokens(notice) <= remaining) messages.unshift(notice);
  }
  // 小段对话的摘录不应比原文还长。
  if (size <= room && sumTokens(messages) >= size) return whole();
  return { messages, digest: prefix, omitted: end };
}
function stepDigest(steps: TaskStep[], budget: number, progress?: string, omittedImages = false): ApiMessage[] {
  if (!steps.length || budget < 60) return [];
  const prefix = (omittedImages ? '上一步因空间不足未附上图片。\n' : '')
    + '本轮已处理的工具记录摘要：\n';
  const room = budget - estimate(prefix) - 6;
  const text = excerpt([...steps.map((s,i) => `${i+1}. ${s.summary}`), progress || ''].join('\n').trim(), room);
  return text ? [{ role: 'assistant', content: prefix + text }] : [];
}
// 不修改原始调用或参数，工具消息与对应的 assistant/tool_calls 始终作为一个单元保留。
function fitStep(messages: ApiMessage[], room: number) {
  if (sumTokens(messages) <= room) return messages;
  const replies = messages.filter(m => m.role === 'tool' && typeof m.content === 'string');
  const sizes = replies.map(m => estimate(m.content as string)).sort((a,b) => a - b);
  let budget = room - sumTokens(messages) + sizes.reduce((n,s) => n + s, 0);
  // 先扣掉短结果，把剩余空间留给长结果，避免一条算式挤走半篇文章。
  let count = sizes.length;
  for (const size of sizes) {
    if (size * count > budget) break;
    budget -= size; count--;
  }
  if (!count || budget < count * 90) return;
  const share = Math.floor(budget / count);
  const header = '首尾片段：\n';
  const shortened = messages.map(m => {
    if (m.role !== 'tool' || typeof m.content !== 'string' || estimate(m.content) <= share) return m;
    return { ...m, content: header + excerpt(m.content, share - estimate(header)) };
  });
  if (sumTokens(shortened) <= room) return shortened;
}

// 不把网页正文写死在持久摘要里。只在本次已通过权限和版本核对的折叠资料中找相关原句。
function relatedReceipts(history: HistoryState, omitted: number, query: string, budget: number): ApiMessage[] {
  if (!history.materials?.size || !omitted || budget < 120 || query.trim().length < 2) return [];
  const docs = [];
  let remaining = 180000;
  for (let i = omitted - 1; i >= 0 && remaining > 0; i--) {
    for (const item of history.materials.get(history.original[i]) ?? []) {
      if (remaining <= 0) break;
      docs.push({ sourceId:item.来源, text:item.结果.slice(0,remaining) });
      remaining -= item.结果.length;
    }
  }
  const hits = searchDocs(docs,query.trim().slice(0,160),3);
  const snippets = hits.filter(hit => hit.score >= 1).map(hit => `${hit.sourceId}：${hit.snippet}`);
  if (!snippets.length) return [];
  const header = '历史工具资料相关片段：\n';
  const content = header + excerpt(snippets.join('\n'),budget - estimate(header) - 8);
  return [{ role:'assistant', content }];
}

/** 每次模型请求前重新规划。保留本次问题与资料、保护最近一次工具结果，旧记录按完整轮次折叠。 */
export function planContext(p: RequestPlan): Plan {
  const { window, percent, reserve, hard, threshold } = inputBudget(p.model, p.maxTokens, p.scale);
  const system: ApiMessage = { role: 'system', content: p.system };
  const final: ApiMessage[] = p.final ? [{ role: 'user', content: p.final }] : [];
  const definitions = toolTokens(p.tools);
  const fixed = messageTokens(system) + definitions + sumTokens(final) + 3;
  const deferred = !!p.input.fileRefs && (p.retry || fixed + messageTokens(p.input.current) + (p.steps.length ? 320 : 0) > hard);
  const question = deferred ? p.input.fileRefs! : p.input.current;
  const base = fixed + messageTokens(question);
  const available = Math.max(0, hard - base);
  const previousSize = p.history.turns.reduce((n,t) => n + t.cost, p.history.digest ? messageTokens(digestMessage(p.history.digest)) : 0);
  const steps = p.steps;
  const costs = steps.map(s => sumTokens(s.messages));
  const full = base + previousSize + costs.reduce((a,b) => a+b,0);
  const compress = !!p.retry || full >= threshold;
  // 触发后保留余量，避免每一小步都在阈值附近来回压缩。
  const target = Math.max(0, Math.floor((p.retry ? Math.min(full * .56, threshold * .6) : threshold * .76) - base));
  let recent = steps.flatMap(s => s.messages), folded = 0, shortened = false, omittedImages = false;
  let error: string | undefined;
  if (reserve >= window) error = '最大输出占满了上下文窗口。';
  else if (fixed >= hard) error = '系统指令和工具说明已占满输入空间。';
  else if (base > hard) error = '问题和附件超出上下文窗口，消息未发送。';
  if (compress && steps.length && !error) {
    const last = steps.at(-1)!;
    const keep = Math.min(available, Math.max(target, Math.min(available, 240)));
    // 为已处理或已拒绝的操作预留回执空间。
    const priorRoom = steps.length > 1 ? Math.min(420, Math.max(110, Math.floor(available * .12))) : 0;
    const historyRoom = Math.min(previousSize, 320, Math.floor(available * .18));
    const lastRoom = Math.max(0, available - priorRoom - historyRoom);
    const preferred = p.retry ? Math.max(240, Math.floor(costs.at(-1)! * .5)) : Math.max(keep, Math.floor(lastRoom * .65));
    const latest = fitStep(last.messages, Math.min(lastRoom, preferred)) ?? fitStep(last.messages, lastRoom);
    if (!latest) {
      // 超长脚本本身可能大于整个窗口。只传执行回执，不把截断脚本伪装成一次新的调用。
      omittedImages = last.messages.some(m => Array.isArray(m.content) && m.content.some(part => part.type === 'image_url'));
      recent = stepDigest(steps, Math.min(available, 1200), p.progress, omittedImages);
      folded = steps.length;
      if (!recent.length) error = '上下文空间不足，任务已暂停。';
    } else {
      shortened = latest !== last.messages;
      let left = keep - sumTokens(latest);
      folded = steps.length - 1;
      while (folded && !p.retry && costs[folded-1] <= left - 140) left -= costs[--folded];
      recent = [...steps.slice(folded,-1).flatMap(s => s.messages), ...latest];
      if (folded) {
        const budget = Math.min(1300, available - historyRoom - sumTokens(recent), Math.max(180, Math.floor(keep * .18)));
        recent = [...stepDigest(steps.slice(0,folded), budget, p.progress), ...recent];
      }
    }
  }
  const stepCost = sumTokens(recent);
  const history = fitHistory(p.history, Math.max(0, available - stepCost), Math.max(0, target - stepCost), compress);
  const historyCost = sumTokens(history.messages);
  const spare = threshold - base - stepCost - historyCost;
  const snippets = p.retry || !p.input.query ? [] : relatedReceipts(p.history, history.omitted ?? 0, p.input.query, Math.min(900, spare - 1));
  const messages = [system, ...history.messages, ...snippets, question, ...recent, ...final];
  const snippetCost = sumTokens(snippets);
  const priorTools = p.history.turns.reduce((n,t) => t.end > (history.omitted ?? 0) ? n + t.priorTools : n, snippetCost);
  const usage: ContextUsage = { window, percent, reserve,
    system: messageTokens(system) + 3, tools: definitions, history: historyCost + snippetCost, priorTools,
    input: p.input.question, materials: Math.max(0, messageTokens(question) - p.input.question), steps: stepCost + sumTokens(final),
    used: sumTokens(messages) + definitions + 3, compacted: folded, summarized: history.omitted ?? history.digest?.count ?? 0 };
  if (usage.used > hard && !error) error = '输入超出模型的上下文窗口。';
  return { messages, usage, digest: history.digest, deferred, shortened, omittedImages, error };
}
