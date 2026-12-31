import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { PdfBook } from './document';
import { privateText, safeRevision, type PrintedMark, type SheetChange, type SheetProof, type SheetProofs } from './sheetTypes';
import { PDF_LIMITS, type PdfMark } from './types';

// 原译文、原文网页精排和译稿的生命周期不同。用内容快照识别译稿，不把修改写进自动翻译组。
type Key=[string,number];
interface Sheets extends DBSchema {
  pages:{key:Key;value:SheetProof};
  sizes:{key:Key;value:number};
  totals:{key:string;value:number};
}
const range=(key:string)=>IDBKeyRange.bound([key,0],[key,Number.MAX_SAFE_INTEGER]);
const validKey=(v:unknown)=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
async function use<T>(book:PdfBook,run:(db:IDBPDatabase<Sheets>)=>Promise<T>) {
  if (!validKey(book.key)) throw new Error('PDF 内容标识无效。');
  try {
    const db=await openDB<Sheets>('yezhou-pdf-proof',1,{upgrade(db){
      db.createObjectStore('pages');db.createObjectStore('sizes');db.createObjectStore('totals');
    }});
    try {return await run(db);} finally {db.close();}
  } catch (e) {
    if (e instanceof DOMException && e.name==='AbortError') throw e;
    throw new Error('本机校订稿读写失败，初译已保留。');
  }
}
function basisRow(m:PdfMark) {
  const row=[m.page,m.id,m.group,m.block,m.sentence,m.translation,m.box,m.figure?.source,m.figure?.destination];
  return m.paragraph?[...row,m.paragraph]:m.prose?[...row,'prose']:row;
}
function byPage(items:PdfMark[]) {
  const pages=new Map<number,PdfMark[]>();
  for (const m of items) if (m.translation || m.figure) {
    if (!pages.has(m.page)) pages.set(m.page,[]);
    pages.get(m.page)!.push(m);
  }
  return pages;
}
// 只比较原来就可能有校订的页。主题、笔记和未改动的其他页不使已显示的校订闪回初译。
export function staleSheets(before:PdfMark[],after:PdfMark[]) {
  const old=byPage(before),now=byPage(after);
  for (const [n,page] of old) {
    const other=now.get(n);
    if (!page.some(m=>m.translation && m.block) || other && page.length===other.length &&
        page.every((m,i)=>m===other[i] || JSON.stringify(basisRow(m))===JSON.stringify(basisRow(other[i])))) old.delete(n);
  }
  return old;
}
export async function sheetBasis(items:PdfMark[]) {
  const rows=items.filter(m=>m.translation || m.figure).map(basisRow);
  const bytes=new TextEncoder().encode(JSON.stringify([1,rows]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
}
function valid(proof:SheetProof,n:number) {
  if (!proof || typeof proof!=='object' || Object.keys(proof).some(k=>!['page','basis','changes'].includes(k)) ||
    proof.page!==n || !Number.isSafeInteger(n) || n<1 || !validKey(proof.basis) || !Array.isArray(proof.changes) || proof.changes.length>PDF_LIMITS.pageItems) return false;
  const seen=new Set<string>();
  for (const c of proof.changes) {
    if (!c || Object.keys(c).some(k=>!['id','translation','align'].includes(k)) || typeof c.id!=='string' ||
      !/^[a-f0-9]{24}$/.test(c.id) || seen.has(c.id) || !c.translation && !c.align ||
      c.align!==undefined && !['left','center','right'].includes(c.align) ||
      c.translation!==undefined && (typeof c.translation!=='string' || !c.translation.trim() || c.translation.length>32000 ||
        privateText(c.translation) || /[\u0000-\u0008\u000a-\u001f\u007f\p{Bidi_Control}<>]/u.test(c.translation))) return false;
    seen.add(c.id);
  }
  return true;
}
export function matchesSheetProof(original:PdfMark[],proof:SheetProof) {
  if (!valid(proof,proof.page)) return false;
  const marks=new Map(original.filter(m=>m.page===proof.page && m.translation && m.block).map(m=>[m.id,m]));
  if (!marks.size) return false;
  for (const c of proof.changes) {
    const mark=marks.get(c.id),old=mark?.translation;
    if (!old || c.align && (mark?.prose || old.includes('\t'))) return false;
    if (c.translation) {
      const a=old.split('\t'),b=c.translation.split('\t');
      if (a.length!==b.length || a.some((s,i)=>s!==b[i] && !safeRevision(s,b[i]))) return false;
    }
  }
  return true;
}
export function printedItems(items:PdfMark[],proofs:SheetProofs):PrintedMark[] {
  if (!proofs.size) return items;
  const changes=new Map<string,SheetChange>();
  const pages=new Set(items.map(m=>m.page));
  for (const n of pages) for (const c of proofs.get(n)?.changes ?? []) changes.set(`${n}:${c.id}`,c);
  if (!changes.size) return items;
  return items.map(m=>{
    const c=changes.get(`${m.page}:${m.id}`);
    if (!c || !m.translation) return m;
    return {...m,translation:c.translation ?? m.translation,...(c.align && {printAlign:c.align})};
  });
}
export async function readSheetProofs(book:PdfBook,items:PdfMark[]):Promise<SheetProofs> {
  const result=new Map<number,SheetProof>();
  if (!items.some(m=>m.translation && m.block)) return result;
  const {keys,values}=await use(book,async db=>{
    const tx=db.transaction('pages'),all=range(book.key);
    const [keys,values]=await Promise.all([tx.store.getAllKeys(all),tx.store.getAll(all)]);
    await tx.done;return {keys,values};
  });
  if (!keys.length) return result;
  const pages=byPage(items);
  await Promise.all(keys.map(async ([,n],i)=>{
    const page=pages.get(n),p=values[i];
    if (page && n<=book.pages && p?.page===n && matchesSheetProof(page,p) && await sheetBasis(page)===p.basis) result.set(n,p);
  }));
  return result;
}
export async function saveSheetProof(book:PdfBook,proof:SheetProof,signal:AbortSignal) {
  signal.throwIfAborted();
  if (!valid(proof,proof.page) || proof.page>book.pages) throw new Error('本页校订数据无效。');
  const bytes=new TextEncoder().encode(JSON.stringify(proof)).length;
  if (bytes>128*1024) throw new Error('校订稿超出单页限制。');
  await use(book,async db=>{
    signal.throwIfAborted();
    const key:Key=[book.key,proof.page];
    const tx=db.transaction(['pages','sizes','totals'],'readwrite'),sizes=tx.objectStore('sizes'),totals=tx.objectStore('totals');
    const abort=()=>{try {tx.abort();} catch { /* 事务已结束 */ }};
    signal.addEventListener('abort',abort,{once:true});
    try {
      const [prev,all,own]=await Promise.all([sizes.get(key),totals.get('all'),totals.get(book.key)]);
      const delta=bytes-(prev ?? 0),next=(own ?? 0)+delta,total=(all ?? 0)+delta;
      if (next>8*1024*1024 || total>48*1024*1024) throw new RangeError();
      signal.throwIfAborted();
      await Promise.all([tx.objectStore('pages').put(proof,key),sizes.put(bytes,key),totals.put(next,book.key),totals.put(total,'all'),tx.done]);
    } catch (e) {abort();await tx.done.catch(()=>{});signal.throwIfAborted();throw e;}
    finally {signal.removeEventListener('abort',abort);}
  });
}
// 只删仍对应旧稿的页。另一窗口若已为新译文保存了校订，不可按页码直接删除。
export async function discardStaleProofs(book:PdfBook,before:PdfMark[],after:PdfMark[]) {
  const stale=staleSheets(before,after);
  if (!stale.size) return;
  const bases=await Promise.all(Array.from(stale,async ([n,items])=>[n,await sheetBasis(items)] as const));
  await use(book,async db=>{
    const tx=db.transaction(['pages','sizes','totals'],'readwrite');
    const pages=tx.objectStore('pages'),sizes=tx.objectStore('sizes'),totals=tx.objectStore('totals');
    async function prune() {
      const [all,own]=await Promise.all([totals.get('all'),totals.get(book.key)]);
      if (!own) return;
      let freed=0;
      for (const [n,basis] of bases) {
        const key:Key=[book.key,n];
        if ((await pages.get(key))?.basis!==basis) continue;
        freed+=await sizes.get(key) ?? 0;
        await Promise.all([pages.delete(key),sizes.delete(key)]);
      }
      if (freed) await Promise.all([own>freed?totals.put(own-freed,book.key):totals.delete(book.key),
        totals.put(Math.max(0,(all ?? 0)-freed),'all')]);
    }
    await Promise.all([prune(),tx.done]);
  });
}
export async function clearSheetProofs(book:PdfBook) {
  await use(book,async db=>{
    const tx=db.transaction(['pages','sizes','totals'],'readwrite'),totals=tx.objectStore('totals');
    const [all,own]=await Promise.all([totals.get('all'),totals.get(book.key)]);
    await Promise.all([tx.objectStore('pages').delete(range(book.key)),tx.objectStore('sizes').delete(range(book.key)),
      totals.delete(book.key),totals.put(Math.max(0,(all ?? 0)-(own ?? 0)),'all'),tx.done]);
  });
}
