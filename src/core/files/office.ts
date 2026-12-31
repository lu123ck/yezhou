// Word / Excel / PowerPoint 文档转 Markdown 文本（不依赖第三方库）
import { readZipEntries, readZipText, type ZipEntry } from './zip';

function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, 'application/xml');
}

function all(root: Element | Document, local: string): Element[] {
  return Array.from(root.getElementsByTagNameNS('*', local));
}

function kids(el: Element, local?: string): Element[] {
  return Array.from(el.children).filter((c) => !local || c.localName === local);
}

function attr(el: Element | null | undefined, local: string): string | null {
  if (!el) return null;
  for (const a of Array.from(el.attributes)) if (a.localName === local) return a.value;
  return null;
}

function relsMap(xml: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!xml) return map;
  for (const rel of all(parseXml(xml), 'Relationship')) {
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (id && target) map.set(id, target);
  }
  return map;
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/');
  parts.pop();
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function mdCell(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
}

function mdTable(rows: string[][]): string {
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (!width || !rows.length) return '';
  const norm = rows.map((r) => [...r.map(mdCell), ...Array(width - r.length).fill('')]);
  const [head, ...body] = norm;
  return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...body.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

export interface ParsedOffice {
  text: string;
  title?: string;
  summary: string;
  meta: Record<string, unknown>;
}

// ---------------- Word ----------------

export async function parseDocx(data: ArrayBuffer): Promise<ParsedOffice> {
  const entries = readZipEntries(data);
  const xml = await readZipText(data, entries, 'word/document.xml');
  if (!xml) throw new Error('Word 文档缺少正文文件 word/document.xml');
  const styles = new Map<string, { name: string; level: number | null }>();
  const stylesXml = await readZipText(data, entries, 'word/styles.xml');
  if (stylesXml) {
    for (const s of all(parseXml(stylesXml), 'style')) {
      const id = attr(s, 'styleId');
      if (!id) continue;
      const name = attr(kids(s, 'name')[0], 'val') || '';
      const outline = attr(all(s, 'outlineLvl')[0], 'val');
      let level: number | null = outline != null ? Number(outline) + 1 : null;
      const m = /^(?:heading|标题)\s*(\d)$/i.exec(name.trim());
      if (m) level = Number(m[1]);
      if (/^title$/i.test(name.trim())) level = 1;
      styles.set(id, { name, level: level && level <= 6 ? level : null });
    }
  }

  const doc = parseXml(xml);
  const body = all(doc, 'body')[0];
  if (!body) throw new Error('Word 文档内容为空');
  const out: string[] = [];

  const runText = (p: Element): string => {
    let text = '';
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode() as Element | null;
    while (node) {
      const ln = node.localName;
      if (ln === 't') text += node.textContent || '';
      else if (ln === 'tab') text += '\t';
      else if (ln === 'br' || ln === 'cr') text += '\n';
      node = walker.nextNode() as Element | null;
    }
    return text;
  };

  const paragraph = (p: Element): string => {
    const text = runText(p).trim();
    if (!text) return '';
    const pPr = kids(p, 'pPr')[0];
    const styleId = attr(pPr ? kids(pPr, 'pStyle')[0] : null, 'val');
    const outline = attr(pPr ? kids(pPr, 'outlineLvl')[0] : null, 'val');
    let level = styleId ? styles.get(styleId)?.level ?? null : null;
    if (level == null && styleId && /^(heading|标题)?\s*([1-6])$/i.test(styleId) && !styles.size) level = Number(/([1-6])$/.exec(styleId)![1]);
    if (level == null && outline != null && Number(outline) < 6) level = Number(outline) + 1;
    if (level) return `${'#'.repeat(level)} ${text.replace(/\n/g, ' ')}`;
    const numPr = pPr ? kids(pPr, 'numPr')[0] : null;
    if (numPr) {
      const ilvl = Number(attr(kids(numPr, 'ilvl')[0], 'val') || 0);
      return `${'  '.repeat(Math.min(ilvl, 4))}- ${text}`;
    }
    return text;
  };

  const table = (tbl: Element): string => {
    const rows = kids(tbl, 'tr').map((tr) => kids(tr, 'tc').map((tc) => all(tc, 'p').map(runText).join(' ')));
    return mdTable(rows.slice(0, 400));
  };

  const visit = (el: Element) => {
    for (const node of kids(el)) {
      if (node.localName === 'p') {
        const line = paragraph(node);
        if (line) out.push(line);
      } else if (node.localName === 'tbl') {
        const t = table(node);
        if (t) out.push(t);
      } else if (node.localName === 'sdt' || node.localName === 'sdtContent' || node.localName === 'customXml') {
        visit(node);
      }
    }
  };
  visit(body);

  const text = out.join('\n\n');
  const coreXml = await readZipText(data, entries, 'docProps/core.xml');
  const title = coreXml ? all(parseXml(coreXml), 'title')[0]?.textContent?.trim() : undefined;
  return { text, title: title || undefined, summary: 'Word 文档', meta: { type: 'docx' } };
}

// ---------------- Excel ----------------

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() || 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export async function parseXlsx(data: ArrayBuffer, maxRows = 300, maxCols = 40): Promise<ParsedOffice> {
  const entries = readZipEntries(data);
  const workbookXml = await readZipText(data, entries, 'xl/workbook.xml');
  if (!workbookXml) throw new Error('Excel 文件缺少工作簿信息 xl/workbook.xml');
  const rels = relsMap(await readZipText(data, entries, 'xl/_rels/workbook.xml.rels'));

  const shared: string[] = [];
  const ssXml = await readZipText(data, entries, 'xl/sharedStrings.xml');
  if (ssXml) {
    for (const si of all(parseXml(ssXml), 'si')) {
      // 忽略日文注音（rPh）里的文字
      shared.push(all(si, 't').filter((t) => t.parentElement?.localName !== 'rPh').map((t) => t.textContent || '').join(''));
    }
  }

  const sheets = all(parseXml(workbookXml), 'sheet').slice(0, 30);
  const parts: string[] = [];
  const sheetMeta: { name: string; rows: number; cols: number }[] = [];
  for (const sheet of sheets) {
    const name = sheet.getAttribute('name') || '工作表';
    const rid = attr(sheet, 'id');
    const target = rid ? rels.get(rid) : undefined;
    const path = target ? resolvePath('xl/workbook.xml', target) : null;
    const xml = path ? await readZipText(data, entries, path) : null;
    if (!xml) continue;
    const grid: string[][] = [];
    let maxCol = 0;
    let rowCount = 0;
    for (const row of all(parseXml(xml), 'row')) {
      rowCount++;
      const rIdx = Number(row.getAttribute('r') || rowCount) - 1;
      if (rIdx >= maxRows) continue;
      const cells: string[] = [];
      for (const c of kids(row, 'c')) {
        const ref = c.getAttribute('r') || '';
        const ci = ref ? colIndex(ref) : cells.length;
        if (ci >= maxCols) continue;
        const t = c.getAttribute('t');
        const v = kids(c, 'v')[0]?.textContent ?? '';
        let value = v;
        if (t === 's') value = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') value = all(c, 't').map((x) => x.textContent || '').join('');
        else if (t === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
        cells[ci] = value;
        maxCol = Math.max(maxCol, ci + 1);
      }
      grid[rIdx] = cells;
    }
    const rows = grid.filter(Boolean).map((r) => Array.from({ length: maxCol }, (_, i) => r[i] ?? ''));
    // 去掉全空的行
    const nonEmpty = rows.filter((r) => r.some((x) => String(x).trim()));
    sheetMeta.push({ name, rows: rowCount, cols: maxCol });
    let section = `## 工作表：${name}（${rowCount} 行 × ${maxCol} 列）\n\n`;
    section += nonEmpty.length ? mdTable(nonEmpty) : '（空）';
    if (rowCount > maxRows) section += `\n\n（仅显示前 ${maxRows} 行）`;
    parts.push(section);
  }
  return {
    text: parts.join('\n\n'),
    summary: `Excel 表格 · ${sheetMeta.length} 个工作表`,
    meta: { type: 'xlsx', sheets: sheetMeta },
  };
}

// ---------------- PowerPoint ----------------

export async function parsePptx(data: ArrayBuffer): Promise<ParsedOffice> {
  const entries = readZipEntries(data);
  const presXml = await readZipText(data, entries, 'ppt/presentation.xml');
  const rels = relsMap(await readZipText(data, entries, 'ppt/_rels/presentation.xml.rels'));
  let slidePaths: string[] = [];
  if (presXml) {
    slidePaths = all(parseXml(presXml), 'sldId')
      .map((s) => rels.get(s.getAttribute('r:id') || attr(s, 'id') || ''))
      .filter((t): t is string => !!t)
      .map((t) => resolvePath('ppt/presentation.xml', t));
  }
  if (!slidePaths.length) {
    slidePaths = Array.from(entries.keys())
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  }
  if (!slidePaths.length) throw new Error('PowerPoint 文件中未找到幻灯片。');

  const parts: string[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const path = slidePaths[i];
    const xml = await readZipText(data, entries, path);
    if (!xml) continue;
    const paras = all(parseXml(xml), 'p')
      .map((p) => all(p, 't').map((t) => t.textContent || '').join('').trim())
      .filter(Boolean);
    let section = `## 第 ${i + 1} 张幻灯片\n\n${paras.join('\n')}`;
    const slideRels = relsMap(await readZipText(data, entries, path.replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels')));
    const notesTarget = Array.from(slideRels.values()).find((t) => /notesSlide/.test(t));
    if (notesTarget) {
      const notesXml = await readZipText(data, entries, resolvePath(path, notesTarget));
      if (notesXml) {
        const notes = all(parseXml(notesXml), 'p')
          .map((p) => all(p, 't').map((t) => t.textContent || '').join('').trim())
          .filter((t) => t && !/^\d+$/.test(t));
        if (notes.length) section += `\n\n备注：${notes.join(' ')}`;
      }
    }
    parts.push(section);
  }
  return { text: parts.join('\n\n'), summary: `PowerPoint · ${slidePaths.length} 张幻灯片`, meta: { type: 'pptx', slides: slidePaths.length } };
}

export function detectOfficeType(entries: Map<string, ZipEntry>): 'docx' | 'xlsx' | 'pptx' | null {
  if (entries.has('word/document.xml')) return 'docx';
  if (entries.has('xl/workbook.xml')) return 'xlsx';
  if (entries.has('ppt/presentation.xml') || Array.from(entries.keys()).some((n) => n.startsWith('ppt/slides/'))) return 'pptx';
  return null;
}
