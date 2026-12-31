import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Bold, Crop, Eye, ImagePlus, List, Pencil, Sigma } from 'lucide-react';
import { IconButton } from '@/app/components/ui';
import type { PdfBook } from '@/core/pdf/document';
import { NOTE_LIMIT, type NoteAnchor, type PersonalNote } from '@/core/pdf/notebook';
import type { PdfMark } from '@/core/pdf/types';
import { NoteBody } from './NoteBody';
import { NoteCrop, noteBitmap } from './NoteCrop';
import { noteAnchor, tagOf, tone, type StudyNote } from './studyAnchors';

export type Draft={anchor:NoteAnchor;text:string;tag:string;images:string[];original?:PersonalNote;assistant?:PdfMark;button?:boolean;clipped?:boolean};
export const bodyOf=(n:StudyNote)=>'text' in n?n.text:n.note ?? n.button?.info ?? '';
export const labelOf=(draft:Draft)=>draft.original || draft.assistant ? tagOf((draft.original ?? draft.assistant)!):'笔记';

export function start(anchor:NoteAnchor,n?:StudyNote,copy=false):Draft {
  // PDF 的复制文本可能夹带不可见的方向控制符；不因这些字符丢掉用户的整段选文。
  const quote=anchor.quote?.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/gu,'').trim();
  const clipped=!!quote && quote.length>NOTE_LIMIT;
  const excerpt=clipped?quote.slice(0,NOTE_LIMIT).replace(/[\ud800-\udbff]$/,''):quote;
  const original=n && 'text' in n?n:undefined,assistant=n && 'group' in n?n:undefined;
  const text=copy && assistant?.button ? [assistant.note,assistant.button.label,assistant.button.info].filter(Boolean).join('\n\n') : n?bodyOf(n):'';
  return {anchor:{...noteAnchorFields(anchor),quote:excerpt || undefined},clipped,text,images:original?.images ?? [],
    tag:n && !copy?tagOf(n):n?.tag || '笔记',original,assistant:copy?undefined:assistant};
}
function noteAnchorFields({page,block,sentence,box}:NoteAnchor) {return {page,block,sentence,box};}
export const draftFor=(n:StudyNote)=>start(noteAnchor(n),n);
const tags=['笔记','重点','疑问','公式','复习卡'];

