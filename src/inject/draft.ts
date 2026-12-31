import { CODE_EDITORS, MAX_DRAFT, applyPatches, privateDraft, type DraftEditor, type DraftReply, type DraftRequest, type DraftSnapshot } from '@/core/drafts/protocol';
import { draftField } from './forms';
import { draftText } from './draftText';

const stale = { error: '文稿、编辑框或选区已变化。' };
const unsupported = { error: '富文本编辑范围不明确。' };
const editorSelector = `textarea,[contenteditable=""],[contenteditable=true i],[contenteditable=plaintext-only i],${CODE_EDITORS}`;
const kindOf = (el: HTMLElement): DraftEditor['kind'] => el.matches('.cm-editor,.CodeMirror') ? 'code' : el instanceof HTMLTextAreaElement ? 'textarea' : 'rich';
const uid = () => crypto.getRandomValues(new Uint32Array(4)).join('-');

function describe(el: HTMLElement) {
  if (el.getRootNode() !== document || el.parentElement?.closest(CODE_EDITORS) || el.matches('.ace_editor,.monaco-editor')) return;
  const kind = kindOf(el);
  const field = draftField(el);
  if (!field) return;
  if (kind === 'rich' && (!el.isContentEditable || !el.matches('div,section,article,p,span,main') || el.querySelector(`${CODE_EDITORS},[contenteditable],input,textarea,select,iframe,[data-mention],[data-attachment]`))) return;
  if (kind === 'code' && el.matches('.cm-editor') && !el.querySelector('.cm-content[contenteditable=true i]')) return;
  const label = field.name || (kind === 'code' ? `源码编辑器 · CodeMirror ${el.matches('.cm-editor') ? '6' : '5'}` : kind === 'textarea' ? '多行文本框' : '正文编辑区');
  return { ...field, label, kind, parent: el.parentElement };
}

