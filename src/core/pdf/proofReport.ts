import type { Settings } from '@/shared/types';
import { resolveModel } from '@/shared/settings';

// 只在当前阅读器内存里查看。不把回复写入阅读层、历史记录或排版缓存。
export interface Decision {
  title:string;
  before?:string;
  after?:string;
  reason?:string;
}
export interface ProofReport {
  page:number;
  sheet:boolean;
  reply:string;
  decisions:Decision[];
  summary:string;
  failed:boolean;
  more?:number;
}
export type ReportSink=(report:ProofReport)=>void;
export function newReport(page:number,sheet:boolean):ProofReport {
  return {page,sheet,reply:'',decisions:[],summary:'',failed:false};
}

// 只接收模型正文（不含推理、工具参数和 HTTP 错误体），渲染时仍按纯文本处理。
export function reportResult(sink:ReportSink|undefined,settings:Settings,report:ProofReport) {
  if (!sink) return;
  const provider=resolveModel(settings)?.provider;
  const keys=[provider?.apiKey?.trim()];
  try {
    for (const v of Object.values(JSON.parse(provider?.headers || '{}'))) {
      if (typeof v==='string' && v.trim()) keys.push(v.trim());
    }
  } catch { /* 自定义请求头解析失败时，仅使用已收集的值脱敏。 */ }
  function clean(raw:string,max=48000) {
    let text=raw.replace(/[\p{Bidi_Control}\u0000-\u0008\u000b-\u001f\u007f]/gu,'');
    for (const s of keys) if (s) text=text.replaceAll(s,'\u0000');
    text=text.replaceAll('\u0000','[已隐藏]');
    text=text.replace(/(?:Bearer\s+|sk-)[\w.~+/=-]{6,}|(?:file|chrome-extension|https?|blob):\/\/[^\s"'<>]+|(?:[A-Za-z]:[\\/]|\/(?:Users|home)\/|\\\\[\w.-]+\\)[^\s"'<>]+|data:image\/[^\s"'<>]+/gi,'[已隐藏]');
    return text.length>max?text.slice(0,max)+'…（只显示前段）':text;
  }
  const decisions=report.decisions.slice(0,80).map(d=>({title:clean(d.title,160),reason:d.reason && clean(d.reason,300),
    before:d.before && clean(d.before,650),after:d.after && clean(d.after,650)}));
  sink({...report,reply:clean(report.reply),summary:clean(report.summary,350),decisions,more:report.decisions.length-decisions.length});
}
