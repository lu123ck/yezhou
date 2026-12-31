import { escapeUTF8 as escape } from 'entities';
import { sleep } from '@/core/util/async';
import type { PdfBook, PdfPage } from './document';
import { alignedParagraphs, flowGap, flowText, flowTextTag, tableCells, tableColumns, tableHeader, textTable } from './flowBase';
import { inlineType,mathMarkup,mathStyle } from './mathMarkup';
import type { FlowBlock, InlineExpression } from './flowTypes';
import type { NoteMedia } from './noteMedia';
import { checkSize, HEIGHT, lineParts, lines, release, surface, WIDTH, withPageCrop, type ImagePdf, type PrintEntry } from './print';
import type { PrintLine } from './textLayer';

const ink = '#192f32', jade = '#0b665d', muted = '#536c6e', rule = '#c5d8d5';
const face = 'Georgia, "Times New Roman", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", serif';

type Clip = { text:string; canvas:HTMLCanvasElement; width:number; height:number; descent:number; url?:string };
type Part = string | Clip;
type HtmlPart = Part | { typeset:NonNullable<InlineExpression['typeset']> } | { mathml:string };
const maxClips = 160, maxClipPixels = 1_500_000;

function exact(value: string | undefined, text: string, at: number | undefined) {
  return at != null && Number.isInteger(at) && at >= 0 && value?.startsWith(text,at);
}

