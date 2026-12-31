// 统一的文档解析入口：根据 MIME / 扩展名 / 文件头判断类型，输出 Markdown 文本
import { Readability } from '@mozilla/readability';
import { cleanMarkdown, htmlToMarkdown } from '@/core/content/markdown';
import { prepareArticle, PRIVATE_INPUT } from '@/core/content/semantics';
import { detectOfficeType, parseDocx, parsePptx, parseXlsx } from './office';
import { isZip, readZipEntries } from './zip';

export interface ParsedDocument {
  title: string;
  text: string;
  /** 同一份静态网页的整页文本，不必为关键词检索再次请求。 */
  fullText?: string;
  /** 简短的类型说明，例如 “PDF · 12 页” */
  summary: string;
  kind: 'html' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'text' | 'image';
  meta: Record<string, unknown>;
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|yaml|yml|log|ini|toml|conf|cfg|js|mjs|cjs|ts|tsx|jsx|py|java|go|rs|c|h|cpp|hpp|cs|php|rb|swift|kt|kts|scala|sql|sh|bash|ps1|bat|cmd|vue|svelte|css|scss|less|html?|srt|vtt|tex|r|lua|dart|m|pl|gradle|properties|env)$/i;

export function isProbablyText(name: string, mime: string): boolean {
  return /^text\//.test(mime) || /json|xml|javascript|yaml|csv|x-sh|x-python/.test(mime) || TEXT_EXT.test(name);
}

