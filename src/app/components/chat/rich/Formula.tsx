import { memo, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import katex from 'katex';
import 'katex/contrib/mhchem';
import 'katex/dist/katex.min.css';
import { Modal } from '../../ui';
import { CopyButton } from './CodeBlock';
import './formula.css';

interface Props { tex: string; raw: string; display: boolean; linked?: boolean }

function typeset(tex: string, displayMode: boolean) {
  if (tex.length > 12000) return;
  try {
    return katex.renderToString(tex, {
      displayMode, trust: false, throwOnError: true, strict: 'ignore', maxSize: 12, maxExpand: 1000,
    });
  } catch { return; }
}

export default memo(function Formula({ tex, raw, display, linked }: Props) {
  const html = useMemo(() => typeset(tex, display), [tex, display]);
  const [open, setOpen] = useState(false);
  const className = display ? 'formula formula-display' : 'formula';
  if (!html) return <span className={`${className} formula-raw`}>{raw}</span>;
  // 仅插入禁用信任扩展的 KaTeX 自身输出。原文和复制区都由 React 作为纯文本处理。
  const content = <span className="formula-content" dangerouslySetInnerHTML={{ __html: html }}/>;
  if (linked) return <span className={className} dir="ltr">{content}</span>;
  const source = `$${tex}$`;
  return <>
    <button className={className} type="button" dir="ltr" aria-label="查看公式" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {content}
    </button>
    {open && createPortal(<Modal title="公式" close={() => setOpen(false)}>
      <div className="formula-zoom" dir="ltr" tabIndex={0}>{content}</div>
      <pre className="formula-source" dir="ltr" tabIndex={0}>{source}</pre>
      <footer className="actions"><CopyButton label="复制 LaTeX" value={source}>复制 LaTeX</CopyButton></footer>
    </Modal>, document.body)}
  </>;
});