// 保留同一节点和绑定信息，不在网页中留存原稿。页面改值没有触发 input 时仍会逐字复核。
export function draftAdapter() {
  type Target = NonNullable<ReturnType<typeof describe>> & { id: string; revision: string };
  let known = new WeakMap<HTMLElement, Target>();
  const watched = new MutationObserver(events => {
    for (const event of events) {
      const node = event.target instanceof Element ? event.target : event.target.parentElement;
      const host = node?.closest<HTMLElement>('[contenteditable]');
      const target = host && known.get(host);
      if (target) target.revision = uid();
    }
  });
  const clear = () => { known = new WeakMap(); watched.disconnect(); };
  const life = new AbortController();
  const opts = { signal: life.signal, capture: true };
  for (const event of ['pagehide', 'popstate', 'hashchange', 'reset']) window.addEventListener(event, clear, opts);
  window.addEventListener('input', e => {
    if (!(e.target instanceof HTMLElement)) return;
    const target = known.get(e.target);
    if (target) target.revision = uid();
  }, opts);
  function revoke(message: { type?: string }, sender: chrome.runtime.MessageSender) {
    if (sender.id === chrome.runtime.id && !sender.tab && (message?.type === 'script:revoke' || message?.type === 'form:reset')) clear();
  }
  chrome.runtime.onMessage.addListener(revoke);
  function run(req: DraftRequest): DraftReply {
    const active = () => window.top === window && document.visibilityState === 'visible' && location.href === req.expected;
    if (!active()) return stale;
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(editorSelector));
    if (req.action === 'list') {
      const editors: DraftEditor[] = [];
      const focused = document.activeElement?.closest<HTMLElement>(CODE_EDITORS) || document.activeElement;
      if (focused instanceof HTMLElement && nodes.includes(focused)) nodes.unshift(focused);
      for (const el of new Set(nodes.slice(0, 600))) {
        if (editors.length >= 24) break;
        const field = describe(el);
        if (!field) continue;
        const old = known.get(el);
        const target = old && old.signature === field.signature && old.form === field.form && old.parent === field.parent && old.kind === field.kind
          ? old : { ...field, id: uid(), revision: uid() };
        known.set(el, target);
        if (field.kind === 'rich') watched.observe(el, { subtree: true, childList: true, characterData: true,
          attributeFilter: ['contenteditable', 'href', 'hidden', 'aria-hidden'] });
        const code = field.kind === 'code' ? Array.from(document.querySelectorAll('.cm-editor,.CodeMirror')).indexOf(el) : undefined;
        editors.push({ id: target.id, revision: target.revision, label: field.label, kind: field.kind, code, focused: el.contains(document.activeElement) });
      }
      return { editors };
    }
    const el = nodes.find(n => known.get(n)?.id === req.id);
    if (!el) return stale;
    const target = known.get(el)!;
    function current() {
      if (!el || known.get(el) !== target || !active()) return false;
      const field = describe(el);
      return field && field.kind === target.kind && field.form === target.form && field.parent === target.parent && field.signature === target.signature;
    }
    if (!current()) return stale;
    if (target.kind === 'code') {
      const code = Array.from(document.querySelectorAll('.cm-editor,.CodeMirror')).indexOf(el);
      return code < 0 ? stale : { code };
    }
    const native = el instanceof HTMLTextAreaElement ? el : null;
    const read = () => native ? { text: native.value, selection: { from: native.selectionStart, to: native.selectionEnd } } : draftText(el);
    const snap = read();
    if (!snap) return unsupported;
    if (snap.text.length > MAX_DRAFT) return { error: '文稿超过 150 万字符。' };
    if (privateDraft(snap.text)) return { error: '文稿含疑似凭据或验证码，未把原文交给模型。' };
    const snapshot: DraftSnapshot = { text: snap.text, selection: snap.selection, document: target.id, revision: target.revision };
    if (req.action === 'read') return { snapshot };
    const { original, patches, checkSelection } = req;
    if (original.document !== req.id || target.revision !== original.revision || snapshot.text !== original.text ||
        (checkSelection && (original.selection?.from !== snap.selection?.from || original.selection?.to !== snap.selection?.to))) return stale;
    if (!native && patches.length !== 1) return { error: '带格式的正文每次只改一处。' };
    const expected = applyPatches(snapshot.text, patches);
    if (native && native.maxLength >= 0 && expected.length > native.maxLength) return { error: '修改后会超过网页允许的长度，未写入。' };
    // 多处纯文本修改合成一次原生输入事务，只替换首尾修改之间的区间。
    const from = patches[0].from, to = patches.at(-1)!.to;
    const insert = expected.slice(from, to + expected.length - snapshot.text.length);
    const ready = () => current() && document.activeElement === el && target.revision === original.revision && read()?.text === original.text;
    const x = el.scrollLeft, y = el.scrollTop;
    el.focus({ preventScroll: true });
    if (!ready()) return stale;
    const dom = !native && draftText(el);
    const range = dom ? dom.range(from, to) : null;
    if (native) native.setSelectionRange(from, to);
    else if (range) {
      const sel = window.getSelection();
      sel?.removeAllRanges(); sel?.addRange(range);
    } else return unsupported;
    function selected() {
      if (!ready()) return false;
      if (native) return native.selectionStart === from && native.selectionEnd === to;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount !== 1 || !range) return false;
      const now = sel.getRangeAt(0);
      const exact = draftText(el!)?.range(from, to);
      return exact && exact.startContainer === now.startContainer && exact.startOffset === now.startOffset &&
        exact.endContainer === now.endContainer && exact.endOffset === now.endOffset;
    }
    if (!selected() || !el.dispatchEvent(new InputEvent('beforeinput', { inputType: insert ? 'insertText' : 'deleteContentBackward',
      data: insert || null, bubbles: true, cancelable: true, composed: true })) || !selected()) return { error: '网页取消了输入或编辑目标已变化，本次修改未写入。' };
    const ok = document.execCommand(insert ? 'insertText' : 'delete', false, insert);
    el.scrollLeft = x; el.scrollTop = y;
    if (!ok) return { error: '编辑器未接受输入。' };
    return { written: true };
  }
  return { run, dispose() { life.abort(); chrome.runtime.onMessage.removeListener(revoke); clear(); } };
}
