import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { PdfBook } from './document';
import { legacyEdits, verifyEdits, type PageEdits, type Refinement } from './refinePlan';
import { articleVersion as version } from './article';

const previous=[3,4,5] as const;
type Key=[string,number,number];
interface LayoutDB extends DBSchema {
  pages:{key:Key;value:PageEdits};
  sizes:{key:Key;value:number};
  totals:{key:string;value:number};
}
const pageLimit=48*1024;
const range=(key:string)=>IDBKeyRange.bound([key],[key,[]]);
async function use<T>(book:PdfBook,run:(db:IDBPDatabase<LayoutDB>)=>Promise<T>) {
  if (!/^[a-f0-9]{64}$/.test(book.key)) throw new Error('PDF 内容标识无效。');
  try {
    const db=await openDB<LayoutDB>('yezhou-pdf-layout',1,{upgrade(db){
      db.createObjectStore('pages');db.createObjectStore('sizes');db.createObjectStore('totals');
    }});
    try { return await run(db); } finally { db.close(); }
  } catch (e) {
    if (e instanceof DOMException && e.name==='AbortError') throw e;
    throw new Error('本机精排缓存读写失败。');
  }
}

export async function readRefinement(book:PdfBook):Promise<Refinement> {
  return use(book,async db=>{
    const edits=new Map<number,PageEdits>();
    const tx=db.transaction('pages');
    const pages=IDBKeyRange.bound([book.key,previous[0],1],[book.key,version,book.pages]);
    const [keys,values]=await Promise.all([tx.store.getAllKeys(pages),tx.store.getAll(pages)]);
    await tx.done;
    for (const [i,[,v,n]] of keys.entries()) {
      const p=values[i];
      if (n<1 || n>book.pages || v!==3 && v!==4 && v!==5 && v!==version) continue;
      try {verifyEdits(p,n);} catch {continue;}
      if (v!==version) legacyEdits.set(p,v);
      edits.set(n,p); // 按版本升序读取，优先使用新稿。
    }
    return edits;
  });
}

export async function clearRefinement(book:PdfBook) {
  await use(book,async db=>{
    const tx=db.transaction(['pages','sizes','totals'],'readwrite'),totals=tx.objectStore('totals');
    const [all,own]=await Promise.all([totals.get('all'),totals.get(book.key)]);
    await Promise.all([tx.objectStore('pages').delete(range(book.key)),tx.objectStore('sizes').delete(range(book.key)),
      totals.delete(book.key),totals.put(Math.max(0,(all ?? 0)-(own ?? 0)),'all'),tx.done]);
  });
}

export async function saveRefinement(book:PdfBook,patch:PageEdits,signal:AbortSignal) {
  verifyEdits(patch,patch.page);
  const bytes=new TextEncoder().encode(JSON.stringify(patch)).length;
  if (bytes>pageLimit || patch.page>book.pages) throw new Error('精排数据超出单页限制。');
  await use(book,async db=>{
    signal.throwIfAborted();
    const key:Key=[book.key,version,patch.page],oldKeys=previous.map((v):Key=>[book.key,v,patch.page]);
    const tx=db.transaction(['pages','sizes','totals'],'readwrite'),sizes=tx.objectStore('sizes'),totals=tx.objectStore('totals');
    const abort=()=>{try {tx.abort();} catch { /* 已完成 */ }};
    signal.addEventListener('abort',abort,{once:true});
    try {
      const [all,own,...existing]=await Promise.all([totals.get('all'),totals.get(book.key),sizes.get(key),...oldKeys.map(k=>sizes.get(k))]);
      const delta=existing.reduce<number>((n,v)=>n-(v ?? 0),bytes),next=(own ?? 0)+delta,total=(all ?? 0)+delta;
      if (next>6*1024*1024 || total>48*1024*1024) throw new RangeError();
      signal.throwIfAborted();
      const pages=tx.objectStore('pages');
      await Promise.all([pages.put(patch,key),sizes.put(bytes,key),...oldKeys.flatMap(k=>[pages.delete(k),sizes.delete(k)]),
        totals.put(next,book.key),totals.put(total,'all'),tx.done]);
    } catch (err) {
      abort();await tx.done.catch(()=>{});signal.throwIfAborted();throw err;
    } finally {signal.removeEventListener('abort',abort);}
  });
}
