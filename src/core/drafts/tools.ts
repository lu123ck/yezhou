import { checkActive, runDocumentExtractor } from '@/core/browser/tabs';
import { checkGrant, closed, currentPage } from '@/core/forms/tools';
import { ToolError, type ToolContext, type ToolOutput, type ToolSpec } from '@/core/tools/types';
import { modelContext } from '@/shared/modelContext';
import { providerLabel, resolveModel } from '@/shared/settings';
import { MAX_EDITS, type DraftReply } from './protocol';
import { assertCurrent, readDraft, rememberUndo, writeDraft, type Binding } from './session';
import { DraftText, validateRead } from './text';
import { pinCodeMirror } from './codeMirror';

export const draftNames = ['read_editor', 'edit_editor'];
// 仅影响小窗口排序与来源提示，文稿读取单独授权。
export function isDraftTask(text = '') {
  return /文稿|原稿|草稿|稿件|编辑器|正在编辑|邮件正文|邮箱正文|写信|润色|校对|改写|改稿|续写|第\s*\d+\s*(?:[-–~至到]\s*\d+\s*)?行|overleaf|codemirror|\b(?:draft|editor|proofread|rewrite|line[s]?\s+\d+)\b/i.test(text);
}

interface Session { binding: Binding; doc: DraftText }
const sessions = new WeakMap<ToolContext, Session>();
const asked = new WeakSet<ToolContext>();
const stopped = '本轮文稿操作已结束。';
async function open(ctx: ToolContext) {
  const selected = resolveModel(ctx.settings);
  if (closed.has(ctx) || asked.has(ctx) || ctx.comparison || !ctx.reviewDraft || !selected) throw new ToolError(stopped);
  const tab = currentPage(ctx);
  const scope = await checkGrant(ctx, true);
  await checkActive(tab, ctx.signal);
  const pinned = ctx.domTarget?.documentId;
  const { result, documentId } = await runDocumentExtractor<DraftReply>(tab.tabId, 'draft', { action: 'list', expected: tab.url }, pinned, ctx.signal);
  if (!documentId || (pinned && documentId !== pinned) || !result || !('editors' in result) || !result.editors.length) {
    throw new ToolError('当前页未找到可编辑的文稿。');
  }
  const pins = await Promise.all(result.editors.map(e => e.code == null ? undefined : pinCodeMirror(tab, documentId, e.code)));
  const available = result.editors.filter((e, i) => e.kind !== 'code' || pins[i]);
  if (!available.length) throw new ToolError('未找到可编辑完整源码的 CodeMirror 视图。');
  currentPage(ctx);
  await checkGrant(ctx, true, scope);
  await checkActive(tab, ctx.signal);
  asked.add(ctx);
  ctx.inspectedFields = true;
  ctx.draftOnly = true;
  const editors = available.map((item, i, all) => all.some((other, j) => j !== i && other.label === item.label)
    ? { ...item, label: `${item.label}（第 ${i + 1} 个）` } : item);
  const model = `${providerLabel(ctx.settings, selected.provider)} · ${selected.model.id}`;
  const choice = await ctx.reviewDraft({ type: 'read', origin: new URL(tab.url).origin, model,
    editors: editors.map(({ label, kind, focused }) => ({ label, kind, focused })) });
  ctx.signal.throwIfAborted();
  if (choice == null || !editors[choice]) {
    closed.add(ctx);
    throw new ToolError('已取消读取，文稿未发给模型。');
  }
  const binding = { editor: editors[choice], tab, scope, documentId };
  const snapshot = await readDraft(binding, ctx);
  const initial = binding.editor.kind === 'code' ? pins[result.editors.indexOf(available[choice])] : { document: binding.editor.id, revision: binding.editor.revision };
  if (initial?.document !== snapshot.document || initial.revision !== snapshot.revision) {
    throw new ToolError('确认期间原稿或编辑器已变化，正文未发给模型。');
  }
  const doc = new DraftText(snapshot);
  const session = { doc, binding };
  sessions.set(ctx, session);
  return session;
}

