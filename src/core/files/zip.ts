// 极简 ZIP 读取器（Office 文档 docx/xlsx/pptx 本质上是 ZIP 包），使用浏览器原生解压
import { readLimited } from '@/core/browser/fetch';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_CD = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export function isZip(data: ArrayBuffer): boolean {
  if (data.byteLength < 4) return false;
  return new DataView(data).getUint32(0, true) === SIG_LOCAL;
}

export function readZipEntries(data: ArrayBuffer): Map<string, ZipEntry> {
  const view = new DataView(data);
  const len = data.byteLength;
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 65557); i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('缺少 ZIP/Office 目录结束标记。');
  let count = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);

  // ZIP64
  if (cdOffset === 0xffffffff || count === 0xffff) {
    const locator = eocd - 20;
    if (locator >= 0 && view.getUint32(locator, true) === 0x07064b50) {
      const z64 = Number(view.getBigUint64(locator + 8, true));
      count = Number(view.getBigUint64(z64 + 32, true));
      cdOffset = Number(view.getBigUint64(z64 + 48, true));
    }
  }

  if (count > 10000) throw new Error('文档中的压缩条目超过 10,000 个。');
  let totalXml = 0;
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder('utf-8');
  let p = cdOffset;
  for (let i = 0; i < count && p + 46 <= len; i++) {
    if (view.getUint32(p, true) !== SIG_CD) break;
    const method = view.getUint16(p + 10, true);
    let compressedSize = view.getUint32(p + 20, true);
    let size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    let localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(data, p + 46, nameLen));
    // ZIP64 扩展字段
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      let q = p + 46 + nameLen;
      const end = q + extraLen;
      while (q + 4 <= end) {
        const id = view.getUint16(q, true);
        const sz = view.getUint16(q + 2, true);
        if (id === 0x0001) {
          let r = q + 4;
          if (size === 0xffffffff) { size = Number(view.getBigUint64(r, true)); r += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(view.getBigUint64(r, true)); r += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(view.getBigUint64(r, true)); }
          break;
        }
        q += 4 + sz;
      }
    }
    if (/\.(xml|rels)$/i.test(name)) {
      totalXml += size;
      if (size > 24 * 1048576 || totalXml > 80 * 1048576) throw new Error('文档解压后超过大小上限。');
    }
    entries.set(name, { name, method, compressedSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export async function readZipEntry(data: ArrayBuffer, entry: ZipEntry): Promise<Uint8Array> {
  const view = new DataView(data);
  const p = entry.localOffset;
  if (view.getUint32(p, true) !== SIG_LOCAL) throw new Error(`ZIP 条目损坏：${entry.name}`);
  const nameLen = view.getUint16(p + 26, true);
  const extraLen = view.getUint16(p + 28, true);
  const start = p + 30 + nameLen + extraLen;
  const raw = new Uint8Array(data, start, entry.compressedSize);
  if (entry.method === 0) {
    if (entry.size !== raw.byteLength) throw new Error('压缩文档长度不匹配。');
    return raw.slice();
  }
  if (entry.method !== 8) throw new Error(`不支持的压缩方式（${entry.method}）：${entry.name}`);
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await readLimited(stream, Math.min(entry.size, 24 * 1048576)));
}

export async function readZipText(data: ArrayBuffer, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const entry = entries.get(name);
  if (!entry) return null;
  return new TextDecoder('utf-8').decode(await readZipEntry(data, entry));
}
