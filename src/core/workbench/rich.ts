import { cssKey, parsedProperties, styleOf } from './css';

// 只从惰性文档复制展示内容。恢复本机记录时也重建节点，不把输入的标签直接挂到网页。
const htmlTags = new Set(('div span section article aside header footer p h1 h2 h3 h4 h5 h6 blockquote pre code samp kbd var br hr wbr '
  + 'strong em b i u s small mark del ins cite abbr q sub sup time ruby rt rp bdi ol ul li dl dt dd figure figcaption '
  + 'table caption colgroup col thead tbody tfoot tr th td details summary img').split(' '));
const mathTags = new Set(('math mrow mi mn mo mtext mspace mfrac msqrt mroot msup msub msubsup mover munder munderover '
  + 'mtable mtr mtd mpadded mphantom menclose mmultiscripts mprescripts none').split(' '));
const mathNS = 'http://www.w3.org/1998/Math/MathML';
const blocked = new Set('script style template link meta base iframe object embed form input textarea select button audio video svg noscript'.split(' '));
const raster = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i;

export function richFragment(source: string) {
  const template = document.createElement('template');
  template.innerHTML = source;
  const doc = template.content.ownerDocument;
  const output = doc.createElement('div');
  let count = 0;
  function copy(parent: Node, child: Node, depth: number) {
    if (++count > 8000 || depth > 96) throw new Error('富文本节点过多或嵌套过深。');
    if (child.nodeType === Node.TEXT_NODE) { parent.appendChild(doc.createTextNode(child.nodeValue ?? '')); return; }
    if (child.nodeType !== Node.ELEMENT_NODE) return;
    const input = child as Element;
    const name = input.localName;
    if (blocked.has(name)) return;
    const math = input.namespaceURI === mathNS;
    let target = parent;
    if (math ? mathTags.has(name) : htmlTags.has(name)) {
      const el = math ? doc.createElementNS(mathNS, name) : doc.createElement(name);
      if (name === 'img') {
        const src = input.getAttribute('src') || '';
        if (!raster.test(src)) { parent.appendChild(doc.createTextNode(input.getAttribute('alt') || '')); return; }
        el.setAttribute('src', src);
        el.setAttribute('alt', input.getAttribute('alt') ?? '');
      }
      if (name === 'details' && input.hasAttribute('open')) el.setAttribute('open','');
      for (const attr of ['colspan','rowspan','span','start','width','height']) {
        const v = input.getAttribute(attr);
        if (v && /^\d{1,4}$/.test(v)) el.setAttribute(attr,v);
      }
      for (const attr of ['title','lang','dir',...(math ? ['display','mathvariant','displaystyle','stretchy','linethickness'] : [])]) {
        const v = input.getAttribute(attr);
        if (v && v.length <= 240) el.setAttribute(attr,v);
      }
      const css = (input as HTMLElement).style;
      if (css) for (const [key,value] of Object.entries(parsedProperties(css))) {
        try {
          const safe = styleOf({[key]: value});
          for (const [k,v] of Object.entries(safe)) el.style.setProperty(cssKey(k),v);
        } catch { /* 只忽略无效声明，保留同一个标签里的文字和其他样式。 */ }
      }
      target = parent.appendChild(el);
    }
    for (const node of child.childNodes) copy(target,node,depth + 1);
  }
  for (const node of template.content.childNodes) copy(output,node,0);
  if (!output.textContent.trim() && !output.querySelector('img,hr')) throw new Error('富文本中没有可显示的内容。');
  return output;
}
