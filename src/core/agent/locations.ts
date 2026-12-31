import { marked, type Token } from 'marked';
import { decodeHTMLStrict } from 'entities';
import { pageAccess } from '@/core/browser/pageAccess';
import { isPdfTab } from '@/core/pdf/address';
import { rememberTab } from '@/core/browser/tabIndex';
import { locationText } from '@/shared/locationText';
import type { ToolContext } from '@/core/tools/types';
import { safeJsonParse } from '@/core/util/text';
import type { ChatMessage, Round, TabRef, TextLocation } from '@/shared/types';
import type { ToolHistory } from './digest';
import { receiptPage, receiptPdf } from './receipts';

// 加粗仍是普通 Markdown。只给纯文字增加交互，公式、源码、链接有自己的行为。
export function locationQuery(tokens: Token[] = []) {
  let text = '';
  for (const t of tokens) {
    if (t.type === 'escape') text += t.text;
    else if (t.type === 'text' && !t.tokens) text += decodeHTMLStrict(t.text);
    else return;
  }
  text = text.trim();
  if (text.length > 240 || /[\r\n\p{Cc}\p{Bidi_Control}]/u.test(text)) return;
  if (/^(?:“.*”|「.*」|『.*』|‘.*’|".*")$/u.test(text)) text = text.slice(1, -1).trim();
  if (text.length >= 2 && /[\p{L}\p{N}]/u.test(text)) return text;
}

function needles(text: string) {
  const result = new Set<string>();
  if (/\*\*|__/.test(text)) marked.walkTokens(marked.lexer(text), t => {
    if (result.size >= 40 || t.type !== 'strong') return;
    const query = locationQuery(t.tokens);
    if (query) result.add(query);
  });
  return result;
}

// 按段匹配原文，忽略行内 Markdown。
function readable(text: string) {
  return text.replace(/\[([^\]\n]{1,500})\]\([^\n)]{1,2048}\)/g, '$1').replace(/\*\*|__|`/g, '')
    .split(/\n\s*\n/).map(locationText).join('\n');
}

interface Reading {
  matches?: { sourceId: string; snippet: string }[];
  text?: string;
  preview?: string;
  headings?: { text: string }[];
  anchors?: { preview: string }[];
}

/** 定位目标取自实际读过的原文和页码。 */
export async function answerLocations(rounds: Round[], ctx: ToolContext, question: ChatMessage, prior: ToolHistory) {
  const last = rounds.at(-1)!;
  const queries = needles(last.text);
  if (!queries.size) return;
  const tabs = new Map([...ctx.contextTabs, ...ctx.discoveredTabs.values()].map(tab => [tab.tabId, tab]));
  const matches = [...queries].map(query => ({ query, key: locationText(query), number: Number(/^第\s*(\d+)\s*页$/.exec(query)?.[1]),
    pages: new Set<TabRef | string>(), pdf:new Map<TabRef | string,NonNullable<TextLocation['pdf']>>() }));
  function pdfEvidence(id:number | string, page:number, row:{text:string; key:string; block?:string}) {
    const source = typeof id === 'number' ? tabs.get(id) : id;
    if (!source || (typeof source !== 'string' && source.windowId == null)) return;
    const body = readable(row.text);
    for (const target of matches) {
      if (Number.isNaN(target.number) ? !body.includes(target.key) : target.number !== page) continue;
      const old = target.pdf.get(source);
      target.pages.add(source);
      if (!old || (page === old.page && row.block && !old.block)) target.pdf.set(source,{page,block:row.block,key:row.key});
    }
  }
  for (const [id,pages] of ctx.pdfSeen ?? []) {
    for (const [page,rows] of pages) for (const row of rows) pdfEvidence(id,page,row);
  }
  function match(id: number | undefined, text?: string) {
    if (id == null || !text) return;
    const tab = tabs.get(id);
    if (!tab || tab.windowId == null || (!tab.url && !tab.urlKey)) return;
    const body = readable(text);
    for (const { key, pages } of matches) if (body.includes(key)) pages.add(tab);
  }
  if (!question.pageText?.viaUrl) match(ctx.activeTabId, question.pageText?.text);
  for (const rows of prior.values()) for (const row of rows) {
    const id = receiptPage.get(row);
    if (id == null) continue;
    const evidence = receiptPdf.get(row);
    if (evidence) for (const part of evidence) pdfEvidence(id,part.page,part);
    else if (!isPdfTab(tabs.get(id))) match(id,row.结果);
  }
  function from(source?: string, text?: string) {
    const code = source && /^tab:(\d+)(?::full)?$/.exec(source);
    if (!code || !text) return;
    const id = Number(code[1]);
    const doc = ctx.sources.get(source);
    if (doc?.kind === 'tab' && !doc.meta.viaUrl && !doc.meta.type && doc.url === tabs.get(id)?.url) match(id, text);
  }
  for (const round of rounds) for (const call of round.toolCalls) {
    if (call.status !== 'done' || call.transient || call.ui?.kind !== 'page' || !call.resultText) continue;
    const { source } = call.ui;
    if (call.name === 'get_selection' && source && /^tab:\d+$/.test(source)) {
      const selected = safeJsonParse<Reading>(call.resultText);
      match(Number(source.slice(4)), selected?.text);
    } else if (call.name === 'read_content') {
      const start = call.resultText.indexOf('\n');
      if (start >= 0) from(source, call.resultText.slice(start + 1));
    } else if (call.name === 'get_outline') {
      const data = safeJsonParse<Reading>(call.resultText);
      from(source, data?.text ?? data?.preview);
      for (const h of data?.headings ?? []) from(source, h.text);
      for (const a of data?.anchors ?? []) from(source, a.preview);
    } else if (call.name === 'search_content') {
      for (const hit of safeJsonParse<Reading>(call.resultText)?.matches ?? []) from(hit.sourceId, hit.snippet);
    }
  }
  const locations: TextLocation[] = [];
  const saved = new Map<number, TabRef>();
  for (const { query, pages, pdf } of matches) {
    // 多个已读标签含有相同引文时不猜测来源；同页多处由连续点击依次查看。
    if (pages.size !== 1) continue;
    const [tab] = pages;
    const target = pdf.get(tab);
    if (typeof tab === 'string') {
      const file = ctx.attachments.find(f => f.id === tab);
      if (file && target) locations.push({query,file:{id:file.id,name:file.name},pdf:target});
      continue;
    }
    if (!target && tab.url && (isPdfTab(tab) || pageAccess(tab.url).kind !== 'page')) continue;
    const ref = saved.get(tab.tabId) ?? (tab.url ? await rememberTab(tab) : tab);
    saved.set(tab.tabId, ref);
    locations.push({ query, tab: ref, ...(target && {pdf:target}) });
  }
  if (locations.length) return locations;
}
