// scripting.executeScript 会独立执行此函数，所需变量在函数内定义。
export function selectedText(side: number): { text: string; title: string; url: string; context?: { before: string; after: string } } | null {
  const sel = window.getSelection();
  const skip = 'script,style,noscript,template,input,textarea,select,option,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[role=textbox],[role=searchbox],[contenteditable]:not([contenteditable=false]),[data-yezhou-ignore],[data-yezhou-toolbar]';
  const parent = (node: Node | null) => node instanceof Element ? node : node?.parentElement;
  if (!sel?.rangeCount || sel.isCollapsed || [sel.anchorNode, sel.focusNode, document.activeElement].some(n => parent(n)?.closest(skip))) return null;
  const range = sel.getRangeAt(0);
  const root = parent(range.commonAncestorContainer);
  if (root && Array.from(root.querySelectorAll('input,textarea,select,[contenteditable],[role=textbox],.cm-editor,.CodeMirror,.monaco-editor,.ace_editor')).some(node => range.intersectsNode(node))) return null;
  const raw = sel.toString();
  const text = raw.trim();
  if (!text) return null;
  const container = root;
  const result = { text: text.slice(0, 30000), title: document.title, url: location.href };
  if (!container || text.length > 12000 || range.commonAncestorContainer.getRootNode() !== document) return result;

  // 从真实的选区边界向外找，不搜索第一个同名词，也不复制整段聊天记录。
  const block = container.closest('p,li,td,th,blockquote,pre,h1,h2,h3,h4,h5,h6,figcaption,article,section,div') || document.body;
  if (!block) return result;
  function nearby(root: Element, before: boolean) {
    const start = before ? range.startContainer : range.endContainer;
    const offset = before ? range.startOffset : range.endOffset;
    let value = '';
    let lastBlock = parent(start)?.closest('p,li,td,div');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
    walker.currentNode = start;
    if (start instanceof Text) {
      value = before ? start.data.slice(Math.max(0, offset - side), offset) : start.data.slice(offset, offset + side);
    }
    // 边界也可能恰好落在两个子节点之间。
    let first: Node | null = start instanceof Text ? null : start.childNodes[before ? offset - 1 : offset];
    if (before) while (first?.lastChild) first = first.lastChild;
    else if (!first && !(start instanceof Text)) while (walker.lastChild()) { /* 从子树末尾继续 */ }
    if (first) walker.currentNode = first;
    for (let i = 0; i < 120 && value.length < side; i++) {
      const n: Node | null = i === 0 && first ? first : before ? walker.previousNode() : walker.nextNode();
      if (!n) break;
      if (!(n instanceof Text || n instanceof HTMLBRElement)) continue;
      const el = n.parentElement;
      if (!el || el.closest(skip)) continue;
      const collapsed = el.closest('details:not([open])');
      if (collapsed && !collapsed.querySelector(':scope > summary')?.contains(n)) continue;
      let box: Element | null = el;
      while (box && getComputedStyle(box).display === 'contents') box = box.parentElement;
      if (!box?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      let part = n instanceof Text ? n.data : ' ';
      const currentBlock = el.closest('p,li,td,div');
      if (lastBlock !== currentBlock) part = before ? part + ' ' : ' ' + part;
      lastBlock = currentBlock;
      value = before ? part.slice(-side) + value : value + part.slice(0, side);
    }
    value = value.replace(/\s+/g, ' ');
    return before ? value.slice(-side).trimStart() : value.slice(0, side).trimEnd();
  }
  let before = nearby(block, true);
  let after = nearby(block, false);
  // 标题或短问句（如“MPC 是什么？”）常把释义放在紧接着的段落里。
  if ((before + after).trim().length < 10 && text.length < 80 && block.parentElement?.matches('div,section,article,li,blockquote,main')) {
    before = nearby(block.parentElement, true);
    after = nearby(block.parentElement, false);
  }
  if (!before && !after) return result;
  if (/^\s/.test(raw)) before = (before + ' ').slice(-side);
  if (/\s$/.test(raw)) after = (' ' + after).slice(0, side);
  return { ...result, context: { before, after } };
}