/** 文本解码：识别 BOM，UTF-8 解码失败时改用 GB18030（国内常见的 CSV/TXT 编码） */
export function decodeText(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

function startsWith(data: ArrayBuffer, sig: string): boolean {
  const bytes = new Uint8Array(data, 0, Math.min(sig.length, data.byteLength));
  return String.fromCharCode(...bytes) === sig;
}

/** 解析抓取到的 HTML：用 Readability 提取正文，失败时退回整页文字 */
export function parseHtml(html: string, url: string, keepLinks = true, includeFull = false): ParsedDocument {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // 扩展的 CSP 禁止插入 <base>，在离线文档内直接补全相对链接。
  doc.querySelectorAll('base').forEach(el => el.remove());
  for (const link of doc.querySelectorAll('a[href]')) {
    try {
      const href = new URL(link.getAttribute('href')!, url);
      if (keepLinks && /^https?:$/.test(href.protocol) && !href.username && !href.password) {
        link.setAttribute('href', href.href);
        continue;
      }
    } catch { /* 无效链接只保留文字 */ }
    link.removeAttribute('href');
  }
  if (includeFull) {
    if (doc.querySelector(`${PRIVATE_INPUT},meta[http-equiv="refresh" i]`)) throw new Error('网址版需要登录或跳转。');
    doc.querySelectorAll('form, [aria-hidden="true"], [inert]').forEach(el => el.remove());
  }
  prepareArticle(doc);
  const pageTitle = (doc.querySelector('title')?.textContent || '').trim();
  const description = doc.querySelector('meta[name="description"], meta[property="og:description"]')?.getAttribute('content') || '';
  let article: ReturnType<Readability['parse']> = null;
  try {
    article = new Readability(doc.cloneNode(true) as Document, { charThreshold: 300 }).parse();
  } catch {
    article = null;
  }
  let text = '';
  let mode = 'article';
  if (article?.content) {
    text = htmlToMarkdown(article.content, { keepLinks });
    if (article.title && !/^#\s/.test(text)) text = `# ${article.title.trim()}\n\n${text}`;
  }
  doc.querySelectorAll('script, style, noscript, template, svg, iframe').forEach((el) => el.remove());
  const bodyText = cleanMarkdown((doc.body?.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n'));
  const body = text.length < 200 && bodyText.length > text.length;
  const fullText = includeFull || body ? (doc.body ? htmlToMarkdown(doc.body, { keepLinks }) : bodyText) : undefined;
  if (body || (includeFull && !text)) {
    mode = 'body';
    text = fullText || '';
  }
  return {
    title: article?.title?.trim() || pageTitle || url,
    text: cleanMarkdown(text),
    ...(includeFull && { fullText }),
    summary: mode === 'article' ? '网页正文' : '网页全文',
    kind: 'html',
    meta: {
      type: 'html',
      mode,
      byline: article?.byline || '',
      siteName: article?.siteName || '',
      description,
      publishedTime: (article as any)?.publishedTime || '',
      lang: article?.lang || doc.documentElement.lang || '',
      htmlLength: html.length,
    },
  };
}

export interface ParseInput {
  data: ArrayBuffer;
  name?: string;
  mime?: string;
  url?: string;
  keepLinks?: boolean;
  includeFull?: boolean;
}

export async function parseDocument(input: ParseInput): Promise<ParsedDocument> {
  const name = input.name || (input.url ? decodeURIComponent(new URL(input.url).pathname.split('/').pop() || '') : '') || '文件';
  const mime = (input.mime || '').toLowerCase().split(';')[0].trim();
  const data = input.data;
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() || '';

  if (mime === 'application/pdf' || ext === 'pdf' || startsWith(data, '%PDF')) {
    const { parsePdf } = await import('./pdf');
    const pdf = await parsePdf(data);
    return {
      title: pdf.title || name,
      text: pdf.text,
      summary: `PDF · ${pdf.pages} 页${pdf.scanned ? ' · 可能是扫描件' : ''}`,
      kind: 'pdf',
      meta: { type: 'pdf', pages: pdf.pages, parsedPages: pdf.parsedPages, scanned: pdf.scanned, pageStarts: pdf.pageStarts,
        truncated: pdf.parsedPages < pdf.pages || undefined },
    };
  }

  if (isZip(data) || /officedocument/.test(mime) || ['docx', 'xlsx', 'pptx'].includes(ext)) {
    const entries = readZipEntries(data);
    const type = detectOfficeType(entries);
    if (type === 'docx') {
      const r = await parseDocx(data);
      return { title: r.title || name, text: r.text, summary: r.summary, kind: 'docx', meta: r.meta };
    }
    if (type === 'xlsx') {
      const r = await parseXlsx(data);
      return { title: name, text: r.text, summary: r.summary, kind: 'xlsx', meta: r.meta };
    }
    if (type === 'pptx') {
      const r = await parsePptx(data);
      return { title: name, text: r.text, summary: r.summary, kind: 'pptx', meta: r.meta };
    }
    throw new Error('当前文件是压缩包。');
  }

  if (['doc', 'xls', 'ppt'].includes(ext)) {
    throw new Error(`旧版 Office 文件（.${ext}），对应的可读格式为 .${ext}x。`);
  }

  if (mime === 'text/html' || mime === 'application/xhtml+xml' || /^(html?|xhtml)$/.test(ext)) {
    return parseHtml(decodeText(data), input.url || 'about:blank', input.keepLinks !== false, input.includeFull);
  }

  if (isProbablyText(name, mime) || !mime || mime === 'application/octet-stream') {
    const text = decodeText(data);
    // 二进制文件被误判为文本时，会出现大量控制字符
    const controlChars = (text.slice(0, 4000).match(/[\u0000-\u0008\u000e-\u001f]/g) || []).length;
    if (controlChars > 40) throw new Error(`未识别文件格式${ext ? `（.${ext}）` : ''}。`);
    const isCode = /\.(js|mjs|ts|tsx|jsx|py|java|go|rs|c|h|cpp|hpp|cs|php|rb|swift|kt|scala|sql|sh|ps1|vue|css|scss|json|yaml|yml|xml|toml)$/i.test(name);
    return {
      title: name,
      text: isCode ? `\`\`\`${ext}\n${text}\n\`\`\`` : text,
      summary: isCode ? `代码文件 · ${ext}` : '文本文件',
      kind: 'text',
      meta: { type: 'text', ext },
    };
  }

  throw new Error(`未识别可读内容（${mime || ext || '未知'}）。`);
}
