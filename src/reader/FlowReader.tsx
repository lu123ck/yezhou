import { Fragment, memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { ArrowLeft, BookOpen, FileSearch, ImagePlus, X } from 'lucide-react';
import { NotePin } from './NoteWindow';
import { NoteBody } from './NoteBody';
import { flowAnchors, inPage, type StudyGroup } from './studyAnchors';
import type { PdfBook } from '@/core/pdf/document';
import { alignedParagraphs, cellRuns, flowGap, flowPrefix, flowText, flowTextTag, tableCells, tableColumns, tableHeader, textTable } from '@/core/pdf/flowBase';
import type { CellParagraph, FlowBlock, FlowRun, InlineExpression } from '@/core/pdf/flowTypes';
import { mathMarkup,mathStyle } from '@/core/pdf/mathMarkup';
import type { PdfMark } from '@/core/pdf/types';
import type { NoteAnchor, PersonalNote } from '@/core/pdf/notebook';
import { locationText } from '@/shared/locationText';
import type { Destination } from './Reader';
import type { ArticlePages, FlowIndex, Typography } from './FlowSettings';
import { useFlowPages, type FlowSheet } from './useFlowPages';
import type { Refinement } from '@/core/pdf/refinePlan';
import './flow.css';

interface Props {
  edits?:Refinement;
  book:PdfBook; page:number; items:PdfMark[]; notes:PersonalNote[]; only:boolean; web?:boolean;
  style:Typography; target?:Destination; index:FlowIndex; viewport:RefObject<HTMLElement|null>;
  onPage:(page:number)=>void; go:(where:Destination)=>void; locate:(where:Destination)=>void;
  openNotes:(at:number|NoteAnchor)=>void; section:(id?:string)=>void;
  onArticle?:(pages:ArticlePages)=>void;
}
type Picture = {page:number;area:number[];label:string};
const labelFor = (b:FlowBlock)=>`第 ${b.page} 页${b.role==='algorithm'?'算法':b.kind==='formula'?'公式':b.kind==='scan'?'原页':b.kind==='table'?'表格':'插图'}`;
function location(run:FlowRun,b:FlowBlock):Destination {
  return {page:run.page ?? b.page,block:run.block || undefined,sentence:run.sentence,box:run.box ?? b.box};
}

// 放大时重新读取原件，而不是放大预览位图。
function Preview({book,image,close}:{book:PdfBook;image:Picture;close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null),holder=useRef<HTMLDivElement>(null);
  const [zoom,setZoom]=useState(false),[failed,setFailed]=useState(false);
  useLayoutEffect(()=>{const el=ref.current!;el.showModal();return ()=>el.close();},[]);
  useEffect(()=>{
    const el=holder.current!,life=new AbortController(),canvas=document.createElement('canvas');
    void book.render(image.page,canvas,{crop:image.area,width:3000,signal:life.signal}).then(()=>{
      if (!life.signal.aborted) {canvas.setAttribute('aria-label',image.label);el.replaceChildren(canvas);}
    }).catch(()=>{if (!life.signal.aborted) setFailed(true);});
    return ()=>{life.abort();el.replaceChildren();canvas.width=canvas.height=0;};
  },[book,image]);
  return <dialog ref={ref} className="flow-preview" aria-label={image.label} onCancel={close} onClick={e=>{if (e.target===ref.current) close();}}>
    <header>{image.label}<button className="icon-button" aria-label="关闭放大图" onClick={close}><X/></button></header>
    <div><button aria-label={zoom?'适合窗口':'查看原始尺寸'} aria-pressed={zoom} onClick={()=>setZoom(!zoom)}>
      <div className="flow-crop" ref={holder}/>{failed && <span role="alert">{image.label}加载失败，请查看原页。</span>}
    </button></div>
  </dialog>;
}

// 图、独立式、行内式及其译文按原页共用一次绘制。只保留裁片，整页底图用完即释放。
function imageQueue(book:PdfBook,web=false) {
  type Part={el:HTMLElement;box:number[];sharp:boolean;canvas?:HTMLCanvasElement;failed?:boolean};
  const groups=new Map<number,Set<Part>>();
  let focus=1, timer:number|undefined, job:{page:number;life:AbortController}|undefined;
  function clear(p:Part) {
    if (!p.canvas) return;
    p.canvas.remove();p.canvas.width=p.canvas.height=0;p.canvas=undefined;
    p.el.parentElement?.removeAttribute('data-drawn');
  }
  function schedule() {
    if (timer==null) timer=window.setTimeout(pump,0);
  }
  function pump() {
    timer=undefined;
    // 普通论文主动预热。扫描件、图多的长文和大书按距离让出位图预算，正文始终不动。
    const order=[...groups.keys()].sort((a,b)=>Math.abs(a-focus)-Math.abs(b-focus));
    const scan=order.some(n=>groups.get(n)!.values().next().value?.el.closest('[data-crop=scan]'));
    let budget=book.pages<=40 && !scan ? 26_000_000:16_000_000;
    let slots=1500,next:number|undefined,pageScale=1,width=2060;
    for (const n of order) {
      const parts=groups.get(n)!;
      // 窄栏矢量图在正文中会放大。提高共用底图的分辨率，额外像素仍计入原预算。
      let cost=0,sharp=false;
      if (web) for (const p of parts) if (p.sharp) { sharp=true;break; }
      for (const {box} of parts) cost+=Math.min(2_400_000,box[2]*box[3]*(sharp?1260:600));
      const distance=Math.abs(n-focus);
      if (distance>1 && (book.pages>40 && distance>2 || cost>budget || slots<parts.size)) {
        for (const p of parts) clear(p);
        continue;
      }
      budget-=Math.min(cost,5_000_000);slots-=parts.size;
      if (next==null) for (const p of parts) if (!p.canvas && !p.failed) {
        next=n;width=sharp?3000:2060;pageScale=Math.min(1,Math.sqrt(5_000_000/cost));break;
      }
    }
    if (job) {
      if (!groups.has(job.page) || next!=null && Math.abs(job.page-focus)>1 && Math.abs(next-focus)<=1) job.life.abort();
      return;
    }
    if (next==null) return;
    const n=next,source=document.createElement('canvas'),life=new AbortController();
    job={page:n,life};
    void book.render(n,source,{width,signal:life.signal}).then(()=>{
      if (life.signal.aborted) return;
      const sx=source.width/100,sy=source.height/100;
      for (const p of groups.get(n) ?? []) {
        if (p.canvas || p.failed) continue;
        const [x,y,w,h]=p.box;
        const scale=pageScale*Math.min(1,1440/(w*sx),Math.sqrt(2_400_000/(w*sx*h*sy)));
        const canvas=document.createElement('canvas');
        canvas.width=Math.ceil(w*sx*scale);canvas.height=Math.ceil(h*sy*scale);
        canvas.getContext('2d')!.drawImage(source,x*sx,y*sy,w*sx,h*sy,0,0,canvas.width,canvas.height);
        canvas.setAttribute('aria-hidden','true');p.el.append(canvas);p.canvas=canvas;
        p.el.parentElement!.dataset.drawn='true';
      }
    }).catch(()=>{
      if (!life.signal.aborted) for (const p of groups.get(n) ?? []) if (!p.canvas) {
        p.failed=true;
        if (p.el.classList.contains('flow-crop')) p.el.textContent='加载失败，请查看原页。';
      }
    }).finally(()=>{source.width=source.height=0;job=undefined;if (groups.size) schedule();});
  }
  return {
    focus(n:number) {focus=n;schedule();},
    add(page:number,box:number[],el:HTMLElement,sharp:boolean) {
      let parts=groups.get(page);
      if (!parts) groups.set(page,parts=new Set());
      const p:Part={el,box,sharp};parts.add(p);schedule();
      return ()=>{
        clear(p);if (p.failed) el.replaceChildren();
        parts.delete(p);if (!parts.size) groups.delete(page);
        if (!groups.size) {job?.life.abort();clearTimeout(timer);timer=undefined;}
      };
    },
  };
}
type Painter=ReturnType<typeof imageQueue>;
function Ink({paint,page,box,crop,sharp=false}:{paint:Painter;page:number;box:number[];crop?:boolean;sharp?:boolean}) {
  const [x,y,w,h]=box;
  const register=useCallback((el:HTMLElement|null)=>el ? paint.add(page,[x,y,w,h],el,sharp):undefined,[paint,page,x,y,w,h,sharp]);
  return <span className={crop?'flow-crop':undefined} ref={register}/>;
}
function Expression({paint,page,expression}:{paint:Painter;page:number;expression:InlineExpression}) {
  const {box,text,aspect,mathml,typeset}=expression;
  if (mathml) return <span className="yz-script" dangerouslySetInnerHTML={{__html:mathml}}/>;
  if (typeset) return <span className="yz-inline" style={{verticalAlign:`-${typeset.descent}em`}}
    dangerouslySetInnerHTML={{__html:mathMarkup(typeset)}}/>;
  const height=expression.heightEm ?? 1.22;
  return <span className="flow-math" style={{width:`${aspect*height}em`,height:`${height}em`,verticalAlign:`-${expression.descentEm ?? .24}em`}}>
    {text}<Ink paint={paint} page={page} box={box}/></span>;
}

function cited(value:string,refs:FlowIndex['citations'],follow:(to:Destination)=>void) {
  if (!refs.size || !value.includes('[')) return value;
  return value.split(/(\[\d{1,4}\])/g).map((part,i)=>{
    const link=i%2 && refs.get(part.slice(1,-1));
    return link ? <button key={i} className="flow-cite" title={`查看参考文献 ${part}`} onClick={()=>follow(link)}>{part}</button> : part;
  });
}
function mergedStyle(marks?:PdfMark[],base?:CSSProperties) {
  return marks?.length ? Object.assign({},base,...marks.map(m=>m.style)) as CSSProperties:base;
}
interface InlineEdits {
  style:(block:string,sentence?:string,tint?:string)=>CSSProperties|undefined;
  replace:(block:string,sentence:string|undefined,original:React.ReactNode,run?:FlowRun)=>React.ReactNode;
}
function CellText({p,page,only,inline}:{p:CellParagraph;page:number;only:boolean;inline:InlineEdits}) {
  const [hover,setHover]=useState<string>();
  return <div className="cell-text" dir="auto">{cellRuns(p).map(({run:r,gap,spans},i)=>{
    const pair=r.paired?r.sentence:undefined;
    const attrs={'data-flow-run':'','data-run-page':page,'data-run-box':(r.box ?? p.box).join(','),'data-sentence':r.sentence,
      'data-tint':r.highlight,style:inline.style(p.block,r.sentence,r.highlight),
      'data-pair-active':pair && hover===pair?pair:undefined};
    return <Fragment key={i}>{gap}{(!only || !r.translation) && <span {...attrs} data-block={p.block}
      onPointerEnter={()=>setHover(pair)} onPointerLeave={()=>setHover(undefined)}>{inline.replace(p.block,r.sentence,spans?.map(({bold,italic,text},k)=>{
        const value=italic?<i>{text}</i>:text;
        return bold?<b key={k}>{value}</b>:<Fragment key={k}>{value}</Fragment>;
      }) ?? r.original)}</span>}
      {r.translation && <span {...attrs} data-linked={p.block} data-translation={r.mark?.id} data-only={only || undefined}
        onPointerEnter={()=>setHover(pair)} onPointerLeave={()=>setHover(undefined)}>{only?inline.replace(p.block,r.sentence,r.translation):r.translation}</span>}</Fragment>;
  })}</div>;
}
function Table({block,only,inline,style}:{block:FlowBlock;only:boolean;inline:InlineEdits;style?:CSSProperties}) {
  const columns=tableColumns(block);
  return <div className="flow-table" tabIndex={0} role="region" aria-label={labelFor(block)}><table className={columns?'ruled':undefined}
    data-color={style?.color} data-size={style?.fontSize} data-face={style?.fontFamily}
    style={{...style,...(columns && {'--columns':columns,minWidth:`${block.columns!.length*9}em`})} as CSSProperties}><tbody>{block.runs.map((run,i)=>{
    const cells=tableCells(run),page=run.page ?? block.page,aligned=alignedParagraphs(run);
    const Cell=!i && block.runs.length>1 && (run.cells?tableHeader(run):!cells.some(c=>/^\d/.test(c.source)))?'th':'td';
    return <tr key={i} data-block={columns?undefined:run.block} data-run-page={columns?undefined:page} data-run-box={run.box?.join(',')}
      className={aligned?'aligned':undefined} style={aligned?{'--rows':aligned} as CSSProperties:undefined}>{cells.map(({source,translation,cell,color},j)=>{
      if (cell?.paragraphs) return <Cell key={j} scope={Cell==='th'?'col':undefined}>
        {cell.paragraphs.map((p,k)=><CellText key={k} p={p} page={page} only={only} inline={inline}/>)}</Cell>;
      const id=cell?.block ?? run.block,box=cell?.box.join(','),tint=cell?.highlight ?? run.highlight;
      const s=cell?.script;
      const original=s?<span className="indexed">{s.before}{s.sub && s.sup?<span className="indices"><sub>{s.sub}</sub><sup>{s.sup}</sup></span>:
        s.sub?<sub>{s.sub}</sub>:<sup>{s.sup}</sup>}{s.after}</span>:source;
      const value=cell?.bold?<b>{original}</b>:original;
      const face=inline.style(id,run.sentence);
      return <Cell key={j} colSpan={run.colSpan} scope={run.colSpan?'colgroup':Cell==='th'?'col':undefined} data-tint={tint} style={tint?{'--tint':tint} as CSSProperties:undefined}>
        {(!only || !translation) && <span data-flow-run={cell && ''} data-block={id} data-run-page={cell && page} data-run-box={box} style={face}>
          {inline.replace(id,run.sentence,color?<span className="tinted" style={{'--cell':color} as CSSProperties}>{value}</span>:value)}</span>}
        {translation && <span data-flow-run={cell && ''} data-linked={id} data-run-page={page} data-run-box={box} style={face} data-translation={(cell?.mark ?? run.mark)?.id}>{only?inline.replace(id,run.sentence,translation):translation}</span>}
      </Cell>;
    })}</tr>;
  })}</tbody></table></div>;
}

interface Actions {
  openNotes:Props['openNotes']; locate:Props['locate']; follow:(to:Destination,from:Destination)=>void; preview:(value:Picture)=>void;
}
interface ParagraphProps extends Actions {
  block:FlowBlock; book:PdfBook; paint:Painter; aspect:number; citations:FlowIndex['citations']; only:boolean; study?:StudyGroup;
}
function Paragraph({block:b,book,paint,aspect,citations,only,study,openNotes,locate,follow,preview}:ParagraphProps) {
  const [restore,showSource]=useState(false);
  const edits=study?.edits;
  // 纯文本段的同一原段可能拆成多行。按目标只显示一次，不跨渲染复用状态。
  const firstRun=edits?.length ? new Map<string,FlowRun>():undefined;
  if (firstRun) for (const run of b.runs) if (!firstRun.has(run.block)) firstRun.set(run.block,run);
  // 续句可能并到上一页，表内还可能有独立的段号。只有完整目标才能隐藏整个段落。
  const targeted=(m:PdfMark)=>!!m.block && (!!m.sentence || b.kind==='table' || b.runs.some(r=>r.block!==m.block));
  const style=mergedStyle(edits?.filter(m=>m.style && !targeted(m)));
  const local=edits?.filter(m=>m.style && targeted(m));
  const partial=edits?.filter(m=>m.content?.placement==='replace' && targeted(m));
  const inserts=edits?.filter(m=>m.content && !partial?.includes(m)) ?? [];
  const replacing=inserts.some(m=>m.content?.placement==='replace');
  const inline:InlineEdits={
    style(block,sentence,tint) {
      const base=tint?{'--tint':tint} as CSSProperties:undefined;
      return mergedStyle(local?.filter(m=>m.block===block && (!m.sentence || m.sentence===sentence)),base);
    },
    replace(block,sentence,original,run) {
      if (!partial?.length || restore) return original;
      const match=partial.findLast(m=>m.block===block && (!m.sentence || m.sentence===sentence));
      if (!match) return original;
      if (run && !match.sentence && firstRun?.get(block)!==run) return null;
      const body=match.content!;
      return <span data-mark={match.id} data-placement="replace" style={body.style}><NoteBody inline book={book} text={body.text}/></span>;
    },
  };
  const side=inserts.some(m=>m.content?.placement==='beside');
  function extra(position:string) {
    return inserts.filter(m=>(m.content!.placement || 'after')===position).map(m=><div key={m.id} data-mark={m.id}
      className="study-insert" data-placement={position} style={m.content!.style}><NoteBody book={book} text={m.content!.text}/></div>);
  }
  const [expanded,setExpanded]=useState(false);
  const [hover,setHover]=useState<string>();
  const first=b.runs[0];
  const anchor=first && !b.crop && b.kind!=='table' ? location(first,b) : {page:b.page,box:b.box};
  const ready=b.runs.some(r=>r.translation || r.cells?.some(c=>c.paragraphs?.some(p=>p.paired?.some(q=>q.translation))));
  const grid=textTable(b);
  const canReveal=only && ready && (!b.crop || grid);
  const show=!canReveal || expanded;
  const Heading=flowTextTag(b,1), Translation=show?'p':Heading;
  const content=(translated:boolean)=>{
    let previous='';
    return b.runs.map((r,i)=>{
      const value=translated ? r.translation ?? (!show?r.original:'') : r.original;
      if (!value) return null;
      const pair=r.paired ? r.sentence : undefined;
      const gap=flowGap(previous,value,r.join);previous=value;
      const prefix=i===0 && flowPrefix.exec(value)?.[0];
      const plain=(s:string)=>b.kind==='reference' ? s : cited(s,citations,to=>follow(to,location(r,b)));
      let from=prefix ? prefix.length : 0;
      const text=[];
      const expressions=r.expressions ?? [];
      const ordered=translated && r.translation && expressions.length>1
        ? [...expressions].sort((a,b)=>(a.translatedAt ?? -1)-(b.translatedAt ?? -1)) : expressions;
      for (const expr of ordered) {
        const at=translated && r.translation ? expr.translatedAt:expr.originalAt;
        if (at==null || at<from || value.slice(at,at+expr.text.length)!==expr.text) continue;
        const end=at+expr.text.length;
        const punctuation=/^[,.;:!?，。；：！？]/.exec(value.slice(end,end+1))?.[0];
        const formula=<Expression paint={paint} page={r.page ?? b.page} expression={expr}/>;
        text.push(<Fragment key={at}>{plain(value.slice(from,at))}{punctuation?
          <span className="flow-math-tail">{formula}{punctuation}</span>:formula}</Fragment>);
        from=end+(punctuation?1:0);
      }
      text.push(<Fragment key="rest">{plain(value.slice(from))}</Fragment>);
      const runStyle=inline.style(r.block,r.sentence,r.highlight);
      const original=<>{prefix && <strong>{prefix}</strong>}{text}</>;
      const rendered=translated && show?original:inline.replace(r.block,r.sentence,original,r);
      return <Fragment key={i}>{gap}<span data-flow-run="" data-run-page={r.page ?? b.page} data-run-box={r.box?.join(',')} data-sentence={r.sentence} data-block={!translated?r.block:undefined}
        data-linked={translated?r.block:undefined} data-translation={translated?r.mark?.id:undefined} data-mark={r.mark?.id}
        data-untranslated={translated && !r.translation || undefined} data-pair-active={hover && hover===pair ? pair:undefined}
        data-tint={r.highlight || undefined} style={runStyle}
        onPointerEnter={pair?e=>{if (e.pointerType!=='touch' && !e.buttons) setHover(pair);}:undefined}
        onPointerLeave={pair?()=>setHover(undefined):undefined} onPointerDown={pair?()=>setHover(undefined):undefined}>{rendered}</span></Fragment>;
    });
  };
  return <section className="flow-paragraph" data-kind={b.kind} data-role={b.role} data-byline={b.byline} data-anchor={first?.block || undefined} data-flow-box={b.box.join(',')}>
    <div className="flow-margin">
      <button data-source-page={b.page} title={`在原始 PDF 中查看第 ${b.page} 页`} aria-label={`定位到原始 PDF 第 ${b.page} 页`} onClick={()=>locate(anchor)}><FileSearch/>{b.page}</button>
      <NotePin flow notes={study?.notes ?? []} onWrite={openNotes} anchor={{...anchor,box:inPage(anchor.box),quote:flowText(b.runs,false) || undefined,
        sentence:b.runs.length===1?anchor.sentence:undefined}}/>
    </div>
    {extra('before')}
    <div className={side?'study-beside':undefined}>
    <div className="study-main">
    {extra('prepend')}
    {replacing && !restore && extra('replace')}
    <div data-flow-text="" hidden={replacing && !restore} style={b.crop && !grid && !b.typeset && !b.mathml?style:undefined}>
      {b.mathml || b.typeset ? <div className="yz-equation" style={style} tabIndex={0} dangerouslySetInnerHTML={{__html:b.mathml ?? mathMarkup(b.typeset!)}}/>
        : grid ? <Table block={b} only={!show} inline={inline} style={style}/>
        : b.crop && b.kind==='formula' ? <div className="flow-image" data-crop="formula" role="math" aria-label={labelFor(b)}
          style={{width:b.widthEm?`${b.widthEm}em`:'100%',aspectRatio:String(b.crop[2]*aspect/b.crop[3])}}>
          <Ink paint={paint} page={b.page} crop box={b.crop}/></div>
        : b.crop ? <button className="flow-image" data-crop={b.kind} title={`放大${labelFor(b)}`} aria-label={`放大${labelFor(b)}`}
        style={{width:b.widthEm?`${b.widthEm}em`:'100%',aspectRatio:String(b.crop[2]*aspect/b.crop[3])}} onClick={()=>preview({page:b.page,area:b.crop!,label:labelFor(b)})}>
          <Ink paint={paint} page={b.page} crop box={b.crop} sharp={b.kind==='image' && b.crop[2]<46 && !!first?.original}/>
          {b.kind==='image' && <ImagePlus/>}</button>
        : show && <Heading dir="auto" style={style} className="flow-source" data-flow-side="source">{content(false)}</Heading>}
      {ready && !grid && <Translation dir="auto" style={style} className="flow-translated" data-flow-side="translation">{content(true)}</Translation>}
    </div>
    {canReveal && (!replacing || restore) && <button className="flow-reveal" data-reveal="" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}><BookOpen/>{expanded?'收起原文':'看原文'}</button>}
    {(replacing || !!partial?.length) && <button className="flow-reveal" data-note-original="" aria-pressed={restore} onClick={()=>showSource(!restore)}><BookOpen/>{restore?'看替换稿':'查看原内容'}</button>}
    {extra('append')}
    </div>
    {side && <aside>{extra('beside')}</aside>}
    </div>
    {extra('after')}
  </section>;
}