async function read(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  validateRead(args);
  const existing = sessions.get(ctx);
  const { doc, binding } = existing ?? await open(ctx);
  if (existing) assertCurrent(doc.snapshot, await readDraft(binding, ctx), !!args.selection);
  const budget = Math.min(10000, Math.floor(modelContext(resolveModel(ctx.settings)!.model).window / 6));
  const data = doc.read(args, budget);
  return { text: JSON.stringify(data), ui: { kind: 'draft', summary: data.summary } };
}

async function edit(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  if (closed.has(ctx) || !ctx.reviewDraft || ctx.comparison) throw new ToolError(stopped);
  const session = sessions.get(ctx);
  if (!session) throw new ToolError('本轮尚无已读取的文稿。');
  const { doc, binding } = session;
  const { patches, preview, checkSelection } = doc.plan(args);
  const { tab, editor } = binding;
  if (editor.kind === 'rich' && patches.length > 1) throw new ToolError('带格式的正文每次只改一个连续片段。');
  assertCurrent(doc.snapshot, await readDraft(binding, ctx), checkSelection);
  closed.add(ctx);
  sessions.delete(ctx);
  const confirmed = await ctx.reviewDraft({ type: 'edit', origin: new URL(tab.url).origin, label: editor.label, changes: preview });
  ctx.signal.throwIfAborted();
  if (confirmed !== 0) throw new ToolError('已取消修改，原稿未改。');
  const after = await writeDraft(binding, ctx, doc.snapshot, patches, checkSelection);
  const summary = `已写入并核对 ${patches.length} 处`;
  const ui = { kind: 'draft' as const, summary, applied: true };
  await rememberUndo(ui, binding, after, patches);
  sessions.set(ctx, { doc: new DraftText(after), binding });
  return { text: JSON.stringify({ applied: patches.length, verified: true, lines: preview.map(p => [p.startLine, p.endLine]),
    note: '已写入编辑器并核对全文，未发送或提交。' }), ui };
}

const lines = { startLine: { type: 'integer', minimum: 1, description: '起始行，从 1 开始' },
  endLine: { type: 'integer', minimum: 1, description: '结束行，含该行' }, selection: { type: 'boolean', description: '仅处理当前选区，与行号参数互斥' } };
const change = { ...lines, oldText: { type: 'string', description: '范围内唯一的精确原文' }, newText: { type: 'string', description: '写入的纯文本，空串表示删除' },
  position: { type: 'string', enum: ['replace', 'before', 'after'], description: '默认替换，也支持在原文前后插入，换行由 newText 指定' } };
export const draftTools: ToolSpec[] = [
  { name: 'read_editor', label: '读取文稿', exclusive: true, execute: read,
    brief: '经用户确认读取编辑器原稿。startLine 和 endLine 为起止行，默认从头读取。',
    description: '经用户确认读取当前页文稿、邮件草稿或 Overleaf 等编辑器中的源码。按原稿换行计数，默认从头读取最多 60 行。仅指定 startLine 时读取单行，endLine 包含末行。query 精确查找原文，返回行号和上下文。offset 为原文字符偏移，nextOffset 为同一条件下的续读或续查位置。overview 仅返回概况。',
    parameters: { type: 'object', additionalProperties: false, properties: { ...lines, query: { type: 'string', maxLength: 300 },
      overview: { type: 'boolean' }, offset: { type: 'integer', minimum: 0 } } } },
  { name: 'edit_editor', label: '修改文稿', exclusive: true, execute: edit,
    brief: '经用户确认修改已读原文。oldText、行号或选区为修改位置，newText 为新内容，changes 为批量修改数组。',
    description: '仅按用户明确要求修改本轮已读片段。oldText 精确匹配原文，范围为 startLine（默认单行，endLine 含末行）或 selection:true 指定的选区。支持单处修改参数或独立的 changes 数组，修改范围互不重叠。富文本每次仅支持一处。每轮由用户核对一次差异，确认后写入，不提交。',
    parameters: { type: 'object', additionalProperties: false, properties: { ...change, changes: { type: 'array', minItems: 1, maxItems: MAX_EDITS,
      items: { type: 'object', additionalProperties: false, properties: change, required: ['newText'] } } } } },
];
