import { escapeUTF8 as escape } from 'entities';
import { sleep } from '@/core/util/async';
import { joinArticlePages } from './article';
import { journalPage } from './articleJournal';
import { refinedPage, type Refinement } from './refinePlan';
import { detailedPage, type PdfBook, type PdfPage } from './document';
import type { ExportProgress } from './export';
import { flowGap, flowPrefix, flowText, flowTextTag, outlineLabel, outlineLevel, textTable } from './flowBase';
import { cropJpeg, expressionClips, formulaWidth, inlineHtml, tableHtml, tableStyle, withCrop } from './flowExport';
import type { FlowBlock } from './flowTypes';
import { release } from './print';
import { inlineType,mathMarkup,mathStyle } from './mathMarkup';

const style = `
@page{size:A4;margin:18mm}
:root{color-scheme:light dark;--paper:#fff;--ink:#213338;--muted:#59696e;--accent:#11685e;--line:#d4dedc;--ui:'Segoe UI','Microsoft YaHei UI','PingFang SC',sans-serif}
*{box-sizing:border-box}
body{margin:0;display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;background:var(--paper);color:var(--ink);overflow-wrap:anywhere}
a{color:var(--accent);text-underline-offset:.16em}
:focus-visible,label:has(input:focus-visible){outline:2px solid var(--accent);outline-offset:2px}
input{position:absolute;width:1px;height:1px;clip-path:inset(50%)}
nav{position:sticky;top:0;width:clamp(15rem,21vw,20rem);height:100vh;overflow:auto;padding:2rem 1.4rem;font: .91rem/1.5 var(--ui);border-right:1px solid var(--line)}
nav label,summary{cursor:pointer;color:var(--accent)}nav label{display:block;position:sticky;top:0;background:var(--paper);padding:.45rem 0;font-weight:600}nav label:after{content:' −'}
nav:has(:checked){width:auto;height:auto;border:0}nav:has(:checked) label:after{content:' +'}nav:has(:checked) .links{display:none}
nav a{display:flex;justify-content:space-between;align-items:baseline;gap:.8em;color:inherit;text-decoration:none;padding:.5em 0}
nav a:hover,summary:hover{color:var(--accent);text-decoration:underline}nav a span{min-width:0}nav small,nav .sub,nav .minor{color:var(--muted);font-size:.87em}nav small{flex:none;white-space:nowrap}nav .sub{padding-left:1em}nav .minor{padding-left:2em}
.links{margin-top:.8em}.pages{border-top:1px solid var(--line);margin-top:1em;padding-top:.8em}.pages div{display:flex;flex-wrap:wrap;gap:.15em}.pages a{padding:.4em .65em}
main{width:100%;max-width:45em;min-width:0;margin:0 auto;padding:2.8em 3.3em 6em;font:clamp(17px,1.35vw,19px)/1.65 Cambria,Georgia,'Times New Roman','Microsoft YaHei','PingFang SC',serif}
h3.subheading{color:var(--accent)}.journal{line-height:1.9;line-break:strict;font-size:.96em}.journal p.body>a{vertical-align:super;font-size:.72em;line-height:1}.journal :is(h1,h2,h3,h4,.translatedTitle){font-family:var(--ui);line-height:1.4}.journal figcaption{text-align:center;font-family:var(--ui)}
@media(min-width:44rem){.journal p.body,.journal p.abstract{text-align:justify}}
section{position:relative;scroll-margin-top:2em}section:before{content:attr(data-page);position:absolute;right:calc(100% + 1.1em);color:var(--muted);font:.75rem/2.4 var(--ui);font-variant-numeric:tabular-nums}
h1,h2,h3,h4,p,figure{margin:0}h1,h2,h3,h4,.translatedTitle{line-height:1.24;text-wrap:balance;break-after:avoid;scroll-margin-top:2rem}
h1{font-size:clamp(1.65em,3vw,2.12em);letter-spacing:-.02em;margin-bottom:.4em}h2{font-size:1.43em;margin:1.42em 0 .55em}h3{font-size:1.14em;margin:1.22em 0 .5em}h4{font-size:1em;margin:1em 0 .4em}
.translatedTitle{font-size:1.2em;font-weight:650;margin:1.3em 0 .45em}
section:first-child>:first-child{margin-top:0}p{margin:.64em 0;white-space:pre-wrap;orphans:2;widows:2}
.byline{font: .91em/1.55 var(--ui);color:var(--muted);margin:.5em 0}.byline+.byline{margin-top:-.2em}
.abstract{border-top:1px solid var(--line);margin-top:1.45em;padding-top:1.05em;font-size:.96em}.abstract+.abstract{border:0;padding-top:0;margin-top:.6em}
.keywords,.reference{font-size:.91em}.keywords,.footnote,.metadata,figcaption,.caption{color:var(--muted)}strong{color:var(--accent)}
.reference{padding-left:1.65em;text-indent:-1.65em;line-height:1.48;scroll-margin-top:2em}.reference:target,h2:target,h3:target,h4:target{color:var(--accent);box-shadow:-.45rem 0 var(--paper),-.6rem 0 var(--accent)}
.math{display:inline-block;position:relative;max-width:100%;white-space:nowrap;line-height:1;color:transparent;overflow:hidden;text-indent:0}
.math img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none}
.term{white-space:nowrap}.term :is(.math,.yz-inline){max-width:calc(100% - 1em)}
figure{margin:1.25em 0;break-inside:avoid}.formula{margin:.72em 0}.formula>img{display:block;max-width:100%;height:auto;margin:auto}.zoom{display:block;overflow:auto;cursor:zoom-in}
.zoom img{display:block;width:100%;max-width:100%;height:auto;margin:auto;object-fit:contain}.zoom:has(:checked){cursor:zoom-out}
@media screen{.zoom :checked+img{width:auto!important;max-width:none}.endnotes:not(:has(>label>:checked))>div{display:none}}
figcaption,.caption{font-size:.88em;line-height:1.5;white-space:pre-wrap}figcaption{margin-top:.42em}figcaption:first-child{margin:0 0 .42em}
${tableStyle}
.endnotes{font-size:.84em;line-height:1.5;margin:1em 0}.endnotes label{cursor:pointer;font: .8rem/1.6 var(--ui);color:var(--muted)}.endnotes label:after{content:' +'}
.endnotes label:has(:checked):after{content:' −'}
@media screen and (max-width:62rem){body{display:block}nav,nav:has(:checked){position:static;width:100%;height:auto;border:0;padding:.6em 5vw}nav label:after{content:' +'}nav:has(:checked) label:after{content:' −'}nav .links{display:none}nav:has(:checked) .links{display:block;max-height:60vh;overflow:auto}main{padding-top:1em}}
@media screen and (max-width:44rem){main{padding-inline:5vw}section:before{display:none}}
@media screen and (prefers-color-scheme:dark){:root{--paper:#182123;--ink:#e1e9e8;--muted:#b1c3c2;--accent:#8ddacf;--line:#415456}.math img,.formula img{filter:invert(1) hue-rotate(180deg);mix-blend-mode:screen}}
@media print{:root{color-scheme:light;--ink:#111;--muted:#333;--accent:#111}body{display:block}main{max-width:none;padding:0;font-size:11pt}nav,section:before,.endnotes label{display:none}.endnotes{border-top:1px solid var(--line)}.zoom{overflow:visible}.zoom img,.zoom :checked+img{max-width:100%;max-height:223mm}a{text-decoration:none}}
`;

