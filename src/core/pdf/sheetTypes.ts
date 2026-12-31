import type { PdfMark } from './types';
import { singleSentence } from './sentences';

// 校订稿是阅读层的可撤销投影。模型使用段句号，在本机匹配持久 id。
export type SheetAlign='left'|'center'|'right';
export interface SheetChange { id:string; translation?:string; align?:SheetAlign }
export interface SheetProof { page:number; basis:string; changes:SheetChange[] }
export type SheetProofs=ReadonlyMap<number,SheetProof>;
export interface PrintedMark extends PdfMark { printAlign?:SheetAlign }

const address=/(?:https?:\/\/|[a-z]:[\\/]|(?:file|chrome-extension|blob):|data:[^,;]{0,80}[;,]|:\/\/|www\.|\\\\[^\\]+\\|\/(?:home|Users)\/)/i;
export const privateText=(s:string)=>address.test(s.replace(/\s+/g,''));

// 文件路径、网址可能被 PDF 文字层分成多个块。把拼合后命中的前缀映射回全部相关行。
export function privateParts<T>(items:T[],text:(item:T)=>string) {
  const hidden=new Set<T>(),pieces=items.map(item=>text(item).replace(/\s+/g,''));
  const combined=pieces.join('');
  const matches=combined.matchAll(new RegExp(address,'ig'));
  let hit=matches.next(),end=0,through=-1;
  for (const [i,piece] of pieces.entries()) {
    const start=end;end+=piece.length;
    while (!hit.done && hit.value.index!<end) {
      through=hit.value.index!+hit.value[0].length;
      hit=matches.next();
    }
    if (through<start) continue;
    hidden.add(items[i]);
    if (/[\\/:?&=_%]$/.test(piece)) through=Math.max(through,end);
  }
  return hidden;
}

// 保留数值、单位和限定词的顺序。仅比较「有无否定或限定」会放过至少→至多、上限→下限。
const symbols=/\{\{\d+\}\}|\[[\d,;\s–-]+\]|[+-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?|[≥≤≈≠±×÷=<>%‰]|\b[A-Z]{2,}\b|[α-ωΑ-Ω]|(?<![a-zA-Z])[a-zA-Z]+(?=\d)/u;
const metric=/°\s*[CF]?|(?<![A-Za-z])(?:[kMGTmμnp]?(?:Hz|Pa|V|W|J|N|A|F|mol|g|s|L|l|m|B|bps)|cm|h|min|K|dB|rpm|eV)(?:[23]|\^[-+]?\d+)?(?![A-Za-z])/u;
const units=/(?:平方|立方)?(?:千米|公里|厘米|毫米|微米|纳米|米)|千克|公斤|毫克|微克|克|毫升|摄氏度|华氏度|百分点|千瓦|毫秒|分钟|小时|秒|(?<=\d)\s*(?:年|月|天|元|人|次|倍|吨|升|瓦)/u;
const limits=/不(?:超过|低于|高于|大于|小于|少于|多于)|超过|低于|高于|大于|小于|上限|下限|仅|只有|只限|至少|至多|大约|约为|可能|没有|未|无|不|并非|禁止|不得|否认|[勿非]/u;
const english=/\b(?:no|not|none|never|neither|nor|without|cannot|only|approximately|at least|at most|less than|more than|greater than|up to|may|might|(?:milli)?seconds?|minutes?|hours?|days?|(?:kilo|milli)?grams?|(?:kilo|centi|milli)?met(?:er|re)s?)\b|n't\b/gi;
const factsPattern=new RegExp([symbols,metric,units,limits].map(r=>r.source).join('|'),'gu');
function facts(s:string) {
  const value=s.normalize('NFKC').replace(/−/g,'-');
  const fixed=(value.match(factsPattern) ?? []).join('|').replace(/\s/g,'');
  return [fixed,(value.match(english) ?? []).join('|').toLowerCase()];
}

// 判定与说明共用同一套规则。只指出首个变化，不把未核对的建议当成纠错。
export function revisionIssue(previous:string,next:string) {
  if (!next.trim() || /[\r\n]/.test(previous)) return '译文为空或原句跨行';
  if (/[\p{Cc}\p{Bidi_Control}<>{}]/u.test(next.replace(/\{\{\d+\}\}/g,'')) || privateText(next)) return '含链接、路径、特殊控制符或标记';
  if (next.length>Math.min(32000,previous.length*1.45+8) || next.length<previous.length*.56) return '建议与现译的长度相差过大';
  if ((previous.match(/\{\{\d+\}\}/g) ?? []).join()!==(next.match(/\{\{\d+\}\}/g) ?? []).join()) return '公式占位的数量、编号或顺序改变了';
  const before=facts(previous),after=facts(next);
  for (const [i,part] of before.entries()) {
    if (part===after[i]) continue;
    const a=part.split('|'),b=after[i].split('|');
    let j=0;
    while (a[j]===b[j]) j++;
    const old=a[j],proposed=b[j];
    if (old?.length>36 || proposed?.length>36) return '数值、引文或符号与现译不一致';
    if (!old) return `建议新增了「${proposed}」`;
    if (!proposed) return `建议删掉了「${old}」`;
    if (/^[+\-]?\d/.test(old) && /^[+\-]?\d/.test(proposed)) return `建议将数值从 ${old} 改为 ${proposed}`;
    return `建议将「${old}」改为「${proposed}」`;
  }
  const plain=(s:string)=>s.replace(/\{\{\d+\}\}/g,'式');
  if (singleSentence(plain(previous)) && !singleSentence(plain(next))) return '建议改变了原句的边界';
  const end=/[.!?。！？]["'”’）)\]]*$/u;
  if (!end.test(previous) && end.test(next)) return '未完的短语后多了句末标点';
  if (!/\p{L}/u.test(next) || /\p{Script=Han}/u.test(previous)!==/\p{Script=Han}/u.test(next)) return '译文缺少文字或文字种类改变了';
}
export function safeRevision(previous:string,next:string):boolean {
  return !revisionIssue(previous,next);
}
