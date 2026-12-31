import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Scan, X } from 'lucide-react';
import { IconButton } from '@/app/components/ui';
import { blobToDataUrl } from '@/core/browser/tabs';
import type { PdfBook } from '@/core/pdf/document';
import { localNoteImage } from '@/core/pdf/noteMedia';
import './noteCrop.css';

const side = 2048;
const imageError = '图片读取失败，请选择本机 PNG、JPEG、WebP、GIF、AVIF 或 BMP 图片。';

// 只探测原图尺寸，不把原文件转成 Base64，也不为原尺寸分配画布。
async function imageSize(file: File) {
  const probe = new Image();
  const url = URL.createObjectURL(file);
  try {
    probe.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      probe.onload = () => resolve();
      probe.onerror = () => reject(new Error(imageError));
      probe.src = url;
    });
    return { width: probe.naturalWidth, height: probe.naturalHeight };
  } finally {
    probe.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

export async function noteBitmap(file: File): Promise<string> {
  if (!(file instanceof File) || !file.size || (file.type && !/^image\/(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.type))) {
    throw new Error(imageError);
  }
  if (file.size > 64 * 1024 * 1024) throw new Error('图片超过 64 MiB。');
  // 文件类型有时为空或不准确；不让 SVG、HTML 等文本进入图片加载器。
  const header = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  if (!/^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|BM|RIFF.{4}WEBP|\x00\x00..ftyp)/s.test(header)) throw new Error(imageError);
  const { width, height } = await imageSize(file);
  if (!width || !height) throw new Error(imageError);
  if (width * height > 64 * 1024 * 1024) throw new Error('图片分辨率超过 67,108,864 像素。');
  const scale = Math.min(1, side / Math.max(width, height));
  const canvas = new OffscreenCanvas(1, 1);
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file, {
      resizeWidth: Math.max(1, Math.round(width * scale)), resizeHeight: Math.max(1, Math.round(height * scale)),
      resizeQuality: 'high',
    });
    // 即使是小图也重绘，只保留像素。编码器若回退到 PNG，第二档仍能容纳透明图。
    for (const limit of [side, 1440]) {
      const ratio = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const context = canvas.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: .92 });
      if (blob.size && Math.ceil(blob.size / 3) * 4 + `data:${blob.type};base64,`.length <= 12 * 1024 * 1024) {
        const url = await blobToDataUrl(blob);
        if (localNoteImage(url)) return url;
      }
    }
  } catch {
    throw new Error(imageError);
  } finally {
    bitmap?.close();
    canvas.width = canvas.height = 0;
  }
  throw new Error('压缩后的图片仍超出大小上限。');
}

type Box = [number, number, number, number];
const whole: Box = [0, 0, 100, 100];
type CanvasPointer = PointerEvent<HTMLCanvasElement>;

// 先对两端取整，再相减，拖出纸面或反向拖动也能得到页内的百分比坐标。
function point(e: CanvasPointer) {
  const r = e.currentTarget.getBoundingClientRect();
  const edge = (n: number) => Math.max(0, Math.min(10000, Math.round(n * 10000)));
  return { x: edge((e.clientX - r.left) / r.width), y: edge((e.clientY - r.top) / r.height) };
}

function drawPreview(source: HTMLCanvasElement, preview: HTMLCanvasElement, [x, y, w, h]: Box) {
  const sx = source.width / 100, sy = source.height / 100;
  const scale = Math.min(640 / (w * sx), 840 / (h * sy));
  const width = Math.max(1, Math.round(w * sx * scale)), height = Math.max(1, Math.round(h * sy * scale));
  if (preview.width !== width) preview.width = width;
  if (preview.height !== height) preview.height = height;
  preview.getContext('2d')!.drawImage(source, x * sx, y * sy, w * sx, h * sy, 0, 0, width, height);
}