function head(title: string, typeset:boolean) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'${typeset?'; font-src data:':''}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)} · 原文网页</title>
<style>${style}${typeset?mathStyle:''}</style></head><body>\n`;
}

function directory(entries: string[], pages: number[]) {
  const links = pages.map(n=>`<a href="#page-${n}" aria-label="第 ${n} 页">${n}</a>`).join('');
  return `<nav aria-label="原文目录"><label><input type="checkbox" aria-label="展开或收起目录">目录</label>
<div class="links"><a href="#start">篇首</a>${entries.join('')}<details class="pages"${entries.length ? '' : ' open'}><summary>按原页码跳转</summary><div>${links}</div></details></div></nav>
<main id="start"><article>\n`;
}

const marginal = (b: FlowBlock) => b.role === 'metadata' || b.role === 'footnote';
const plate = (b?: FlowBlock) => b && (b.crop || b.kind === 'table') && b.kind !== 'formula' && b.kind !== 'scan';

/** 只接受已验证的原文页码，不读取文档目录、图层或笔记。正文按块封装，最后回填目录和确有目标的引文。 */
export async function articleHtml(book: PdfBook, inputTitle: string, pages: number[], signal: AbortSignal,
  progress: (value: ExportProgress) => void, chunk: (html: string) => Blob, edits?:Refinement) {
  const cleanTitle = (s:string) => s.replace(/[\p{Cc}\p{Bidi_Control}]+/gu,' ').trim();
  let title = cleanTitle(inputTitle).replace(/^\.pdf$/i,'');
  const toc: string[] = [], references = new Set<string>();
  const parts: (Blob | string)[] = [];
  const images = expressionClips(book,signal,'article');
  const selected = new Set(pages);
  let buffer = '', citations = 0, clipCount = 0, typeset=false;
  function flush() {
    if (buffer) parts.push(chunk(buffer));
    buffer = '';
  }
  function write(html: string) {
    buffer += html;
    if (buffer.length >= 64 * 1024) flush();
  }
  function text(value: string, cite: boolean) {
    if (!cite || !value.includes('[')) return write(escape(value));
    let start = 0;
    for (const m of value.matchAll(/\[(\d{1,4})\]/g)) {
      if (citations++ >= 30_000) break;
      write(escape(value.slice(start,m.index))); flush();
      parts.push(m[1]); start = m.index! + m[0].length;
    }
    write(escape(value.slice(start)));
  }
  async function prose(b: FlowBlock) {
    let previous = '';
    for (const run of b.runs) {
      const s = run.original;
      if (!s) continue;
      write(flowGap(previous,s,run.join));
      const label = !previous && b.kind === 'body' && flowPrefix.exec(s)?.[0];
      let from = 0;
      if (label) { write(`<strong>${escape(label)}</strong>`); from = label.length; }
      const page = run.page ?? b.page;
      if (run.expressions && selected.has(page)) {
        for (const e of [...run.expressions].sort((a,b)=>a.originalAt-b.originalAt)) {
          const at = e.originalAt;
          if (!e.text || !Number.isInteger(at) || at < from || !s.startsWith(e.text,at)) continue;
          if (++clipCount % 64 === 0) await sleep(0,signal);
          let math:string;
          if (e.mathml) { typeset=true;math=`<span class="yz-script">${e.mathml}</span>`; }
          else if (e.typeset) { typeset=true;math=inlineType(e.typeset); }
          else {
            const clip=await images.prepare(page,e);
            if (!clip) continue;
            try { math=inlineHtml([clip]); } finally { release(clip.canvas); }
          }
          text(s.slice(from,at),b.kind !== 'reference');
          from = at + e.text.length;
          const suffix = /^[,.;:!?，。；：！？]/.exec(s.slice(from,from+1))?.[0];
          write(suffix ? `<span class="term">${math}${escape(suffix)}</span>` : math);
          if (suffix) from++;
        }
      }
      text(s.slice(from),b.kind !== 'reference'); previous = s;
    }
  }
  async function paragraph(b: FlowBlock) {
    const tag = marginal(b) ? 'p' : flowTextTag(b);
    let id = '';
    const value = outlineLabel(b);
    if (value && toc.length < 1500) {
      const level = outlineLevel(b);
      const indent = level === 3 ? ' class="minor"' : level === 2 ? ' class="sub"' : '';
      id = `section-${toc.length + 1}`;
      toc.push(`<a${indent} href="#${id}"><span dir="auto">${escape(value)}</span><small>${b.page}</small></a>`);
    } else if (b.kind === 'reference' && !marginal(b)) {
      const n = /^\s*\[(\d{1,4})\]/.exec(b.runs[0]?.original)?.[1];
      if (n && !references.has(n)) { references.add(n); id = `ref-${n}`; }
    }
    const cls = b.byline ? 'byline' : b.role ?? b.kind;
    write(`<${tag}${id ? ` id="${id}"` : ''} class="${escape(cls)}" dir="auto">`);
    await prose(b);
    write(`</${tag}>\n`);
  }
  async function picture(data: PdfPage, b: FlowBlock, reuse: boolean) {
    const name = b.role === 'algorithm' ? '算法' : b.kind === 'table' ? '表格' : b.kind === 'scan' ? '原页' : b.kind === 'formula' ? '公式' : '插图';
    const label = `第 ${data.page} 页${name}`;
    function draw(canvas: HTMLCanvasElement) {
      const measured = b.kind === 'formula' || (b.widthEm && b.widthEm > 0 && Number.isFinite(b.widthEm));
      const width = measured ? ` style="width:${formulaWidth(b)}em"` : '';
      const url = cropJpeg(canvas,data.page,.94);
      const image=`<img alt="${label}" width="${canvas.width}" height="${canvas.height}"${width} src="${url}">`;
      write(b.kind==='formula'?image:`<label class="zoom"><input type="checkbox" aria-label="放大或缩小${label}">${image}</label>`);
    }
    const canvas = reuse && await images.crop(data.page,b.crop!);
    if (canvas) { try { draw(canvas); } finally { release(canvas); } }
    else await withCrop(book,data,b.crop!,signal,draw);
  }
  async function figure(data: PdfPage, b: FlowBlock, reuse: boolean, before?: FlowBlock, after?: FlowBlock) {
    async function caption(c: FlowBlock) {
      write('<figcaption dir="auto">'); await prose(c); write('</figcaption>');
    }
    write(`<figure class="${escape(b.role ?? b.kind)}">`);
    if (before) await caption(before);
    if (b.typeset || b.mathml) {
      typeset=true;
      write(`<div class="yz-equation" tabindex="0">${b.mathml ?? mathMarkup(b.typeset!)}</div>`);
    } else if (textTable(b)) write(tableHtml(b,false));
    else if (b.crop) await picture(data,b,reuse);
    if (after) await caption(after);
    write('</figure>\n');
  }
  async function read(n: number) {
    signal.throwIfAborted();
    const data = await detailedPage(book,n).catch((error): PdfPage => {
      signal.throwIfAborted();
      if (!(error instanceof RangeError)) throw error;
      return {page:n,width:595,height:842,blocks:[]};
    });
    signal.throwIfAborted();
    if (data.page !== n) throw new Error(`第 ${n} 页读取失败，页码不符。`);
    return {data,blocks:refinedPage(data,edits?.get(n))};
  }
  async function render(data: PdfPage, blocks: FlowBlock[]) {
    const main = blocks.filter(b=>!marginal(b) && b.kind !== 'extra');
    const notes = blocks.filter(marginal);
    const reuse = images.has(data.page) || blocks.filter(b=>b.crop && !textTable(b)).length > 1 || blocks.some(b=>b.runs.some(r=>r.expressions?.length));
    write(`<section id="page-${data.page}" data-page="${data.page}"${journalPage(data)?' class="journal"':''}>\n`);
    for (let i=0;i<main.length;i++) {
      signal.throwIfAborted();
      let b = main[i], before: FlowBlock | undefined, after: FlowBlock | undefined;
      if (b.kind === 'caption' && !b.crop && plate(main[i+1])) { before = b; b = main[++i]; }
      if (b.crop || b.kind === 'table') {
        if (!before && plate(b) && main[i+1]?.kind === 'caption' && !main[i+1].crop) after = main[++i];
        await figure(data,b,reuse,before,after);
        if (b.crop && reuse) await sleep(0,signal);
      } else await paragraph(b);
    }
    if (notes.length) {
      write(`<aside class="endnotes"><label><input type="checkbox">第 ${data.page} 页脚注与出版信息</label><div>`);
      for (const b of notes) {
        if (b.crop) await figure(data,b,reuse); else await paragraph(b);
      }
      write('</div></aside>');
    }
    write('</section>\n'); flush();
  }
  try {
    let following: Awaited<ReturnType<typeof read>> | undefined;
    for (const [i,n] of pages.entries()) {
      progress({page:n,index:i+1,total:pages.length});
      await sleep(0,signal);
      const {data,blocks} = following ?? await read(n);
      following = undefined;
      if (!title && n === 1) {
        const first = blocks.find(b=>b.kind === 'title' && !b.crop);
        if (first) title = cleanTitle(flowText(first.runs,false));
      }
      if (pages[i+1] === n+1 && blocks.findLast(b=>!marginal(b))?.kind === 'body') {
        following = await read(n+1);
        joinArticlePages(blocks,following.blocks);
      }
      await render(data,blocks);
      images.close(n);
      signal.throwIfAborted();
    }
  } finally { images.close(); }
  const body = parts.map(p=>typeof p !== 'string' ? p : chunk(references.has(p) ? `<a href="#ref-${p}">[${p}]</a>` : `[${p}]`));
  title ||= 'PDF 文档';
  const file = new Blob([chunk(head(title,typeset)),chunk(directory(toc,pages)),...body,chunk('</article></main></body></html>')],{type:'text/html;charset=utf-8'});
  return { file, title };
}