export function NoteEditor({book,draft,update,locked,save,pending}:{book?:PdfBook;draft:Draft;update:(v:Draft)=>void;
  locked:boolean;save:()=>void;pending:(value:boolean)=>void}) {
  const id=useId(),field=useRef<HTMLTextAreaElement>(null),upload=useRef<HTMLInputElement>(null);
  const [crop,setCrop]=useState(false),[preview,show]=useState(false),[error,fail]=useState('');
  const [custom,customize]=useState(!tags.includes(draft.tag) && !draft.assistant);
  const {text,tag,images,anchor,assistant}=draft,review=tone(tag)==='review';
  const caret=useRef<[number,number] | undefined>(undefined);
  useLayoutEffect(()=>{
    if (caret.current && !preview) {
      field.current?.focus();field.current?.setSelectionRange(...caret.current);caret.current=undefined;
    }
  });
  function insert(left:string,placeholder='',right='',pictures=images,position=anchor) {
    const el=field.current!;
    const a=el.selectionStart,b=el.selectionEnd,part=placeholder && (text.slice(a,b) || placeholder);
    const value=text.slice(0,a)+left+part+right+text.slice(b);
    caret.current=[a+left.length,a+left.length+part.length];
    update({...draft,text:value,images:pictures,anchor:position});
  }
  async function attach(files:File[]) {
    if (locked || !files.length) return;
    pending(true);fail('');
    try {
      const next=images.slice(),refs=[];
      for (const file of files) {
        const number=next.push(await noteBitmap(file));
        refs.push(`![图片](image:${number})`);
      }
      insert(`\n${refs.join('\n')}\n`,'','',next);
    } catch (e) {fail(e instanceof Error?e.message:'图片读取失败。');}
    finally {pending(false);}
  }
  return <>
    {anchor.quote && <blockquote data-note-quote="" dir="auto">{anchor.quote}</blockquote>}
    {draft.clipped && <p className="notebook-hint">选文仅保存前 {NOTE_LIMIT} 个字符。</p>}
    {assistant && <p className="notebook-hint">页舟可以读取更新后的批注。要单独保存或添加本机图片，请<button type="button" data-note-own="" disabled={locked}
      onClick={()=>{
        fail('');
        const next=tag==='批注' || tag==='讲解'?'笔记':tag;
        customize(!tags.includes(next));
        update({...draft,assistant:undefined,button:undefined,tag:next});
      }}>另存为个人笔记</button></p>}
    <div className="study-tools" onMouseDown={e=>{if ((e.target as Element).closest('button')) e.preventDefault();}}>
      <select aria-label="笔记类别" data-note-tag="" disabled={locked} value={custom?'':tag} data-tone={tone(tag)} onChange={e=>{
        customize(!e.target.value);update({...draft,tag:e.target.value});
      }}>
        {[...new Set([...tags,labelOf(draft)])].map(value=><option key={value}>{value}</option>)}
        <option value="">自定义</option>
      </select>
      {!preview && <>
        <IconButton title="加粗" disabled={locked} onClick={()=>insert('**','重点','**')}><Bold/></IconButton>
        <IconButton title="列表" disabled={locked} onClick={()=>insert(text && field.current?.selectionStart?'\n- ':'- ','要点')}><List/></IconButton>
        <IconButton title="插入 LaTeX 公式 · 行内用 $…$" data-note-math="" disabled={locked} onClick={()=>insert('\n$$\n','x^2','\n$$\n')}><Sigma/></IconButton>
        {!assistant && <><IconButton title="添加本机图片 · 也可直接粘贴" disabled={locked} onClick={()=>upload.current?.click()}><ImagePlus/></IconButton>
          <input hidden type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp" ref={upload} data-note-file=""
            onChange={e=>{void attach(Array.from(e.target.files ?? []));e.target.value='';}}/></>}
        {book && <IconButton title="从 PDF 框选插图" data-note-cut="" disabled={locked} onClick={()=>setCrop(true)}><Crop/></IconButton>}
      </>}
      <button type="button" data-note-preview="" aria-pressed={preview} disabled={locked} onClick={()=>{
        if (preview && field.current) caret.current=[field.current.selectionStart,field.current.selectionEnd];
        show(!preview);
      }}>
        {preview?<><Pencil/>编辑</>:<><Eye/>预览</>}
      </button>
    </div>
    {custom && <input autoFocus aria-label="自定义笔记类别" className="study-category" disabled={locked} maxLength={20} value={tag} placeholder="输入类别，如：待查文献" onChange={e=>update({...draft,tag:e.target.value})}/>}
    {error && <p role="alert">{error}</p>}
    {review && <label htmlFor={id} className="notebook-hint">{assistant?.button && !assistant.note?`问题：${assistant.button.label}。下方写答案。`:'第一行写问题，另起一行写答案。复习时点开看答案。'}</label>}
    <textarea ref={field} id={id} hidden={preview} data-note-editor="" aria-label="笔记内容" placeholder={review?'问题\n答案和推导…':'写下你的想法… 支持 Markdown 和公式'} dir="auto" autoComplete="off" spellCheck={false}
      value={text} readOnly={locked} onChange={e=>update({...draft,text:e.target.value})}
      onPaste={e=>{
        const files=Array.from(e.clipboardData.files).filter(f=>f.type.startsWith('image/'));
        if (!files.length) return;
        e.preventDefault();
        if (assistant) fail('粘贴本机图片仅支持个人笔记。');else void attach(files);
      }} onKeyDown={e=>{if (e.key==='Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {e.preventDefault();save();}}}/>
    {preview && <div className="study-preview" data-note-render=""><NoteBody text={text || '还没有内容。'} images={images} book={book}/></div>}
    {book && crop && <NoteCrop book={book} page={anchor.page} onInsert={(ref,page,box)=>{
      setCrop(false);
      // 整页空白笔记的第一张本页裁片也能作为扫描件/未识别图表的锚点。
      const region=!draft.original && !assistant && !text.trim() && !anchor.block && !anchor.quote && page===anchor.page &&
        (!anchor.box || anchor.box.join(',')==='0,0,100,100');
      insert(`\n${ref}\n`,'','',images,region?{...anchor,box}:anchor);
    }} close={()=>setCrop(false)}/>}
  </>;
}
