import { Fragment, lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Token, Tokens } from 'marked';
import { decodeHTMLStrict } from 'entities';
import { Expand, X } from 'lucide-react';
import { IconButton } from '@/app/components/ui';
import { isClosedFence, parseMessage } from '@/app/components/chat/rich/parse';
import { mathFence } from '@/app/components/chat/rich/math';
import type { PdfBook } from '@/core/pdf/document';
import { noteMedia, type NoteMedia } from '@/core/pdf/noteMedia';

const Formula=lazy<React.ComponentType<{tex:string;raw:string;display:boolean;linked:boolean}>>(()=>
  import('@/app/components/chat/rich/Formula').catch(()=>({default:({raw}:{raw:string})=><span>{raw}</span>})));
function formula(tex:string,raw:string,display:boolean) {
  return <Suspense fallback={raw}><Formula tex={tex} raw={raw} display={display} linked/></Suspense>;
}

function Illustration({book,media,caption}:{book?:PdfBook;media:NoteMedia;caption:string}) {
  const el=useRef<HTMLCanvasElement>(null),zoom=useRef<HTMLDialogElement>(null);
  const [error,fail]=useState(false);
  useEffect(()=>{
    if (media.kind!=='pdf' || !book) return;
    const canvas=el.current,life=new AbortController();
    if (!canvas) return;
    let started=false;
    const start=()=>{
      if (started) return;
      started=true;
      void book.render(media.page,canvas,{crop:media.box,width:1300,signal:life.signal}).then(()=>{
        if (!life.signal.aborted) canvas.dataset.ready='';
      },()=>{if (!life.signal.aborted) fail(true);});
    };
    const observer=new IntersectionObserver(entries=>{if (entries.some(e=>e.isIntersecting)) {observer.disconnect();start();}},{rootMargin:'120px'});
    observer.observe(canvas);
    return ()=>{observer.disconnect();life.abort();canvas.width=canvas.height=0;};
  },[book,media]);
  const [large,setLarge]=useState(false);
  const title=caption || (media.kind==='image'?'笔记图片':`第 ${media.page} 页原图`);
  useEffect(()=>{if (large) zoom.current?.showModal();},[large]);
  const full=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    if (!large || !book || media.kind!=='pdf') return;
    const big=full.current,life=new AbortController();
    if (!big) return;
    void book.render(media.page,big,{crop:media.box,width:2600,signal:life.signal}).catch(()=>{if (!life.signal.aborted) setLarge(false);});
    return ()=>{life.abort();big.width=big.height=0;};
  },[book,large,media]);
  return <span className="study-picture">
    {error ? <span>图片加载失败 · {title}</span> : <button type="button" data-note-image={media.kind} onClick={()=>setLarge(true)} aria-label={`放大${title}`}>
      {media.kind==='image'?<img loading="lazy" alt={caption} src={media.url} onError={()=>fail(true)}/>:<canvas ref={el} aria-label={title}/>}
      <Expand/>{caption && <small>{caption}</small>}
    </button>}
    {large && <dialog className="study-zoom" ref={zoom} aria-label={title} onCancel={e=>{e.preventDefault();e.stopPropagation();setLarge(false);}}
      onClick={e=>{e.stopPropagation();setLarge(false);}}>
      <IconButton title="关闭图片"><X/></IconButton>
      {media.kind==='image'?<img src={media.url} alt={title}/>:<canvas ref={full} aria-label={title}/>}
    </dialog>}
  </span>;
}

// 和聊天共用数学分词、KaTeX 和本地字体；笔记不创建外部链接、远程图片及代码预览。
export const NoteBody=memo(function NoteBody({text,images,book,inline=false}:{text:string;images?:string[];book?:PdfBook;inline?:boolean}) {
  const content=useMemo(()=>{
    function render(tokens:Token[]=[]):ReactNode {
      return tokens.map((t,i)=><Fragment key={i}>{part(t)}</Fragment>);
    }
    function part(t:Token):ReactNode {
      if (inline) {
        if (t.type==='paragraph') return <span className="study-para">{render(t.tokens)}</span>;
        if (t.type==='heading') return <strong>{render(t.tokens)}</strong>;
        if (['list','table','blockquote','code','hr'].includes(t.type)) return t.raw;
      }
      switch (t.type) {
        case 'space':return null;
        case 'text':return t.tokens?render(t.tokens):decodeHTMLStrict(t.text);
        case 'escape':return t.text;
        case 'paragraph':return <div className="study-para">{render(t.tokens)}</div>;
        case 'heading':return <h4>{render(t.tokens)}</h4>;
        case 'strong':return <strong>{render(t.tokens)}</strong>;
        case 'em':return <em>{render(t.tokens)}</em>;
        case 'del':return <del>{render(t.tokens)}</del>;
        case 'link':return render(t.tokens);
        case 'br':return <br/>;
        case 'hr':return <hr/>;
        case 'blockquote':return <blockquote>{render(t.tokens)}</blockquote>;
        case 'codespan':return <code>{t.text}</code>;
        case 'code': {
          const tex=isClosedFence(t.raw) && mathFence(t.text,t.lang || '');
          return tex?formula(tex,t.raw,true):<pre>{t.text}</pre>;
        }
        case 'inlineMath':case 'blockMath':return formula(t.text,t.raw,t.display);
        case 'image': {
          const media=noteMedia(t.href,images,book?.pages ?? 0);
          return media?<Illustration key={t.href} book={book} media={media} caption={t.text}/>:t.raw;
        }
        case 'list': {
          const rows=(t.items as Tokens.ListItem[]).map((item,i)=><li key={i}>{render(item.tokens)}</li>);
          return t.ordered?<ol start={t.start || 1}>{rows}</ol>:<ul>{rows}</ul>;
        }
        case 'checkbox':return t.checked?'☑ ':'☐ ';
        case 'table': {
          const table=t as Tokens.Table;
          const row=(cells:Tokens.TableCell[],Cell:'th'|'td')=>cells.map((c,i)=><Cell key={i}>{render(c.tokens)}</Cell>);
          return <div className="study-table"><table><thead><tr>{row(table.header,'th')}</tr></thead><tbody>{table.rows.map((r,i)=><tr key={i}>{row(r,'td')}</tr>)}</tbody></table></div>;
        }
        default:return t.raw;
      }
    }
    try {return render(parseMessage(text));} catch {return <span style={{whiteSpace:'pre-wrap'}}>{text}</span>;}
  },[text,images,book,inline]);
  return inline?<span className="study-inline" dir="auto">{content}</span>:<div className="study-body" dir="auto">{content}</div>;
});