// 双语稿的上段显示全部原文（含裁片），下段只排与原文不同的译文。
function prose(block: FlowBlock, translated: boolean, clips: Map<InlineExpression,Clip>):Part[];
function prose(block: FlowBlock, translated: boolean, clips: Map<InlineExpression,Clip>, html:boolean):HtmlPart[];
function prose(block: FlowBlock, translated: boolean, clips: Map<InlineExpression,Clip>, html=false) {
  const parts: HtmlPart[] = [];
  if (block.crop && !translated) return parts;
  let text = '', from = 0;
  const position = (e:InlineExpression) => translated ? e.translatedAt ?? -1 : e.originalAt;
  for (const run of block.runs) {
    const value = translated ? run.translation : run.original;
    if (!value || translated && value === run.original) continue;
    text += flowGap(text,value,run.join);
    const start = text.length;
    text += value;
    if (!run.expressions) continue;
    // 译文可能调换两个原式的顺序，也可能另有同名字符串；只认该句核实过的位置。
    for (const e of [...run.expressions].sort((a,b) => position(a) - position(b))) {
      const clip = html && e.mathml ? {mathml:e.mathml} : html && e.typeset ? {typeset:e.typeset} : clips.get(e), at = position(e);
      if (!clip || start + at < from || !exact(value,e.text,at)) continue;
      if (from < start + at) parts.push(text.slice(from,start + at));
      parts.push(clip); from = start + at + e.text.length;
    }
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

// 按原句来源页复用一张底图。双语稿缓存整段裁片；原文网页逐式编码后立即释放，允许高分式。
export function expressionClips(book: PdfBook, signal: AbortSignal, mode: 'flow' | 'article' = 'flow') {
  let page = 0, sheet: HTMLCanvasElement | undefined, pixels = 0;
  const streaming = mode === 'article';
  async function prepare(n: number, e: InlineExpression): Promise<Clip | undefined> {
    const { box:[x,y,w,h], heightEm:height = 1.22, descentEm:descent = .24 } = e;
    const width = height * e.aspect;
    if (![x,y,w,h,width,height,descent].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
        x+w > 100 || y+h > 100 || width <= 0 || width > (streaming ? 80 : 36) || height <= 0 || height > (streaming ? 5 : 2) ||
        descent < 0 || descent > height) return;
    const canvas = await crop(n,e.box,true);
    if (canvas) return {text:e.text,canvas,width,height,descent};
  }
  async function crop(n: number, [x,y,w,h]: number[], inline = false) {
    signal.throwIfAborted();
    if (n !== page) {
      if (streaming) pixels = 0;
      release(sheet); page = n; sheet = document.createElement('canvas');
      try {
        await book.render(n,sheet,{width:streaming ? 3000 : 2300,signal});
        checkSize(sheet.width,sheet.height);
      } catch (error) {
        release(sheet); sheet = undefined;
        if (!inline && !signal.aborted) throw error;
      }
      signal.throwIfAborted();
    }
    if (!sheet) return;
    const sx = sheet.width / 100, sy = sheet.height / 100;
    const cw = Math.ceil(w*sx), ch = Math.ceil(h*sy), area = cw * ch;
    if (inline) {
      if (cw < 2 || ch < 2 || area > (streaming ? 420_000 : 160_000) || pixels + area > (streaming ? 12_000_000 : maxClipPixels)) return;
      pixels += area;
    }
    let ctx: CanvasRenderingContext2D | undefined;
    try {
      ctx = surface(cw,ch);
      ctx.drawImage(sheet,x*sx,y*sy,w*sx,h*sy,0,0,cw,ch);
      return ctx.canvas;
    } catch (error) { release(ctx?.canvas); signal.throwIfAborted(); if (!inline) throw error; }
  }
  function close(finished?: number) {
    // 跨页续句可能已切到下一页的底图，保留它供紧接的正文使用。
    if (finished !== undefined && finished !== page) return;
    release(sheet); sheet = undefined; page = 0;
  }
  return { prepare, crop, close, has: (n: number) => page === n && !!sheet };
}

async function* paragraphs(book: PdfBook, blocks: FlowBlock[], signal: AbortSignal, html=false) {
  const images = expressionClips(book,signal);
  let count = 0;
  const clips = new Map<InlineExpression,Clip>();
  try {
    for (const [i,block] of blocks.entries()) {
      signal.throwIfAborted();
      if (block.kind === 'extra') continue;
      try {
        for (const run of block.runs) {
          if (!run.expressions || count >= maxClips) continue;
          for (const e of run.expressions) {
            if (html && (e.typeset || e.mathml)) continue;
            if (++count > maxClips) break;
            const original = !block.crop && exact(run.original,e.text,e.originalAt);
            const translated = run.translation !== run.original && exact(run.translation,e.text,e.translatedAt);
            if (e.text && !clips.has(e) && (original || translated)) {
              const clip = await images.prepare(run.page ?? block.page,e);
              if (clip) clips.set(e,clip);
            }
          }
        }
        yield {block,clips,next:blocks[i+1]};
      } finally {
        for (const clip of clips.values()) release(clip.canvas);
        clips.clear();
      }
    }
  } finally { images.close(); }
}
export const tableStyle = `.grid{overflow-x:auto;overflow-wrap:normal}table{border-collapse:collapse;width:100%;font-size:.91em;line-height:1.4;font-variant-numeric:tabular-nums}
tr{break-inside:avoid}th,td{padding:.46em .65em;vertical-align:top;text-align:start;border-block:1px solid var(--line);white-space:pre-wrap}th{border-top-color:currentColor;font-weight:600}
th[colspan]{text-align:center}.indexed{white-space:nowrap}.indices{display:inline-grid;vertical-align:middle;line-height:1}.indices sup{grid-row:1}.indices sub{grid-row:2}
.grid .tinted{color:var(--cell)}@media screen and (prefers-color-scheme:dark){.grid .tinted{color:color-mix(in srgb,var(--cell) 52%,var(--ink,var(--cell)))}}
.ruled{display:block;box-sizing:border-box;border:1px solid var(--muted,currentColor);min-width:var(--minimum)}.ruled tbody{display:block}
.ruled tr{display:grid;grid-template-columns:var(--columns)}.ruled :is(th,td){border:0;min-width:0;overflow-wrap:anywhere}
.ruled tr+tr{border-top:1px solid var(--muted,currentColor)}.ruled :is(th,td)+:is(th,td){border-inline-start:1px solid var(--muted,currentColor)}
.ruled .aligned>*{display:grid;grid-template-rows:subgrid;grid-row:span var(--rows)}.ruled .cell-text+.cell-text{margin-top:.75em}
@media screen and (max-width:44rem){th,td{padding:.4em}}@media print{.grid{overflow:visible}table{table-layout:fixed}.ruled{display:table;min-width:0}.ruled tbody{display:table-row-group}.ruled tr{display:table-row}.ruled .aligned>*{display:table-cell}th,td{overflow-wrap:anywhere}}`;

export function tableHtml(block:FlowBlock,bilingual:boolean) {
  const columns=tableColumns(block);
  const style=columns?` class="ruled" style="--columns:${columns};--minimum:${block.columns!.length*9}em"`:'';
  let html=`<div class="grid"><table${style}><tbody>`;
  for (const [i,run] of block.runs.entries()) {
    const header=!i && tableHeader(run),aligned=alignedParagraphs(run);
    html+=aligned?`<tr class="aligned" style="--rows:${aligned}">`:'<tr>';
    for (const {source,translation,cell,color} of tableCells(run,bilingual)) {
      let text=escape(source);
      if (cell?.script) {
        const {before,sub,sup,after}=cell.script;
        const indices=(sub?`<sub>${escape(sub)}</sub>`:'')+(sup?`<sup>${escape(sup)}</sup>`:'');
        text=`<span class="indexed">${escape(before)}${sub && sup?`<span class="indices">${indices}</span>`:indices}${escape(after)}</span>`;
      }
      html+=run.colSpan?`<th colspan="${run.colSpan}" scope="colgroup" dir="auto">`:header?'<th scope="col" dir="auto">':'<td dir="auto">';
      if (cell?.paragraphs) {
        text=cell.paragraphs.map(p=>{
          const source=p.spans?.map(s=>{
            const value=s.italic?`<i>${escape(s.text)}</i>`:escape(s.text);
            return s.bold?`<b>${value}</b>`:value;
          }).join('') ?? escape(p.original);
          const tr=bilingual && p.paired?flowText(p.paired.filter(r=>r.translation),true):'';
          return `<div class="cell-text">${source}${tr?`<span class="tr">${escape(tr)}</span>`:''}</div>`;
        }).join('');
      }
      if (cell?.bold) text=`<b>${text}</b>`;
      html+=color?`<span class="tinted" style="--cell:${color}">${text}</span>`:text;
      if (translation && !cell?.paragraphs) html+=`<span class="tr">${escape(translation)}</span>`;
      html+=header?'</th>':'</td>';
    }
    html+='</tr>';
  }
  return html+'</tbody></table></div>';
}
export function formulaWidth(block: FlowBlock) {
  const w = block.widthEm;
  return w && Number.isFinite(w) && w > 0 ? w : block.crop![2] * .0145 * 38;
}

export function inlineHtml(parts: HtmlPart[]) {
  return parts.map(part => {
    if (typeof part === 'string') return escape(part);
    if ('mathml' in part) return `<span class="yz-script">${part.mathml}</span>`;
    if ('typeset' in part) return inlineType(part.typeset);
    if (part.url === undefined) {
      try {
        const url = part.canvas.toDataURL('image/png');
        part.url = url.length <= 240_000 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(url) ? url : '';
      } catch { part.url = ''; }
    }
    if (!part.url) return escape(part.text);
    const style = `width:${part.width}em;height:${part.height}em;vertical-align:${-part.descent}em`;
    return `<span class="math" style="${style}">${escape(part.text)}<img alt="" src="${part.url}"></span>`;
  }).join('');
}

// 一次只保留一幅局部原图，窄长的裁片也按高度限制渲染分辨率。仅嵌入渲染结果。
export function withCrop(book: PdfBook, data: PdfPage, crop: number[], signal: AbortSignal,
  draw: (canvas: HTMLCanvasElement) => void | Promise<void>) {
  const ratio = (data.width * crop[2]) / (data.height * crop[3]);
  const width = Math.max(1,Math.floor(Math.min(WIDTH,HEIGHT * ratio)));
  return withPageCrop(book,data.page,crop,signal,draw,width);
}

export async function noteUrl(book: PdfBook, media: NoteMedia, signal: AbortSignal) {
  signal.throwIfAborted();
  if (media.kind === 'image') return media.url;
  return withPageCrop(book,media.page,media.box,signal,canvas => cropJpeg(canvas,media.page));
}

export function cropJpeg(canvas: HTMLCanvasElement, page: number, quality = .88) {
  const url = canvas.toDataURL('image/jpeg',quality);
  if (url.length > 6_000_000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) {
    throw new RangeError(`第 ${page} 页原图过大或编码失败。`);
  }
  return url;
}

export function flowHtmlHead(title: string,typeset=false) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'${typeset?'; font-src data:':''}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)} · 双语精读</title>
<style>
@page{size:A4;margin:18mm}
body{margin:0;color:${ink};background:#fff;font:18px/1.7 ${face};overflow-wrap:anywhere}
main{max-width:38em;margin:auto;padding:0 clamp(1rem,5vw,3rem) 4em}
header,aside{border-top:1px solid ${rule};padding-top:.7em;margin:2.2em 0 1.4em}
header,small,blockquote,.caption,.reference{font-size:.91em;color:${muted}}
header,h1,h2,h3,h4,small{break-after:avoid}h1,h2,h3,h4,p{margin:0;white-space:pre-wrap;orphans:2;widows:2}
h1,h2,h3,h4{line-height:1.35}h1{font-size:1.7em}h2{font-size:1.3em}h3{font-size:1.14em}h4{font-size:1em}
section{margin:0 0 1.35em}.heading,.title{margin-top:1.6em;break-after:avoid}
.tr{display:block;color:${jade};font-size:.95em;margin-top:.36em;white-space:pre-wrap}
.title .tr,.heading .tr{font-size:1.1em;font-weight:bold}.heading h3+.tr{font-size:1.04em}.heading h4+.tr{font-size:1em}
img{display:block;margin:auto;max-width:100%;height:auto;object-fit:contain;break-inside:avoid}
.math{display:inline-block;position:relative;max-width:100%;overflow:hidden;white-space:nowrap;color:transparent;line-height:1}
.math img{position:absolute;inset:0;width:100%;height:100%}
:root{--line:${rule}}${tableStyle}
blockquote{margin:.35em 0;padding-left:1em;border-left:2px solid ${rule};white-space:pre-wrap}
aside figure{margin:.7em 0;break-inside:avoid}figcaption{text-align:center;white-space:pre-wrap}
@media print{body{font-size:11pt}main{max-width:none;padding:0}img{max-height:225mm}}
${typeset?mathStyle:''}</style></head><body><main>\n`;
}

export async function flowHtmlPage(book: PdfBook, data: PdfPage, blocks: FlowBlock[], notes: PrintEntry[],
  signal: AbortSignal, append: (html: string) => void) {
  let chunk = `<article><header>原文第 ${data.page} 页</header>\n`;
  function flush() { append(chunk); chunk = ''; }
  let inNotes=false;
  for await (const {block,clips} of paragraphs(book,blocks,signal,true)) {
    const note=block.role==='metadata' || block.role==='footnote';
    if (note && !inNotes) chunk+='<details><summary>原页附注</summary>';
    if (!note && inNotes) chunk+='</details>';
    inNotes=note;
    chunk += `<section class="${block.kind}">`;
    if (textTable(block)) chunk += tableHtml(block,true);
    else {
      if (block.typeset || block.mathml) chunk+=`<div class="yz-equation" tabindex="0">${block.mathml ?? mathMarkup(block.typeset!)}</div>`;
      else if (block.crop) await withCrop(book,data,block.crop,signal,canvas => {
        const url = cropJpeg(canvas,data.page);
        const label = block.kind === 'formula' ? '公式' : block.kind === 'scan' ? '原页' : block.kind === 'table' ? '表格' : '插图';
        const width = block.kind === 'formula' || block.widthEm ? `style="width:${Math.min(38,formulaWidth(block))}em"` : 'width="720"';
        chunk += `<img alt="第 ${data.page} 页${label}" ${width} src="${url}">`;
        flush();
      });
      const source=prose(block,false,clips,true),translation=prose(block,true,clips,true);
      const tag = flowTextTag(block);
      if (source.length) chunk += `<${tag} dir="auto">${inlineHtml(source)}</${tag}>`;
      if (translation.length) chunk += `<p class="tr" dir="auto">${inlineHtml(translation)}</p>`;
    }
    chunk += '</section>\n';
    if (chunk.length >= 64 * 1024) { flush(); await sleep(0,signal); }
  }
  if (inNotes) chunk+='</details>';
  if (notes.length) {
    chunk += '<aside>';
    for (const {label,quote,parts} of notes) {
      chunk += `<section><small>${escape(label)}</small>${quote ? `<blockquote>${escape(quote)}</blockquote>` : ''}`;
      for (const part of parts) {
        if (typeof part === 'string') chunk += `<p>${escape(part)}</p>`;
        else {
          const url = await noteUrl(book,part.media,signal), caption = escape(part.caption);
          chunk += `<figure><img alt="${caption}" src="${url}">${caption ? `<figcaption class="caption">${caption}</figcaption>` : ''}</figure>`;
        }
        if (chunk.length >= 64 * 1024) { flush(); await sleep(0,signal); }
      }
      chunk += '</section>\n';
    }
    chunk += '</aside>';
  }
  append(chunk + '</article>\n');
}

const left = 130, measure = WIDTH - 2 * left, top = 145, bottom = HEIGHT - 112;

// 一张 A4 画布逐张编码；换页后只保留下一张可见的文字行，不把整篇铺到一张长图上。
export async function printFlowPage(pdf: ImagePdf, book: PdfBook, data: PdfPage, blocks: FlowBlock[], signal: AbortSignal,
  progress: (index: number) => void) {
  const ctx = surface(WIDTH,HEIGHT);
  let rows: PrintLine[] = [], y = top, continuation = 0;
  const font = (size: number, bold: boolean) => `${bold ? 'bold ' : ''}${size}px ${face}`;
  function write(text: string, x: number, at: number, width: number, size: number, color: string, bold = false) {
    if (!text) return;
    ctx.font = font(size,bold);
    ctx.fillStyle = color;
    ctx.fillText(text,x,at + .8 * size,width);
    rows.push({ text, left:x, top:at, width:Math.min(width,ctx.measureText(text).width), height:size });
  }
  function wrap(text: string, width: number, size: number, bold = false) {
    if (!text) return [];
    ctx.font = font(size,bold);
    return Array.from(lines(ctx,text,width,true),line => line.trim());
  }
  function begin() {
    rows = []; y = top;
    ctx.fillStyle = '#fff'; ctx.fillRect(0,0,WIDTH,HEIGHT);
    write(`原文第 ${data.page} 页`,left,60,measure - 180,24,muted);
    if (continuation) write(`续页 ${continuation}`,WIDTH - left - 130,60,130,24,muted);
    ctx.fillStyle = rule; ctx.fillRect(left,106,measure,2);
  }
  async function fit(height: number) {
    if (y + height <= bottom || y === top) return;
    await pdf.add(ctx.canvas,signal,rows);
    progress(++continuation);
    signal.throwIfAborted();
    begin();
  }
  function layout(parts: Part[], size: number, step: number, bold: boolean) {
    if (!parts.length) return [];
    ctx.font = font(size,bold);
    const scaled = parts.map(p => typeof p === 'string' ? p : {
      ...p, width:p.width * size, height:p.height * size, descent:p.descent * size,
    });
    return Array.from(lineParts(ctx,scaled,measure,true),line => {
      let ascent = .8 * size, descent = .2 * size;
      for (const [i,p] of line.entries()) {
        if (typeof p === 'string') {
          const text = i === 0 ? p.trimStart() : p;
          line[i] = i === line.length-1 ? text.trimEnd() : text;
        } else {
          ascent = Math.max(ascent,p.height-p.descent); descent = Math.max(descent,p.descent);
        }
      }
      return {line,ascent,step:Math.max(step,ascent + descent + 3)};
    });
  }
  type Layout = ReturnType<typeof layout>;
  const heightOf = (lines: Layout) => lines.reduce((h,line) => h + line.step,0);
  async function paragraph(text: Layout, size: number, color: string, bold: boolean) {
    for (const [i,{line,ascent,step}] of text.entries()) {
      // 只剩三行时一并换页，避免第三行独占下一页或首行独留页脚。
      const remaining = text.length - i;
      await fit(heightOf(text.slice(i,i + (remaining <= 3 ? remaining : i === 0 ? 2 : 1))));
      if (line.length === 1 && typeof line[0] === 'string') write(line[0],left,y,measure,size,color,bold);
      else {
        ctx.font = font(size,bold);
        const widths = line.map(p => typeof p === 'string' ? ctx.measureText(p).width : p.width);
        const scale = Math.min(1,measure / widths.reduce((a,b) => a+b,0));
        let x = left;
        const at = y + ascent - .8 * size;
        for (const [j,p] of line.entries()) {
          const w = widths[j] * scale;
          if (typeof p === 'string') write(p,x,at,w,size,color,bold);
          else {
            ctx.drawImage(p.canvas,x,y + ascent - p.height + p.descent,w,p.height);
            rows.push({text:p.text,left:x,top:at,width:w,height:size});
          }
          x += w;
        }
      }
      y += step;
    }
  }
  // 同一物理行可以有多段。只同步原件中确实对齐的段首，换页也不把左右列串起来。
  async function ruledTable(block:FlowBlock,columns:number[]) {
    const size=25,step=37,total=columns.reduce((a,b)=>a+b,0);
    const edges=[left],minimum=Math.min(64,measure/columns.length);
    const widths=columns.map(w=>Math.max(minimum,measure*w/total));
    const scale=measure/widths.reduce((a,b)=>a+b,0);
    for (const w of widths) edges.push(edges.at(-1)!+w*scale);
    const ruleAt=()=>{ctx.fillStyle=muted;ctx.fillRect(left,y,measure,2);};
    type Part={text:string;bold:boolean;italic:boolean};
    type Line={text:string;parts:Part[];translated?:boolean};
    for (const run of block.runs) {
      const aligned=alignedParagraphs(run);
      const cells=run.cells!.map((cell,j)=>{
        const width=edges[j+1]-edges[j]-24;
        return cell.paragraphs!.map(p=>{
          const spans=p.spans ?? [{text:p.original,bold:false,italic:false}];
          const lines:Line[]=[];
          let at=0;
          for (const text of wrap(p.original,width,size,spans.some(s=>s.bold))) {
            const start=p.original.indexOf(text,at);at=start+text.length;
            const parts:Part[]=[];
            let offset=0;
            for (const s of spans) {
              const a=offset;offset+=s.text.length;
              if (offset>start && a<at) parts.push({...s,text:s.text.slice(Math.max(start-a,0),at-a)});
            }
            lines.push({text,parts});
          }
          const tr=p.paired && flowText(p.paired.filter(r=>r.translation),true);
          if (tr) for (const text of wrap(tr,width,size)) lines.push({text,translated:true,parts:[{text,bold:false,italic:false}]});
          return lines;
        });
      });
      const lines:Line[][]=cells.map(()=>[]);
      for (let k=0;k<(aligned || 1);k++) {
        const start=Math.max(...lines.map(a=>a.length));
        cells.forEach((groups,j)=>{
          lines[j].length=start;
          for (const group of aligned?[groups[k]]:groups) {
            if (lines[j].length) lines[j].push({text:'',parts:[]});
            lines[j].push(...group);
          }
        });
      }
      const count=Math.max(...lines.map(a=>a.length));
      await fit(Math.min(count*step+20,bottom-top));
      for (let i=0;i<count;) {
        await fit(step+20);ruleAt();
        const first=y,n=Math.min(count-i,Math.floor((bottom-y-20)/step));
        y+=12;
        for (let k=0;k<n;k++,i++,y+=step) lines.forEach((col,j)=>{
          const line=col[i];if (!line?.text) return;
          const x=edges[j]+12,w=edges[j+1]-edges[j]-24;
          const widths=line.parts.map(p=>{ctx.font=(p.italic?'italic ':'')+font(size,p.bold);return ctx.measureText(p.text).width;});
          const raw=widths.reduce((a,b)=>a+b,0),scale=Math.min(1,w/raw);
          ctx.save();ctx.translate(x,y);ctx.scale(scale,1);ctx.fillStyle=line.translated?jade:ink;
          let offset=0;
          line.parts.forEach((p,k)=>{
            ctx.font=(p.italic?'italic ':'')+font(size,p.bold);ctx.fillText(p.text,offset,size*.8);offset+=widths[k];
          });
          ctx.restore();rows.push({text:line.text,left:x,top:y,width:Math.min(w,raw),height:size});
        });
        y+=8;ruleAt();
        for (const x of edges) ctx.fillRect(x,first,2,y-first);
      }
    }
  }
  async function table(block: FlowBlock) {
    if (block.columns) return ruledTable(block,block.columns);
    const size = 25, step = 38;
    for (const run of block.runs) {
      const row = tableCells(run), width = measure / row.length;
      const original = row.map(c => c.cell?.script?[c.source]:wrap(c.source,width - 24,size,c.cell?.bold));
      const translated = row.map(c => wrap(c.translation ?? '',width - 24,size));
      const count = (part: string[][]) => Math.max(...part.map(c => c.length));
      await fit(20 + (count(original) + count(translated)) * step);
      ctx.fillStyle = rule; ctx.fillRect(left,y,measure,2); y += 12;
      for (const part of [original,translated]) {
        const n = count(part);
        for (let i = 0; i < n; i++) {
          await fit(step);
          part.forEach((c,j) => {
            const {cell,source,color}=row[j],bold=part===original && !!cell?.bold;
            const x=left+j*width+12,w=width-24,s=part===original && cell?.script;
            if (!s || !c[i]) return write(c[i] ?? '',x,y,w,size,part===original?color ?? ink:jade,bold);
            // 字形仍然上下叠放，复制层用 _ 和 ^ 区分两种脚标。
            ctx.font=font(size,bold);
            const before=ctx.measureText(s.before).width,after=ctx.measureText(s.after).width;
            ctx.font=font(size*.7,bold);
            const script=Math.max(ctx.measureText(s.sub).width,ctx.measureText(s.sup).width);
            const scale=Math.min(1,w/(before+script+after));
            ctx.save();ctx.translate(x,y);ctx.scale(scale,1);ctx.fillStyle=color ?? ink;
            ctx.fillText(s.sub,before,size*1.06);ctx.fillText(s.sup,before,size*.48);
            ctx.font=font(size,bold);ctx.fillText(s.before,0,size*.8);ctx.fillText(s.after,before+script,size*.8);ctx.restore();
            rows.push({text:source,left:x,top:y,width:(before+script+after)*scale,height:size});
          });
          y += step;
        }
      }
      y += 8;
    }
    ctx.fillStyle = rule; ctx.fillRect(left,y,measure,2);
  }
  try {
    begin();
    for await (const {block,clips,next} of paragraphs(book,blocks,signal)) {
      if (textTable(block)) { await table(block); y += 32; continue; }
      const source=prose(block,false,clips),translation=prose(block,true,clips);
      const {kind,crop} = block;
      const heading = kind === 'title' || kind === 'heading', small = kind === 'caption' || kind === 'reference';
      const size = kind === 'title' ? 46 : heading ? 37 : small ? 26 : 30;
      const trSize = heading ? 32 : small ? 25 : 28;
      const step = heading ? size + 16 : small ? 41 : 47, trStep = heading ? 49 : small ? 41 : 47;
      const original = layout(source,size,step,heading), translated = layout(translation,trSize,trStep,heading);
      const height = heightOf(original) + heightOf(translated) + (translated.length ? 10 : 0);
      if (crop) await withCrop(book,data,crop,signal,async image => {
        // 给简短图说留在图下的空间，不因长译文过度缩小原图。
        const caption=next?.kind==='caption' && !next.crop?next:undefined;
        const space=caption?32+41*Math.min(6,wrap(flowText(caption.runs,false),measure,26).length+
          wrap(flowText(caption.runs.filter(r=>r.translation),true),measure,25).length)+10:0;
        const reserve = Math.min(height,3 * trStep + 10)+space;
        const width = kind === 'formula' || block.widthEm ? Math.min(measure,30 * formulaWidth(block)) : measure;
        const scale = Math.min(width / image.width,(bottom - top - reserve) / image.height);
        const w = image.width * scale, h = image.height * scale;
        await fit(h + reserve);
        ctx.drawImage(image,(WIDTH - w) / 2,y,w,h);
        y += h;
      });
      if (!height) { y += 32; continue; }
      // 短段尽量成组，标题下预留正文；长段按行继续，字号不因剩余空间缩小。
      if (!crop && (heading || height <= 4 * step)) await fit(height + (heading ? 2 * step : 0));
      await paragraph(original,size,small ? muted : ink,heading);
      if (translated.length && y > top) y += 10;
      await paragraph(translated,trSize,jade,heading);
      y += heading ? 26 : 34;
    }
    await pdf.add(ctx.canvas,signal,rows);
  } finally { release(ctx.canvas); }
}
