import type { PdfBlock } from './document';

export interface PdfSentence {
  id: string;
  /** 在 block.text 上的 UTF-16 区间，左闭右开；text 是合并断行后的显示文本。 */
  start: number;
  end: number;
  text: string;
  reliable: boolean;
}

const maxLength = 1000;
const endMarks = /[.．?!。！？｡…]+[”’"'」』》】）)\]]*/gu;
const abbreviation = /\b(?:e\.g|i\.e|cf|vs|figs?|eqs?|refs?|secs?|chap|vol|nos?|pp?|dr|mr|mrs|ms|prof|approx|incl|resp)\.$/i;

// 只看点号附近的有限上下文。数字、缩写和人名首字母不因换行被切成独立一句。
function internalPeriod(text: string, at: number) {
  const before = text.slice(Math.max(0, at - 24), at + 1);
  const after = text.slice(at + 1, at + 25);
  if (/\d[.．]$/.test(before) && /^\d/.test(after)) return true;
  if (/^[,;:，；：。！？]/.test(after) || abbreviation.test(before)) return true;
  if (/\b(?:et\s+al|etc)\.$/i.test(before) || /\b(?:[A-Za-z]\.){2,}$/.test(before)) return !/^\s+[A-Z]/.test(after);
  if (/\b[A-Za-z]\.$/.test(before) && /^[A-Za-z]\./.test(after)) return true;
  if (/\b[A-Z]\.$/.test(before) && /^\s+[A-Z][a-z]/.test(after) && !/\b[a-z]+\s+[A-Z]\.$/.test(before)) return true;
  return /^[a-z]/.test(after) && /[A-Za-z]\.$/.test(before);
}

export function joined(text: string) {
  return text.replace(/(\p{L})[-‐­][ \t]*\r?\n[ \t]*(?=\p{Ll})/gu, '$1')
    .replace(/­/g, '')
    .replace(/([\p{Script=Han}，、；：])\r?\n(?=\p{Script=Han})/gu, '$1')
    .replace(/\r?\n[ \t]*/g, ' ');
}

function prose(text: string) {
  if (text.length > maxLength || /\t|\n\s*\n|(?:^|\n)\s*[•▪●]|\|.*\||\.{3}|…/u.test(text)) return false;
  // 有行内公式位置时这里只看公式以外的正文。无位置的纯算式和数值表宁可按段处理。
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const symbols = text.match(/[\d=+−×÷∑∫√≥≤≈^_{}]/gu)?.length ?? 0;
  const han = /\p{Script=Han}/u.test(text);
  if (letters < (han ? 1 : 2) || symbols > letters*(han ? 2 : 1) || abbreviation.test(text) || /\\(?:frac|sum|int|begin)\b/u.test(text)) return false;
  return !/[=+−×÷∑∫√≥≤≈^_{}]/u.test(text) || /\p{L}{3,}\s+\p{L}|\p{Script=Han}{2,}/u.test(text);
}

function split(id: string, text: string, math?: PdfBlock['math'], targetsOnly = false): PdfSentence[] {
  // 等长掩码保留原文偏移，句界和正文判定只用行内公式以外的文字。
  let scan = text;
  if (math?.length) {
    const parts: string[] = [];
    let from = 0;
    for (const {start,end} of math) {
      if (start < from || end <= start || end > text.length) continue;
      parts.push(text.slice(from,start), '◊'.repeat(end-start));
      from = end;
    }
    scan = parts.join('') + text.slice(from);
  }
  const out: PdfSentence[] = [];
  const table = text.includes('\t');
  let cursor = 0;
  function add(to: number, complete: boolean) {
    const raw = text.slice(cursor,to).trim();
    if (raw) {
      const start = text.indexOf(raw,cursor), end = start + raw.length;
      const body = scan.slice(start,end);
      const usable = !table && prose(body);
      const continuation = !out.length && /^\p{Ll}/u.test(body);
      out.push({id:`${id}s${out.length+1}`,start,end,text:joined(raw),reliable:usable && complete && !continuation});
    }
    cursor = to;
  }
  for (const hit of scan.matchAll(endMarks)) {
    const at = hit.index!, end = at + hit[0].length;
    if ((hit[0] === '.' || hit[0] === '．') && end < scan.length && internalPeriod(scan,at)) continue;
    if (/^(?:\.{2,}|…)/.test(hit[0]) && /^\s*[,，;；]/.test(scan.slice(end,end+24))) continue;
    // 紧跟句末的脚注号随本句保留。
    const footnote = /^(?:\d{1,2}|[⁰¹²³⁴⁵⁶⁷⁸⁹]{1,3})(?=\s+[A-Z\p{Script=Han}])/u.exec(scan.slice(end,end+14));
    add(end+(footnote?.[0].length ?? 0), true);
  }
  add(text.length, false);
  if (targetsOnly && !out.some(s => s.reliable)) return [];
  return out;
}

/** 包含不完整的首尾片段；只有 reliable 的句子能用于联动。 */
export function sentencesFor(block: PdfBlock): PdfSentence[] {
  return split(block.id,block.text,block.math);
}

/** 同段有完整句时，允许按原 id 译完其余片段；整段无可靠句（如表格）则按段处理。 */
export function sentenceTargets(block: PdfBlock): PdfSentence[] {
  return split(block.id,block.text,block.math,true);
}

/** 旧译文按可靠的单句边界对齐，排除片段、表格和多句。 */
export function singleSentence(text: string): boolean {
  if (!text || text.length > maxLength) return false;
  const parts = split('',text);
  return parts.length === 1 && parts[0].reliable;
}
