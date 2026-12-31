import type { PdfBook } from './document';
import type { NoteMedia, NotePart } from './noteMedia';
import type { PdfMark } from './types';
import { SearchText, type PrintLine } from './textLayer';

interface Paper {width:number; height:number}
export type SheetRenderer = (book: PdfBook, page: number, items: PdfMark[], translated: boolean, width: number,
  signal: AbortSignal) => Promise<{ canvas: HTMLCanvasElement; overflow: PdfMark[]; lines?: PrintLine[]; paper?:Paper }>;
export interface PrintEntry { label: string; quote?: string; parts: NotePart[] }

export const MAX_PDF_PAGES = 1200;
const MAX_BYTES = 192 * 1024 * 1024;
export const WIDTH = 1440, HEIGHT = 2038; // ImagePdf 将这一画幅映射为 A4。
const GAP = 24; // 两幅并排、最高 4096 像素时仍小于 1200 万像素。
const sizeError = '导出失败，页面尺寸过大或无效。';
const encodeError = '页面图片生成失败。';

export function checkSize(width: number, height: number) {
  if (![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) || width * height > 12_000_000) {
    throw new RangeError(sizeError);
  }
}
export function surface(width: number, height: number) {
  checkSize(width,height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) { release(canvas); throw new Error(encodeError); }
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,width,height);
  return ctx;
}
export function release(canvas?: HTMLCanvasElement) {
  if (canvas) canvas.width = canvas.height = 0;
}

// 正文和笔记共用局部渲染，画完（或编码完）一幅再取下一幅，不持有整页底图。
export async function withPageCrop<T>(book: PdfBook, page: number, crop: number[], signal: AbortSignal,
  draw: (canvas: HTMLCanvasElement) => T | Promise<T>, width = WIDTH) {
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  try {
    await book.render(page,canvas,{ crop, width, signal });
    signal.throwIfAborted();
    checkSize(canvas.width,canvas.height);
    return await draw(canvas);
  } finally { release(canvas); }
}

// 文件头后是二进制标记。其余部分只有本模块生成的 ASCII 指令和 JPEG 字节，
// 对 Blob 只记大小和引用，不做 base64 或整本 ArrayBuffer 拷贝。对象 1、2 在末尾回填。
const header = new Blob(['%PDF-1.7\n%',new Uint8Array([0xe2,0xe3,0xcf,0xd3]),'\n']);
export class ImagePdf {
  private parts: BlobPart[] = [header];
  private bytes = header.size;
  private offsets: number[] = [0];
  private pages: number[] = [];
  private text = new SearchText();
  private fontId = 0;
  private encoder?: Worker;

  close() { this.encoder?.terminate(); this.encoder = undefined; }

