import type { ChatMessage, ConversationDigest, ToolCallRecord } from '@/shared/types';
import { SELECTION_ACTIONS } from '@/shared/selection';
import type { ApiMessage } from '@/core/llm/chat';
import { estimate, excerpt, messageTokens } from './tokens';

export function assistantText(message: ChatMessage) {
  return (message.rounds || []).map(r => r.text).filter(Boolean).join('\n\n');
}
export function quotedMaterial(msg: ChatMessage, current = false) {
  if (!msg.quotes?.length) return '';
  const data = msg.quotes.map((q, i) => ({
    source: current ? `quote:${i + 1}` : undefined, 前文: q.context?.before || undefined, 选文: q.text, 后文: q.context?.after || undefined,
    原文已截断: q.originalLength ? true : undefined,
    划词结果: q.result && { 类型: SELECTION_ACTIONS[q.result.action], 内容: q.result.text, 不完整: q.result.partial || undefined },
  }));
  return `用户引用的资料（选文与划词结果）：${JSON.stringify(data)}`;
}

// 工具明细在原会话中，不把脚本、表单回读、原始网页、推理字段或跨会话检索片段写入摘要。
function receipt(call: ToolCallRecord) {
  const { ui, status, name } = call;
  if (call.label === 'PDF 脚本' || name === 'edit_pdf') return `PDF 阅读层：${status !== 'done' ? '未完成' : ui?.kind === 'workbench' ? ui.detail : '已查询'}`;
  if (call.transient && name==='run_script' && ui?.kind==='workbench') return `脚本：${status==='done' ? `已完成，提供 ${ui.files.length} 个下载文件` : '未完成'}`;
  if (ui?.kind === 'draft') return `文稿：${ui.summary}`;
  if (call.label==='应用配置' || call.label==='查看配置') return `网页配置：${status!=='done'?'未完成':ui?.kind==='form'?ui.summary:'未应用'}`;
  if (ui?.kind === 'form' || name === 'fill_form' || name === 'inspect_form' || (name === 'run_script' && !call.args)) {
    return `网页输入：${status === 'done' ? '已处理' : '未完成'}`;
  }
  if (status !== 'done') return `${name} 未完成或被拒绝`;
  if (ui?.kind === 'workbench') {
    const done = ui.pages?.filter(p => p.status === 'done').length;
    const parts = [ui.detail, ui.domChanges && `页面操作 ${ui.domChanges} 项`, ui.readingChanges, ui.pages && `${done}/${ui.pages.length} 页完成`,
      ui.files.length && `生成 ${ui.files.length} 个文件`, ui.warning && '有待核对项'].filter(Boolean);
    return `${name} ${parts.join('，') || '已运行'}`;
  }
  if (ui?.kind === 'browser') return `${name} ${ui.summary}`;
  if (ui?.kind === 'network') return ui.started ? '已启动本轮观察' : `${name} 已核对 ${ui.count} 条请求，其中 ${ui.failed} 条异常`;
  if (ui?.kind === 'page') {
    const label = ui.scope?.includes('网址版') ? `${name}（${ui.scope}）` : name;
    if (ui.range) return `${label} 已读 ${ui.range[0]}–${ui.range[1]} / ${ui.total ?? '?'}`;
    return `${label} 已完成`;
  }
  return `${name} 已完成`;
}
export function stepSummary(records: ToolCallRecord[], text = '') {
  const statuses = new Map<string,number>();
  for (const call of records) {
    const item = receipt(call);
    statuses.set(item, (statuses.get(item) ?? 0) + 1);
  }
  const actions = [...statuses].map(([item,n]) => n === 1 ? item : `${item} ×${n}`).join('；');
  return [excerpt(text.trim(), 140), excerpt(actions, 220)].filter(Boolean).join(' / ');
}

interface HistoryItem { message: ApiMessage; cost: number }
const cache = new WeakMap<ChatMessage,HistoryItem>();
function historyItem(m: ChatMessage): HistoryItem | undefined {
  if (m.role === 'assistant' && m.status !== 'done') return;
  const prior = cache.get(m);
  if (prior) return prior;
  const text = m.role === 'user' ? [m.text, quotedMaterial(m)].filter(Boolean).join('\n\n') : assistantText(m);
  if (!text) return;
  const message: ApiMessage = { role: m.role, content: text };
  const item = { message, cost: messageTokens(message) };
  cache.set(m, item);
  return item;
}
export interface Receipt { 工具: string; 来源: string; 参数?: Record<string,string>; 结果: string }
export type ToolHistory = ReadonlyMap<ChatMessage, readonly Receipt[]>;
export function formatReceipts(rows: readonly Receipt[]) {
  return `历史工具资料：\n${rows.map(row => JSON.stringify(row)).join('\n')}`;
}
export interface HistoryTurn { end: number; cost: number; messages: ApiMessage[]; priorTools: number }
export interface HistoryState { original: ChatMessage[]; turns: HistoryTurn[]; digest?: ConversationDigest; materials?: ToolHistory }

// 摘要随所在回答版本保存。编辑/重试去掉后缀时，旧分支的记忆也一并离开当前上下文。
export function historyState(original: ChatMessage[], enabled: boolean, materials?: ToolHistory): HistoryState {
  if (!enabled) return { original: [], turns: [] };
  let digest: ConversationDigest | undefined;
  for (let i = original.length - 1; i >= 0; i--) {
    const d = original[i].digest;
    if (d === null) break;
    if (d && original[i].status === 'done' && Number.isInteger(d.count) && d.count > 0 && d.count <= i + 1
      && original[d.count - 1].id === d.through && typeof d.text === 'string' && d.text.length <= 15000) { digest = d; break; }
  }
  return coveredHistory(original, digest, materials);
}

