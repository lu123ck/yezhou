import { useLayoutEffect, useRef } from 'react';
import { RotateCcw, Square, X } from 'lucide-react';
import { IconButton } from '@/app/components/ui';
import { useRefineModel, type RefinementControl } from './useRefinement';
import { hasChanges } from '@/core/pdf/refinePlan';

type Props = { refinement:RefinementControl; page:number; pages:number; sheet:boolean; translating:boolean; close:()=>void; show:()=>void };

export function RefineControls({refinement,page,pages,sheet,translating,close,show}:Props) {
  const {settings,modelName,vision,screenshotOff,notice}=useRefineModel();
  const {edits,proofs,translated,loaded,running,status}=refinement;
  const busy=running || status?.phase==='clearing';
  const disabled=!settings || !!notice || !loaded || busy || sheet && (translating || !refinement.sheetReady);
  const total=sheet?translated.size:pages;
  const records=sheet?proofs:edits;
  const recent=refinement.reports.find(r=>r.page===page && r.sheet===sheet) ?? refinement.reports.find(r=>r.sheet===sheet) ?? refinement.reports[0];
  const complete=records.size===total;
  const current=sheet?!!proofs.get(page)?.changes.length:hasChanges(edits.get(page));
  const adjusted=sheet?Array.from(proofs.values()).filter(p=>p.changes.length).length:Array.from(edits.values()).filter(hasChanges).length;
  function start(only?:number) {
    if (!settings || disabled) return;
    close();
    void refinement.start(page,only,settings,show,sheet);
  }
  return <>
    <div className="refine-info">
      主模型：<strong data-refine-model="">{modelName || (notice ? '读取失败' : '读取中…')}</strong>
      {sheet ? <>
        <p>校订译文，调整短标题对齐方式。图表和独立公式保留原位，行内公式随译文换行。可恢复初译。</p>
        <p>{vision?'':'纯文本模式。'}{screenshotOff?'截图已关闭。':''}开始精排后，模型服务会收到所选页的原文、译文和位置信息{vision && '，每页最多附两张整页缩略图（原页和译稿）'}。全书精排还会按需发送相邻已译页的首尾句。资料可能含敏感信息，服务可能收费。笔记、文件路径和 PDF 文件留在本机。</p>
        {translating && <p role="status">翻译完成或停止后即可精排。</p>}
      </> : <>
        <p className="refine-purpose">这里只调整原文排版。{translated.size?'切到「对照」可精排译文。':'要翻译，点「翻译全文」或旁边的下拉箭头。'}</p>
        <p>{vision ? '整理原文网页的标题、段落和阅读顺序。逐个核对公式，未转写的保留原式。'
          : `${screenshotOff?'截图已关闭。':''}纯文本模式整理原文网页的标题、段落和阅读顺序，公式保留原样。`}</p>
        <p>开始排版后，模型服务会收到原文片段、版面信息{vision && '和每页一张整页缩略图'}，服务可能收费。{vision && '缩略图可能含敏感信息。'}译文、笔记、PDF 文件及路径留在本机。</p>
      </>}
      {notice && <p role="alert">{notice}</p>}
    </div>
    {recent && <button data-action="proof-recent" onClick={()=>{close();refinement.setReview(recent);}}>
      查看上次结果<small>{recent.sheet?'译文':'原文'} · 第 {recent.page} 页 · 本机查看</small>
    </button>}
    {running ? <button className="pdf-scope" data-refine-scope="stop" onClick={()=>{refinement.stop();close();}}>停止精排<small>保留已保存的结果</small></button> : <>
      <button className="pdf-scope" data-refine-scope="current" disabled={disabled || sheet && !translated.has(page)} onClick={()=>start(page)}>
        {records.has(page) || recent?.page===page && recent.sheet===sheet?'重新':''}{sheet?'精排本页译文':'排版本页原文'}<small>第 {page} 页{sheet && !translated.has(page)?' · 暂无可定位译文':records.has(page) && (current?' · 已调整':' · 未调整')}</small>
      </button>
      <button className="pdf-scope" data-refine-scope="all" disabled={disabled || complete} onClick={()=>start()}>
        {complete?(sheet?'已校对现有译文':'全书原文已校对'):`${records.size?'继续':''}${sheet?'精排全书译文':'排版全书原文'}`}
        <small>{records.size ? `已校对 ${records.size}/${total} 页 · 调整 ${adjusted} 页` : `${sheet?'已译':'共'} ${total} 页 · 本页优先`}</small>
      </button>
      {!!records.size && <>
        {!complete && <p className="refine-hint">全书精排优先处理本页，跳过已保存的页面。</p>}
        <button className="pdf-scope" data-action="refine-clear" disabled={busy} onClick={()=>{close();void refinement.clear(sheet);}}>
          <span><RotateCcw/>{sheet?'恢复精排前译文':'恢复本地排版'}</span><small>清除本书 {records.size} 页校对记录</small>
        </button>
      </>}
    </>}
  </>;
}

