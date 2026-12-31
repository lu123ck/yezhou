// HTML → Markdown（网页正文、抓取的网址都会转成 Markdown 交给模型，保留标题/列表/表格结构）
// 本文件会打包进注入网页的脚本，无 chrome.* 或界面依赖。
import TurndownService from 'turndown';
// @ts-expect-error 该插件没有类型声明
import { gfm } from 'turndown-plugin-gfm';

export interface Heading {
  level: number;
  text: string;
  offset: number;
}

export interface MarkdownOptions {
  keepLinks: boolean;
}

function cellText(cell: Element): string {
  return (cell.textContent || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
}

function tableToMarkdown(table: Element): string {
  const rows = Array.from(table.querySelectorAll('tr')).filter((tr) => tr.closest('table') === table);
  if (!rows.length) return '';
  const grid = rows.slice(0, 300).map((tr) => Array.from(tr.children).filter((c) => /^(TD|TH)$/.test(c.tagName)).map(cellText));
  const width = Math.max(...grid.map((r) => r.length));
  if (!width) return '';
  // 只有一列的“表格”多半是排版用的，直接当段落输出
  if (width === 1) return grid.map((r) => r[0]).filter(Boolean).join('\n\n');
  const norm = grid.map((r) => [...r, ...Array(width - r.length).fill('')]);
  const [head, ...body] = norm;
  const lines = [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...body.map((r) => `| ${r.join(' | ')} |`)];
  if (rows.length > 300) lines.push(`\n（表格共 ${rows.length} 行，仅保留前 300 行）`);
  return lines.join('\n');
}

export function createTurndown(opts: MarkdownOptions): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    hr: '---',
  });
  td.use(gfm);
  td.remove(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'form', 'button', 'select', 'input', 'textarea', 'svg', 'canvas'] as any);

  td.addRule('aisp-table', {
    filter: ['table'],
    replacement: (_content, node) => `\n\n${tableToMarkdown(node as Element)}\n\n`,
  });

  td.addRule('aisp-image', {
    filter: ['img'],
    replacement: (_content, node) => {
      const el = node as HTMLImageElement;
      const alt = (el.getAttribute('alt') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
      return alt ? `[图片：${alt}]` : '';
    },
  });

  td.addRule('aisp-link', {
    filter: (node) => node.nodeName === 'A' && !!(node as HTMLAnchorElement).getAttribute('href'),
    replacement: (content, node) => {
      const text = content.replace(/\s+/g, ' ').trim();
      if (!text) return '';
      const href = (node as HTMLAnchorElement).href || (node as HTMLAnchorElement).getAttribute('href') || '';
      if (!opts.keepLinks || !/^https?:/i.test(href) || href.length > 300) return text;
      if (text === href) return `<${href}>`;
      return `[${text}](${href})`;
    },
  });

  td.addRule('aisp-pre', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const code = el.querySelector('code');
      const cls = `${code?.className || ''} ${el.className || ''}`;
      const lang = /(?:language|lang)-([\w#+-]+)/.exec(cls)?.[1] || '';
      const text = (code || el).textContent || '';
      return `\n\n\`\`\`${lang}\n${text.replace(/\n+$/, '')}\n\`\`\`\n\n`;
    },
  });

  return td;
}

export function cleanMarkdown(md: string): string {
  return md
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
}

export function htmlToMarkdown(input: string | Node, opts: MarkdownOptions): string {
  const td = createTurndown(opts);
  return cleanMarkdown(td.turndown(input as any));
}

/** 从 Markdown 文本中找出标题及其字符位置（忽略代码块里的 #） */
export function headingsFromMarkdown(md: string, max = 400): Heading[] {
  const out: Heading[] = [];
  let offset = 0;
  let inFence = false;
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    else if (!inFence) {
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) {
        out.push({ level: m[1].length, text: m[2].slice(0, 120), offset });
        if (out.length >= max) break;
      }
    }
    offset += line.length + 1;
  }
  return out;
}
