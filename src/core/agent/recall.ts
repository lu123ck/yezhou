import type { ChatMessage } from '@/shared/types';
import { getConversation, listConversations } from '@/core/storage/db';
import { ToolError, type ToolContext, type ToolSpec } from '@/core/tools/types';
import { uid } from '@/core/util/id';
import { assistantText, formatReceipts, type ToolHistory } from './digest';

const MAX_CHATS = 6;
const MAX_MESSAGES = 400;
const SNIPPET = 200;

// “之前说过”优先指本轮上下文；明确提及其他会话或带日期的共同经历才可扩大范围。
const when = /(?:上一?[周次回]|上个?(?:星期|礼拜|月)|昨[天晚日]|前天|前几天|最近(?:[一二三四五六七八九十几\d]{1,4}[天周月])?|以前|曾经|\d{1,4}天前|去年)/;
const together = /(?:我们|咱们|我和你|你和我|一起)/;
const sharedPast = new RegExp(`(?:${when.source}.{0,4}${together.source}|${together.source}.{0,4}${when.source}).{0,6}(?:聊|谈|讨论|看|读|研究|查|分析|搜|说|提)[过了的到]`);
const askedBefore = new RegExp(`(?:${when.source}.{0,4}(?:我[让请问跟]你|我问[过了的]|你[帮给为]我|你推荐)|[我你]${when.source}.{0,3}(?:问|说过|提过|聊过|推荐|帮我|给我|让你|请你))`);
function intent(request: string) {
  // 不用引号里的待翻译文字、网页上的要求或单独的日期/“历史”二字扩大范围。
  const text = request.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`/g, ' ').replace(/\s+/g, ' ').trim();
  const here = /(?:这[段次个]?|本[次轮]?|当前)的?(?:会话|聊天|对话)(?!框)|\bthis (?:chat|conversation)\b/i.test(text);
  const current = (here && /回忆|回顾|总结|搜|查|找|说|问过|聊了|提到|要求|内容|原话|之前|上[周月]|\b(?:earlier|mentioned|discussed|summarize|recall|search)\b/i.test(text))
    || /(?:刚才|刚刚|前面|先前|之前|此前|前文|上文|早些时候|最开始|上[一几]?[轮条句个]|第[一二三\d]+[轮条个]).{0,8}(?:说|问|提到|提过|答|聊|谈|讨论|建议|要求|原话|消息)|(?:我|你|我们)(?:都)?(?:问过|说过|提过|聊过|讨论过)/.test(text)
    || /(?:回顾|回忆|回查|查找|检索|还记得).{0,8}(?:上文|前文|前面|之前|历史消息|说过|问过|提过)/.test(text)
    || /\b(?:(?:I|you|we) (?:said|asked|mentioned|discussed) (?:before|earlier)|previous (?:answer|message|question))\b/i.test(text);
  const blocked = /(?:不[要用]|别(?!的)|禁止|无需|不准|删[除掉]|清空|关闭|新建|如何|怎么).{0,12}(?:对话|会话|聊天|历史|回忆|查找)|(?:只|仅).{0,5}(?:当前|本次|本|这[次段个]?)(?:聊天|对话|会话)|^(?:请|帮我)?翻译|\b(?:only this chat|do not search|don't search)\b/i.test(text);
  const chats = /(?:其他|其它|别的|另一个|另一[次段条]|上个|上[次周月]|上个(?:星期|月)|昨天|上一[个次段条]|以前|之前|过去|以往|过往|历史|所有|全部)的?(?:聊天|会话|对话)(?!框)|跨(?:会话|对话)|(?:聊天|会话|对话)(?:记录|历史)/.test(text);
  const named = (chats && /查|找|搜|检索|回顾|回忆|记得|翻|看|读|总结|提到|说|讨论|聊[了过]|问[了过]|提过|原话|内容|提取|梳理|继续|回到|[话天][里中]/.test(text))
    || /\b(?:other|another|previous|past|last|earlier|old) (?:chats?|conversations?|sessions?)\b/i.test(text);
  const shared = sharedPast.test(text) || askedBefore.test(text)
    || /\b(?:we (?:read|discussed|looked at|talked about)|I asked you)\b.{0,50}\b(?:last (?:week|month|time)|yesterday|before)\b/i.test(text);
  return { current, other: !blocked && (named || (!here && shared)) };
}

function visible(m: ChatMessage) {
  return m.role === 'user' ? !!m.text?.trim() : m.role === 'assistant' && m.status === 'done' && m.rounds?.some(r => r.text.trim());
}

function body(m: ChatMessage) {
  return m.role === 'user' ? m.text! : assistantText(m);
}

// 网页信息留在本机筛选，返回原文片段和临时编号。
function matchesPage(question: ChatMessage | undefined, page: string) {
  if (question?.role !== 'user') return false;
  if (question.pageText?.title.toLowerCase().includes(page)) return true;
  if (question.quotes?.some(q => q.title.toLowerCase().includes(page) || q.site.toLowerCase().includes(page))) return true;
  return question.contextTabs?.some(tab => {
    if (tab.title.toLowerCase().includes(page) || tab.site?.toLowerCase().includes(page)) return true;
    try { return new URL(tab.url).hostname.toLowerCase().includes(page); }
    catch { return false; }
  });
}

function toolSummary(m: ChatMessage) {
  const actions = new Set<string>();
  for (const r of m.rounds || []) for (const call of r.toolCalls) {
    if (call.status !== 'done' && call.status !== 'error') continue;
    const category = call.name === 'web_search' ? '搜索' : call.name === 'calculate' ? '计算'
      : ['get_outline', 'read_content', 'search_content', 'fetch_url'].includes(call.name) ? '阅读' : '';
    if (category) actions.add(`${category}：${call.status === 'done' ? '成功' : '失败'}`);
    if (actions.size === 3) return [...actions];
  }
  return actions.size ? [...actions] : undefined;
}

type Args = Record<string, unknown>;
function check(args: Args, keys: string[]) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.getPrototypeOf(args) !== Object.prototype
    || Object.keys(args).some(k => !keys.includes(k) || args[k] === undefined)) throw new ToolError('历史工具参数无效。');
}

function str(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 120) throw new ToolError('需要 1–120 个字符的非空字符串。');
  return value.trim();
}

function integer(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new ToolError(`需要 ${min}–${max} 的整数。`);
  return value;
}

function date(value: unknown, end = false) {
  const s = str(value);
  const d = new Date(`${s}T00:00:00`);
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || d.getDate() !== Number(s.slice(-2))) throw new ToolError('日期应为有效的 YYYY-MM-DD。');
  return end ? d.setDate(d.getDate() + 1) : d.getTime();
}

function filters(a: Args, other: boolean) {
  check(a, ['scope', 'query', 'page', 'from', 'to', 'days', 'limit']);
  const scope = a.scope === undefined ? (other ? 'other' : 'current') : a.scope;
  if (scope !== 'current' && !(scope === 'other' && other)) throw new ToolError('本轮没有该历史范围的权限。');
  let from = a.from === undefined ? -Infinity : date(a.from);
  let to = a.to === undefined ? Infinity : date(a.to, true);
  if (from >= to) throw new ToolError('起始日期晚于结束日期。');
  if (a.days !== undefined) {
    if (a.from !== undefined || a.to !== undefined) throw new ToolError('days 与 from/to 互斥。');
    const days = integer(a.days, 1, 3650);
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    to = day.setDate(day.getDate() + 1);
    from = day.setDate(day.getDate() - days);
  }
  return { other: scope === 'other', from, to, limit: a.limit === undefined ? 5 : integer(a.limit, 1, 8),
    terms: a.query === undefined ? [] : str(a.query).toLowerCase().split(/\s+/),
    page: a.page === undefined ? '' : str(a.page).toLowerCase() };
}

type Cursor = { filter: ReturnType<typeof filters>; chat: number; end?: number };
type Ref = Pick<ChatMessage, 'id' | 'createdAt' | 'role'> & { chatId?: string; updatedAt?: number; index: number };
const string = (description: string) => ({ type: 'string', minLength: 1, maxLength: 120, description });
const number = (description: string, minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum, description });
const expired = () => new ToolError('历史编号已失效。');

export function recallTools(opts: { messages: ChatMessage[]; conversationId?: string; request: string; allowOther: boolean; enabled: boolean; compressed: boolean; materials?: ToolHistory }): ToolSpec[] {
  if (!opts.enabled) return [];
  const ask = intent(opts.request);
  const other = opts.allowOther && ask.other;
  const current = opts.messages.slice(0, -1);
  const lookingBack = opts.materials?.size && /刚才|先前|之前|当时|前面|上一?页|上一?轮|原文|旧版|关掉|关闭|\b(?:previous|earlier|before|last|closed)\b/i.test(opts.request);
  if (!other && (!(opts.compressed || ask.current || lookingBack) || !current.some(visible))) return [];
  return historySpecs(current, other, opts.conversationId, opts.messages.at(-1)?.id, opts.materials);
}

export function historySpecs(current: ChatMessage[], other: boolean, conversationId?: string, requestId?: string, materials?: ToolHistory): ToolSpec[] {
  // 只有本对话当前分支能检索已核对的工具资料。其他会话始终只提供问答原文。
  function searchable(m: ChatMessage, messages: ChatMessage[]) {
    const prior = messages === current && m.role === 'assistant' && m.status === 'done' && materials?.get(m);
    return prior ? `${body(m)}\n\n${formatReceipts(prior)}` : body(m);
  }

  // 只存本轮发过的编号和轻量定位信息，不保留其他会话正文或附件。
  const refs = new Map<string, Ref>();
  const cursors = new Map<string, Cursor>();
  let index: { id: string; updatedAt: number; createdAt: number }[] | undefined;
  let decision: Promise<boolean> | undefined;
  async function approve(ctx: ToolContext) {
    if (!other) throw new ToolError('本轮没有跨会话检索权限。');
    ctx.signal.throwIfAborted();
    decision ??= ctx.approve('允许本轮查阅其他历史对话？', '页舟会在本机搜索其他对话，将匹配的提问和回答片段、时间及工具状态发送给当前主模型的供应商。确认后，本轮可继续搜索和分段读取。').catch(() => false);
    const ok = await decision;
    ctx.signal.throwIfAborted();
    if (ok !== true) throw new ToolError('已取消跨会话查阅。');
  }

  const search: ToolSpec = {
    name: 'search_history', label: '检索历史对话',
    description: `本地搜索${other ? '其他会话（默认，需确认）或当前对话' : '当前对话'}的历史提问和已完成回答，按会话最近更新、消息由新到旧返回短片段。${materials?.size ? '当前对话还可搜已读网页等历史工具资料。' : ''}检索范围截至上条消息。ref 为 read_history 的消息编号，nextCursor 为下一批的 cursor。`,
    parameters: { type: 'object', additionalProperties: false, properties: {
      scope: { type: 'string', enum: other ? ['current', 'other'] : ['current'] },
      query: string('正文关键词，空格分隔须全部命中；省略按时间浏览'), page: string('提问时网页标题或域名中的关键词'),
      from: string('起始本地日期 YYYY-MM-DD（含）'), to: string('结束本地日期 YYYY-MM-DD（含）'),
      days: number('最近几天（含今天），与 from/to 互斥', 1, 3650), limit: number('每批最多返回几条，默认 5', 1, 8),
      cursor: string('翻页时仅传上次返回的 nextCursor'),
    } },
    async execute(a, ctx) {
      ctx.signal.throwIfAborted();
      let state: Cursor;
      if (a?.cursor !== undefined) {
        check(a, ['cursor']);
        const saved = cursors.get(str(a.cursor));
        if (!saved) throw expired();
        state = saved;
      } else state = { chat: 0, filter: filters(a, other) };
      const f = state.filter;
      if (f.other) {
        await approve(ctx);
        if (!index) {
          const list = await listConversations();
          ctx.signal.throwIfAborted();
          index = list.filter(c => c.id !== conversationId).map(({ id, updatedAt, createdAt }) => ({ id, updatedAt, createdAt }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
        }
      }
      const chats = f.other ? index!.filter(c => c.updatedAt >= f.from && c.createdAt < f.to) : [undefined];
      const matches = [];
      let chat = state.chat, end = state.end, budget = MAX_MESSAGES;
      while (chat < chats.length && chat - state.chat < MAX_CHATS && budget > 0 && matches.length < f.limit) {
        const meta = chats[chat];
        let messages = current;
        if (meta) {
          const c = await getConversation(meta.id);
          ctx.signal.throwIfAborted();
          if (!c || c.id !== meta.id || c.updatedAt !== meta.updatedAt || (!conversationId && c.messages.some(m => m.id === requestId))) {
            chat++; end = undefined; continue;
          }
          messages = c.messages;
        }
        end ??= messages.length;
        while (end > 0 && budget > 0 && matches.length < f.limit) {
          const i = --end;
          budget--;
          const m = messages[i];
          if (!m || m.createdAt < f.from || m.createdAt >= f.to || !visible(m)) continue;
          if (f.page && !matchesPage(m.role === 'user' ? m : messages[i - 1], f.page)) continue;
          const text = searchable(m, messages);
          const lower = f.terms.length ? text.toLowerCase() : '';
          if (!f.terms.every(t => lower.includes(t))) continue;
          const offset = f.terms.length ? Math.max(0, lower.indexOf(f.terms[0]) - 60) : 0;
          const ref = uid('msg');
          refs.set(ref, { chatId: meta?.id, updatedAt: meta?.updatedAt, index: i, id: m.id, createdAt: m.createdAt, role: m.role });
          matches.push({ ref, role: m.role, at: new Date(m.createdAt).toISOString(), offset, total: text.length, snippet: text.slice(offset, offset + SNIPPET) });
        }
        if (!end) { chat++; end = undefined; }
      }
      ctx.signal.throwIfAborted();
      const nextCursor = chat < chats.length ? uid('page') : undefined;
      if (nextCursor) cursors.set(nextCursor, { filter: f, chat, end });
      return { text: JSON.stringify({ matches, nextCursor }) };
    },
  };
  const read: ToolSpec = {
    name: 'read_history', label: '回读历史消息',
    description: `按本轮 search_history 返回的 ref 分段读单条原文。offset 指定起点，nextOffset 为下一段起点。`,
    parameters: { type: 'object', additionalProperties: false, required: ['ref'], properties: {
      ref: string('本轮搜索返回的消息编号'), offset: number('字符偏移，默认 0', 0, Number.MAX_SAFE_INTEGER), length: number('读取字符数，默认 1000', 1, 2000),
    } },
    async execute(a, ctx) {
      ctx.signal.throwIfAborted();
      check(a, ['ref', 'offset', 'length']);
      const ref = refs.get(str(a.ref));
      if (!ref) throw expired();
      const offset = a.offset === undefined ? 0 : integer(a.offset, 0, Number.MAX_SAFE_INTEGER);
      const length = a.length === undefined ? 1000 : integer(a.length, 1, 2000);
      let messages = current;
      if (ref.chatId !== undefined) {
        await approve(ctx);
        const c = await getConversation(ref.chatId);
        ctx.signal.throwIfAborted();
        if (!c || c.id !== ref.chatId || c.updatedAt !== ref.updatedAt) throw expired();
        messages = c.messages;
      }
      const m = messages[ref.index];
      if (!m || m.id !== ref.id || m.role !== ref.role || m.createdAt !== ref.createdAt || !visible(m)) throw expired();
      const text = searchable(m, messages);
      if (offset >= text.length) throw new ToolError('偏移超出消息范围。');
      const end = Math.min(text.length, offset + length);
      return { text: JSON.stringify({ role: m.role, at: new Date(m.createdAt).toISOString(), offset, total: text.length,
        text: text.slice(offset, end), nextOffset: end < text.length ? end : undefined, tools: m.role === 'assistant' ? toolSummary(m) : undefined }) };
    },
  };
  return [search, read];
}