  // Edge 的主线程 toBlob 可能每张都要等数秒才有空闲时间。每份导出复用一个线程，严格逐页传输。
  private async encode(canvas: HTMLCanvasElement, signal: AbortSignal) {
    if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      return new Promise<Blob | null>(resolve => canvas.toBlob(resolve,'image/jpeg',.93));
    }
    const image = await createImageBitmap(canvas);
    let abort: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      signal.throwIfAborted();
      const worker = this.encoder ??= new Worker(new URL('./encode.worker.ts',import.meta.url),{ type:'module' });
      return await new Promise<Blob | null>((resolve,reject) => {
        const fail = () => reject(new Error(encodeError));
        abort = () => reject(signal.reason);
        signal.addEventListener('abort',abort,{ once:true });
        timer = setTimeout(fail,30000);
        worker.onmessage = event => resolve(event.data);
        worker.onerror = worker.onmessageerror = fail;
        worker.postMessage(image,[image]);
      });
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener('abort',abort);
      image.close();
    }
  }

  private write(data: string | Blob) {
    this.bytes += typeof data === 'string' ? data.length : data.size;
    if (this.bytes > MAX_BYTES) throw new RangeError('PDF 超过 192 MiB。');
    this.parts.push(data);
  }
  private object(id: number, content: string) {
    this.offsets[id] = this.bytes;
    this.write(`${id} 0 obj\n${content}\n`);
  }
  async add(canvas: HTMLCanvasElement, signal: AbortSignal, lines: PrintLine[] = [], paper?:Paper) {
    signal.throwIfAborted();
    if (this.pages.length >= MAX_PDF_PAGES) throw new RangeError(`PDF 含附页超过 ${MAX_PDF_PAGES} 页。`);
    const { width, height } = canvas;
    checkSize(width,height);
    const jpeg = await this.encode(canvas,signal);
    signal.throwIfAborted();
    if (!jpeg?.size || jpeg.type !== 'image/jpeg') throw new Error(encodeError);
    // 原版式使用旋转后的原页尺寸，精读与附页仍按 A4 输出。图片取整不应改变纸张大小。
    const natural=paper && [paper.width,paper.height].every(v=>v>=1 && v<=14400);
    const w=(natural?paper.width:width*595/WIDTH).toFixed(2),h=(natural?paper.height:height*595/WIDTH).toFixed(2);
    const layer = this.text.commands(lines,height,Number(w)/width,Number(h)/height);
    let page = 3 + this.pages.length * 3;
    if (layer && !this.fontId) this.fontId = page;
    if (this.fontId) page += 4;
    const fonts = layer ? `/Font << /Search ${this.fontId} 0 R >> ` : '';
    this.pages.push(page);
    this.object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${page+1} 0 R /Resources << ${fonts}/XObject << /Sheet ${page+2} 0 R >> >> >>\nendobj`);
    const draw = `q\n${w} 0 0 ${h} 0 0 cm\n/Sheet Do\nQ\n${layer}`;
    this.object(page+1, `<< /Length ${draw.length} >>\nstream\n${draw}endstream\nendobj`);
    this.object(page+2, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>\nstream`);
    this.write(jpeg);
    this.write('\nendstream\nendobj\n');
  }
  finish() {
    if (this.fontId) this.text.objects(this.fontId).forEach((content,i) => this.object(this.fontId+i,content+'\nendobj'));
    this.object(1, '<< /Type /Catalog /Pages 2 0 R >>\nendobj');
    this.object(2, `<< /Type /Pages /Count ${this.pages.length} /Kids [${this.pages.map(n => `${n} 0 R`).join(' ')}] >>\nendobj`);
    const start = this.bytes, size = this.offsets.length;
    this.write(`xref\n0 ${size}\n0000000000 65535 f \n`);
    for (const offset of this.offsets.slice(1)) this.write(`${String(offset).padStart(10,'0')} 00000 n \n`);
    this.write(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
    return new Blob(this.parts, { type: 'application/pdf' });
  }
}

// 左页拷入跨页画布后立即释放，再请求右页。无论取消、编码失败还是右页渲染失败，
// 均不持有上一页的画布，也不改动原件或阅读器正在使用的画布。
export async function printPage(pdf: ImagePdf, render: SheetRenderer, book: PdfBook, page: number, items: PdfMark[],
  format: 'beside' | 'original' | 'replace', signal: AbortSignal) {
  let sheet: HTMLCanvasElement | undefined, spread: CanvasRenderingContext2D | undefined;
  try {
    const text: PrintLine[] = [];
    if (format === 'beside') {
      const source = await render(book,page,items,false,WIDTH,signal);
      sheet = source.canvas;
      for (const row of source.lines ?? []) text.push(row);
      signal.throwIfAborted();
      spread = surface(sheet.width * 2 + GAP, sheet.height);
      spread.fillStyle = '#dae5e2';
      spread.fillRect(sheet.width + GAP/2 - 1, 0, 2, sheet.height);
      spread.drawImage(sheet,0,0);
      release(sheet);
    }
    const translated = format !== 'original';
    const result = await render(book,page,items,translated,WIDTH,signal);
    sheet = result.canvas;
    signal.throwIfAborted();
    if (spread) {
      if (sheet.width * 2 + GAP !== spread.canvas.width || sheet.height !== spread.canvas.height) throw new RangeError(sizeError);
      spread.drawImage(sheet,sheet.width + GAP,0);
      release(sheet);
    }
    const shift = spread ? (spread.canvas.width + GAP)/2 : 0;
    for (const row of result.lines ?? []) text.push({ ...row, left:row.left+shift });
    const paper=spread && result.paper ? {
      width:result.paper.width*spread.canvas.width/(shift-GAP),height:result.paper.height,
    } : result.paper;
    await pdf.add(spread?.canvas ?? sheet, signal, text, paper);
  } finally { release(sheet); release(spread?.canvas); }
}

