import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, AtSign, Blocks, ChevronDown, CircleOff, File, Globe, LoaderCircle, Paperclip, PenLine, Plus, Square, SquareMousePointer, X, Zap } from 'lucide-react';
import { listTabs, toTabRef } from '@/core/browser/tabs';
import { pageAccess } from '@/core/browser/pageAccess';
import { isPdfTab } from '@/core/pdf/address';
import { PdfAccess } from './PdfAccess';
import { modelToolEnabled, providerLabel, resolveModel } from '@/shared/settings';
import { modelLabel } from '../settings/ModelPicker';
import type { Attachment, ModelRef, PageQuote, PageText, QuickPrompt, Settings, TabRef } from '@/shared/types';
import { PageTextCard } from './PageTextCard';
import { PageChanges, PageDisplay, type PageControls } from './PageChanges';
import { ContextMeter, type ContextControls } from './ContextMeter';
import { QuoteList } from './QuoteList';
import { IconButton, Modal, Row, Toggle } from '../ui';
import type { SettingsTab } from '../settings/Settings';

export interface Draft {
  input: string;
  quotes: PageQuote[];
  mentions: TabRef[];
  page?: { target: TabRef; snapshot: PageText };
  attachments: Attachment[];
}
export interface Switches { web: boolean; pages: boolean; mcp: boolean }
interface Props {
  draft: Draft;
  set: (v: Partial<Draft>) => void;
  options: Switches;
  toggle: (v: Partial<Switches>) => void;
  settings: Settings;
  compare: ModelRef[];
  removeCompare: (index: number) => void;
  tab: TabRef | null;
  sending: boolean;
  inactive: boolean;
  parsing: boolean;
  send: () => void;
  stop: () => void;
  choose: () => void;
  configure: (tab: SettingsTab) => void;
  pageChanges: PageControls;
  context: ContextControls;
  prompt: (p: QuickPrompt) => void;
  attach: (files: File[], asWorkfile?: boolean) => void;
  attachPage: () => void;
  openPdf: () => void;
}

export function mentionBefore(text: string, position: number) {
  const m = /(?:^|[^\w.+-])[@＠]([^\s@＠]{0,80})$/.exec(text.slice(0, position));
  return m ? { query: m[1].toLowerCase(), start: position - m[1].length - 1, end: position } : null;
}

