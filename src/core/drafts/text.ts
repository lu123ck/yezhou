import { MAX_DRAFT, MAX_EDITS, MAX_PATCH, applyPatches, privateDraft, validSpan, type DraftChange, type DraftSnapshot, type Patch, type Span } from './protocol';
import { ToolError } from '@/core/tools/types';

const readKeys = ['query', 'startLine', 'endLine', 'lineCount', 'selection', 'overview', 'offset'];
const editKeys = ['oldText', 'newText', 'startLine', 'endLine', 'selection', 'position'];
const ownKeys = (a: unknown, keys: string[]): a is Record<string, unknown> =>
  !!a && typeof a === 'object' && !Array.isArray(a) && Object.keys(a).every(k => keys.includes(k));
function num(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ToolError(`行号或偏移量为 ${min}–${max} 之间的整数。`);
  }
  return value;
}

export function validateRead(a: Record<string, unknown>) {
  if (!ownKeys(a, readKeys) || (a.query !== undefined && (typeof a.query !== 'string' || !a.query.length || a.query.length > 300)) ||
      [a.selection, a.overview].some(v => v !== undefined && typeof v !== 'boolean') ||
      (a.overview && (a.query || a.selection || a.startLine != null || a.endLine != null || a.lineCount != null || a.offset != null)) ||
      (a.selection && (a.startLine != null || a.endLine != null || a.lineCount != null))) throw new ToolError('读取参数无效。overview 仅用于概览，selection 与行号参数互斥。');
}

