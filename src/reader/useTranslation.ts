import { useEffect, useRef, useState } from 'react';
import { toTabRef } from '@/core/browser/tabs';
import type { PdfBook } from '@/core/pdf/document';
import { readerTicket, type ReaderTicket } from '@/core/pdf/session';
import { checkLocalAccess } from '@/core/pdf/source';
import { translatePdf, translationGroup, type PdfLanguage, type TranslationProgress, type TranslationScope } from '@/core/pdf/translate';
import type { PdfLayer, PdfPatch } from '@/core/pdf/types';
import { errorMessage } from '@/core/util/async';
import { TRANSLATION_TARGETS } from '@/shared/selection';
import { loadSettings, normalizeSettings, resolveModel, SETTINGS_KEY } from '@/shared/settings';
import type { Settings } from '@/shared/types';

export const languages = Object.keys(TRANSLATION_TARGETS).filter((k):k is PdfLanguage=>k!=='auto');
interface Status { phase:'running'|'stopped'|'error'|'done'; message:string; progress?:TranslationProgress }
export type Translation = ReturnType<typeof useTranslation>;
const changed='翻译已停止，主模型或读取设置已更新。';

// 只记录未完成的范围，重新打开后由用户点击续译。
function pending(key:string,pages:number):TranslationScope|undefined {
  try {
    const {language,only}=JSON.parse(localStorage.getItem(key) || '{}');
    if (languages.includes(language) && (only===undefined || Number.isInteger(only) && only>0 && only<=pages)) return {language,only};
  } catch { /* 仍可根据阅读层补译。 */ }
}

function summary(p:TranslationProgress) {
  const parts=[];
  if (p.saved) parts.push(`已保存 ${p.saved} 条译文`);
  if (p.existing) parts.push(`保留 ${p.existing} 条已有译文`);
  if (p.empty) parts.push(`${p.empty} 页没有待译文字`);
  if (p.unreadable) parts.push(`${p.unreadable} 页文字层过大，保留原图`);
  if (p.unchanged) parts.push(`${p.unchanged} 条保留原文，未保存为译文`);
  if (p.skipped) parts.push(`跳过 ${p.skipped} 段文字（含敏感链接、特殊标记或篇幅过长）`);
  if (p.unmatched) parts.push(`${p.unmatched} 页有旧译稿未对齐，已跳过重译。可在「改动列表」查看`);
  return parts.join(' · ');
}

