import type { TabRef } from '@/shared/types';
import { ToolError } from '@/core/tools/types';
import { MAX_DRAFT, validSpan, type DraftSnapshot, type Patch } from './protocol';

type Transaction = { original: DraftSnapshot; patches: Patch[]; checkSelection: boolean };

// 仅此固定函数进入页面环境；不传脚本、选择器、授权或模型配置。源码取自编辑器的完整文档。
function codeMirrorAt(index: number, url: string, max: number, write: Transaction | null, pin: boolean) {
  try {
    const host = document.querySelectorAll<HTMLElement>('.cm-editor,.CodeMirror')[index];
    if (!host || window.top !== window || location.href !== url || document.visibilityState !== 'visible' ||
        !host.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || host.closest('[aria-readonly=true i],[inert],[hidden],[aria-disabled=true i]')) return;
    const area = host.querySelector<HTMLElement>('.cm-content');
    const cm5 = host.matches('.CodeMirror') ? (host as any).CodeMirror : null;
    const content = area as any;
    // CodeMirror 6 在新版使用 tile，早期版本使用 content view。
    const view = cm5 || content?.cmTile?.root?.view || content?.cmView?.view || content?.cmView?.rootView?.view;
    if (!view || (cm5 ? view.getWrapperElement() !== host || view.getOption('readOnly') || view.getDoc().firstLine() !== 0 || view.getOption('lineSeparator')
      : view.dom !== host || view.contentDOM !== area || !area?.isContentEditable || view.state.readOnly || view.composing)) return;
    const doc = cm5 ? view.getDoc() : view.state.doc;
    if (!doc || (!cm5 && doc.length > max) || (cm5 && doc.lineCount() > max + 1)) return;
    // 只留弱身份映射。切换文件、换视图或相同长度的协作编辑都会令旧事务失效。
    const key = Symbol.for('yezhou:editor-identities');
    if (!Object.hasOwn(host, key)) Object.defineProperty(host, key, { value: new WeakMap() });
    const ids = (host as any)[key] as WeakMap<object, string>;
    function id(item: object) {
      if (!ids.has(item)) ids.set(item, crypto.getRandomValues(new Uint32Array(4)).join('-'));
      return ids.get(item)!;
    }
    const identity = id(view) + (cm5 ? ':' + id(doc) : '');
    const revision = cm5 ? String(doc.changeGeneration()) : id(doc);
    // 读稿确认前只固定当前文件和版本，不访问任何正文或选区。
    if (pin) return { document: identity, revision };
    const text = cm5 ? doc.getValue('\n') : doc.toString();
    if (typeof text !== 'string' || text.length > max || text.includes('\r')) return;
    let selection;
    if (cm5 && doc.listSelections().length === 1) {
      selection = { from: doc.indexFromPos(doc.getCursor('from')), to: doc.indexFromPos(doc.getCursor('to')) };
    } else if (!cm5 && view.state.selection.ranges.length === 1) {
      const { from, to } = view.state.selection.main;
      selection = { from, to };
    }
    if (!write) return { text, selection, document: identity, revision };
    const { original, patches, checkSelection } = write;
    if (identity !== original.document || revision !== original.revision || text !== original.text ||
        (checkSelection && (selection?.from !== original.selection?.from || selection?.to !== original.selection?.to))) return;
    if (cm5) {
      const start = patches[0].from, end = patches.at(-1)!.to;
      let insert = '', at = start;
      for (const p of patches) { insert += text.slice(at, p.from) + p.after; at = p.to; }
      doc.replaceRange(insert, doc.posFromIndex(start), doc.posFromIndex(end), 'yezhou');
    } else {
      view.dispatch({ changes: patches.map(({ from, to, after }) => ({ from, to, insert: after })), userEvent: 'input.yezhou' });
    }
    return true;
  } catch { return; }
}

async function invoke(tab: TabRef, documentId: string, index: number, pin: boolean, write?: Transaction) {
  const [reply] = await chrome.scripting.executeScript({ target: { tabId: tab.tabId, documentIds: [documentId] }, world: 'MAIN',
    func: codeMirrorAt, args: [index, tab.url, MAX_DRAFT, write ?? null, pin] }).catch(() => []);
  if (reply?.frameId !== 0 || reply.documentId !== documentId) return;
  const result = reply.result;
  if (write) return result === true ? true : undefined;
  const valid = (v: unknown) => typeof v === 'string' && /^[\d:-]{1,110}$/.test(v);
  if (result && typeof result === 'object' && valid(result.document) && valid(result.revision)) return result;
}
export async function pinCodeMirror(tab: TabRef, documentId: string, index: number) {
  const result = await invoke(tab, documentId, index, true);
  if (result && result !== true) return { document: result.document, revision: result.revision };
}
export async function codeMirror(tab: TabRef, documentId: string, index: number, write?: Transaction): Promise<DraftSnapshot | true> {
  const result = await invoke(tab, documentId, index, false, write);
  if (write && result === true) return true;
  if (!write && result && result !== true && 'text' in result) {
    const { text, selection, document, revision } = result;
    if (typeof text === 'string' && text.length <= MAX_DRAFT && !text.includes('\r') &&
        (!selection || validSpan(text, selection))) return { text, document, revision, selection: selection ? { from: selection.from, to: selection.to } : undefined };
  }
  throw new ToolError(write ? '源码有变化，或编辑器未接受修改。' : '未能读取完整源码。CodeMirror 文稿上限为 150 万字符。');
}
