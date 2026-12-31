import { useEffect, useMemo, useRef, useState } from 'react';
import { refineSheets } from '@/core/pdf/sheetRefine';
import type { ProofReport } from '@/core/pdf/proofReport';
import { printedItems, readSheetProofs, clearSheetProofs, staleSheets } from '@/core/pdf/sheetStore';
import type { SheetProofs } from '@/core/pdf/sheetTypes';
import type { PdfLayer, PdfMark } from '@/core/pdf/types';
import { toTabRef } from '@/core/browser/tabs';
import type { PdfBook } from '@/core/pdf/document';
import { refinePdf, readRefinement, clearRefinement, type Refinement, type RefineProgress } from '@/core/pdf/refine';
import { readerTicket, type ReaderTicket } from '@/core/pdf/session';
import { checkLocalAccess } from '@/core/pdf/source';
import { errorMessage } from '@/core/util/async';
import { loadSettings, normalizeSettings, providerLabel, resolveModel, SETTINGS_KEY } from '@/shared/settings';
import type { Settings } from '@/shared/types';

interface Status { phase:'running'|'stopped'|'error'|'done'|'clearing'; message:string; progress?:RefineProgress; result?:ProofReport }
export type RefinementControl = ReturnType<typeof useRefinement>;
const changed='主模型或读取设置已更新。';

// 请求前核对面板展示的实际供应商、模型和读取设置，包括主模型失效时的备选项。
function sameTarget(before:Settings,after:Settings) {
  const a=resolveModel(before), b=resolveModel(after);
  return a?.provider.id===b?.provider.id && a?.provider.name===b?.provider.name && a?.provider.baseUrl===b?.provider.baseUrl &&
    a?.provider.apiKey===b?.provider.apiKey && a?.provider.headers===b?.provider.headers && a?.provider.extraBody===b?.provider.extraBody &&
    a?.model.id===b?.model.id && !!a?.model.vision===!!b?.model.vision && before.maxTokens===after.maxTokens &&
    a?.model.contextWindow===b?.model.contextWindow && before.tools.approvalMode===after.tools.approvalMode &&
    before.tools.disabled.includes('read_content')===after.tools.disabled.includes('read_content') &&
    before.tools.disabled.includes('screenshot')===after.tools.disabled.includes('screenshot');
}

function blocked(settings:Settings) {
  if (settings.tools.disabled.includes('read_content')) return '「分段阅读」已关闭。';
  if (!resolveModel(settings)?.provider.baseUrl.trim()) return '主模型或服务地址未设置。';
}

// 只在打开面板时读取本地设置。变更后不让光标下的按钮直接变成对另一家服务的授权。
export function useRefineModel() {
  const [settings,setSettings]=useState<Settings>();
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let live=true, current:Settings|undefined;
    const update=(changes:Record<string,chrome.storage.StorageChange>)=>{
      if (!changes[SETTINGS_KEY]) return;
      const next=normalizeSettings(changes[SETTINGS_KEY].newValue);
      if (current && !sameTarget(current,next)) setNotice(changed);
      setSettings(current=next);
    };
    chrome.storage.local.onChanged.addListener(update);
    void loadSettings().then(value=>{
      if (live && !current) setSettings(current=value);
    }).catch(()=>{ if (live && !current) setNotice('主模型设置读取失败。'); });
    return ()=>{live=false;chrome.storage.local.onChanged.removeListener(update);};
  },[]);
  const selected=settings && resolveModel(settings);
  const modelName=settings && selected ? `${providerLabel(settings,selected.provider) || '未命名供应商'} · ${selected.model.id}` : settings ? '未选择主模型' : '';
  const screenshotOff=settings?.tools.disabled.includes('screenshot');
  return {settings,modelName,screenshotOff,vision:!!selected?.model.vision && !screenshotOff,notice:notice || (settings && blocked(settings))};
}

function sheetSummary(result:RefineProgress,only?:number) {
  const parts=[only?`第 ${only} 页`:`译文 ${result.total} 页`];
  parts.push(result.changes?`调整 ${result.adjusted} 页 · ${result.changes} 条`:'保留当前译稿');
  if (result.outside) parts.push(`${result.outside} 处保留原文，译稿可在「改动列表」中查看`);
  if (result.fallback) parts.push(`${result.fallback} 处建议未采用`);
  if (result.skipped) parts.push(`跳过 ${result.skipped} 页`);
  if (result.failed) parts.push(`${result.failed} 页未完成。${result.reason}`);
  return parts.join(' · ');
}

