import { useEffect, useRef, useState } from 'react';
import {
  Camera, Check, ChevronLeft, ChevronRight, BookOpen, Columns2, Download, ExternalLink, List, ListChecks, NotebookPen, Type,
  ChevronDown, Languages, Minus, MoveHorizontal, Plus, RotateCcw, Search, Square, SunMoon, X,
} from 'lucide-react';
import { Brand, IconButton } from '@/app/components/ui';
import type { PdfBook } from '@/core/pdf/document';
import type { PdfMark } from '@/core/pdf/types';
import type { Destination, Mode, ReaderProps, Zoom } from './Reader';
import { TRANSLATION_TARGETS } from '@/shared/selection';
import type { PdfLanguage } from '@/core/pdf/translate';
import { languages } from './useTranslation';
import { RefineControls, RefineStatus } from './RefineControls';
import { articleIndex, OutlineButton, TypeControls, type useTypesetting, type ArticlePages, type FlowIndex } from './FlowSettings';
import { flowGap,tableHeader } from '@/core/pdf/flowBase';
import { detailedPage } from '@/core/pdf/document';
import { hasChanges, refinedPage, type Refinement } from '@/core/pdf/refinePlan';

const panelTitles = { outline: '目录', search: '搜索正文与译文', theme: '阅读主题', changes: '改动列表', translateOptions: '翻译选项', typeset:'阅读排版', refine:'AI 精排' };
type Panel = keyof typeof panelTitles;
type Go = (to: Destination) => void;
type Controls = ReaderProps & {
  mode: Mode; choose: (mode: Mode) => void; zoom: Zoom; scale: number; setZoom: (zoom: Zoom) => void; go: Go;
  openNotes: () => void; notesCount: number; openExport: () => void; busy: boolean;
  outline:boolean;toggleOutline:()=>void; typesetting:ReturnType<typeof useTypesetting>; article?:ArticlePages;
};
const modes = [ ['original','原页'], ['beside','对照'], ['replace','译文页'], ['web','网页'], ['flow','精读'], ['reading','仅译文'] ] as const;
const themes = [ ['paper', '纸白'], ['sage', '浅绿'], ['dark', '深色'] ] as const;

