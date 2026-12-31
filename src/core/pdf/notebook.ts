import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { localNoteImage } from './noteMedia';

export interface NoteAnchor {
  page: number;
  block?: string;
  sentence?: string;
  quote?: string;
  box?: number[];
}
interface NoteFields { text:string; tag?:string; images?:string[] }
export interface PersonalNote extends NoteAnchor, NoteFields { id: string; updated: number }
export type NoteChange =
  | ({ kind: 'create'; anchor: NoteAnchor } & NoteFields)
  | ({ kind: 'edit'; id: string; updated: number } & NoteFields)
  | { kind: 'delete'; id: string; updated: number };

export const NOTE_LIMIT = 12_000;
const maxNotes = 2000, maxChars = 2_000_000;
const invalid = '本机笔记记录无效，未覆盖原记录。';
const unavailable = '本机笔记读写失败。';
const quota = '本机笔记空间不足。';
class NoteError extends Error {}
export class NoteConflict extends NoteError {
  readonly name = 'NoteConflict';
  constructor() { super('这条笔记已在其他窗口修改或删除。'); }
}

// 不使用页舟改动库、阅读会话或模型工具。正文只按原件完整摘要存取，容量索引不含笔记内容。
interface NotebookData { revision: number; notes: PersonalNote[] }
interface NotebookDB extends DBSchema {
  books: { key: string; value: NotebookData };
  sizes: { key: string; value: number };
}
async function withBook<T>(key: string, use: (db: IDBPDatabase<NotebookDB>) => Promise<T>) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new NoteError('PDF 内容标识无效。');
  try {
    const db = await openDB<NotebookDB>('yezhou-pdf-notes', 1, {
      upgrade(db) { db.createObjectStore('books'); db.createObjectStore('sizes'); },
    });
    try { return await use(db); } finally { db.close(); }
  } catch (error) {
    if (error instanceof NoteError) throw error;
    throw new NoteError(error instanceof DOMException && error.name === 'QuotaExceededError' ? quota : unavailable);
  }
}

function plain(value: string, name: string) {
  if (typeof value !== 'string' || value.length > NOTE_LIMIT || !value.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(value)) {
    throw new NoteError(`${name}需要 1–${NOTE_LIMIT} 个普通字符，可分行。`);
  }
  return value.replace(/\r\n?/g, '\n');
}
function anchorOf({ page, block, sentence, quote, box }: NoteAnchor): NoteAnchor {
  const bad = '笔记位置无效。';
  if (!Number.isSafeInteger(page) || page < 1) throw new NoteError(bad);
  const anchor: NoteAnchor = { page };
  if (block !== undefined) {
    if (typeof block !== 'string' || !/^p[1-9]\d{0,15}b[1-9]\d{0,5}$/.test(block) || !block.startsWith(`p${page}b`)) throw new NoteError(bad);
    anchor.block = block;
  }
  if (sentence !== undefined) {
    if (!block || typeof sentence !== 'string' || !sentence.startsWith(`${block}s`) || !/^[1-9]\d{0,5}$/.test(sentence.slice(block.length + 1))) throw new NoteError(bad);
    anchor.sentence = sentence;
  }
  if (box !== undefined) {
    if (!Array.isArray(box) || box.length !== 4) throw new NoteError(bad);
    const [x, y, w, h] = box;
    if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 100 || y + h > 100) throw new NoteError(bad);
    anchor.box = [x, y, w, h];
  }
  if (quote !== undefined) anchor.quote = plain(quote, '选文');
  return anchor;
}
function checkSize(notes: PersonalNote[]) {
  if (notes.length > maxNotes) throw new NoteError(`每份 PDF 最多保存 ${maxNotes} 条个人笔记。`);
  if (notes.reduce((sum,n)=>sum+(n.images?.reduce((s,image)=>s+image.length,0) ?? 0),0)>128*1024*1024) throw new NoteError(quota);
  if (notes.reduce((n, row) => n + row.text.length + (row.quote?.length ?? 0), 0) > maxChars) {
    throw new NoteError('每份 PDF 的个人笔记和选文合计最多 200 万字符。');
  }
}

