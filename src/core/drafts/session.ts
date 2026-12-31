import type { TabRef, ToolUiData } from '@/shared/types';
import { loadSettings } from '@/shared/settings';
import { addressKey } from '@/core/browser/tabIndex';
import { checkActive, runDocumentExtractor } from '@/core/browser/tabs';
import { checkGrant } from '@/core/forms/tools';
import { ToolError, type ToolContext } from '@/core/tools/types';
import { codeMirror } from './codeMirror';
import { applyPatches, inversePatches, privateDraft, type DraftEditor, type DraftReply, type DraftRequest, type DraftSnapshot, type Patch } from './protocol';

export interface Binding {
  tab: TabRef;
  documentId: string;
  scope: string;
  editor: DraftEditor;
}
type Grant = Pick<ToolContext, 'signal' | 'settings' | 'checkNavigation' | 'targets'>;

async function guard({ tab, scope }: Binding, ctx: Grant) {
  await checkGrant(ctx, true, scope);
  await checkActive(tab, ctx.signal);
  ctx.checkNavigation?.(tab.tabId);
  ctx.targets?.assertUnchanged(tab.tabId);
}

async function access(binding: Binding, ctx: Grant, req: Exclude<DraftRequest, { action: 'list' }>) {
  const { tab, documentId, editor } = binding;
  await guard(binding, ctx);
  const response = await runDocumentExtractor<DraftReply>(tab.tabId, 'draft', req, documentId, ctx.signal);
  const data = response.result;
  if (!data || response.documentId !== documentId) throw new ToolError('未能确认原文档。');
  if ('error' in data) throw new ToolError(data.error);
  if ('code' in data && editor.kind === 'code') {
    ctx.signal.throwIfAborted();
    return codeMirror(tab, documentId, data.code, req.action === 'write'
      ? { original: req.original, patches: req.patches, checkSelection: req.checkSelection } : undefined);
  }
  if ('snapshot' in data && req.action === 'read') return data.snapshot;
  if ('written' in data && req.action === 'write') return true as const;
  throw new ToolError('编辑器类型已变化，操作已停止。');
}

export async function readDraft(binding: Binding, ctx: Grant) {
  const snap = await access(binding, ctx, { action: 'read', id: binding.editor.id, expected: binding.tab.url });
  if (snap === true || privateDraft(snap.text)) throw new ToolError('文稿读取失败或疑似含有凭据，原文未发给模型。');
  await guard(binding, ctx);
  return snap;
}

export function assertCurrent(before: DraftSnapshot, current: DraftSnapshot, selection: boolean) {
  if (before.document !== current.document || before.revision !== current.revision || before.text !== current.text ||
      (selection && (before.selection?.from !== current.selection?.from || before.selection?.to !== current.selection?.to))) {
    throw new ToolError('原稿、文件或选区已变化。');
  }
}

export async function writeDraft(binding: Binding, ctx: Grant, original: DraftSnapshot, patches: Patch[], checkSelection: boolean) {
  const expected = applyPatches(original.text, patches);
  const result = await access(binding, ctx, { action: 'write', id: binding.editor.id, expected: binding.tab.url, original, patches, checkSelection });
  if (result === true) {
    // 受控组件异步重绘后重新读取整个编辑器。
    await new Promise(resolve => setTimeout(resolve, 160));
    const after = await readDraft(binding, ctx);
    if (after.document === original.document && after.text === expected) return after;
  }
  throw new ToolError('写入后的内容与预期不符。');
}

// 只在此侧栏保留一次逆向修改和核对指纹。工具卡序列化后没有文稿、文档编号或可执行句柄。
interface Undo {
  binding: Binding;
  document: string;
  revision: string;
  fingerprint: string;
  patches: Patch[];
  until: number;
}
let latest: { ui: ToolUiData; undo: Undo; timer: ReturnType<typeof setTimeout> } | undefined;
const listeners = new Set<() => void>();
export function watchUndo(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function clearUndo() {
  if (!latest) return;
  clearTimeout(latest.timer);
  latest = undefined;
  listeners.forEach(listener => listener());
}
export function undoCard() { return latest?.ui; }
export async function rememberUndo(ui: ToolUiData, binding: Binding, after: DraftSnapshot, patches: Patch[]) {
  const fingerprint = await addressKey(after.text);
  const ttl = 10 * 60_000;
  clearUndo();
  latest = { ui, timer: setTimeout(clearUndo, ttl), undo: { binding, fingerprint, document: after.document,
    revision: after.revision, patches: inversePatches(patches), until: Date.now() + ttl } };
  listeners.forEach(listener => listener());
}
export async function undoDraft(ui: ToolUiData) {
  const task = latest;
  if (!task || task.ui !== ui || Date.now() >= task.undo.until) throw new ToolError('本次修改的撤销期限已过。');
  const { binding, document, revision, fingerprint, patches } = task.undo;
  const ctx: Grant = { settings: await loadSettings(), signal: AbortSignal.timeout(10000) };
  const now = await readDraft(binding, ctx);
  if (now.document !== document || now.revision !== revision || await addressKey(now.text) !== fingerprint) {
    if (latest === task) clearUndo();
    throw new ToolError('文稿已有新改动，已停止撤销。');
  }
  if (latest !== task) throw new ToolError('撤销记录已更新。');
  clearUndo();
  await writeDraft(binding, ctx, now, patches, false);
}