const LEFT = 102, RIGHT = WIDTH - LEFT, BOTTOM = HEIGHT - 100;
const fonts = '"Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif';
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const glyphs = new Intl.Segmenter('zh', { granularity: 'grapheme' });

function* tokens<T extends {width:number}>(parts: (string | T)[]) {
  for (const part of parts) {
    if (typeof part !== 'string') { yield part; continue; }
    for (const [i,paragraph] of part.replace(/\r\n?/g,'\n').replace(/\t/g,'    ').split('\n').entries()) {
      if (i) yield '\n';
      for (const {segment} of words.segment(paragraph)) yield segment;
    }
  }
}

// 图块按实际宽度占一个不可拆分的词。普通文本仍按词换行，超长网址等按字素折行。
export function* lineParts<T extends {width:number}>(ctx: CanvasRenderingContext2D, parts: (string | T)[], width: number, hangPunctuation = false) {
  let row: (string | T)[] = [], line = '', used = 0;
  function finish(carry = '') {
    if (line.length > carry.length) row.push(line.slice(0,line.length - carry.length));
    const result = row;
    row = []; line = carry; used = carry ? ctx.measureText(carry).width : 0;
    return result;
  }
  for (const segment of tokens(parts)) {
    if (segment === '\n') { yield finish(); continue; }
    const text = typeof segment === 'string';
    const size = text ? ctx.measureText(segment).width : segment.width;
    if (hangPunctuation && !row.length && !line && text && !segment.trim()) continue;
    if ((row.length || line) && used + size > width) {
      // 精读稿允许句末标点稍收紧，开引号与下一个词同排；笔记附页保持原有的换行和缩进。
      if (hangPunctuation && text && /^[，。！？：；、）》】’”.,;:!?)%\]]$/.test(segment) && used + size <= width * 1.06) {
        line += segment; used += size; continue;
      }
      const carry = hangPunctuation && (row.length || line.length > 1) && /[（《【‘“(\[]$/.test(line) &&
        size + ctx.measureText(line.slice(-1)).width <= width;
      yield finish(carry ? line.slice(-1) : '');
      if (hangPunctuation && text && !segment.trim()) continue;
    }
    if (!text) {
      if (line) row.push(line);
      row.push(segment); line = ''; used += size; continue;
    }
    if (size <= width) { line += segment; used += size; continue; }
    for (const glyph of glyphs.segment(segment)) {
      const w = ctx.measureText(glyph.segment).width;
      if ((row.length || line) && used + w > width) yield finish();
      line += glyph.segment; used += w;
    }
  }
  yield finish();
}
export function* lines(ctx: CanvasRenderingContext2D, text: string, width: number, hangPunctuation = false) {
  for (const row of lineParts(ctx,[text],width,hangPunctuation)) yield row.join('');
}

