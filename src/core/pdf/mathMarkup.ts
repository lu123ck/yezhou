import { escapeUTF8 as escape } from 'entities';
import type { TypesetMath } from './flowTypes';
import main from 'katex/dist/fonts/KaTeX_Main-Regular.woff2?inline';
import italic from 'katex/dist/fonts/KaTeX_Math-Italic.woff2?inline';
import bold from 'katex/dist/fonts/KaTeX_Main-Bold.woff2?inline';
import calligraphic from 'katex/dist/fonts/KaTeX_Caligraphic-Regular.woff2?inline';
import ams from 'katex/dist/fonts/KaTeX_AMS-Regular.woff2?inline';
import size1 from 'katex/dist/fonts/KaTeX_Size1-Regular.woff2?inline';
import size2 from 'katex/dist/fonts/KaTeX_Size2-Regular.woff2?inline';
import size3 from 'katex/dist/fonts/KaTeX_Size3-Regular.woff2?inline';
import size4 from 'katex/dist/fonts/KaTeX_Size4-Regular.woff2?inline';
import license from './mathFonts.txt?raw';

// 字体来自固定构建资源，不使用 PDF 中的字体文件、样式或 URL。阅读器和无脚本导出共用同一份排版。
const fonts=[main,italic,bold,calligraphic,ams,size1,size2,size3,size4];
export const mathStyle=`/* ${license} */
${fonts.map((file,i)=>`@font-face{font-family:yzMath${i};src:url("${file}") format("woff2");font-display:block;ascent-override:100%;descent-override:0%;line-gap-override:0%}`).join('\n')}
.yz-equation{display:block;max-width:100%;overflow:auto;text-align:center;scrollbar-width:thin;overscroll-behavior-inline:contain;break-inside:avoid}
.yz-math{display:inline-block;position:relative;vertical-align:middle;direction:ltr;unicode-bidi:isolate;line-height:0;text-align:left;text-indent:0;white-space:nowrap;overflow:visible;font-kerning:none;font-synthesis:none;letter-spacing:normal;word-spacing:normal;font-weight:400;font-style:normal;text-rendering:geometricPrecision}
.yz-math>span{position:absolute;line-height:0;white-space:pre;transform-origin:left center}
.yz-math>span:after{content:'';display:inline-block;vertical-align:baseline;width:0;height:0}
.yz-math>i{position:absolute;height:max(.04em,1px);transform:translateY(-50%);background:currentColor;print-color-adjust:exact}
.yz-inline{display:inline-block;max-width:100%;line-height:0;white-space:nowrap;text-indent:0;overflow:auto;scrollbar-width:thin;overscroll-behavior-inline:contain}
.yz-line{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:.75em;width:max-content;min-width:100%;padding-block:.25em;line-height:1.5}
.yz-line>.katex{grid-column:2;font-size:1.14em}.yz-number{grid-column:3;justify-self:end;white-space:nowrap;margin-right:.4em}
.yz-script{display:inline-block;max-width:100%;white-space:nowrap;text-indent:0;line-height:1.3;margin-inline:.1em;overflow:auto;scrollbar-width:thin;vertical-align:middle}
:is(.yz-script,.yz-line) math{font-family:'Cambria Math','STIX Two Math',math}.yz-line msqrt{math-style:compact}
:is(.yz-line,.yz-script) mover[accent=true]>mo{position:relative;bottom:.12em}
@media(max-width:44rem){.yz-line{grid-template-columns:minmax(max-content,1fr) auto;gap:.3em}.yz-line>.katex{font-size:clamp(.95em,4.15vw,1.12em);grid-column:1}.yz-number{font-size:.92em;grid-column:2;margin:0}}
@media print{.yz-equation,.yz-inline,.yz-script{overflow:visible}}
`;

const n=(value:number)=>Number(value.toFixed(4));
export function mathMarkup(m:TypesetMath) {
  let out=`<span role="math" class="yz-math" style="width:${n(m.width)}em;height:${n(m.height)}em">`;
  for (const {text,x,y,font,size,stretch} of m.letters) {
    const face=font===9?"'Times New Roman',serif":`yzMath${n(font)}`;
    const scale=stretch?`;transform:scaleX(${n(stretch)})`:'';
    out+=`<span style="left:${n(x/size)}em;top:${n(y/size-(font===9?.33:.5))}em;font:${n(size)}em/0 ${face}${scale}">${escape(text)}</span>`;
  }
  for (const bar of m.bars) out+=`<i style="left:${n(bar.x)}em;top:${n(bar.y)}em;width:${n(bar.width)}em"></i>`;
  return out+'</span>';
}

export function inlineType(m:TypesetMath) {
  return `<span class="yz-inline" style="vertical-align:${n(-m.descent)}em">${mathMarkup(m)}</span>`;
}
