import type { ContentBlock } from '@/core/workbench/content';
import { richFragment } from '@/core/workbench/rich';

let typography: CSSStyleSheet | undefined;
export function renderContent(root: ShadowRoot, block: ContentBlock) {
  if (!block.html) { root.textContent = block.text; return; }
  const tree = richFragment(block.html);
  if (!typography) {
    typography = new CSSStyleSheet();
    typography.replaceSync(`:where(*){box-sizing:border-box;min-width:0;max-width:100%}
      :where(p,blockquote,figure,pre,ul,ol,dl){margin-block:.4em} :where(img){height:auto}
      :where(table){border-collapse:collapse} :where(td,th){padding:.35em .6em;border:1px solid currentColor}
      :where(pre){white-space:pre-wrap} :where(summary){cursor:pointer} :where(details){margin-block:.5em}`);
  }
  root.adoptedStyleSheets = [typography];
  root.replaceChildren(...Array.from(tree.childNodes));
}