const Sheet=memo(function Sheet({n,blocks,aspect=1,journal,paint,web,only,citations,actions,marks,study,book}:FlowSheet & {
  paint:Painter;web:boolean;only:boolean;citations:FlowIndex['citations'];actions:Actions;marks?:PdfMark[];study:ReturnType<typeof flowAnchors>;book:PdfBook;
}) {
  const keys=new Map<string,number>();
  const edits=study.pageEdits.get(n);
  const decorations=edits?.filter(m=>m.style).map(({content:_,...m})=>m);
  const [restore,showSource]=useState(false);
  const replacing=edits?.some(m=>m.content?.placement==='replace');
  const side=edits?.some(m=>m.content?.placement==='beside');
  function extra(...positions:string[]) {
    return edits?.filter(m=>m.content && positions.includes(m.content.placement || 'after')).map(m=>
      <div key={m.id} data-mark={m.id} className="study-insert" data-placement={m.content!.placement || 'after'} style={m.content!.style}>
        <NoteBody book={book} text={m.content!.text}/>
      </div>);
  }
  function paragraph(b:FlowBlock) {
    const first=b.runs[0];
    const id=`${b.kind}:${first?.sentence || first?.block || first?.mark?.id || ''}:${(first?.box ?? b.box).join(',')}`;
    const ordinal=keys.get(id) ?? 0;keys.set(id,ordinal+1);
    const group=study.map.get(b);
    const entry=decorations?.length?{notes:group?.notes ?? [],edits:[...decorations,...(group?.edits ?? [])]}:group;
    return <Paragraph key={`${id}:${ordinal}`} {...actions} paint={paint} book={book} block={b} aspect={aspect} citations={citations} only={only} study={entry}/>;
  }
  const note=(b:FlowBlock)=>b.role==='metadata' || (web || journal) && b.role==='footnote';
  const notes=blocks?.filter(note);
  const original=<>
    {blocks ? blocks.filter(b=>!note(b)).map(paragraph) : <p className="flow-loading">正在整理第 {n} 页…</p>}
    {!!notes?.length && <details className="article-notes"><summary>原页附注</summary>{notes.map(paragraph)}</details>}
  </>;
  const main=replacing && !restore?extra('replace'):original;
  return <article data-reader-page={n} data-pdf-page={n} data-flow-page={n} data-journal={journal || undefined} aria-label={`原文第 ${n} 页`} aria-busy={!blocks}>
    <div className="flow-break"><button data-original-page={n} onClick={()=>actions.locate({page:n})}>第 {n} 页</button></div>
    {extra('before','prepend')}
    {side?<div className="study-beside"><div>{main}</div><aside>{extra('beside')}</aside></div>:main}
    {replacing && <button className="flow-reveal" data-note-original="" aria-pressed={restore} onClick={()=>showSource(!restore)}><BookOpen/>{restore?'看替换稿':'查看原内容'}</button>}
    {extra('append','after')}
    {study.fallback.has(n) && <div className="study-page"><NotePin flow notes={study.fallback.get(n)!} anchor={{page:n}} onWrite={actions.openNotes}/>第 {n} 页</div>}
    {marks?.map(m=><aside className="flow-annotation" key={m.id} data-mark={m.id}>
      {(m.scene || m.figure) && <button onClick={()=>actions.locate({page:n,mark:m.id,box:m.box ?? m.figure?.source})}>{m.scene?.title || '插图调整'} · 查看原版式</button>}
    </aside>)}
  </article>;
});

