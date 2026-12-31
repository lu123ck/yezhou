// 只读页面已有的标注；不加载数学引擎，不运行页面脚本。
export const FORMULA = '.katex,math,mjx-container,.MathJax,.MathJax_Display,.MathJax_SVG,[data-tex],[data-latex],[role=math]';
export const EXCLUDED = 'input,textarea,select,option,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=searchbox],[data-yezhou-ignore],[data-yezhou-toolbar]';
// 只检查控件类型。autocomplete 可以带有 section、billing 等分组前缀。
export const PRIVATE_INPUT = 'input[type="password" i],input[autocomplete~="current-password" i],input[autocomplete~="new-password" i],input[autocomplete~="one-time-code" i],input[autocomplete^="cc-" i],input[autocomplete*=" cc-" i]';
const compact = (s?: string | null) => s?.replace(/\s+/g, ' ').trim() || '';

function mathText(node: Element, depth = 0): string {
  if (depth > 80 || ['annotation', 'annotation-xml', 'script', 'style'].includes(node.localName)) return '';
  if (!node.childElementCount) return compact(node.textContent);
  const parts = Array.from(node.children, child => mathText(child, depth + 1));
  const [base = '', a = '', b = ''] = parts;
  switch (node.localName) {
    case 'msup': return `${base}^{${a}}`;
    case 'msub': return `${base}_{${a}}`;
    case 'msubsup': return `${base}_{${a}}^{${b}}`;
    case 'mfrac': return `\\frac{${base}}{${a}}`;
    case 'msqrt': return `\\sqrt{${parts.join('')}}`;
    case 'mroot': return `\\sqrt[${a}]{${base}}`;
    case 'mtr': return parts.join(' & ');
    case 'mtable': return parts.join(' ; ');
    default: return parts.join('');
  }
}

export function formulaText(el: Element) {
  if (el.querySelector(EXCLUDED)) return '';
  const math = el.localName === 'math' ? el : el.querySelector('math');
  const tex = el.querySelector('annotation[encoding="application/x-tex" i],annotation[encoding="application/x-latex" i]');
  const source = el.nextElementSibling;
  const legacy = source?.matches('script[type^="math/tex" i]') ? source.textContent : '';
  return compact(tex?.textContent) || compact(el.getAttribute('data-tex') || el.getAttribute('data-latex'))
    || compact(legacy) || compact(math?.getAttribute('alttext')) || compact(el.getAttribute('aria-label'))
    || (math && mathText(math)) || compact(el.querySelector('svg title')?.textContent)
    || (el.querySelector('script,style') ? '' : compact(el.querySelector('.katex-html')?.textContent || el.textContent));
}

export function graphicText(el: Element) {
  const parts = new Set([compact(el.getAttribute('aria-label')), compact(el.getAttribute('title'))]);
  if (el.localName === 'svg') {
    for (const node of el.querySelectorAll('title,desc,text,foreignObject')) {
      if (node.closest('defs,symbol,script,style,[hidden]') || node.closest(EXCLUDED) || node.querySelector(`script,style,${EXCLUDED}`)) continue;
      if (el.ownerDocument.defaultView && node.localName === 'text' && !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const text = compact(node.textContent);
      if (text) parts.add(text);
    }
  }
  return Array.from(parts).filter(Boolean).join(' · ');
}

/** 在脱离页面的副本上先合并同一公式的多种呈现，再交给 Readability。 */
export function prepareArticle(doc: Document) {
  doc.querySelectorAll(`${EXCLUDED},[hidden],.MathJax_Preview`).forEach(el => el.remove());
  for (const el of doc.querySelectorAll(`${FORMULA},svg,canvas`)) {
    if (!doc.contains(el)) continue;
    const formula = el.matches(FORMULA);
    const text = formula ? formulaText(el) : graphicText(el);
    if (!text) continue;
    const span = doc.createElement('span');
    span.textContent = formula ? ` [公式：${text}] ` : ` [图表：${text}] `;
    el.replaceWith(span);
  }
}