export function ReaderControls({ book, page, title, layer, mode, paused, zoom, scale, setZoom, choose, go,
  onToggle, onChange, onCapture, onOriginal, openNotes, openExport, notesCount, busy, translation, translationOptions,
  outline, toggleOutline, typesetting, article, refinement }: Controls) {
  const flow=mode==='web'||mode==='flow'||mode==='reading';
  const checking=mode==='beside'||mode==='replace';
  const proof=checking || layer.items.some(m=>m.translation || m.figure);
  const sheet=mode!=='web' && !!refinement.translated.size;
  const visible=modes.filter(([id])=>id==='reading'?flow && mode!=='web' && proof:
    id==='beside'?proof:id==='replace'?proof && !flow:true);
  const { language, modelName, running, resume, status } = translation;
  const translateLabel = running ? '停止翻译' : resume ? '继续翻译' : '翻译全文';
  const info = `${modelName} · 译为${TRANSLATION_TARGETS[language]} · 分批发送待译文字，可能收费`;
  function start(only?:number) {
    setPanel(undefined);
    void translation.start(page,{language,only},()=>{
      if (mode==='flow' || mode==='reading' || checking) return;
      choose(layer.layout==='replace'?'replace':'beside');
    });
  }
  const bar = useRef<HTMLElement>(null);
  const [panel, setPanel] = useState<Panel>();
  const [query, setQuery] = useState('');
  // 侧栏快捷入口只打开翻译选项或聚焦按钮，用户启动翻译后才发送正文。
  useEffect(()=>{
    if (!translationOptions) return;
    if (running) bar.current?.querySelector<HTMLButtonElement>('[data-action=translate]')?.focus();
    else setPanel('translateOptions');
  },[translationOptions]);
  const visibleTheme = paused ? 'paper' : layer.theme;
  function close() {
    bar.current?.querySelector<HTMLButtonElement>(`[data-action="${panel}"]`)?.focus();
    setPanel(undefined);
  }
  function visit(to: Destination) {
    close(); go(to);
  }
  function trigger(name: Panel) {
    return { 'data-action': name, 'aria-expanded': panel === name, title: name==='search' && article?'搜索原文':panelTitles[name],
      onClick: () => setPanel(panel === name ? undefined : name) };
  }
  useEffect(() => {
    if (panel && panel !== 'search') bar.current?.querySelector<HTMLButtonElement>(panel==='translateOptions' ? '[data-translate-scope=all]' : '[data-reader-panel] button')?.focus();
  }, [panel]);
  function applyPage(input: HTMLInputElement) {
    const value = Number(input.value);
    input.value = String(page);
    if (Number.isInteger(value) && value > 0 && value <= book.pages && value !== page) go({ page: value });
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && panel) { event.preventDefault(); close(); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setPanel('search');
        bar.current?.querySelector<HTMLInputElement>('input[type=search]')?.select();
      }
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Element && !event.target.closest('[data-reader-panel], [aria-expanded]')) setPanel(undefined);
    }
    window.addEventListener('keydown', key);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside);
    };
  }, [panel]);
  const name = title || book.title || 'PDF 文档';
  const refineTitle=sheet?'AI 精排译文':'AI 排版原文';
  const panelName=panel==='refine'?refineTitle:panel==='search' && article?'搜索原文':panel && panelTitles[panel];
  const count = layer.items.length + Number(layer.theme !== 'paper');
  return <><header className="pdf-bar" ref={bar} aria-label="阅读工具">
    <div className="pdf-identity">
      <div className="pdf-brand"><Brand size={26}/><strong>页舟</strong></div>
      <h1 title={name} dir="auto">{name}</h1>
      <IconButton {...trigger('outline')} {...(flow && {'aria-expanded':outline,onClick:()=>{setPanel(undefined);toggleOutline();}})}><List/></IconButton>
      <IconButton {...trigger('search')}><Search/></IconButton>
    </div>
    <div className="pdf-pager" role="group" aria-label="翻页">
      <IconButton title="上一页" data-action="prev" disabled={page <= 1} onClick={() => go({ page: page - 1 })}><ChevronLeft/></IconButton>
      <input key={page} aria-label="页码" data-page-input="" inputMode="numeric" defaultValue={page}
        style={{ width: `${Math.max(2, String(book.pages).length) + 2}ch` }}
        onFocus={e => e.currentTarget.select()} onBlur={e => applyPage(e.currentTarget)} onKeyDown={e => {
          if (e.key === 'Escape') e.currentTarget.value = String(page);
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
        }}/>
      <span> / {book.pages}</span>
      <IconButton title="下一页" data-action="next" disabled={page >= book.pages} onClick={() => go({ page: page + 1 })}><ChevronRight/></IconButton>
    </div>
    <div className={`pdf-zoom${flow?' flow-zoom':''}`}>
      {flow ? <button {...trigger('typeset')}><Type/>排版</button> : <div className="pdf-scale" role="group" aria-label="缩放">
        <IconButton title="缩小" data-action="zoom-out" disabled={scale <= .25} onClick={() => setZoom(Math.max(.25, scale / 1.2))}><Minus/></IconButton>
        <button title="实际大小" data-action="actual" onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
        <IconButton title="放大" data-action="zoom-in" disabled={scale >= 4} onClick={() => setZoom(Math.min(4, scale * 1.2))}><Plus/></IconButton>
        <IconButton title="适宽" data-action="fit" aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}><MoveHorizontal/></IconButton>
      </div>}
      <button {...trigger('refine')} aria-label={refineTitle} title={refineTitle} data-refined={sheet?!!refinement.proofs.get(page)?.changes.length:hasChanges(refinement.edits.get(page))}><span>AI</span>{sheet?'译文精排':'原文排版'}</button>
    </div>
    <div className="pdf-modes" role="group" aria-label="阅读模式">
      {visible.map(([value,text])=><button key={value} data-mode={value} aria-pressed={mode===value} onClick={()=>choose(value)}
        title={value==='beside'?'原译对照与图文调整':value==='replace'?'按原版式看译文':value==='flow'?'双语精读':value==='web'?'原文网页阅读':text}>
        {value==='web' && <BookOpen/>}{value==='beside' && <Columns2/>}{text}</button>)}
    </div>
    <div className="pdf-translate" role="group" aria-label="PDF 翻译">
      <button className="pdf-primary" data-action="translate" aria-label={translateLabel}
        title={running ? '停止翻译，保留已保存的译文' : `${resume?.only ? `继续翻译第 ${resume.only} 页` : `${translateLabel}（${book.pages} 页）`} · ${info}`}
        onClick={()=>running ? translation.stop() : start(resume?.only)}>
        {running ? <Square fill="currentColor"/> : <Languages/>}{translateLabel}
      </button>
      {!running && <IconButton className="pdf-primary" {...trigger('translateOptions')}><ChevronDown/></IconButton>}
    </div>
    <div className="pdf-actions">
      <button title="笔记" aria-label="笔记" data-action="notes" onClick={()=>openNotes()}><NotebookPen/><span className="pdf-wide-label">笔记</span>{notesCount>0 && <span className="pdf-count">{notesCount}</span>}</button>
      <button title="导出副本" aria-label="导出副本" data-action="export" disabled={busy} onClick={openExport}><Download/><span className="pdf-wide-label">导出</span></button>
      <IconButton {...trigger('theme')}><SunMoon/></IconButton>
      <button data-action="toggle" role="switch" aria-label="显示改动" aria-checked={!!count && !paused} disabled={!count && !paused}
        title={paused ? '显示改动' : count ? '暂时隐藏改动' : '尚无改动'} onClick={onToggle}><span className="pdf-wide-label">改动</span><i/></button>
      <IconButton {...trigger('changes')}><ListChecks/></IconButton>
      <IconButton title="按页截图，可指定其他页码" data-action="capture" onClick={() => onCapture(page)}><Camera/></IconButton>
      <button title="打开原文件" aria-label="打开原文件" data-action="original" onClick={onOriginal}><ExternalLink/><span className="pdf-wide-label">原文件</span></button>
    </div>
    {panel && <section key={panel} className="pdf-panel" data-reader-panel={panel} aria-label={panelName}>
      <div className="pdf-panel-title"><h2>{panelName}</h2><IconButton title="关闭" onClick={close}><X/></IconButton></div>
      {panel === 'theme' && themes.map(([theme, label]) => <button className="pdf-theme" key={theme} data-set-theme={theme}
        aria-pressed={theme === visibleTheme} onClick={() => {
          if (theme !== layer.theme) onChange({ theme });
          if (paused) onToggle();
          close();
        }}><i/>{label}{theme === visibleTheme && <Check/>}</button>)}
      {panel === 'translateOptions' && <>
        <button className="pdf-scope" data-translate-scope="all" onClick={()=>start()}>翻译全文<small>共 {book.pages} 页</small></button>
        <button className="pdf-scope" data-translate-scope="current" onClick={()=>start(page)}>只翻本页<small>第 {page} 页</small></button>
        <label>译为{translation.locked ? <strong>{TRANSLATION_TARGETS[language]}</strong> :
          <select value={language} onChange={e=>translation.setLanguage(e.target.value as PdfLanguage)}>
            {languages.map(l=><option key={l} value={l}>{TRANSLATION_TARGETS[l]}</option>)}
          </select>}</label>
        <p>{modelName}。只发送待译文字，模型服务可能收费。{translation.locked && '本书沿用已有译文的语言。'}</p>
        {layer.items.some(m=>m.page===page && m.prose) && <p>本页已有按短语保存的译稿，续译时保留原有内容和排版。</p>}
      </>}
      {panel === 'refine' && <RefineControls key={String(sheet)} refinement={refinement} sheet={sheet} translating={running} page={page} pages={book.pages} close={close}
        show={()=>{
          if (sheet) {if (!checking) choose(layer.layout==='replace'?'replace':'beside');}
          else if (!flow) choose('web');
        }}/>}
      {panel === 'typeset' && <TypeControls {...typesetting} web={mode==='web'}/>}
      {panel === 'changes' && <Changes layer={layer} go={visit} onChange={onChange}/>}
      {panel === 'outline' && <Outline book={book} go={visit} edits={refinement.edits}/>}
      {panel === 'search' && <SearchText edits={refinement.edits} book={book} go={visit} items={layer.items} query={query} setQuery={setQuery} article={article}/>}
    </section>}
  </header>
  <RefineStatus refinement={refinement}/>
  {status && <div className="pdf-translation-status" data-translation-status={status.phase}>
    {running && status.progress && <progress aria-label="已处理页数" value={status.progress.processed} max={status.progress.total}/>}
    <span role={status.phase==='error'?'alert':'status'}>{status.message}</span>
    {running ? <small>{modelName} · {TRANSLATION_TARGETS[language]}</small> : <IconButton title="关闭翻译提示" onClick={translation.dismiss}><X/></IconButton>}
  </div>}</>;
}

