import { Marked, type Token, type Tokens } from 'marked';
import { decodeHTMLStrict } from 'entities';
import { mathExtensions } from './math';

const markdown = new Marked({ gfm: true, breaks: true, extensions: mathExtensions });
export const parseMessage = (text: string) => markdown.lexer(text);

// Markdown 允许省略末尾围栏，流式预览则等围栏闭合后再显示。
export function isClosedFence(raw: string) {
  const start = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
  const end = /\n {0,3}(`{3,}|~{3,})[\t ]*\n*$/.exec(raw)?.[1];
  return !!(start && end && end.startsWith(start));
}

export function previewKind(language: string, source: string) {
  if (/^(mermaid|mmd)$/i.test(language)) return 'mermaid';
  if (/^(html?|svg)$/i.test(language)) return /^svg$/i.test(language) ? 'svg' : 'html';
  if (!language || language === 'xml') {
    if (/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(source)) return 'html';
    if (/^\s*<svg\b/i.test(source)) return 'svg';
  }
}

// 独立返回的 HTML 和 SVG 可预览，行文中的 HTML 示例按字面文本显示。
export function standalonePreview(text: string) {
  if (/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(text) && /<\/html>\s*$/i.test(text)) return 'html';
  if (/^\s*<svg\b/i.test(text) && /<\/svg>\s*$/i.test(text)) return 'svg';
  const fragment = /^\s*<(article|main|section|div|table|body|header|style)\b/i.exec(text);
  if (fragment && /<\/(?:article|main|section|div|table|body|header)>\s*$/i.test(text)) return 'html';
}

export function linkTarget(href: string) {
  if (!/^https?:\/\//i.test(href) || /[\u0000-\u001f\u007f]/.test(href)) return;
  try {
    const url = new URL(href);
    if (!url.username && !url.password) return url.href;
  } catch { /* 保留链接文字 */ }
}

export function visibleText(tokens: Token[]): string {
  return tokens.map(t => {
    if (t.type === 'text' && !t.tokens) return decodeHTMLStrict(t.text);
    if (t.type === 'br' || (t.type === 'html' && /^<br\s*\/?>$/i.test(t.raw))) return ' ';
    if (t.type === 'codespan' || t.type === 'escape') return t.text;
    if ('tokens' in t && t.tokens) return visibleText(t.tokens);
    return t.raw;
  }).join('');
}

// 输出可直接粘贴到电子表格的制表符文本，公式保留 TeX 源码，不复制排版产生的隐藏文字。
export function tableText(table: Tokens.Table) {
  return [table.header, ...table.rows].map(row => row.map(cell => {
    const value = visibleText(cell.tokens).replace(/[\t\r\n]+/g, ' ');
    if (/^\s*[=+@\-]/.test(value) && !/^\s*[+\-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?\s*$/i.test(value)) return `'${value}`;
    return value;
  }).join('\t')).join('\n');
}