const noProofs:SheetProofs=new Map();
export function useRefinement(book:PdfBook,ticket:ReaderTicket,layer:PdfLayer,current:()=>PdfLayer) {
  const key='pdf-refinement:'+book.key;
  const [snapshot,setSnapshot]=useState<{proofs:SheetProofs;items:PdfMark[]}>();
  const [edits,setEdits]=useState<Refinement>(()=>new Map());
  const [loaded,setLoaded]=useState(false);
  const [status,setStatus]=useState<Status>();
  const [reports,setReports]=useState<ProofReport[]>([]);
  const [review,setReview]=useState<ProofReport>();
  function onResult(item:ProofReport) {
    // 最近页优先，关闭提示后仍可查看；原始回复不写入数据库或扩展存储。
    setReports(old=>[item,...old.filter(r=>r.page!==item.page || r.sheet!==item.sheet)].slice(0,24));
  }
  const [stamp,setStamp]=useState(0);
  const proofs=useMemo(()=>{
    if (!snapshot?.proofs.size) return noProofs;
    if (snapshot.items===layer.items) return snapshot.proofs;
    const stale=staleSheets(snapshot.items,layer.items);
    return stale.size?new Map([...snapshot.proofs].filter(([page])=>!stale.has(page))):snapshot.proofs;
  },[snapshot,layer.items]);
  const printed=useMemo(()=>printedItems(layer.items,proofs),[layer.items,proofs]);
  const translated=useMemo(()=>new Set(layer.items.filter(m=>m.translation && m.block).map(m=>m.page)),[layer.items]);
  const sheetVersion=useRef(0);
  const previousItems=useRef(layer.items);
  useEffect(()=>{
    const stale=previousItems.current!==layer.items && staleSheets(previousItems.current,layer.items);
    previousItems.current=layer.items;
    if (stale && stale.size) {
      const outdated=(r?:ProofReport)=>r?.sheet && stale.has(r.page);
      setReports(old=>old.filter(r=>!outdated(r)));
      setReview(old=>outdated(old)?undefined:old);
      setStatus(old=>outdated(old?.result)?undefined:old);
    }
    if (!translated.size) {
      setSnapshot(undefined);
      return;
    }
    const version=++sheetVersion.current;
    void readSheetProofs(book,layer.items).then(data=>{
      if (version===sheetVersion.current) setSnapshot({items:layer.items,proofs:data});
    }).catch(()=>{
      if (version===sheetVersion.current) {
        setSnapshot({items:layer.items,proofs:noProofs});
        setStatus({phase:'error',message:'本机校订稿加载失败，暂时显示初译。'});
      }
    });
    return ()=>{sheetVersion.current++;};
  },[book,layer.items,translated,stamp]);
  const job=useRef<AbortController|null>(null);
  const channel=useRef<BroadcastChannel|null>(null);
  const revision=useRef(0);
  useEffect(()=>{
    const sync=channel.current=new BroadcastChannel(key);
    const refresh=()=>{
      const version=++revision.current;
      void readRefinement(book).then(data=>{
        if (version===revision.current) setEdits(data);
      }).catch(error=>{
        if (version===revision.current) setStatus({phase:'error',message:`本地排版加载失败：${errorMessage(error)}`});
      }).finally(()=>{if (version===revision.current) setLoaded(true);});
    };
    sync.onmessage=()=>{refresh();setStamp(s=>s+1);};
    refresh();
    const stop=()=>job.current?.abort();
    window.addEventListener('pagehide',stop);
    return ()=>{revision.current++;stop();sync.close();channel.current=null;window.removeEventListener('pagehide',stop);};
  },[book,key]);
  useEffect(()=>{
    if (status?.phase!=='done' || status.result) return;
    const timer=setTimeout(()=>setStatus(undefined),8000);
    return ()=>clearTimeout(timer);
  },[status]);

  async function checkReader(signal:AbortSignal) {
    signal.throwIfAborted();
    const tab=await chrome.tabs.get(ticket.tabId);
    if (tab.url!==location.href || tab.pendingUrl || tab.incognito || tab.discarded || tab.frozen) throw new Error('阅读页已关闭或跳转。');
    const live=await readerTicket(toTabRef(tab));
    if (live.id!==ticket.id || live.key!==book.key || live.original!==ticket.original || live.attachment!==ticket.attachment) {
      throw new Error('阅读会话已更新。');
    }
    if (ticket.original?.startsWith('file:')) await checkLocalAccess();
    signal.throwIfAborted();
  }

  async function start(page:number,only:number|undefined,settings:Settings,show:()=>void,sheet:boolean) {
    if (job.current || !loaded) return;
    const task=job.current=new AbortController();
    const {signal}=task;
    let progress:RefineProgress|undefined;
    const received:ProofReport[]=[];
    const receive=(r:ProofReport)=>{
      // 请求尚未拿到正文时，不拿空结果覆盖同页上次可查看的回复。
      if (r.failed && !r.reply && !r.decisions.length) return;
      received.unshift(r);
      if (received.length>24) received.pop();
      onResult(r);
    };
    const onChange=(changes:Record<string,chrome.storage.StorageChange>)=>{
      if (changes[SETTINGS_KEY] && !sameTarget(settings,normalizeSettings(changes[SETTINGS_KEY].newValue))) task.abort(new Error(changed));
    };
    async function check() {
      await checkReader(signal);
      if (!sameTarget(settings,await loadSettings())) throw new Error(changed);
      signal.throwIfAborted();
    }
    setStatus({phase:'running',message:'正在准备精排…'});
    chrome.storage.local.onChanged.addListener(onChange);
    try {
      const reason=blocked(settings);
      if (reason) throw new Error(reason);
      await navigator.locks.request(key,{ifAvailable:true},async lock=>{
        if (!lock) throw new Error('这份 PDF 正在另一标签页精排。');
        await check();
        if (sheet) {
          await navigator.locks.request('pdf-translation:'+book.key,{ifAvailable:true},async translationLock=>{
            if (!translationLock) throw new Error('这份 PDF 正在翻译，翻译完成或停止后即可精排。');
            if (current().revision!==layer.revision) throw new Error('本书改动已更新。');
            show();
            const result=await refineSheets({book,first:page,only,settings,signal,check,layer:current,onResult:receive,
              progress:(p,data,items)=>{
                progress=p;
                if (current().items===items) {
                  sheetVersion.current++;
                  setSnapshot({proofs:data,items});
                } else setStamp(s=>s+1);
                setStatus({phase:'running',progress:p,message:`正在校订第 ${p.page} 页译文 · 已处理 ${p.processed}/${p.total} 页 · 调整 ${p.changes} 条`});
              }});
            signal.throwIfAborted();
            const failed=received.find(r=>r.failed && result.reason?.startsWith(`第 ${r.page} 页：`));
            setStatus({phase:result.failed?'error':'done',progress:result,result:result.failed?failed:received[0],message:sheetSummary(result,only)});
          });
          return;
        }
        show();
        const result=await refinePdf({book,first:page,only,settings,signal,source:ticket.original ?? location.href,check,onResult:receive,
          progress:(p,data)=>{
            progress=p;
            revision.current++;
            setEdits(data);
            setStatus({phase:'running',progress:p,message:`正在精排第 ${p.page} 页 · 已处理 ${p.processed}/${p.total} 页 · 本次调整 ${p.adjusted} 页`});
          }});
        signal.throwIfAborted();
        const label=only ? `第 ${only} 页` : `全书 ${result.total} 页`;
        const skipped=result.skipped ? ` · 跳过 ${result.skipped} 页` : '';
        const fallback=result.fallback ? ` · ${result.fallback} 处保留原排版` : '';
        const adjusted=result.adjusted;
        const summary=!result.saved?'没有待校对页面':!adjusted?'保留本地排版':only?'已调整排版':`本次调整 ${adjusted} 页，保留本地排版 ${result.saved-adjusted} 页`;
        const review=received.find(r=>r.decisions.some(d=>d.reason)) ?? received[0];
        setStatus({phase:'done',progress:result,result:review,message:`${label} · 原文排版 · ${summary}${skipped}${fallback}`});
      });
    } catch (error) {
      const stopped=signal.aborted && signal.reason?.name==='AbortError';
      const reason=stopped ? '已停止精排。' : errorMessage(signal.aborted ? signal.reason : error);
      const detail=progress ? `第 ${progress.page} 页 · ${sheet?'译文精排':'原文排版'} · ${reason}${progress.saved?` 本次已保存 ${progress.saved} 页。`:''}` : reason;
      setStatus({phase:stopped?'stopped':'error',message:detail,progress,result:received.find(r=>r.page===progress?.page)});
    } finally {
      chrome.storage.local.onChanged.removeListener(onChange);
      job.current=null;
      if (progress?.saved) channel.current?.postMessage('refresh');
    }
  }

  async function clear(sheet:boolean) {
    if (job.current || !(sheet?proofs:edits).size) return;
    const task=job.current=new AbortController();
    setStatus({phase:'clearing',message:'正在恢复本地排版…'});
    try {
      await navigator.locks.request(key,{ifAvailable:true},async lock=>{
        if (!lock) throw new Error('这份 PDF 正在另一标签页精排。');
        await checkReader(task.signal);
        if (sheet) {
          await clearSheetProofs(book);
          setReports(old=>old.filter(r=>!r.sheet));
          sheetVersion.current++;
          setSnapshot({proofs:noProofs,items:current().items});
          channel.current?.postMessage('refresh');
          setStatus({phase:'done',message:'已恢复精排前的译文。'});
          return;
        }
        await clearRefinement(book);
        setReports(old=>old.filter(r=>r.sheet));
        revision.current++;
        setEdits(new Map());
        channel.current?.postMessage('refresh');
        setStatus({phase:'done',message:'已清除原文排版的校对记录，恢复本地排版。'});
      });
    } catch (error) { setStatus({phase:'error',message:errorMessage(error)}); }
    finally { job.current=null; }
  }
  const sheetReady=!translated.size || snapshot?.items===layer.items;
  return {edits,proofs,printed,translated,sheetReady,loaded,status,reports,review,setReview,running:status?.phase==='running',start,clear,
    stop:()=>job.current?.abort(),dismiss:()=>setStatus(undefined)};
}
