import { openPdf } from '@/core/pdf/document';

export interface ParsedPdf {
  text: string;
  title?: string;
  pages: number;
  parsedPages: number;
  scanned: boolean;
  pageStarts: number[];
}

/** 普通附件沿用原有的按页 Markdown、页数提示和扫描件判定；不输出本机 key。 */
export async function parsePdf(data: ArrayBuffer, maxPages = 500): Promise<ParsedPdf> {
  const book = await openPdf(data);
  try {
    const { pages, title } = book;
    const parts: string[] = [], pageStarts: number[] = [];
    let chars = 0, offset = 0;
    for (let i = 1; i <= Math.min(pages, maxPages); i++) {
      const page = await book.page(i).catch(error => {
        if (error instanceof RangeError) return undefined;
        throw error;
      });
      const text = page?.blocks.map(block => block.text).join('\n').trim() ?? '';
      if (chars + text.length > 4_000_000) break;
      chars += text.length;
      const part = `## 第 ${i} 页\n\n${text || (page ? '（本页没有可提取的文字）' : '（本页文字层过大）')}`;
      pageStarts.push(offset);
      parts.push(part);
      offset += part.length + 2;
    }
    const parsedPages = parts.length;
    if (pages > parsedPages) parts.push(`（共 ${pages} 页，仅解析了前 ${parsedPages} 页）`);
    return { text: parts.join('\n\n'), title, pages, parsedPages, pageStarts, scanned: chars < parsedPages * 20 };
  } finally {
    book.close();
  }
}
