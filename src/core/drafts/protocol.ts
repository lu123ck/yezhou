// 模型只使用行号、选区或原句；UTF-16 偏移仅用于本地定位、续读和编辑器事务。
export interface Span { from: number; to: number }
export interface Patch extends Span { before: string; after: string }
export interface DraftSnapshot {
  text: string;
  selection?: Span;
  document: string;
  revision: string;
}
export interface DraftEditor { id: string; label: string; kind: 'code' | 'textarea' | 'rich'; focused: boolean; code?: number; revision: string }
export interface DraftChange {
  startLine: number;
  endLine: number;
  before: string;
  after: string;
  contextBefore: string;
  contextAfter: string;
}
export type DraftProposal =
  | { type: 'read'; origin: string; model: string; editors: Pick<DraftEditor, 'label' | 'kind' | 'focused'>[] }
  | { type: 'edit'; origin: string; label: string; changes: DraftChange[] };
export type ReviewDraft = (proposal: DraftProposal) => Promise<number | null>;
export const MAX_DRAFT = 1_500_000;
export const MAX_PATCH = 32_000;
export const MAX_EDITS = 16;
export const CODE_EDITORS = '.cm-editor,.CodeMirror,.monaco-editor,.ace_editor';

export type DraftRequest = { expected: string } & (
  | { action: 'list' }
  | { action: 'read'; id: string }
  | { action: 'write'; id: string; original: DraftSnapshot; patches: Patch[]; checkSelection: boolean }
);
export type DraftReply = { editors: DraftEditor[] } | { error: string } | { code: number } | { snapshot: DraftSnapshot } | { written: true };

// 针对赋值、凭据格式和独立验证码，不因论文中提到 token 或密码一词就拒绝整篇。
export function privateDraft(value: string) {
  return /-----BEGIN [\w ]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|bearer\s+)\S{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|(?:password|passwd|passcode|secret|access[ _-]?token|api[ _-]?key|authorization|token|cookie|密码|口令|验证码|密钥|私钥|助记词|令牌|银行卡号|身份证号)["']?\s*(?:[:=]|是|为)\s*\S|^\s*\d{4,8}\s*$/i.test(value.normalize('NFKC'));
}

export function validSpan(text: string, { from, to }: Span) {
  const valid = (i: number) => Number.isSafeInteger(i) && i >= 0 && i <= text.length &&
    !(i && i < text.length && /[\uD800-\uDBFF]/.test(text[i - 1]) && /[\uDC00-\uDFFF]/.test(text[i]));
  return valid(from) && valid(to) && from <= to;
}

export function applyPatches(text: string, patches: Patch[]) {
  let output = '', last = 0;
  for (const patch of patches) {
    const { from, to, before, after } = patch;
    if (!validSpan(text, patch) || from < last || text.slice(from, to) !== before) throw new Error('文稿已变化，原修改方案已失效。');
    output += text.slice(last, from) + after;
    last = to;
  }
  return output + text.slice(last);
}

export function inversePatches(patches: Patch[]): Patch[] {
  let shift = 0;
  return patches.map(p => {
    const from = p.from + shift;
    shift += p.after.length - p.before.length;
    return { from, to: from + p.after.length, before: p.after, after: p.before };
  });
}
