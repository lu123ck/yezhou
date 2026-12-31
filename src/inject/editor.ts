import { MAX_VALUE } from '@/core/forms/protocol';

// 仅识别浏览器实际可编辑的独立宿主，role 用于筛选控件类型。
const block = (n: Node): n is HTMLDivElement | HTMLParagraphElement => n instanceof HTMLDivElement || n instanceof HTMLParagraphElement;
const attachment = '[data-attachment],[data-attachment-id],[data-file-id],[data-upload-id],[data-type="file" i],[data-type="attachment" i],.attachment,.attachment-chip';
const embedded = `${attachment},[data-mention],[data-node-view-wrapper],[data-type="mention" i],.mention`;

// 仅忽略没有布局框的段间缩进，保留可见空格和预格式化换行。
function indentation(n: Text) {
  if (!n.parentElement?.childElementCount || !/^[\t \r\n]*$/.test(n.data)) return false;
  const range = document.createRange();
  range.selectNodeContents(n);
  return !range.getClientRects().length;
}

export function hasAttachment(el: HTMLElement, form: HTMLFormElement | null) {
  const area = form || el.parentElement;
  if (el.closest(attachment)) return true;
  if (!area || area === document.body) return false;
  // 仅检查附件标记和已选文件数量，不读取文件名、URL 或附件内容。
  return !!area.querySelector(attachment) || Array.from(area.querySelectorAll<HTMLInputElement>('input[type=file]')).some(input => !!input.files?.length);
}

function writable(el: HTMLElement) {
  const style = getComputedStyle(el);
  return el.isContentEditable && style.getPropertyValue('-webkit-user-modify') !== 'read-only' && style.getPropertyValue('-webkit-text-security') === 'none';
}

export function editorInfo(el: HTMLElement) {
  if (!el.matches('div,section,article,p,span') || !['true', 'plaintext-only'].includes(el.contentEditable) || !writable(el) ||
      el.matches(embedded) || el.closest('a,button,[role=button],[role=link],[draggable=true]') ||
      (el.hasAttribute('role') && !el.matches('[role=textbox i],[role=searchbox i]'))) return null;
  // 不取正文作名称、摘要或快照。只检查结构和长度，允许空行、普通文本和 ProseMirror 的段落/末尾换行。
  let size = 0, count = 0;
  const placeholders = new Set<string>();
  function simple(parent: HTMLElement): boolean {
    for (const n of parent.childNodes) {
      if (++count > 500) return false;
      if (n instanceof Text) {
        if (n.length > MAX_VALUE) return false;
        if (!indentation(n)) size += n.length;
        if (size > MAX_VALUE) return false;
        continue;
      }
      if (!(n instanceof HTMLBRElement || (parent === el && block(n))) || !writable(n) ||
          n.matches(`${embedded},[contenteditable],[hidden],[inert],[aria-hidden=true i],[aria-disabled=true i],[aria-readonly=true i],[role],[draggable=true],[tabindex],[data-yezhou-ignore]`) ||
          !n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      if (block(n)) {
        for (const key of ['data-placeholder', 'aria-placeholder', 'placeholder']) {
          const hint = n.getAttribute(key)?.trim();
          if (hint) placeholders.add(hint);
        }
        if (!simple(n)) return false;
      }
    }
    return true;
  }
  return simple(el) ? { filled: size > 0, placeholders: [...placeholders] } : null;
}

// 仅在隔离世界比对。innerText 会把一个 p 分隔符算作两次换行，textContent 则会吞掉换行。
export function editorMatches(el: HTMLElement, value: string, exact = false) {
  const lines: string[] = [];
  let inline: Node[] = [];
  function line(nodes: Node[]) {
    return nodes.map((n, i) => n instanceof Text ? n.data : i === nodes.length - 1 ? '' : '\n').join('');
  }
  for (const n of el.childNodes) {
    if (n instanceof Text && indentation(n)) continue;
    if (block(n)) {
      if (!n.childNodes.length && !n.getBoundingClientRect().height) continue;
      if (inline.length) lines.push(line(inline));
      lines.push(line([...n.childNodes]));
      inline = [];
    } else inline.push(n);
  }
  if (inline.length) lines.push(line(inline));
  const actual = lines.join('\n');
  // 浏览器可能将普通空格转成 NBSP，仅宽松比对时归一化。
  return actual === value || (!exact && actual.replace(/ /g, ' ') === value);
}

// execCommand 在 Chromium 中通过原生编辑、撤销和 input 通路插入纯文本。
// focus、选择和 beforeinput 均可同步触发网页脚本；逐步复核目标，取消或失焦时停止。
export function insertText(el: HTMLElement, value: string, ready: () => boolean) {
  el.focus({ preventScroll: true });
  if (document.activeElement !== el || !ready()) return false;
  const selected = () => {
    if (document.activeElement !== el || !ready()) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      return el.selectionStart === 0 && el.selectionEnd === el.value.length;
    }
    const sel = window.getSelection();
    if (sel?.rangeCount !== 1) return false;
    const range = sel.getRangeAt(0);
    return range.startContainer === el && range.startOffset === 0 && range.endContainer === el && range.endOffset === el.childNodes.length;
  };
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.setSelectionRange(0, el.value.length);
  else window.getSelection()?.selectAllChildren(el);
  if (!selected() || !el.dispatchEvent(new InputEvent('beforeinput', {
    inputType: 'insertText', data: value, bubbles: true, cancelable: true, composed: true,
  })) || !selected()) return false;
  return document.execCommand('insertText', false, value);
}