function contents(value:NoteFields,old?:PersonalNote):NoteFields {
  const {text,tag=old?.tag,images=old?.images}=value;
  const fields:NoteFields={text:plain(text,'笔记')};
  if (tag!==undefined) {
    if (typeof tag!=='string' || tag.length>20 || /[\r\n]/.test(tag)) throw new NoteError('类别为单行标签，最多 20 字。');
    if (tag.trim()) fields.tag=plain(tag.trim(),'类别');
  }
  if (images!==undefined) {
    if (!Array.isArray(images) || !Array.from(images).every(localNoteImage)) throw new NoteError('笔记插图无效。');
    if (images.length) fields.images=[...images];
  }
  return fields;
}

const fields = ['page', 'block', 'sentence', 'box', 'quote', 'id', 'text', 'updated','images','tag'];
function decode(data?: NotebookData): NotebookData {
  if (data === undefined) return { revision: 0, notes: [] };
  try {
    const { revision, notes } = data;
    if (Object.keys(data).some(k => k !== 'revision' && k !== 'notes') || !Number.isSafeInteger(revision)
      || revision < 1 || !Array.isArray(notes) || notes.length > maxNotes) throw new NoteError(invalid);
    const ids = new Set<string>();
    const checked = Array.from(notes, row => {
      const { id, updated } = row;
      if (Object.keys(row).some(k => !fields.includes(k)) || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || ids.has(id)
        || !Number.isSafeInteger(updated) || updated < 1) throw new NoteError(invalid);
      ids.add(id);
      return { ...anchorOf(row), id, updated, ...contents(row) };
    });
    checkSize(checked);
    return { revision, notes: checked };
  } catch { throw new NoteError(invalid); }
}

export function readNotebook(key: string) {
  return withBook(key, async db => decode(await db.get('books', key)));
}

// 在同一事务内读取最新集合、核对单条版本并提交。其他条目的变动独立处理。
// updated 兼作单条版本，同毫秒连写或系统时钟回拨时仍递增。
export function changeNotebook(key: string, change: NoteChange) {
  return withBook(key, async db => {
    const tx = db.transaction(['books', 'sizes'], 'readwrite');
    const books = tx.objectStore('books'), sizes = tx.objectStore('sizes');
    async function commit() {
      const { notes, revision } = decode(await books.get(key));
      if (change.kind === 'create') {
        const id = crypto.randomUUID().replaceAll('-', '');
        notes.push({ ...anchorOf(change.anchor), id, ...contents(change), updated: Date.now() });
      } else {
        const index = notes.findIndex(row => row.id === change.id), old = notes[index];
        if (!old || old.updated !== change.updated) throw new NoteConflict();
        if (change.kind === 'delete') notes.splice(index, 1);
        else if (change.kind === 'edit') {
          const updated = Math.max(Date.now(), old.updated + 1);
          if (!Number.isSafeInteger(updated)) throw new NoteError(invalid);
          notes[index] = { ...anchorOf(old), id: old.id, ...contents(change, old), updated };
        } else throw new NoteError('无效的笔记操作。');
      }
      checkSize(notes);
      const next = { revision: revision + 1, notes };
      if (!Number.isSafeInteger(next.revision)) throw new NoteError(invalid);
      const bytes = new TextEncoder().encode(JSON.stringify(next)).length;
      const oldBytes = await sizes.get(key) ?? 0;
      const total = (await sizes.getAll()).reduce((sum, size) => sum + size, bytes - oldBytes);
      if (!Number.isSafeInteger(total) || total < bytes || total > 128 * 1024 * 1024) throw new NoteError(quota);
      await books.put(next, key);
      await sizes.put(bytes, key);
      return next;
    }
    try {
      const [data] = await Promise.all([commit(), tx.done]);
      return data;
    } catch (error) {
      // 第二次 put 同步失败时，两张表一起回滚。
      try { tx.abort(); } catch { /* 事务可能已自动中止。 */ }
      throw error;
    }
  });
}