function Outline({ book, go, edits }: { book: PdfBook; go: Go; edits:Refinement }) {
  const [outline,setOutline]=useState<FlowIndex['entries']>();
  useEffect(()=>{
    let alive=true;
    async function read() {
      const native=await book.outline().catch(()=>[]);
      if (!alive) return;
      // 原页优先使用书签。无书签的论文与网页视图共用标题和坐标，不把表格内编号句纳入目录。
      const changed=[...edits].filter(([,patch])=>hasChanges(patch)).map(([n])=>n);
      if (native.length) {
        setOutline(native);
        if (!changed.length) return;
      }
      const result:FlowIndex['entries']=[];
      const pages=native.length || book.pages>64 ? changed.sort((a,b)=>a-b).slice(0,120) : Array.from({length:book.pages},(_,i)=>i+1);
      for (const n of pages) {
        if (!alive || result.length>=300) break;
        const blocks=await detailedPage(book,n).then(data=>refinedPage(data,edits.get(n))).catch(()=>undefined);
        if (!alive || !blocks) continue;
        result.push(...articleIndex([{n,blocks}],[]).entries);
        if (!native.length && result.length) setOutline(result.slice());
      }
      const replaced=new Set(result.map(e=>e.page));
      if (alive) setOutline([...result,...native.filter(e=>!replaced.has(e.page))].sort((a,b)=>a.page-b.page));
    }
    void read();return ()=>{alive=false;};
  },[book,edits]);
  if (!outline?.length) return <p role="status">{outline?'暂无目录，可按页码跳转或搜索原文。':'正在读取目录…'}</p>;
  return <div className="pdf-results">{outline.map((entry,i)=>
    <OutlineButton key={i} entry={entry} onClick={()=>go({page:entry.page,box:entry.box})}/>)}</div>;
}

