import { useLayoutEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { PdfBook } from '@/core/pdf/document';
import type { Refinement } from '@/core/pdf/refinePlan';
import type { PersonalNote } from '@/core/pdf/notebook';
import type { PdfMark } from '@/core/pdf/types';
import { exportReading, formats, planExport, type ExportFormat, type ExportProgress, type ExportScope } from '@/core/pdf/export';
import { renderSheet } from '@/core/pdf/composition';
import './export.css';

interface ExportProps {
  edits?: Refinement;
  book: PdfBook; title: string; page: number; items: PdfMark[]; notes: PersonalNote[];
  mode: 'original' | 'beside' | 'replace' | 'flow' | 'reading' | 'web'; close: () => void;
}

function download(file: Blob, name: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(file);
  link.href = url;
  link.download = name;
  // 给浏览器留出接管 Blob 下载的时间；不持有原文件的句柄或申请下载权限。
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url),30000); }
}

function description(format: ExportFormat, notes: number, translations: number) {
  if (format === 'web') return '只导出原文、图表和公式，排成单栏网页，可离线阅读和打印。';
  if (format === 'notes') return `按页码整理 ${notes} 条个人笔记和页舟批注，保留选文与位置。`;
  if (format === 'text') return '按原页码备份译文，包括超出版面的部分。未对齐的译稿单列在「未匹配原文」下。笔记另行导出。';
  const drafts = '未匹配的译稿可在「改动列表」或译文 TXT 中查看。';
  if (format === 'flow' || format === 'html') {
    const layout = format === 'flow' ? '单栏重排为 A4，长段自动续页。' : '单个离线网页，可在浏览器中阅读和打印。';
    const text = translations ? `译文紧跟对应的原文。${drafts}` : '所选页暂无译文，只导出原文。';
    return `${layout}${text}图表沿用原图。${format==='flow'?'公式按原件打印。':'已核对的公式以文字显示，其余保留原式。'}${notes ? `随页附上 ${notes} 条笔记。` : ''}`;
  }
  const layout = format === 'original' ? '导出原文版。' : (format === 'beside' ? '左原文，右译文。' : '') +
    (translations ? `未译或超出版面的部分保留原文，译文不另附页。点阅读器中的虚线可查看译文。${drafts}` : '所选页暂无译文，保留原文。');
  return `${layout}${notes ? `随页附上 ${notes} 条个人笔记和页舟批注。` : ''}保留高亮，尽量保留可搜索和复制的正文。交互和动画仅在阅读器中可用。`;
}

export function ExportDialog({ edits, book, title, page, items, notes, mode, close }: ExportProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const job = useRef<AbortController | null>(null);
  const [format,setFormat] = useState<ExportFormat>(() => {
    if (mode === 'web') return 'web';
    if (mode === 'flow' || mode === 'reading') return 'flow';
    return items.some(m => m.translation || m.figure) ? mode : 'original';
  });
  const [includeNotes,setIncludeNotes] = useState(true);
  const [chosenScope,setScope] = useState<ExportScope>();
  const scope = chosenScope ?? (format === 'web' ? 'all' : 'current');
  const [range,setRange] = useState(String(page));
  const [progress,setProgress] = useState<ExportProgress>();
  const [failure,setFailure] = useState('');
  const canAttach = format !== 'web' && format !== 'text' && format !== 'notes';
  const withNotes = format !== 'web' && (!canAttach || includeNotes);
  const input = { edits, book, title, page, items: format === 'web' ? [] : withNotes ? items : items.map(m=>({...m,note:undefined})),
    notes: withNotes ? notes : [], format, scope, range };
  let plan: ReturnType<typeof planExport> | undefined, reason = '';
  if (!progress) {
    try { plan = planExport(input); } catch (err) { reason = (err as Error).message; }
  }
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => { job.current?.abort(); el.close(); };
  },[]);
  function dismiss() {
    job.current?.abort();
    close();
  }
  async function submit() {
    if (!plan || job.current) return;
    const task = job.current = new AbortController();
    setFailure('');
    try {
      const result = await exportReading(input,renderSheet,task.signal,setProgress);
      if (task.signal.aborted) return;
      download(result.file,result.name);
      close();
    } catch (error) {
      if (!task.signal.aborted) {
        setProgress(undefined);
        setFailure(error instanceof Error ? error.message : '导出失败。');
      }
    } finally { job.current = null; }
  }
  const busy = !!progress;
  const scopes = { current: `本页 (${page})`, all: `整份 (${book.pages} 页)`, range: '指定页码' };
  return <dialog ref={dialog} className="pdf-export" data-export="" aria-labelledby="export-heading"
    onCancel={event => { event.preventDefault(); dismiss(); }} onClick={event => { if (event.target === dialog.current) dismiss(); }}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <header><h2 id="export-heading">导出副本</h2>
        <button type="button" className="icon-button" aria-label="关闭导出" onClick={dismiss}><X/></button>
      </header>
      <label className="pdf-export-field">文件格式
        <select data-export-format="" value={format} disabled={busy} onChange={e => { setFormat(e.target.value as ExportFormat); setFailure(''); }}>
          {Object.entries(formats).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <div className="pdf-export-field">页码范围
        <div role="group" aria-label="页码范围">
          {(Object.keys(scopes) as ExportScope[]).map(key => <button key={key} type="button" data-export-scope={key}
            disabled={busy} aria-pressed={scope === key} onClick={() => { setScope(key); setFailure(''); }}>{scopes[key]}</button>)}
        </div>
        {scope === 'range' && <input aria-label="指定页码" data-export-range="" autoFocus maxLength={512} placeholder="例如 1, 3-5"
          disabled={busy} value={range} aria-invalid={!!reason} onFocus={e => e.currentTarget.select()}
          onChange={e => { setRange(e.target.value); setFailure(''); }}/>}
      </div>
      {canAttach && (notes.length>0 || items.some(m=>m.note)) && <label className="pdf-export-notes"><input type="checkbox" data-export-notes="" checked={includeNotes} disabled={busy}
        onChange={e=>setIncludeNotes(e.target.checked)}/>附上个人笔记和页舟批注</label>}
      {progress ? <p role="status" data-export-progress="">正在生成第 {progress.page} 页{progress.continuation ? `的续页 ${progress.continuation}` : progress.appendix ? `的附页 ${progress.appendix}` : ''}（{progress.index} / {progress.total}）…</p>
        : reason || failure ? <p role="alert">{reason || failure}</p>
        : plan && <p role="status">{description(format,plan.noteCount,plan.translationCount)}</p>}
      <footer>
        <span>在本机生成副本</span>
        <button type="button" data-action="export-cancel" onClick={dismiss}>{busy ? '取消导出' : '取消'}</button>
        <button type="submit" className="pdf-primary" disabled={!plan || busy} data-action="export-download"><Download/>{busy ? '生成中' : '下载副本'}</button>
      </footer>
    </form>
  </dialog>;
}
