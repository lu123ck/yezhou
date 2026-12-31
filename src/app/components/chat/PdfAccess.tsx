import { useEffect, useState } from 'react';
import { BookOpen, FileWarning } from 'lucide-react';
import { readerId } from '@/core/pdf/address';
import { askReader, openPdfFile, readerChannel, type ReaderState } from '@/core/pdf/session';
import type { TabRef } from '@/shared/types';
import { errorMessage } from '@/core/util/async';

export function PdfFileLink({id,name,disabled}:{id:string;name:string;disabled:boolean}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function open() {
    setBusy(true); setError('');
    try { await openPdfFile(id); }
    catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  return <>
    <button className="line source-tag" disabled={disabled || busy} title={`阅读 ${name}`} onClick={open}>
      <BookOpen size={14}/><span className="truncate">{name}</span>{busy ? '打开中…' : '阅读'}
    </button>
    {error && <small className="warning" role="alert">{error}</small>}
  </>;
}

export function PdfAccess({tab,disabled,enabled,open}: {tab:TabRef;disabled:boolean;enabled:boolean;open:()=>void}) {
  const id = readerId(tab.url);
  const [state,setState] = useState<ReaderState>();
  const [denied,setDenied] = useState(false);
  useEffect(() => {
    setState(undefined); setDenied(false);
    let cancelled = false;
    if (!id) {
      if (enabled && tab.url.startsWith('file:')) void chrome.extension.isAllowedFileSchemeAccess().catch(()=>false).then(ok => { if (!cancelled) setDenied(!ok); });
      return () => { cancelled = true; };
    }
    const channel = readerChannel(id);
    const refresh = () => { void askReader(tab,'status').then(value => { if (!cancelled) setState(value); }).catch(()=>{}); };
    channel.onmessage = ({data}) => { if (data?.changed) refresh(); };
    refresh();
    return () => { cancelled = true; channel.close(); };
  },[id,tab.tabId,tab.url,enabled]);
  if (id) return state?.count ? <button className="page-display" role="switch" aria-label="显示 PDF 改动" aria-checked={!state.paused}
    title={state.paused ? '显示 PDF 译文和标注' : '暂时隐藏 PDF 改动'} disabled={disabled}
    onClick={()=>void askReader(tab,'toggle').then(setState).catch(()=>setState(undefined))}>改动<span aria-hidden="true"/></button> : null;
  if (!enabled) return null;
  if (denied) return <button type="button" className="attach-page line" title="在扩展详细信息中开启「允许访问文件 URL」" disabled={disabled}
    onClick={()=>void chrome.tabs.create({url:'edge://extensions/?id='+chrome.runtime.id})}><FileWarning size={14}/>文件授权</button>;
  return <button type="button" className="attach-page line" data-pdf-open="" aria-label="打开 PDF 增强阅读" title="在当前标签中阅读 PDF、查看已保存的译文和批注" disabled={disabled} onClick={open}><BookOpen size={14}/>阅读</button>;
}