const article=(root:HTMLElement,n:number)=>root.querySelector<HTMLElement>(`[data-reader-page="${n}"]`);
function resolve(root:HTMLElement,to:Destination) {
  const el=article(root,to.page);
  if (!el) return;
  const block=to.block ?? to.sentence?.split('s')[0];
  const query=to.query && locationText(to.query).trim();
  const nearest=(nodes:HTMLElement[])=>{
    if (!to.box || nodes.length<2) return nodes[0];
    const [x,y,w,h]=to.box;
    const distance=(n:HTMLElement)=>{
      const box=n.dataset.runBox ?? n.dataset.flowBox;
      if (!box) return Infinity;
      const [l,t,width,height]=box.split(',').map(Number);
      return Math.hypot(l-x,t-y)+.01*Math.hypot(width-w,height-h);
    };
    return nodes.reduce((a,b)=>distance(a)<=distance(b)?a:b);
  };
  // 续句可能在上一页，重排后的同一旧段号也可能落在多段或不同栏。
  if (block || query || to.mark) {
    const runs=[article(root,to.page-1),el].flatMap(p=>p ? Array.from(p.querySelectorAll<HTMLElement>('[data-run-page]')):[]);
    const candidates=runs.filter(n=>Number(n.dataset.runPage)===to.page && (!block || block===n.dataset.block || block===n.dataset.linked));
    const translated=to.mark?runs.filter(n=>Number(n.dataset.runPage)===to.page && n.dataset.translation===to.mark):[];
    const found=(query && nearest(translated.filter(n=>locationText(n.textContent ?? '').includes(query)))) || nearest(translated) ||
      (query && nearest(candidates.filter(n=>(!to.sentence || n.dataset.sentence===to.sentence) && locationText(n.textContent ?? '').includes(query)))) ||
      (to.sentence && nearest(candidates.filter(n=>n.dataset.sentence===to.sentence))) || (block && nearest(candidates));
    if (found) return found.closest<HTMLElement>('[data-flow-text][hidden]')?.closest<HTMLElement>('.flow-paragraph') ?? found;
  }
  return to.box ? nearest(Array.from(el.querySelectorAll<HTMLElement>('[data-flow-box]'))) ?? el:el;
}