export function coveredHistory(original: ChatMessage[], digest?: ConversationDigest, materials?: ToolHistory): HistoryState {
  const turns: HistoryTurn[] = [];
  for (let i = digest?.count ?? 0; i < original.length; i++) {
    const m = original[i], item = historyItem(m);
    if (!item) continue;
    if (m.role === 'user' || !turns.length) turns.push({ end: i + 1, cost: 0, messages: [], priorTools: 0 });
    const turn = turns.at(-1)!;
    const prior = m.role === 'assistant' && materials?.get(m);
    // 历史只作为带来源的资料，不重放旧 tool_calls、推理字段或依赖旧调用编号。
    if (prior) {
      const message: ApiMessage = { role: 'assistant', content: `${formatReceipts(prior)}\n\n当时的回答：${item.message.content}` };
      const cost = messageTokens(message);
      turn.messages.push(message); turn.cost += cost; turn.priorTools += cost - item.cost;
    } else {
      turn.messages.push(item.message); turn.cost += item.cost;
    }
    turn.end = i + 1;
  }
  return { original, turns, digest, materials };
}

// 留下原话而非让另一个模型改写：优先首个目标、近期约束、术语、结论与任务进度。每次从原消息重建，避免摘要套摘要。
const important = /必须|需要|不[要能]|保留|禁止|只(?:要|能|在)|限制|要求|约定|改为|术语|待办|已完成|剩余|下一步|结论|决定|(?:must|never|keep|only|next|todo|decision)\b|\b[A-Z]{2,24}\s{0,8}[:：=]/i;
function highlights(text: string, budget: number) {
  if (estimate(text) <= budget || budget < 60) return excerpt(text, budget);
  // 约束可能藏在长段中间；重复的模板句不应挤掉其它约束或结论。
  const parts = text.split(/[。！？\n；]/, 2000).map(s => s.trim()).filter(Boolean);
  const keys = [...new Set(parts.filter(s => important.test(s)))].slice(0, 5);
  const sample = excerpt(text, Math.floor(budget * .56));
  const additional = keys.filter(s => !sample.includes(s));
  if (!additional.length) return excerpt(text, budget);
  return `${sample} / ${excerpt(additional.join('；'), Math.floor(budget * .4))}`;
}
export function summarize(messages: ChatMessage[], count: number, budget: number): ConversationDigest | undefined {
  if (count < 1 || count > messages.length || budget < 20) return;
  const lines = new Map<number,string>();
  const target = budget;
  const first = messages.findIndex(m => m.role === 'user' && !!m.text?.trim());
  const seen = new Set<string>();
  function include(index: number, limit: number) {
    const m = messages[index];
    if (!m || (m.role === 'assistant' && m.status !== 'done')) return;
    const user = m.role === 'user';
    const text = (user ? m.text || '' : assistantText(m)).replace(/[\t ]+/g, ' ').trim();
    const summary = user ? '' : stepSummary((m.rounds ?? []).flatMap(r => r.toolCalls));
    if (!summary && !text) return;
    const value = [highlights(text, limit), summary && `记录：${excerpt(summary, 100)}`].filter(Boolean).join(' · ');
    const line = `${user ? '提问' : '答复'}：${excerpt(value, limit)}`;
    if (seen.has(line)) return;
    seen.add(line); lines.set(index, line); budget -= estimate(line) + 1;
  }
  if (first >= 0 && first < count) include(first, Math.max(8, Math.min(360, Math.floor(budget * .32))));
  // 先给历史中的明确要求留一部分，不让很长的近期答复覆盖较早的用户限制。
  const recent = Math.ceil(budget * .68);
  for (let i = count - 1; i >= 0 && budget - recent >= 36; i--) {
    if (i !== first && messages[i].role === 'user' && important.test(messages[i].text ?? '')) {
      include(i, Math.min(180, budget - recent - 6));
    }
  }
  for (let i = count - 1; i >= 0 && budget >= 32; i--) {
    if (lines.has(i)) continue;
    const share = messages[i].role === 'user' ? .72 : .42;
    include(i, Math.min(320, Math.max(24, Math.floor(budget * share))));
  }
  if (!lines.size) return;
  const ordered = [...lines].sort(([a],[b]) => a - b).map(([,text]) => text);
  return { count, through: messages[count - 1].id, text: excerpt(ordered.join('\n'), target) };
}

export function digestMessage(d: ConversationDigest): ApiMessage {
  return { role: 'user', content: `前 ${d.count} 条历史消息的本地摘录：\n${d.text}` };
}

export function manualDigest(messages: ChatMessage[], window: number, materials?: ToolHistory) {
  const history = historyState(messages, true, materials);
  if (!history.turns.length || messages.at(-1)?.status !== 'done') return;
  const cost = history.turns.reduce((n,t) => n + t.cost, history.digest ? messageTokens(digestMessage(history.digest)) : 0);
  // 保留最近一轮原话，只有一轮或已有旧摘要且只增加一轮时则合并到最新。
  const latest = history.turns.at(-1)!;
  const end = history.turns.length > 1 && latest.cost < cost * .75 ? history.turns.at(-2)!.end : messages.length;
  const replaced = cost - (end === messages.length ? 0 : latest.cost);
  const digest = summarize(messages, end, Math.floor(Math.min(2600, window * .12, replaced * .45)));
  // 计入摘录标题后，至少要省出一条短消息的空间。
  if (digest && replaced - messageTokens(digestMessage(digest)) >= 32) return digest;
}