type Match = Destination & { snippet: string };
async function searchArticle(book:PdfBook,article:ArticlePages,edits:Refinement,needle:string,alive:()=>boolean) {
  const hits:Match[]=[],prepared=new Map(article.map(({n,blocks})=>[n,blocks]));
  let errors=0;
  for (let n=1;n<=book.pages && alive();n++) {
    const blocks=prepared.get(n) ?? await detailedPage(book,n).then(data=>refinedPage(data,edits.get(n))).catch(()=>undefined);
    if (!blocks) { errors++; continue; }
    for (const b of blocks) {
      if (b.kind==='table' && b.runs[0]?.cells) {
        const header=b.runs[0],columns=tableHeader(header)?header.cells:undefined;
        for (const r of b.runs) for (const [j,cell] of (r.cells ?? []).entries()) {
          if (cell.paragraphs) {
            for (const p of cell.paragraphs) {
              const text=p.original.replace(/\s+/g,' '),at=text.toLowerCase().indexOf(needle);
              if (at<0) continue;
              const label=header!==r?columns?.[j]?.original:undefined;
              const snippet=[label?.slice(0,30),text.slice(Math.max(0,at-22),at+needle.length+42)].filter(Boolean).join(' · ');
              hits.push({page:r.page ?? n,block:p.block,box:p.box,snippet,query:needle});
              if (hits.length===150) return {hits,errors};
            }
            continue;
          }
          const raw=cell.original.replace(/\s+/g,' '),s=cell.script;
          const text=s && !raw.toLowerCase().includes(needle)?s.before+s.sub+s.sup+s.after:raw;
          const at=text.toLowerCase().indexOf(needle);
          if (at<0) continue;
          const column=header!==r && j?columns?.[j]?.original:undefined;
          const row=j?r.cells?.[0]?.original:undefined;
          const snippet=[column,row,text.slice(Math.max(0,at-22),at+needle.length+42)].filter(Boolean).join(' · ');
          hits.push({page:r.page ?? n,block:cell.block,box:cell.box,snippet});
          if (hits.length===150) return {hits,errors};
        }
        continue;
      }
      if (b.crop) continue;
      let text='';
      const ends=b.runs.map(r=>{
        text+=flowGap(text,r.original,r.join)+r.original.replace(/\s+/g,' ');
        return text.length;
      });
      const at=text.toLowerCase().indexOf(needle);
      if (at<0) continue;
      const run=b.runs[ends.findIndex(end=>end>at)] ?? b.runs.at(-1);
      if (run) hits.push({page:run.page ?? n,block:run.block,box:run.box,snippet:text.slice(Math.max(0,at-22),at+needle.length+42)});
      if (hits.length===150) return {hits,errors};
    }
    if (!prepared.has(n) && n%6===0) await new Promise(resolve=>setTimeout(resolve,0));
  }
  return {hits,errors};
}
function SearchText({ book, query, setQuery, go, items, article, edits }: { book: PdfBook; query: string; setQuery: (q: string) => void; go: Go; items: PdfMark[]; article?:ArticlePages; edits:Refinement }) {
  const needle = query.trim().toLowerCase().replace(/\s+/g, ' ');
  const [matches, setMatches] = useState<Match[]>([]);
  const locate = (match: Match) => go({ ...match, query: needle });
  const [status, setStatus] = useState('');
  useEffect(() => {
    let alive = true;
    setMatches([]); setStatus(needle ? '正在搜索…' : article?'在网页正文中查找。':'在原文和已保存的译文中查找。');
    if (!needle) return;
    async function search() {
      if (article) {
        const {hits,errors}=await searchArticle(book,article,edits,needle,()=>alive);
        if (!alive) return;
        setMatches(hits);
        setStatus((hits.length===150?'已显示前 150 段':hits.length?`找到 ${hits.length} 处匹配`:'原文中没有匹配项')+(errors?`，${errors} 页读取失败`:''));
        return;
      }
      const hits: Match[] = [];
      for (const {page,translation,block,sentence,id} of items) {
        if (!translation) continue;
        const text=translation.replace(/\{\{\d+\}\}/g,'〔原式〕').replace(/\s+/g,' '), at=text.toLowerCase().indexOf(needle);
        if (at<0) continue;
        hits.push({page,block,sentence,mark:id,translated:true,snippet:`译 · ${text.slice(Math.max(0,at-22),at+needle.length+42)}`});
        if (hits.length>=150) {setMatches(hits);setStatus('已显示前 150 条匹配');return;}
      }
      let errors = 0;
      for (let page = 1; page <= book.pages && alive; page++) {
        try {
          const data = await book.page(page);
          if (!alive) return;
          for (const block of data.blocks) {
            const text = block.text.replace(/\s+/g, ' ');
            const index = text.toLowerCase().indexOf(needle);
            if (index < 0) continue;
            hits.push({ page, block: block.id, snippet: (index > 22 ? '…' : '') + text.slice(Math.max(0, index - 22), index + needle.length + 42) });
            if (hits.length >= 150) {
              setMatches(hits); setStatus('已显示前 150 段，可输入更多文字缩小范围。'); return;
            }
          }
        } catch { errors++; }
        if (alive && (page === 1 || !(page % 8))) {
          setMatches([...hits]); setStatus(`已查找 ${page} / ${book.pages} 页`);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      if (!alive) return;
      setMatches(hits);
      setStatus((hits.length ? `找到 ${hits.length} 处匹配` : '原文和译文中均无匹配项') + (errors ? `，${errors} 页读取失败` : ''));
    }
    const timer = setTimeout(search, 220);
    return () => { alive = false; clearTimeout(timer); };
  }, [book, needle, items, article, edits]);
  return <>
    <input type="search" autoFocus value={query} onChange={e => setQuery(e.target.value)} aria-label={article?'搜索原文':'搜索正文与译文'} placeholder={article?'搜索原文':'搜索原文或译文'}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) locate(matches[0]); }}/>
    <p role="status">{status}</p>
    <div className="pdf-results">{matches.map((match,i) => <button key={match.mark ?? `${match.page}-${match.block}-${i}`} data-match-page={match.page} onClick={() => locate(match)}>
      <span dir="auto">{match.snippet}</span><small>第 {match.page} 页</small></button>)}</div>
  </>;
}

