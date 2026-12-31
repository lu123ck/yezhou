import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, FileCode2, Maximize2, Minus, Network, Plus, WrapText } from 'lucide-react';
import hljs from 'highlight.js/lib/common';
import DOMPurify from 'dompurify';
import { IconButton, Modal } from '../../ui';
import { drawDiagram, saveDiagram, type Diagram } from './diagram';
import { previewDocument } from './html';
import { previewKind } from './parse';

export function CopyButton({ label, value, className, children }: {
  label: string; value: string | (() => string); className?: string; children?: ReactNode;
}) {
  const [status, setStatus] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    clearTimeout(timer.current);
    try { await navigator.clipboard.writeText(typeof value === 'string' ? value : value()); setStatus('已复制'); }
    catch { setStatus('请手动复制'); }
    timer.current = setTimeout(() => setStatus(''), 1800);
  }
  return <button type="button" className={`rich-copy ${className ?? ''}`} title={status || label} aria-label={label} onClick={copy}>
    {status === '已复制' ? <Check/> : <Copy/>}
    <span className={!children && status !== '请手动复制' ? 'copy-status' : undefined} aria-live="polite">{status || children}</span>
  </button>;
}

const Highlight = memo(function Highlight({ text, language, ready }: { text: string; language: string; ready: boolean }) {
  const html = useMemo(() => {
    if (!ready || text.length >= 30000 || !hljs.getLanguage(language)) return;
    try {
      return DOMPurify.sanitize(hljs.highlight(text, { language, ignoreIllegals: true }).value,
        { ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'], ALLOW_DATA_ATTR: false });
    } catch { return; }
  }, [text, language, ready]);
  return html ? <code dangerouslySetInnerHTML={{ __html: html }}/> : <code>{text}</code>;
});

function useDarkTheme() {
  const read = () => getComputedStyle(document.documentElement).colorScheme === 'dark';
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const update = () => setDark(read());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', update);
    update();
    return () => { observer.disconnect(); media.removeEventListener('change', update); };
  }, []);
  return dark;
}

type Picture = Pick<Diagram, 'width' | 'height'> & { url: string; dark: boolean };
function DiagramView({ source, fail }: { source: string; fail: (note: string) => void }) {
  const dark = useDarkTheme();
  const [picture, setPicture] = useState<Picture>();
  const [large, setLarge] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [notice, setNotice] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let url = '';
    const controller = new AbortController();
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || controller.signal.aborted) return;
      observer.disconnect();
      void drawDiagram(source, dark, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(new Blob([data.svg], { type: 'image/svg+xml' }));
        setPicture({ width: data.width, height: data.height, url, dark });
      }).catch(error => { if (!controller.signal.aborted) fail(error.message || '图表绘制失败。'); });
    }, { rootMargin: '480px' });
    observer.observe(box.current!);
    return () => { observer.disconnect(); controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [source, dark, fail]);
  async function download() {
    if (!picture) return;
    try { setNotice(''); await saveDiagram(picture, picture.url, picture.dark); }
    catch { setNotice('图片保存失败，可复制图表源码。'); }
  }
  const src = picture?.dark === dark ? picture.url : undefined;
  function enlarge() { setZoom(1); setLarge(true); }
  return <div className="diagram" ref={box}>
    {!src ? <small role="status">正在绘制图表…</small> : <>
      <button className="diagram-open" type="button" aria-label="放大查看图表" onClick={enlarge}>
        <img alt="Mermaid 图表" src={src} onError={() => fail('图表加载失败，已切回源码。')}/>
      </button>
      <div className="diagram-actions">
        <button type="button" onClick={enlarge}><Maximize2/>放大</button>
        <button type="button" onClick={download}><Download/>保存 PNG</button>
      </div>
      {large && createPortal(<Modal title="查看图表" close={() => setLarge(false)}>
        <div className="diagram-stage" tabIndex={0} aria-label="图表，可滚动查看">
          <img alt="放大的 Mermaid 图表" src={src} style={{ width: zoom ? `${picture!.width * zoom}px` : '100%' }}/>
        </div>
        <div className="diagram-zoom split">
          <IconButton title="缩小图表" disabled={zoom <= .5} onClick={() => setZoom(zoom - .25)}><Minus/></IconButton>
          <button type="button" className="ghost" title="还原到原始尺寸" onClick={() => setZoom(1)}>{zoom ? `${zoom * 100}%` : '适宽'}</button>
          <IconButton title="放大图表" disabled={zoom >= 4} onClick={() => setZoom(zoom ? zoom + .25 : 1)}><Plus/></IconButton>
          <button type="button" className="ghost" onClick={() => setZoom(0)}>适应宽度</button>
        </div>
      </Modal>, document.body)}
    </>}
    {notice && <small role="status">{notice}</small>}
  </div>;
}

function HtmlView({ source, kind }: { source: string; kind: 'svg' | 'html' }) {
  const [large, setLarge] = useState(false);
  const result = useMemo(() => {
    try { return { html: previewDocument(source) }; }
    catch (err) { return { error: err instanceof Error ? err.message : '静态预览加载失败。' }; }
  }, [source]);
  if (!result.html) return <small className="preview-note" role="status">{result.error}点「源码」查看。</small>;
  const title = `${kind.toUpperCase()} 静态预览`;
  const frame = <iframe className="html-frame" title={title} sandbox="" referrerPolicy="no-referrer" loading="lazy" srcDoc={result.html}/>;
  return <div className="html-output">
    {!large && frame}
    <div className="split"><small>静态预览 · 已禁用脚本和联网</small>
      <IconButton title="放大预览" onClick={() => setLarge(true)}><Maximize2/></IconButton>
    </div>
    {large && createPortal(<Modal title={title} close={() => setLarge(false)}>{frame}</Modal>, document.body)}
  </div>;
}

interface Props { language: string; source: string; ready: boolean; streaming?: boolean }
export const CodeBlock = memo(function CodeBlock({ language, source, ready, streaming }: Props) {
  const kind = ready && source.trim() ? previewKind(language, source) : undefined;
  const [code, setCode] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [error, setError] = useState('');
  const preview = !!kind && !error && !code;
  const name = kind === 'mermaid' ? 'Mermaid' : kind?.toUpperCase() || language || 'text';
  const Icon = kind === 'mermaid' ? Network : FileCode2;
  return <div className={`code${kind ? ' visual-code' : ''}`}>
    <div className="code-bar">
      {kind && <Icon/>}<span className="grow truncate" title={name}>{name}</span>
      {kind && !error && <button type="button" className="preview-switch" onClick={() => setCode(preview)}>{preview ? '源码' : '预览'}</button>}
      {!preview && <IconButton title={wrap ? '取消自动换行' : '自动换行'} aria-pressed={wrap} onClick={() => setWrap(!wrap)}><WrapText/></IconButton>}
      <CopyButton className="copy-code" label={kind ? '复制源码' : '复制代码'} value={source}>复制</CopyButton>
    </div>
    {error && <small className="preview-note" role="status">{error}</small>}
    {preview && kind === 'mermaid' ? <DiagramView source={source} fail={setError}/> :
      preview && (kind === 'html' || kind === 'svg') ? <HtmlView source={source} kind={kind}/> :
        <pre className={wrap ? 'wrapped' : ''} tabIndex={0}><Highlight text={source} language={language} ready={ready || !streaming}/></pre>}
  </div>;
});