// 一次授权只绑定一个不可变版本；按原文索引，不清理空行、缩进、反斜杠或末尾换行。
export class DraftText {
  private readonly starts = [0];
  private readonly seen: Span[] = [];
  private selected = false;
  constructor(readonly snapshot: DraftSnapshot) {
    const { text } = snapshot;
    for (let n = text.indexOf('\n'); n >= 0; n = text.indexOf('\n', n + 1)) this.starts.push(n + 1);
  }
  get totalLines() { return this.starts.length; }
  private line(at: number) {
    let low = 0, high = this.totalLines;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (this.starts[mid] <= at) low = mid;
      else high = mid;
    }
    return low + 1;
  }
  private range(a: Record<string, unknown>, edit = false): Span {
    if (a.selection) {
      const range = this.snapshot.selection;
      if (!range || range.from === range.to) throw new ToolError('原稿中没有选中文字。');
      return range;
    }
    const start = num(a.startLine, 1, 1, this.totalLines);
    const count = num(a.lineCount, 0, 1, MAX_DRAFT + 1);
    const single = a.startLine != null && (edit || !a.query);
    const end = num(a.endLine, count ? Math.min(this.totalLines, start + count - 1) : single ? start : this.totalLines, start, this.totalLines);
    if (count && a.endLine !== undefined && end !== start + count - 1) throw new ToolError('endLine 与 lineCount 不一致。');
    return { from: this.starts[start - 1], to: end === this.totalLines ? this.snapshot.text.length : this.starts[end] - 1 };
  }
  private boundary(n: number) {
    return validSpan(this.snapshot.text, { from: n, to: n }) ? n : n - 1;
  }
  read(a: Record<string, unknown>, budget = 6000) {
    validateRead(a);
    const { text, selection } = this.snapshot;
    const info = { totalLines: this.totalLines, length: text.length, selection: selection && selection.to > selection.from
      ? { startLine: this.line(selection.from), endLine: this.line(selection.to), length: selection.to - selection.from } : undefined };
    if (a.overview) return { ...info, summary: `${info.totalLines} 行 · ${info.length} 字符` };
    const range = this.range(a);
    const from = num(a.offset === 0 ? undefined : a.offset, range.from, range.from, range.to);
    if (!validSpan(text, { from, to: range.to })) throw new ToolError('读取范围的边界拆分了 Unicode 字符。');
    if (typeof a.query === 'string') {
      const matches: { line: number; endLine: number; snippet: string }[] = [];
      let cursor = from, remaining = budget, nextOffset: number | undefined;
      while (cursor < range.to) {
        const i = text.indexOf(a.query, cursor), end = i + a.query.length;
        if (i < 0 || end > range.to) break;
        const line = this.line(i), endLine = this.line(end);
        const lo = Math.max(range.from, this.starts[line - 1], this.boundary(Math.max(0, i - 88)));
        const hi = Math.min(range.to, this.starts[endLine] === undefined ? text.length : this.starts[endLine] - 1, this.boundary(Math.min(text.length, end + 112)));
        const match = { line, endLine, snippet: text.slice(lo, hi) };
        remaining -= JSON.stringify(match).length + 1;
        if (matches.length >= 30 || (matches.length && remaining < 0)) { nextOffset = i; break; }
        matches.push(match);
        this.seen.push({ from: lo, to: hi });
        cursor = end;
      }
      return { ...info, matches, nextOffset, summary: `${matches.length} 处匹配${nextOffset != null ? '，结果已截断' : ''}` };
    }
    // 小窗口缩小切片，优先在完整行结束；单行特别长时按原始偏移续读。
    const startLine = this.line(from);
    const last = !a.selection && a.endLine == null && a.lineCount == null ? Math.min(startLine + 59, this.totalLines) : this.totalLines;
    const limit = Math.min(range.to, this.starts[last] ?? text.length);
    let to = this.boundary(Math.min(limit, from + budget));
    while (JSON.stringify(text.slice(from, to)).length > budget + 2) to = this.boundary(from + Math.floor((to - from) * .85));
    if (to < limit) {
      const lineEnd = text.lastIndexOf('\n', to - 1);
      if (lineEnd > from) to = lineEnd + 1;
    }
    const endLine = this.line(to > from && text[to - 1] === '\n' && to < range.to ? to - 1 : to);
    const nextOffset = to < range.to ? to : undefined;
    this.seen.push({ from, to });
    if (a.selection) this.selected = true;
    return { ...info, startLine, endLine, text: text.slice(from, to), nextOffset, nextLine: nextOffset == null ? undefined : this.line(nextOffset),
      summary: `第 ${startLine}${startLine === endLine ? '' : `–${endLine}`} 行 / 共 ${info.totalLines} 行` };
  }
  private covered({ from, to }: Span) {
    let end = from;
    for (const span of this.seen.sort((a, b) => a.from - b.from)) {
      if (span.from > end && !(span.from === end + 1 && end > from && this.snapshot.text[end] === '\n')) break;
      if (span.to >= end) {
        end = span.to;
        if (end >= to) return true;
      }
    }
    return false;
  }
  private patch(a: unknown): Patch {
    if (!ownKeys(a, editKeys) || typeof a.newText !== 'string' || a.newText.length > MAX_PATCH ||
        (a.oldText !== undefined && (typeof a.oldText !== 'string' || !a.oldText || a.oldText.length > MAX_PATCH)) ||
        (a.position !== undefined && (typeof a.position !== 'string' || !['before', 'after', 'replace'].includes(a.position))) ||
        (a.selection !== undefined && typeof a.selection !== 'boolean') || (a.selection && (a.startLine != null || a.endLine != null)) ||
        (!a.selection && !a.oldText && a.startLine == null) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|[\ud800-\udfff]/u.test(a.newText)) {
      throw new ToolError('修改参数无效。定位参数为唯一原文 oldText、起始行 startLine 或 selection:true，newText 为纯文本，空字符串表示删除。');
    }
    const { text } = this.snapshot;
    let { from, to } = this.range(a, true);
    if (typeof a.oldText === 'string') {
      const found = text.indexOf(a.oldText, from);
      if (found < 0 || found + a.oldText.length > to) throw new ToolError('指定位置未找到原文。');
      const next = text.indexOf(a.oldText, found + 1);
      if (next >= 0 && next + a.oldText.length <= to) throw new ToolError('指定范围内原文出现多次。');
      from = found; to = found + a.oldText.length;
    }
    if ((a.selection && !this.selected) || !this.covered({ from, to })) throw new ToolError('修改范围超出本轮已读取的原文或选区。');
    const after = a.newText.replace(/\r\n?/g, '\n');
    if (a.position === 'before') to = from;
    else if (a.position === 'after') from = to;
    else if (!after && !a.oldText && !a.selection) {
      if (text[to] === '\n') to++;
      else if (from) from--;
    }
    const before = text.slice(from, to);
    if (before === after) throw new ToolError('新旧内容相同。');
    if (!validSpan(text, { from, to })) throw new ToolError('修改范围的边界拆分了 Unicode 字符。');
    return { from, to, before, after };
  }
  plan(a: Record<string, unknown>) {
    const changes = 'changes' in a && Object.keys(a).length === 1 ? a.changes : [a];
    if (!Array.isArray(changes) || !changes.length || changes.length > MAX_EDITS) throw new ToolError(`每次核对 1–${MAX_EDITS} 处修改。`);
    const patches = changes.map(c => this.patch(c)).sort((x, y) => x.from - y.from);
    if (patches.some((p, i) => i && (patches[i - 1].to > p.from || patches[i - 1].from === p.from))) throw new ToolError('修改范围重叠。');
    if (patches.reduce((n, p) => n + p.before.length + p.after.length, 0) > MAX_PATCH) throw new ToolError('每次修改的原文和新文合计最多 32,000 个字符。');
    const { text } = this.snapshot;
    const next = applyPatches(text, patches);
    if (next === text || next.length > MAX_DRAFT || privateDraft(next)) throw new ToolError('未写入：新旧内容相同、文稿超过 150 万字符或含疑似凭据。');
    const preview: DraftChange[] = patches.map(({ from, to, before, after }) => {
      const startLine = this.line(from), endLine = this.line(Math.max(from, to - 1));
      const start = this.starts[startLine - 1];
      const end = this.starts[this.line(to)] == null ? text.length : this.starts[this.line(to)] - 1;
      const contextBefore = (from - start > 48 ? '…' : '') + text.slice(this.boundary(Math.max(start, from - 48)), from);
      const contextAfter = text.slice(to, this.boundary(Math.min(end, to + 48))) + (end - to > 48 ? '…' : '');
      return { startLine, endLine, before, after, contextBefore, contextAfter };
    });
    return { patches, next, preview, checkSelection: changes.some(c => c.selection) };
  }
}