export function Composer({ draft, set, options, toggle, settings, compare, removeCompare, tab, sending, inactive, parsing, send, stop, choose, configure, pageChanges, context, prompt, attach, attachPage, openPdf }: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const workfile = useRef<HTMLInputElement>(null);
  const [popup, setPopup] = useState<'more' | 'prompts' | null>(null);
  const [mention, setMention] = useState<ReturnType<typeof mentionBefore>>(null);
  const [tabs, setTabs] = useState<(TabRef & { caption: string })[]>([]);
  const [index, setIndex] = useState(0);
  const [drag, setDrag] = useState(false);
  const model = resolveModel(settings);
  const selected = model?.model;
  const enabled = !!selected?.tools;
  const canImport = modelToolEnabled(settings, 'stage_file');
  const canSearch = enabled && !settings.tools.disabled.includes('web_search');
  const access = useMemo(() => pageAccess(tab?.url), [tab?.url]);
  const byUrl = access.kind === 'url';
  const noFetch = settings.tools.disabled.includes('fetch_url');
  const readable = !!tab && (!byUrl || (access.network !== 'never' && !noFetch));
  const canInspect = enabled && options.pages && access.kind === 'page' && !isPdfTab(tab) && !settings.tools.disabled.includes('inspect_form');
  const canFill = !settings.tools.disabled.includes('fill_form');
  const hasMcp = settings.mcp.servers.some(s => s.enabled);
  const mode = settings.tools.approvalMode;
  const mcpNote = mode === 'all' ? '启用的工具直接执行，包括写入和删除' : mode === 'read' ? '自动执行标为只读且无破坏性标记的工具，其余先询问' : '每次调用前询问';
  const candidates = mention ? tabs.filter(t => !draft.mentions.some(m => m.tabId === t.tabId) && `${t.title} ${t.url}`.toLowerCase().includes(mention.query)).slice(0, 40) : [];
  const refresh = async () => setTabs((await listTabs()).flatMap(t => {
    const { kind, network, site } = pageAccess(t.url);
    if (kind === 'blocked' || (kind === 'url' && (noFetch || network === 'never'))) return [];
    return [{ ...toTabRef(t), caption: kind === 'url' ? `${site} · 网址版` : site }];
  }));
  useEffect(() => {
    const el = input.current!;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
  }, [draft.input]);
  useEffect(() => {
    if (!mention) return;
    document.getElementById(`option-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [index, mention]);
  function update(value: string, caret: number) {
    set({ input: value });
    const next = enabled && !sending ? mentionBefore(value, caret) : null;
    if (next && !mention) void refresh();
    setMention(next); setIndex(0);
  }
  function showMentions() {
    const el = input.current!;
    const pos = el.selectionStart;
    const value = draft.input.slice(0, pos) + '@' + draft.input.slice(el.selectionEnd);
    set({ input: value }); setMention({ start: pos, end: pos + 1, query: '' }); setIndex(0); void refresh();
    el.focus(); requestAnimationFrame(() => el.setSelectionRange(pos + 1, pos + 1));
  }
  function pick(t: TabRef) {
    if (!mention) return;
    const next = draft.input.slice(0, mention.start) + draft.input.slice(mention.end);
    set({ input: next, mentions: [...draft.mentions, t] });
    toggle({ pages: true }); setMention(null);
    input.current?.focus(); requestAnimationFrame(() => input.current?.setSelectionRange(mention.start, mention.start));
  }
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (mention) {
      if (e.key === 'Escape') { e.preventDefault(); setMention(null); return; }
      if (candidates.length) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault(); setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length); return;
        }
        if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); pick(candidates[index] || candidates[0]); return; }
      }
    }
    if (e.key === 'Backspace' && !draft.input && draft.mentions.length) set({ mentions: draft.mentions.slice(0, -1) });
    if (e.key === 'Enter' && !e.shiftKey && (settings.ui.sendKey === 'enter' || e.ctrlKey || e.metaKey)) {
      e.preventDefault(); setMention(null); if (!sending && !parsing) send();
    }
  }
  const sourceText = !selected ? '未连接模型' : !options.pages ? '网页读取已关闭' : !tab ? '未找到可读页面'
    : !readable ? (noFetch ? '读取网址已关闭' : '当前页受保护') : tab.title;
  const urlMode = !!selected && options.pages && byUrl && readable;
  const sourceHint = !options.pages ? '点击开启网页读取' : urlMode ? '只读取未登录的网址版'
    : !readable ? (byUrl && noFetch ? '在「设置 → 工具」中开启「读取网址」' : '请切换到可读网页，或粘贴文字')
      : enabled ? '按需读取，点击关闭并移除网页快照' : '手动附加网页文字，点击关闭';
  return <div className="composer-wrap" inert={inactive}>
    <div className="inner">
      <div className="context-line">
        <button className={`source-toggle grow ${selected && options.pages && readable ? 'ready' : ''}`} aria-label="当前页读取" aria-pressed={!!selected && options.pages} disabled={!selected || sending || parsing}
          title={`${sourceText} · ${sourceHint}`} onClick={() => toggle({ pages: !options.pages })}>
          {urlMode ? <Globe/> : selected && options.pages && readable ? <SquareMousePointer/> : <CircleOff/>}
          <span className="truncate">{sourceText}</span>{urlMode && <span className="source-mode">网址版</span>}
        </button>
        {tab && isPdfTab(tab) ? <PdfAccess tab={tab} disabled={sending || parsing} enabled={options.pages} open={openPdf}/>
          : <PageDisplay controls={pageChanges} disabled={sending || parsing}/>}
        {selected && readable && options.pages && !draft.page && <button className="attach-page" aria-label={isPdfTab(tab) ? '附加 PDF 全文' : '附加整页文字'} disabled={sending || parsing}
          title={isPdfTab(tab) ? '附加整份 PDF 可提取的文字（最多 6 万字符），发送前可以预览' : urlMode ? '附加网址版文字，发送前可以预览' : '把当前页文字附到下一条问题，发送前可以预览'} onClick={attachPage}>{isPdfTab(tab) ? '附全文' : '附整页'}</button>}
        {enabled && mode === 'all' && <button className="auto-mode" disabled={sending || parsing} title="填表、未指定的网页操作、查阅其他对话、访问疑似私人地址、导入请求方式不明的文件和发送音轨仍需确认。点击更改" onClick={() => configure('tools')}><Zap/>全部自动</button>}
        {enabled && hasMcp && <button className="mcp-toggle" title={mcpNote} disabled={sending} aria-pressed={options.mcp} onClick={() => toggle({ mcp: !options.mcp })}><Blocks/> MCP</button>}
      </div>
      <div className={`composer ${drag ? 'drag' : ''}`} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => {
        e.preventDefault(); setDrag(false); if (!sending && !parsing) attach(Array.from(e.dataTransfer.files));
      }}>
        {mention && <div className="mentions" id="tabs" role="listbox" aria-label="引用网页">
          <div className="split"><b>引用网页</b><small>↑ ↓ 选择，Enter 确认</small></div>
          {!candidates.length && <p className="muted">没有匹配的可读标签页</p>}
          {candidates.map((t, i) => <button key={t.tabId} role="option" type="button" id={`option-${i}`} aria-selected={index === i} onMouseDown={e => e.preventDefault()} onClick={() => pick(t)}>
            <Globe/><div className="grow"><strong className="truncate">{t.title}</strong><small className="truncate">{t.caption}</small></div>{t.tabId === tab?.tabId && <small>当前页</small>}
          </button>)}
        </div>}
        {compare.length > 0 && <div className="compare-draft"><small>下一条也发送给</small><div className="chips">{compare.map((ref, i) => <button key={i} className="chip" title={`取消对比 ${modelLabel(settings, ref)}`} onClick={() => removeCompare(i)}><span className="truncate">{modelLabel(settings, ref)}</span><X/></button>)}</div></div>}
        {(draft.mentions.length > 0 || draft.attachments.length > 0 || parsing) && <div className="chips">
          {draft.mentions.map(t => <button className="chip" key={t.tabId} title={`移除 ${t.title}`} onClick={() => set({ mentions: draft.mentions.filter(x => x.tabId !== t.tabId) })}><AtSign/><span className="truncate">{t.title}</span><X/></button>)}
          {draft.attachments.map(a => <button className="chip" key={a.id} title={`${a.name} · ${a.summary || '图片'} · 点击移除`} onClick={() => set({ attachments: draft.attachments.filter(x => x.id !== a.id) })}>
            {a.kind === 'image' ? <img src={a.dataUrl} alt=""/> : <File/>}<span className="truncate">{a.name}</span><X/></button>)}
          {parsing && <small className="line"><LoaderCircle className="spin"/>正在提取内容…</small>}
        </div>}
        {draft.page && <PageTextCard page={draft.page.snapshot} compare={!!compare.length} remove={() => set({ page: undefined })}/>}
        {!!draft.quotes.length && <QuoteList quotes={draft.quotes} change={quotes => { set({ quotes }); input.current?.focus(); }}/>}
        <textarea id="chatInput" rows={2} aria-label="消息" ref={input} aria-controls={mention ? 'tabs' : undefined} aria-activedescendant={mention ? `option-${index}` : undefined}
          placeholder={draft.quotes.length ? '针对引用内容提问…' : draft.page ? '针对附加的网页文字提问…' : enabled ? isPdfTab(tab) && options.pages ? '问问这份 PDF，输入 @ 引用其他文档' : '问问页舟，输入 @ 引用网页' : selected ? '输入消息…' : '先连接模型，再开始对话'} value={draft.input}
          onChange={e => update(e.target.value, e.target.selectionStart)} onKeyDown={keyDown} onBlur={() => setMention(null)}
          onPaste={e => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); if (!sending && !parsing) attach(files); } }}/>
        <div className="composer-actions">
          <input hidden ref={file} type="file" multiple aria-label="添加附件" accept={`image/png,image/jpeg,image/webp,.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.json,.xml,.js,.py,.ts,.html,.log${canImport ? ',audio/*,video/*,.mkv,.m4a,.m4v,.mka,.srt,.vtt,.flv,.m4s' : ''}`} onChange={e => { attach(Array.from(e.target.files || [])); e.target.value = ''; }}/>
          <IconButton title="添加附件" disabled={sending || parsing} onClick={() => file.current?.click()}><Paperclip/></IconButton>
          <IconButton title="引用标签页" disabled={!enabled || sending} onClick={showMentions}><AtSign/></IconButton>
          <button className="web" disabled={!canSearch || sending} aria-pressed={canSearch && options.web} title={canSearch ? '允许模型联网搜索' : '先开启模型的「工具调用」和「联网搜索」'} onClick={() => toggle({ web: !options.web })}><Globe/>联网</button>
          <IconButton title="更多工具" onClick={() => setPopup('more')}><Plus/></IconButton>
          <div className="grow"/>
          {selected && <ContextMeter {...context} draft={draft} settings={settings} options={options} tab={tab} sending={sending} disabled={parsing}
            configure={() => configure('general')}/>}
          {sending ? <IconButton title="停止生成" className="send" onClick={stop}><Square size={14} fill="currentColor"/></IconButton> :
            <IconButton title="发送" className="send" disabled={parsing || (!draft.input.trim() && !draft.attachments.length)} onClick={send}><ArrowUp/></IconButton>}
        </div>
      </div>
      <div className="composer-meta"><button className="model-select" disabled={sending} onClick={choose} aria-label={selected ? `切换模型：${selected.id}` : '连接模型'}>
        <span className={`status-dot ${selected ? 'online' : ''}`}/><span className="truncate">{model && selected ? `${providerLabel(settings, model.provider)} · ${selected.id}` : '连接模型'}</span><ChevronDown/>
      </button><small>{settings.ui.sendKey === 'enter' ? 'Enter' : 'Ctrl + Enter'} 发送</small></div>
    </div>
    {popup === 'more' && <Modal title="对话工具" close={() => setPopup(null)}>
      <PageChanges controls={pageChanges} disabled={sending || parsing}/>
      {canInspect && <button type="button" className="entry" disabled={sending || parsing} onClick={() => {
        setPopup(null);
        const lead = '看看这页的表单，告诉我哪些项必填、有哪些选择。缺什么信息就问我。';
        prompt({ id: 'form', name: '帮我填表', autoSend: false, prompt: canFill ? `${lead}我确认后帮我填写，提交由我来操作。` : lead });
      }}><PenLine/>{canFill ? '帮我填表' : '解释表单'}</button>}
      {canImport && <>
        <input type="file" hidden multiple ref={workfile} aria-label="选择工作文件" onChange={e => {
          const chosen = Array.from(e.target.files || []);
          if (chosen.length) { attach(chosen, true); setPopup(null); }
          e.target.value = '';
        }}/>
        <button type="button" className="entry" disabled={sending || parsing} onClick={() => workfile.current?.click()}><Paperclip/>添加工作文件</button>
      </>}
      {options.pages && selected && (draft.page || readable) && <button className="entry" disabled={sending || parsing} onClick={() => {
        setPopup(null); if (draft.page) set({ page: undefined }); else attachPage();
      }}><SquareMousePointer/>{draft.page ? '移除本次网页文字' : isPdfTab(tab) ? '本次附加 PDF 全文' : '本次附加整页文字'}</button>}
      <button className="entry" onClick={() => setPopup('prompts')}><Zap/>快捷提示</button>
      {selected && <Row title="网页读取" note={!enabled ? '仅手动附加网页文字' : settings.tools.disabled.includes('list_tabs') ? '仅当前页和 @ 引用页' : mode === 'ask' ? '访问其他标签页前询问' : '按需读取网页内容'}><Toggle label="网页读取" value={options.pages} disabled={sending || parsing} change={pages => toggle({ pages })}/></Row>}
      {hasMcp && enabled && <Row title="允许使用 MCP" note={mcpNote}><Toggle label="允许使用 MCP" value={options.mcp} disabled={sending} change={mcp => toggle({ mcp })}/></Row>}
      <nav className="tool-links" aria-label="工具相关设置">
        <button disabled={sending} onClick={() => configure('tools')}>工具设置</button>
        <button disabled={sending} onClick={() => configure('search')}>搜索设置</button>
        <button disabled={sending} onClick={() => configure('mcp')}>MCP 设置</button>
      </nav>
    </Modal>}
    {popup === 'prompts' && <Modal title="快捷提示" close={() => setPopup(null)}>{settings.quickPrompts.map(p => <button key={p.id} className="entry" disabled={sending || !p.prompt.trim()} onClick={() => { setPopup(null); prompt(p); }}>{p.name}</button>)}</Modal>}
  </div>;
}