async function withNoteImage(book: PdfBook, media: NoteMedia, signal: AbortSignal,
  draw: (image: HTMLImageElement | HTMLCanvasElement) => Promise<void>) {
  if (media.kind === 'pdf') return withPageCrop(book,media.page,media.box,signal,draw);
  signal.throwIfAborted();
  const image = new Image();
  image.src = media.url;
  await image.decode();
  signal.throwIfAborted();
  checkSize(image.width,image.height);
  await draw(image);
}

export async function printAppendix(pdf: ImagePdf, book: PdfBook, page: number, entries: PrintEntry[], signal: AbortSignal,
  progress: (index: number) => void) {
  if (!entries.length) return;
  const ctx = surface(WIDTH,HEIGHT);
  let y = 0, index = 0;
  let rows: PrintLine[] = [];
  function write(text:string,x:number,y:number,width:number,size:number) {
    ctx.fillText(text,x,y,width);
    const measured=Math.min(width,ctx.measureText(text).width);
    rows.push({text,left:ctx.textAlign==='right'?x-measured:x,top:y-.8*size,width:measured,height:size});
  }
  function begin() {
    rows = [];
    progress(++index);
    signal.throwIfAborted();
    ctx.fillStyle = '#fff'; ctx.fillRect(0,0,WIDTH,HEIGHT);
    ctx.fillStyle = '#1c3533'; ctx.font = `600 40px ${fonts}`;
    write(`原文第 ${page} 页`,LEFT,114,RIGHT-LEFT,40);
    ctx.fillStyle = '#56706c'; ctx.font = `26px ${fonts}`; ctx.textAlign = 'right';
    write(`附页 ${index}`,RIGHT,113,260,26); ctx.textAlign = 'left';
    ctx.fillStyle = '#c6d7d3'; ctx.fillRect(LEFT,150,RIGHT-LEFT,2);
    y = 222;
  }
  function heading(label: string) {
    ctx.fillStyle = '#076f66'; ctx.font = `600 28px ${fonts}`;
    write(label,LEFT,y,RIGHT-LEFT,28); y += 54;
  }
  try {
    begin();
    for (const entry of entries) {
      // 先量首段或首图，标题不单独留在上一页。
      let started = false;
      async function fit(height: number) {
        if (y + height + (started ? 0 : 54) > BOTTOM) {
          await pdf.add(ctx.canvas,signal,rows);
          begin();
          if (started) heading(`${entry.label}（续）`);
        }
        if (!started) { heading(entry.label); started = true; }
      }
      async function paragraph(text: string, kind: 'quote' | 'caption' | 'body') {
        const quote = kind === 'quote', muted = kind !== 'body';
        const x = LEFT + (quote ? 28 : 0), step = muted ? 42 : 49, size = muted ? 26 : 31;
        const font = `${size}px ${fonts}`;
        ctx.font = font;
        for (const line of lines(ctx,text,RIGHT-x)) {
          if (!started || y > BOTTOM) { await fit(started ? 0 : step); ctx.font = font; }
          if (quote) { ctx.fillStyle = '#a8c9c2'; ctx.fillRect(LEFT,y-30,4,step); }
          ctx.fillStyle = muted ? '#56706c' : '#1c3533';
          write(line,x,y,RIGHT-x,size); y += step;
        }
        if (quote) y += 15;
      }
      if (entry.quote) await paragraph(entry.quote,'quote');
      for (const part of entry.parts) {
        if (typeof part === 'string') { await paragraph(part,'body'); continue; }
        await withNoteImage(book,part.media,signal,async image => {
          const scale = Math.min(1,(RIGHT-LEFT)/image.width,HEIGHT*.75/image.height);
          const w = image.width*scale, h = image.height*scale;
          await fit(h + (part.caption ? 42 : 0));
          ctx.drawImage(image,(WIDTH-w)/2,y,w,h);
          y += h + 42;
        });
        if (part.caption) await paragraph(part.caption,'caption');
      }
      y += 36;
    }
    await pdf.add(ctx.canvas,signal,rows);
  } finally { release(ctx.canvas); }
}
