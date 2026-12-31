import { sleep } from '@/core/util/async';
import { detailedPage, type PdfBlock, type PdfBook, type PdfPage } from './document';
import { flowPage, flowText, joinFlowPages, mayContinue } from './flow';
import { flowHtmlHead, flowHtmlPage, noteUrl, printFlowPage } from './flowExport';
import { articleHtml } from './articleExport';
import { splitNote } from './noteMedia';
import type { Refinement } from './refinePlan';
import type { NoteAnchor, PersonalNote } from './notebook';
import type { PdfMark } from './types';
import type { FlowBlock } from './flowTypes';
import { sentencesFor } from './sentences';
import { ImagePdf, MAX_PDF_PAGES, printAppendix, printPage, type PrintEntry, type SheetRenderer } from './print';

export const formats = {
  beside: '原译对照 PDF', replace: '译文 PDF', original: '原文含标注 PDF',
  flow: '双语精读 PDF', html: '双语精读 HTML', web: '原文网页 HTML', notes: '阅读笔记 Markdown', text: '译文文本 TXT',
};
export type ExportFormat = keyof typeof formats;
export type ExportScope = 'current' | 'all' | 'range';
export interface ExportInput {
  book: PdfBook; title: string; page: number; items: PdfMark[]; notes: PersonalNote[];
  format: ExportFormat; scope: ExportScope; range: string; edits?: Refinement;
}
export interface ExportProgress { page: number; index: number; total: number; appendix?: number; continuation?: number }
interface PageContent { page: number; items: PdfMark[]; notes: PersonalNote[] }

// 合并重叠区间后才展开 PDF 页码。纯文本只遍历有内容的页。
function intervals({ book: {pages}, page, scope, range }: ExportInput) {
  const value = scope === 'all' ? `1-${pages}` : scope === 'current' ? String(page) : range;
  if (!value.trim() || value.length > 512) throw new Error('页码或范围长度为 1–512 个字符，例如 1, 3-5。');
  const parts = value.normalize('NFKC').split(/[,、]/).map(part => {
    const pair = /^\s*(\d+)(?:\s*[-–—]\s*(\d+))?\s*$/.exec(part);
    if (!pair) throw new Error('页码或范围以逗号分隔，例如 1, 3-5。');
    const start = Number(pair[1]), end = Number(pair[2] ?? pair[1]);
    if (start < 1 || start > end || end > pages || !Number.isSafeInteger(end)) {
      throw new Error(`页码范围是 1–${pages}，起始页须小于或等于结束页。`);
    }
    return { start, end };
  }).sort((a,b) => a.start - b.start);
  const result: typeof parts = [];
  for (const part of parts) {
    const last = result.at(-1);
    if (last && last.end + 1 >= part.start) last.end = Math.max(last.end,part.end);
    else result.push(part);
  }
  return result;
}