function Review({refinement}:{refinement:RefinementControl}) {
  const {review,reports,setReview}=refinement;
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const el=dialog.current!;el.showModal();
    return ()=>el.close();
  },[]);
  useLayoutEffect(()=>{dialog.current!.scrollTop=0;},[review]);
  if (!review) return null;
  const close=()=>setReview(undefined);
  return <dialog ref={dialog} className="proof-review" aria-labelledby="proof-title" onCancel={e=>{e.preventDefault();close();}}
    onClick={e=>{if (e.target===dialog.current) close();}}>
    <header>
      <h2 id="proof-title">第 {review.page} 页 · {review.sheet?'译文精排':'原文排版'}</h2>
      {reports.length>1 && <select aria-label="最近的校对结果" value={reports.indexOf(review)} onChange={e=>setReview(reports[+e.target.value])}>
        {reports.map((r,i)=><option value={i} key={i}>{r.sheet?'译文':'原文'} · 第 {r.page} 页{r.failed?'（未保存）':r.decisions.some(d=>d.reason)?'（部分建议未采用）':''}</option>)}
      </select>}
      <IconButton title="关闭结果" onClick={close}><X/></IconButton>
    </header>
    <div className="proof-content" key={`${review.page}:${review.sheet}`}>
      <p className="proof-summary">{review.summary}</p>
      {review.decisions.map(({title,before,after,reason},i)=><section key={i} data-rejected={!!reason || review.failed}>
        <small>{reason?'未采用':review.failed?'未保存':'已采用'} · <bdi>{title}</bdi></small>
        {before && <p className="proof-old">{review.sheet?'修改前':'原文'}：<bdi>{before}</bdi></p>}
        {after && <p className="proof-new">{reason || review.failed?'建议':'修改后'}：<bdi>{after}</bdi></p>}
        {reason && <p>{reason}</p>}
      </section>)}
      {!!review.more && <p>另有 {review.more} 条明细，见下方回复。</p>}
      {review.reply && <details open={review.failed && !review.decisions.length}>
        <summary>模型回复（仅文本）</summary><pre dir="auto">{review.reply}</pre>
      </details>}
      <p className="proof-foot">本机暂存最近 24 份校对结果，刷新或关闭阅读器后清除模型回复。</p>
    </div>
  </dialog>;
}

export function RefineStatus({refinement}:{refinement:RefinementControl}) {
  const {status,running,stop,dismiss,review,setReview}=refinement;
  return <>
    {status && <div className="pdf-translation-status" data-refine-status={status.phase}>
      {running && status.progress && <progress aria-label="精排已处理页数" value={status.progress.processed} max={status.progress.total}/>}
      <span role={status.phase==='error'?'alert':'status'}>{status.message}</span>
      {status.result && <button data-action="proof-view" onClick={()=>setReview(status.result)}>查看结果</button>}
      {running ? <button data-action="refine-stop" title="停止精排，保留已保存的结果" onClick={stop}><Square fill="currentColor"/>停止精排</button>
        : status.phase!=='clearing' && <IconButton title="关闭精排提示" onClick={dismiss}><X/></IconButton>}
    </div>}
    {review && <Review refinement={refinement}/>}
  </>;
}