interface Anchor {
  n:number;node?:HTMLElement;offset:number;pageOffset:number;end:boolean;scroll:number;
}
// 页码仍由阅读器持久化。同一标签刷新时补上段落几何位置，不保存正文、选文或批注。
type Resume={n:number;mode:number;offset:number;pageOffset:number;box?:number[];end:boolean};
function readPosition(key:string,page:number,mode:number) {
  try {
    const value=sessionStorage.getItem(key);
    if (!value) return;
    sessionStorage.removeItem(key);
    const pos:Resume=JSON.parse(value);
    if (pos.mode===mode && pos.n===page && [pos.offset,pos.pageOffset].every(Number.isFinite) &&
        (!pos.box || Array.isArray(pos.box) && pos.box.length===4 && pos.box.every(Number.isFinite))) return pos;
  } catch { /* 禁用会话存储时仍按页恢复。 */ }
}
function useFlowScroll(track:RefObject<HTMLDivElement|null>,props:Props,layout:ReturnType<typeof useFlowPages>) {
  const {book,viewport,page,target,style,only,index,web}=props;
  const {first,last,estimate,pages}=layout;
  const anchor=useRef<Anchor|undefined>(undefined),active=useRef<string|undefined>(undefined);
  const jumped=useRef<Destination|undefined>(undefined),requested=useRef<Destination|undefined>(undefined);
  const key=`pdf-flow-position:${book.key}`,mode=web?2:only?1:0;
  const resume=useRef<Resume|null|undefined>(null);
  const move=useEffectEvent((n:number)=>props.onPage(n));
  const section=useEffectEvent((block?:string)=>props.section(block));
  useLayoutEffect(()=>{
    // 初次恢复精读时，子组件的布局 effect 先于父节点 ref 挂载。
    const root=track.current!,view=viewport.current ?? root.parentElement!;
    const list=Array.from(root.querySelectorAll<HTMLElement>('[data-reader-page]'));
    const here=list[page-first];
    const top=(el:Element)=>el.getBoundingClientRect().top-view.getBoundingClientRect().top;
    function save() {
      const rect=view.getBoundingClientRect(),line=Math.min(70,view.clientHeight*.18);
      const scroll=view.scrollTop,end=scroll>0 && view.scrollHeight-view.clientHeight-scroll<1.5;
      let lo=0,hi=list.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (list[mid].getBoundingClientRect().top-rect.top<=line) lo=mid+1;else hi=mid;
      }
      const after=list.at(-1)!.getBoundingClientRect().bottom-rect.top;
      let n=first+lo-1;
      if (!lo) n=Math.max(1,first+Math.floor((line-top(list[0]))/estimate));
      if (line>=after) n=Math.min(book.pages,last+1+Math.floor((line-after)/estimate));
      if (end) n=book.pages;
      if (!scroll) n=1;
      const sheet=list[n-first];
      const hit=sheet && document.elementFromPoint(rect.left+rect.width*.5,rect.top+line)?.closest<HTMLElement>('.flow-paragraph,details');
      const node=hit && sheet.contains(hit) ? hit:sheet;
      const pageOffset=sheet ? top(sheet):n<first ? top(list[0])+(n-first)*estimate:after+(n-last-1)*estimate;
      anchor.current={n,node,offset:node?top(node):pageOffset,pageOffset,end,scroll};
    }
    function restore(old:Anchor) {
      if (old.end) {view.scrollTop=view.scrollHeight;return;}
      if (!old.scroll && old.n===1) {view.scrollTop=0;return;}
      const sheet=list[old.n-first];
      if (!sheet) return;
      const node=old.node && sheet.contains(old.node) ? old.node:sheet;
      const offset=node===sheet ? Math.max(old.pageOffset,1-sheet.getBoundingClientRect().height+Math.min(70,view.clientHeight*.18)):old.offset;
      const delta=top(node)-offset;
      if (Math.abs(delta)>.5) view.scrollTop+=delta;
    }
    const old=anchor.current;
    if (resume.current===null) resume.current=readPosition(key,page,mode);
    if (target || resume.current?.n!==page || resume.current.mode!==mode) resume.current=undefined;
    // 异步排版可能先于 scroll 事件提交。区分布局偏移与用户拖动，保留新滚动位置。
    const moved=old && Math.abs(view.scrollTop-old.scroll)>1 &&
      Math.abs(view.scrollTop-Math.min(old.scroll,view.scrollHeight-view.clientHeight))>1;
    if (moved && target===requested.current) {jumped.current=target;resume.current=undefined;}
    const pending=target && target!==jumped.current && target.page===page;
    const saved=resume.current;
    if (saved && pages[page-first].blocks) {
      const node=saved.box && resolve(root,{page,box:saved.box});
      const details=node?.closest('details');if (details) details.open=true;
      restore({...saved,node,scroll:1});resume.current=undefined;
    } else if (pending && pages[page-first].blocks) {
      const query=target.query?.toLowerCase();
      const unmatched=target.mark && pages[page-first].unmatched?.some(r=>r.mark?.id===target.mark &&
        (!query || r.translation?.toLowerCase().replace(/\s+/g,' ').includes(query) || r.translation===r.mark?.translation));
      if (unmatched) {
        jumped.current=target;props.locate({...target,translated:true});return;
      }
      const found=resolve(root,target) ?? here;
      const details=found.closest('details');if (details) details.open=true;
      const grid=found.closest('.flow-table');
      if (grid && grid.scrollWidth>grid.clientWidth) {
        const outer=grid.getBoundingClientRect(),cell=found.getBoundingClientRect();
        if (cell.left<outer.left || cell.right>outer.right) grid.scrollLeft+=cell.left-outer.left-(outer.width-cell.width)/2;
      }
      const desired=top(found)-(found===here?0:view.clientHeight*.22);
      if (page===1 && found===here) view.scrollTop=0;
      else view.scrollTop+=here.contains(found)?Math.max(top(here),desired):desired;
      jumped.current=target;
      if (found!==here && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const flash=target.sentence || target.query ? found : found.closest('.flow-paragraph') ?? found;
        flash.animate?.([{backgroundColor:'#f0bb4966'},{backgroundColor:'transparent'}],{duration:1300});
      }
    } else if (!old || pending && target!==requested.current) {
      view.scrollTop=page===1 ? 0:view.scrollTop+top(here);
    } else if (!moved || !old.node && old.n===page) restore(old);
    requested.current=target;
    save();
    function report() {
      if (document.querySelector('dialog[open]')) return;
      const {n}=anchor.current!;
      if (n!==page) {move(n);return;}
      const headings=index.entries.filter(e=>e.page===page && e.block);
      const labels=headings.length ? Array.from(here.querySelectorAll<HTMLElement>('[data-anchor]')):[];
      const current=headings.findLast(e=>{
        const box=e.box?.join(',');
        const el=labels.find(n=>n.dataset.anchor===e.block && (!box || n.querySelector<HTMLElement>('[data-run-box]')?.dataset.runBox===box));
        return el && top(el)<view.clientHeight*.32;
      });
      const id=current && `${current.block}:${current.box?.join(',') ?? ''}`;
      if (id!==active.current) {active.current=id;section(id);}
    }
    let frame=requestAnimationFrame(report);
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(report);};
    const scroll=()=>{
      if (Math.abs(view.scrollTop-anchor.current!.scroll)>1) {jumped.current=target;resume.current=undefined;}
      save();schedule();
    };
    const resize=new ResizeObserver(()=>{
      const old=anchor.current!;
      if (Math.abs(view.scrollTop-old.scroll)<1.5) restore(old);
      save();schedule();
    });
    resize.observe(root);resize.observe(view);
    view.addEventListener('scroll',scroll,{passive:true});
    return ()=>{cancelAnimationFrame(frame);resize.disconnect();view.removeEventListener('scroll',scroll);};
  },[book,page,target,pages,style,index,first,last,estimate,viewport,track,key,mode]);
  useEffect(()=>{
    function save() {
      const pos=anchor.current;
      if (!pos || !pos.scroll) return;
      const {n,node,offset,pageOffset,end}=pos;
      const box=node?.dataset.flowBox?.split(',').map(Number);
      try {sessionStorage.setItem(key,JSON.stringify({n,mode,offset,pageOffset,box,end}));} catch { /* 退回按页恢复。 */ }
    }
    window.addEventListener('pagehide',save);
    return ()=>window.removeEventListener('pagehide',save);
  },[key,mode]);
  useEffect(()=>{
    function key(e:KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing || document.querySelector('dialog[open]')) return;
      if (e.key!=='Home' && e.key!=='End' || e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],[data-reader-panel]')) return;
      const view=viewport.current!;
      e.preventDefault();view.scrollTop=e.key==='End'?view.scrollHeight:0;
    }
    window.addEventListener('keydown',key);return ()=>window.removeEventListener('keydown',key);
  },[viewport]);
}