function Changes({ layer: { items, theme }, go, onChange }: Pick<ReaderProps, 'layer' | 'onChange'> & { go: Go }) {
  if (!items.length && theme === 'paper') return <p>暂无改动。点「翻译全文」生成对照译文，或在侧栏让页舟批注、演示。</p>;
  const groups = new Map<string, PdfMark[]>();
  for (const item of items) {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group)!.push(item);
  }
  return <div className="pdf-results">
    {theme !== 'paper' && <div className="pdf-group pdf-group-title">
      <strong>阅读主题</strong><small>{theme === 'sage' ? '浅绿' : '深色'}</small>
      <button data-action="reset-theme" onClick={() => onChange({ theme: 'paper' })}>恢复纸白</button>
    </div>}
    {Array.from(groups, ([group, records]) => <section className="pdf-group" key={group}>
    <div className="pdf-group-title"><strong dir="auto">{group}</strong><small>{records.length} 项</small>
      <button data-remove-group={group} onClick={() => onChange({ remove: { group } })}>撤销整组</button></div>
    {records.map(item => <div className="pdf-item" key={item.id}>
      <button data-locate-item={item.id} onClick={() => go({ page: item.page, mark: item.id, block: item.block, sentence: item.sentence, box: item.box })}>
        <small>第 {item.page} 页</small><span dir="auto">{item.translation?.replace(/\{\{\d+\}\}/g,'〔原式〕') || item.note || item.button?.label || item.scene?.title || item.content?.text || (item.figure ? '图文排版' : item.style ? '阅读样式' : '高亮')}</span></button>
      <IconButton title="撤销此项" data-remove-item={item.id} onClick={() => onChange({ remove: { group, id: item.id } })}><RotateCcw/></IconButton>
    </div>)}
  </section>)}</div>;
}