export function useTranslation(book:PdfBook,ticket:ReaderTicket,layer:PdfLayer,current:()=>PdfLayer,
  save:(patch:PdfPatch,check:()=>Promise<void>)=>Promise<PdfLayer>) {
  const key='pdf-translation:'+book.key;
  const [resume,setResume]=useState(()=>pending(key,book.pages));
  const [language,setLanguage]=useState<PdfLanguage>(resume?.language ?? 'zh');
  const [modelName,setModelName]=useState('');
  const [status,setStatus]=useState<Status>();
  const job=useRef<AbortController|null>(null);
  const stored=languages.find(lang=>{
    const group=translationGroup(lang);
    return layer.items.some(m=>m.translation && m.group===group);
  });
  const running=status?.phase==='running';
  useEffect(()=>{
    let live=true;
    function model(settings:Settings) {
      const chosen=resolveModel(settings);
      if (live) setModelName(chosen ? `${chosen.provider.name} · ${chosen.model.id}` : '未选择主模型');
    }
    void loadSettings().then(model).catch(()=>{});
    const update=(changes:Record<string,chrome.storage.StorageChange>)=>{
      if (changes[SETTINGS_KEY]) model(normalizeSettings(changes[SETTINGS_KEY].newValue));
    };
    const stop=()=>job.current?.abort();
    chrome.storage.local.onChanged.addListener(update);
    window.addEventListener('pagehide',stop);
    return ()=>{live=false;stop();window.removeEventListener('pagehide',stop);chrome.storage.local.onChanged.removeListener(update);};
  },[]);
  useEffect(()=>{
    if (status?.phase!=='done') return;
    const timer=setTimeout(()=>setStatus(undefined),8000);
    return ()=>clearTimeout(timer);
  },[status]);

  async function start(page:number,scope:TranslationScope,show:()=>void) {
    if (job.current) return;
    const task=job.current=new AbortController();
    const {signal}=task;
    let progress:TranslationProgress|undefined;
    setStatus({phase:'running',message:'正在准备翻译…'});
    try {
      const settings=await loadSettings();
      const chosen=resolveModel(settings);
      if (!chosen?.provider.baseUrl.trim()) throw new Error('主模型或服务地址未设置。');
      if (settings.tools.disabled.includes('read_content')) throw new Error('「分段阅读」已关闭。');
      const {model,provider}=chosen;
      function valid(latest:Settings) {
        const next=resolveModel(latest);
        return next && next.provider.id===provider.id && next.provider.baseUrl===provider.baseUrl && next.model.id===model.id &&
          next.provider.apiKey===provider.apiKey && next.provider.headers===provider.headers && next.provider.extraBody===provider.extraBody &&
          !latest.tools.disabled.includes('read_content') && latest.tools.approvalMode===settings.tools.approvalMode;
      }
      const onChange=(changes:Record<string,chrome.storage.StorageChange>)=>{
        if (changes[SETTINGS_KEY] && !valid(normalizeSettings(changes[SETTINGS_KEY].newValue))) task.abort(new Error(changed));
      };
      async function check() {
        signal.throwIfAborted();
        const [tab,latest]=await Promise.all([chrome.tabs.get(ticket.tabId),loadSettings()]);
        if (!valid(latest)) throw new Error(changed);
        if (tab.url!==location.href || tab.pendingUrl || tab.incognito || tab.discarded || tab.frozen ||
            (await readerTicket(toTabRef(tab))).key!==book.key) throw new Error('阅读页已关闭或跳转。');
        if (ticket.original?.startsWith('file:')) await checkLocalAccess();
        signal.throwIfAborted();
      }
      // 同一份原件可在多个标签阅读，付费翻译按原件加互斥锁。
      await navigator.locks.request(key,{ifAvailable:true},async lock=>{
        if (!lock) throw new Error('这份 PDF 正在另一个标签页翻译。');
        chrome.storage.local.onChanged.addListener(onChange);
        try {
          await check();
          if (languages.some(l=>l!==scope.language && current().items.some(m=>m.translation && m.group===translationGroup(l)))) {
            throw new Error('这份 PDF 已有其他语言的译文，本次翻译未启动。');
          }
          setResume(scope);
          try { localStorage.setItem(key,JSON.stringify(scope)); } catch { /* 续译仍以阅读层为准。 */ }
          show();
          const result=await translatePdf({book,...scope,first:page,settings,signal,source:ticket.original ?? location.href,layer:current,save,check,
            progress:p=>{
              progress=p;
              setStatus({phase:'running',progress:p,message:`正在翻译第 ${p.page} 页 · 已处理 ${p.processed}/${p.total} 页 · 已保存 ${p.saved} 条`});
            }});
          try { localStorage.removeItem(key); } catch { /* 本次已结束。 */ }
          setResume(undefined);
          const label=scope.only ? `第 ${scope.only} 页` : `已检查 ${result.total} 页`;
          setStatus({phase:'done',progress:result,message:label+' · '+summary(result)});
        } finally { chrome.storage.local.onChanged.removeListener(onChange); }
      });
    } catch (error) {
      const stopped=signal.aborted && signal.reason?.name==='AbortError';
      const reason=stopped ? '已停止翻译' : errorMessage(signal.aborted ? signal.reason : error);
      const detail=progress ? `第 ${progress.page} 页 · ${reason} 本次已保存 ${progress.saved} 条。` : reason;
      setStatus({phase:stopped?'stopped':'error',message:detail,progress});
    } finally { job.current=null; }
  }
  return {status,running,modelName,language:stored ?? language,locked:!!stored,setLanguage,resume,
    start,stop:()=>job.current?.abort(),dismiss:()=>setStatus(undefined)};
}