export function NoteCrop({ book, page, onInsert, close }: {
  book: PdfBook; page: number; onInsert: (markdown: string, page:number, box:number[]) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const source = useRef<HTMLCanvasElement>(null), preview = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; before: Box } | null>(null);
  const [current, setCurrent] = useState(() => Math.max(1, Math.min(book.pages, Math.trunc(page) || 1)));
  const [entry, setEntry] = useState(String(current));
  const [caption, setCaption] = useState('');
  const [box, setBox] = useState<Box>(whole);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const ready = status === 'ready';
  const validPage = /^\d+$/.test(entry) && Number(entry) === current;
  const [x, y, w, h] = box;
  const full = w === 100 && h === 100;
  const label = `第 ${current} 页`;

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  useLayoutEffect(() => {
    const canvas = source.current!, thumb = preview.current!, life = new AbortController();
    setStatus('loading');
    setBox(whole);
    void book.render(current, canvas, { width: 1440, signal: life.signal }).then(() => {
      if (!life.signal.aborted) setStatus('ready');
    }, () => { if (!life.signal.aborted) setStatus('error'); });
    return () => {
      drag.current = null;
      life.abort();
      canvas.width = canvas.height = thumb.width = thumb.height = 0;
    };
  }, [book, current, retry]);

  useLayoutEffect(() => {
    if (ready) drawPreview(source.current!, preview.current!, box);
  }, [ready, box]);

  function turn(value: string) {
    setEntry(value);
    const next = Number(value);
    if (/^\d+$/.test(value) && next >= 1 && next <= book.pages) setCurrent(next);
  }
  function stretch(e: CanvasPointer) {
    const start = drag.current;
    if (!start || e.pointerId !== start.id) return;
    const end = point(e);
    const width = Math.abs(start.x - end.x), height = Math.abs(start.y - end.y);
    setBox(width && height ? [Math.min(start.x, end.x) / 100, Math.min(start.y, end.y) / 100, width / 100, height / 100] : start.before);
  }
  function cancelDrag(e: CanvasPointer) {
    if (drag.current?.id !== e.pointerId) return;
    setBox(drag.current.before);
    drag.current = null;
  }
  function insert() {
    if (!ready || !validPage || drag.current) return;
    const text = caption.replace(/[\u0000-\u001f\u007f\p{Bidi_Control}]/gu, '').trim()
      .replaceAll('[', '［').replaceAll(']', '］').replaceAll('\\', '＼');
    onInsert(`![${text || label}](pdf:${current},${box.join(',')})`,current,box);
  }

  return <dialog ref={dialog} className="note-crop" data-note-crop="" aria-label="框选插图"
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }} onClose={e => e.stopPropagation()}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); e.target.blur(); }
    }} onKeyUp={e => e.stopPropagation()} onPaste={e => e.stopPropagation()}
    onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()} onPointerMove={e => e.stopPropagation()}
    onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) close(); }}>
    <header className="note-crop-bar">
      <h2>框选插图</h2>
      <span className="note-crop-hint">在原页上拖动，重新拖动可改选。</span>
      <div className="note-crop-pages" role="group" aria-label="原页翻页">
        <IconButton title="上一页" disabled={current <= 1} onClick={() => turn(String(current - 1))}><ChevronLeft/></IconButton>
        <input data-crop-page="" inputMode="numeric" aria-label="裁图页码" aria-invalid={!validPage} autoComplete="off" value={entry}
          style={{ width: `${Math.max(2, String(book.pages).length) + 2}ch` }} onFocus={e => e.currentTarget.select()}
          onChange={e => turn(e.currentTarget.value)} onBlur={() => setEntry(String(current))}/>
        <span>/ {book.pages}</span>
        <IconButton title="下一页" disabled={current >= book.pages} onClick={() => turn(String(current + 1))}><ChevronRight/></IconButton>
      </div>
      <IconButton title="关闭裁图" onClick={close}><X/></IconButton>
    </header>
    <div className="note-crop-stage" aria-busy={status === 'loading'}>
      {status === 'loading' && <p role="status">正在载入{label}…</p>}
      {status === 'error' && <p role="alert">{label}加载失败。<button type="button" onClick={() => setRetry(n => n + 1)}>重试</button></p>}
      <div className="note-crop-sheet" hidden={!ready}>
        <canvas key={current} ref={source} data-crop-canvas="" tabIndex={-1} aria-label={`${label}原件，拖动框选插图`} title="拖动框选插图"
          onContextMenu={e => e.preventDefault()}
          onPointerDown={e => {
            if (!ready || drag.current || !e.isPrimary || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, ...point(e), before: box };
          }} onPointerMove={stretch} onPointerUp={e => {
            if (drag.current?.id !== e.pointerId) return;
            stretch(e);
            drag.current = null;
          }} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}/>
        {!full && <span className="note-crop-box" style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` }}/>}
      </div>
    </div>
    <div className="note-crop-options">
      <div className="note-crop-meta">
        <strong>插图预览</strong>
        <button type="button" disabled={!ready} aria-pressed={full} onClick={() => setBox(whole)}><Scan/>整页</button>
      </div>
      <div className="note-crop-preview"><canvas ref={preview} hidden={!ready} aria-label="选区预览"/></div>
      <label className="note-crop-caption">图注<input value={caption} placeholder={label} dir="auto" maxLength={160}
        autoComplete="off" onChange={e => setCaption(e.currentTarget.value)}/></label>
      <div className="note-crop-actions">
        <button type="button" onClick={close}>取消</button>
        <button type="button" data-crop-insert="" className="pdf-primary" disabled={!ready || !validPage} onClick={insert}>插入笔记</button>
      </div>
    </div>
  </dialog>;
}
