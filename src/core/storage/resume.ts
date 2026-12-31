// 同步保存少量界面状态，关闭侧栏时不依赖异步卸载回调。仅在扩展页面使用。
import type { Conversation, PageQuote } from '@/shared/types';
import { MAX_QUOTES, validPageQuote } from '@/shared/selection';
import { getConversation, listConversations } from './db';

const prefix = 'yezhou:resume:';
const last = `${prefix}last`;
const draftKey = (id?: string) => `${prefix}draft:${id || 'new'}`;
const quotesKey = (id?: string) => `${prefix}quotes:${id || 'new'}`;
const scrollKey = (id: string) => `${prefix}scroll:${id}`;

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* 磁盘或存储不可用时，仍然可以使用内存中的对话。 */ }
}

export function rememberConversation(id?: string) {
  // 空字符串表示主动新建；没有记录才按更新时间找旧版的最近会话。
  write(last, id || '');
}
export function saveDraft(id: string | undefined, text: string) {
  write(draftKey(id), text || null);
}
export function readDraft(id?: string) { return read(draftKey(id)) ?? ''; }
export function saveQuotes(id: string | undefined, quotes: PageQuote[]) {
  write(quotesKey(id), quotes.length ? JSON.stringify(quotes) : null);
}
export function readQuotes(id?: string): PageQuote[] {
  try {
    const list = JSON.parse(read(quotesKey(id)) || '[]');
    return Array.isArray(list) ? list.filter(validPageQuote).slice(0, MAX_QUOTES) : [];
  } catch { return []; }
}
export function hasDraft(id: string) { return !!(readDraft(id) || read(quotesKey(id))); }
export function savePosition(id: string, top: number | null) {
  write(scrollKey(id), top == null ? null : String(top));
}
export function readPosition(id: string) {
  const top = read(scrollKey(id));
  return top != null && Number.isFinite(Number(top)) ? Math.max(0, Number(top)) : null;
}
export function forgetConversation(id: string) {
  saveDraft(id, '');
  saveQuotes(id, []);
  savePosition(id, null);
  if (read(last) === id) rememberConversation();
}
export function clearResume() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
  } catch { /* 存储已禁用 */ }
}

export function withInterruptedReply(c: Conversation): Conversation {
  // 面板可能在请求中关闭。只有用户主动点击重试才重新发请求。
  const question = c.messages.at(-1);
  if (question?.role !== 'user') return c;
  return { ...c, messages: [...c.messages, {
    id: `interrupted-${question.id}`, role: 'assistant', createdAt: c.updatedAt, status: 'aborted',
    notes: ['上次回复未完成。只有点击「重新生成」才会重发请求。'],
  }] };
}

export async function restoreConversation(enabled: boolean) {
  if (!enabled) return undefined;
  let id = read(last);
  if (id === null) {
    const list = await listConversations();
    id = list.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id || '';
  }
  if (!id) return undefined;
  const saved = await getConversation(id);
  if (saved) return withInterruptedReply(saved);
  forgetConversation(id);
  return undefined;
}