function documentName(title: string) {
  const base = title.replace(/[\\/:*?"<>|\p{Cc}\p{Bidi_Control}]+/gu,' ').trim().replace(/\.pdf$/i,'').trim().replace(/^[. ]+|[. ]+$/g,'');
  return Array.from(base).slice(0,42).join('') || 'PDF 文档';
}

function prepareExport(input: ExportInput) {
  const { format } = input;
  const ranges = intervals(input);
  const count = ranges.reduce((n,r) => n + r.end - r.start + 1,0);
  const paged = format !== 'notes' && format !== 'text';
  const html = format === 'html' || format === 'web';
  const pdf = paged && !html;
  if (paged && count > MAX_PDF_PAGES) {
    const label = pdf ? `PDF 每次最多导出 ${MAX_PDF_PAGES} 页（含附页）` : `HTML 每次最多导出 ${MAX_PDF_PAGES} 页`;
    throw new Error(`${label}。`);
  }
  const pages = new Map<number,PageContent>();
  function content(page: number) {
    if (!pages.has(page)) pages.set(page,{ page, items: [], notes: [] });
    return pages.get(page)!;
  }
  if (paged) for (const {start,end} of ranges) for (let p = start; p <= end; p++) content(p);
  const includes = (page: number) => paged ? pages.has(page) : ranges.some(r => page >= r.start && page <= r.end);
  let noteCount = 0, translationCount = 0;
  if (format !== 'text' && format !== 'web') for (const note of input.notes) if (includes(note.page)) {
    content(note.page).notes.push(note); noteCount++;
  }
  if (format !== 'web') for (const item of input.items) {
    if (!includes(item.page) || (format === 'notes' && !item.note) || (format === 'text' && !item.translation)) continue;
    content(item.page).items.push(item);
    if (item.note) noteCount++;
    if (item.translation) translationCount++;
  }
  if (!pages.size) throw new Error(`所选范围没有${format === 'notes' ? '笔记' : '译文'}。`);
  if (pdf && noteCount && count + [...pages.values()].filter(p => p.notes.length || p.items.some(m => m.note)).length > MAX_PDF_PAGES) {
    throw new Error(`含笔记附页超过 ${MAX_PDF_PAGES} 页。`);
  }
  const {start,end} = ranges[0];
  const label = count === input.book.pages ? '全篇' : ranges.length > 1 ? `选取${count}页` : `第${start}${end > start ? '-'+end : ''}页`;
  const ext = pdf ? 'pdf' : html ? 'html' : format === 'notes' ? 'md' : 'txt';
  const filename = (title: string) => `${documentName(title)}-${label}-${formats[format].split(' ')[0]}.${ext}`;
  return { pages: [...pages.values()].sort((a,b) => a.page-b.page), noteCount, translationCount, filename, includes };
}

export function planExport(input: ExportInput) {
  const { pages, noteCount, translationCount, filename } = prepareExport(input);
  return { pages, noteCount, translationCount, name: filename(input.title) };
}

function location(anchor: NoteAnchor) {
  const {block,sentence,box} = anchor;
  const position = block ? `第 ${block.split('b')[1]} 段` + (sentence ? `，第 ${sentence.split('s')[1]} 句` : '') : '';
  if (position || !box) return position || '整页';
  const [x,y,w,h] = box.map(v => +v.toFixed(2));
  return `选区：左 ${x}%，上 ${y}%，宽 ${w}%，高 ${h}%`;
}
function readingOrder(a: NoteAnchor, b: NoteAnchor) {
  const block = (m: NoteAnchor) => m.block ? Number(m.block.split('b')[1]) : m.box ? Infinity : 0;
  const sentence = (m: NoteAnchor) => m.sentence ? Number(m.sentence.split('s')[1]) : 0;
  return block(a)-block(b) || sentence(a)-sentence(b) || (a.box?.[1] ?? 0)-(b.box?.[1] ?? 0) || (a.box?.[0] ?? 0)-(b.box?.[0] ?? 0);
}

// 附页只收笔记。用户保存的选文优先，失效的定位不影响笔记本身。
async function noteEntries(book: PdfBook, content: PageContent, signal: AbortSignal, includes: (n: number) => boolean, page?: PdfPage) {
  const notes = content.items.filter(item => item.note);
  const personal = content.notes;
  const blocks = new Map<string,PdfBlock>();
  if (notes.some(m => m.block) || personal.some(n => n.block && !n.quote)) {
    const data = page ?? await detailedPage(book,content.page).catch(() => undefined);
    signal.throwIfAborted();
    for (const block of data?.legacyBlocks ?? []) blocks.set(block.id,block);
    if (data) for (const block of data.blocks) blocks.set(block.id,block);
  }
  const sentences = new Map<string,Map<string,string>>();
  function quote(anchor: NoteAnchor) {
    if (anchor.quote) return anchor.quote;
    const block = anchor.block && blocks.get(anchor.block);
    if (!block) return;
    if (!anchor.sentence) return block.text;
    let parts = sentences.get(block.id);
    if (!parts) {
      parts = new Map(sentencesFor(block).map(s => [s.id,s.text]));
      sentences.set(block.id,parts);
    }
    return parts.get(anchor.sentence);
  }
  const output: PrintEntry[] = [];
  for (const note of [...personal,...notes].sort(readingOrder)) {
    const own = 'text' in note;
    const label = `${own ? '个人笔记' : '页舟笔记'} · ${location(note)}${note.tag ? ' · ' + note.tag : ''}`;
    // 只解析本条笔记的正文。跨页裁片须在请求范围内，即使该页没有自己的笔记。
    const parts = splitNote(own ? note.text : note.note!,own ? note.images : undefined,book.pages).map(part =>
      typeof part !== 'string' && part.media.kind === 'pdf' && !includes(part.media.page) ? part.raw : part);
    output.push({ label, quote: quote(note), parts });
  }
  return output;
}

// TXT 是逐页备份。只收已配对的译文和剩余片段，不把原始整条记录再附一遍：
// 同一旧块可能拆成多格，数学短语也可能只有一部分没能配对。
function translationRows(blocks: FlowBlock[]) {
  const body: string[] = [], drafts: string[] = [];
  const paired = new Set<string>();
  for (const block of blocks) {
    const runs = block.runs.flatMap(r=>r.translation?[r]:r.cells?.flatMap(c=>
      c.paragraphs?.flatMap(p=>p.paired?.filter(q=>q.translation) ?? []) ?? []) ?? []);
    if (block.kind === 'extra') {
      for (const run of runs) drafts.push(run.translation!);
    } else if (runs.length) {
      const text = block.kind === 'table' ? runs.map(r => r.translation).join('\n') : flowText(runs,true);
      body.push(text);
      paired.add(text.trim());
      for (const run of runs) paired.add(run.translation!.trim());
    }
  }
  const unmatched = drafts.filter(text => !paired.has(text.trim()));
  if (unmatched.length) body.push('【未匹配原文】',...unmatched);
  return body;
}

// 不把源文档、选文或笔记解释成 HTML、图片、链接、代码围栏或新的标题。
function markdown(text: string, prefix = '') {
  const escaped = text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/[\\`*_[\]~|$@]|:(?=\/\/)/g,'\\$&').replace(/\b(www)\./gi,'$1\\.')
    .replace(/^(\s{0,3})(\d{1,9})?([.#=+)-])/gm,'$1$2\\$3');
  return prefix + escaped.replace(/\r\n?|\n/g,`  \n${prefix}`);
}

export async function exportReading(input: ExportInput, render: SheetRenderer, signal: AbortSignal,
  progress: (value: ExportProgress) => void = () => {}) {
  signal.throwIfAborted();
  const pdf = ['notes','html','web','text'].includes(input.format) ? undefined : new ImagePdf();
  try { return await generate(input,render,signal,progress,pdf); }
  finally { pdf?.close(); }
}

async function generate(input: ExportInput, render: SheetRenderer, signal: AbortSignal,
  progress: (value: ExportProgress) => void, pdf?: ImagePdf) {
  const { book, format } = input;
  const { pages, filename, includes } = prepareExport(input);
  const md = format === 'notes', html = format === 'html' || format === 'web';
  const parts: Blob[] = [];
  let size = 0;
  function chunk(value: string) {
    const part = new Blob([value]);
    if ((size += part.size) > 64 * 1024 * 1024) throw new RangeError(`${html ? 'HTML' : '文本'}超过 64 MiB。`);
    return part;
  }
  function append(value: string) { parts.push(chunk(value)); }
  if (format === 'web') {
    const { file, title } = await articleHtml(book,input.title,pages.map(p=>p.page),signal,progress,chunk,input.edits);
    return { file, name: filename(title) };
  }
  const name = filename(input.title);
  const title = input.title.replace(/[\p{Cc}\p{Bidi_Control}]+/gu,' ').trim() || 'PDF 文档';
  let typeset=false;
  if (!pdf && !html) append(md ? `# ${markdown(title)} · 阅读笔记\n` : `${title} · 译文\n`);
  async function readFlow(content:PageContent) {
    const empty: PdfPage = { page:content.page, width:595, height:842, blocks:[] };
    const data = format === 'text' && !content.items.some(m => m.block) ? empty : await detailedPage(book,content.page).catch(error => {
      signal.throwIfAborted();
      if (format !== 'text' && !(error instanceof RangeError)) throw error;
      return empty;
    });
    signal.throwIfAborted();
    const blocks = flowPage(data,content.items,input.edits?.get(data.page));
    // 两侧在判定续句、跨页拼接前都过滤未匹配稿，以实际正文确定页尾。
    return {data,blocks:format === 'text' ? blocks : blocks.filter(b => b.kind !== 'extra')};
  }
  let following:Awaited<ReturnType<typeof readFlow>>|undefined;
  for (const [i,content] of pages.entries()) {
    const current = { page: content.page, index: i+1, total: pages.length };
    progress(current);
    signal.throwIfAborted();
    if (i === 0 || (!pdf && i % 12 === 0)) await sleep(0,signal);
    if (format === 'notes' || format === 'text') {
      append(`\n${md ? '## ' : ''}第 ${content.page} 页\n`);
      const rows = md ? await noteEntries(book,content,signal,includes) : translationRows((await readFlow(content)).blocks);
      let batch = size;
      for (const row of rows) {
        // 原式取自 flowPage 按句、段或旧块核实的结果。
        if (typeof row === 'string') append(`\n${row.replace(/\{\{\d+\}\}/g,'〔公式未还原〕')}\n`);
        else {
          const quote = row.quote ? `${markdown(row.quote,'> ')}\n\n` : '';
          let text = `\n### ${markdown(row.label)}\n\n${quote}`;
          for (const part of row.parts) {
            if (typeof part === 'string') { text += markdown(part); continue; }
            const url = await noteUrl(book,part.media,signal);
            append(`${text}\n\n![${markdown(part.caption)}](${url})\n\n`);
            text = '';
            if (size - batch >= 512 * 1024) { await sleep(0,signal); batch = size; }
          }
          if (text) append(text + '\n');
        }
        if (size - batch >= 512 * 1024) { await sleep(0,signal); batch = size; }
      }
    } else {
      let rows: PrintEntry[];
      if (format === 'flow' || format === 'html') {
        const {data,blocks}=following ?? await readFlow(content);
        following=undefined;
        // 只向前看选区内相邻的一页，不带出未选页的任何文字。
        const next=pages[i+1];
        if (next?.page===content.page+1 && mayContinue(blocks.findLast(b=>b.role!=='metadata' && b.role!=='footnote'))) {
          following=await readFlow(next);
          joinFlowPages(blocks,following.blocks);
        }
        rows = await noteEntries(book,content,signal,includes,data);
        if (html) {
          typeset ||= blocks.some(b=>b.mathml || b.typeset || b.runs.some(r=>r.expressions?.some(e=>e.typeset || e.mathml)));
          await flowHtmlPage(book,data,blocks,rows,signal,append);
        }
        else await printFlowPage(pdf!,book,data,blocks,signal,continuation => progress({ ...current, continuation }));
      } else {
        await printPage(pdf!,render,book,content.page,content.items,format,signal);
        rows = await noteEntries(book,content,signal,includes);
      }
      if (pdf) await printAppendix(pdf,book,content.page,rows,signal,appendix => progress({ ...current, appendix }));
    }
    signal.throwIfAborted();
  }
  if (html) {
    parts.unshift(chunk(flowHtmlHead(title,typeset)));
    append('</main></body></html>');
  }
  const type = html ? 'text/html' : md ? 'text/markdown' : 'text/plain';
  const file = pdf ? pdf.finish() : new Blob(parts, { type: `${type};charset=utf-8` });
  return { file, name };
}