const emptyCitations=new Map<string,Destination>();
export function FlowReader(props:Props) {
  const {book,page,items,only,notes,style,index,web=false}=props;
  const layout=useFlowPages(book,page,items,web,props.edits);
  const {pages,first,last,estimate,ready}=layout;
  const [picture,setPicture]=useState<Picture>();
  const [back,setBack]=useState<Destination>();
  const track=useRef<HTMLDivElement>(null);
  const paint=useMemo(()=>imageQueue(book,web),[book,web]);
  useLayoutEffect(()=>paint.focus(page),[paint,page]);
  const callbacks=useRef(props);
  useLayoutEffect(()=>{callbacks.current=props;});
  const actions=useMemo<Actions>(()=>({locate:to=>callbacks.current.locate(to),openNotes:at=>callbacks.current.openNotes(at),
    preview:setPicture,follow:(to,from)=>{setBack(from);callbacks.current.go(to);}}),[]);
  const publish=useEffectEvent(()=>props.onArticle?.(pages.map(({n,blocks})=>({n,blocks}))));
  useEffect(()=>{if (pages.some(p=>p.blocks)) publish();},[web,pages]);
  useFlowScroll(track,props,layout);
  const study=useMemo(()=>flowAnchors(pages,notes,items),[pages,notes,items]);
  const marks=useMemo(()=>{
    const marks=new Map<number,PdfMark[]>();
    for (const m of items) if (m.scene || m.figure) {
      if (!marks.has(m.page)) marks.set(m.page,[]);
      marks.get(m.page)!.push(m);
    }
    return marks;
  },[items]);
  const css={'--original-size':`${style.originalSize}px`,'--translation-size':`${style.translationSize}px`,'--leading':style.leading,'--measure':`${style.measure}px`} as CSSProperties;
  return <div ref={track} className="flow-track" data-serif={style.serif} data-web={web} data-flow-ready={ready} style={css}>
    <style>{mathStyle}</style>
    {back && <button className="flow-back" onClick={()=>{props.go(back);setBack(undefined);}}><ArrowLeft/>返回引用处</button>}
    {first>1 && <div aria-hidden="true" style={{height:(first-1)*estimate}}/>}
    {pages.map(p=><Sheet key={p.n} {...p} paint={paint} actions={actions} web={web} only={!web && only} marks={marks.get(p.n)} study={study} book={book}
      citations={index.citations.size?index.citations:emptyCitations}/>)}
    {last<book.pages && <div aria-hidden="true" style={{height:(book.pages-last)*estimate}}/>}
    {picture && <Preview book={book} image={picture} close={()=>setPicture(undefined)}/>}
  </div>;
}
