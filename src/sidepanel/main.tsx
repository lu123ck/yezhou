import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, ChevronRight, FileText, History as HistoryIcon, Languages, LoaderCircle, MessageSquarePlus, ScanText, Settings2, TextSearch, X } from 'lucide-react';
import { Boat, Brand, IconButton, Modal } from '@/app/components/ui';
import { Settings, type SettingsTab } from '@/app/components/settings/Settings';
import { ModelPicker, modelLabel } from '@/app/components/settings/ModelPicker';
import type { EditControls } from '@/app/components/chat/QuestionEdit';
import { FormReview, type PendingForm } from '@/app/components/chat/FormReview';
import { DraftReview, type PendingDraft } from '@/app/components/chat/DraftReview';
import type { ReviewDraft } from '@/core/drafts/protocol';
import { clearUndo } from '@/core/drafts/session';
import { pageControls } from '@/app/components/chat/PageChanges';
import type { FormChange, ReviewForm } from '@/core/forms/protocol';
import { History } from '@/app/components/history/History';
import { Messages, ReuseFile } from '@/app/components/chat/Messages';
import { PageLinks } from '@/app/components/chat/rich/PageLink';
import { Composer, type Draft, type Switches } from '@/app/components/chat/Composer';
import { runComparison } from '@/core/agent/compare';
import { liveOnlyRequest } from '@/core/agent/run';
import { receiptScopeKey } from '@/core/agent/receipts';
import { clearAddresses } from '@/core/workbench/resourceAddress';
import { clearPageCache, SourceStore } from '@/core/content/sources';
import { IMPORT_LIMIT, MB, WORKSPACE_LIMIT } from '@/core/workbench/protocol';
import { blobToDataUrl, downscaleImage, getActiveTab, listTabs, toTabRef, watchNavigation } from '@/core/browser/tabs';
import { parseDocument } from '@/core/files';
import { capturePageText, checkPageTarget } from '@/core/content/pageText';
import { mcpManager } from '@/core/mcp/manager';
import { putConversation, updateDigest, type StoredDocument } from '@/core/storage/db';
import { editQuestion, messageTitle, switchVersion } from '@/core/storage/versions';
import { clearResume, readDraft, readQuotes, rememberConversation, restoreConversation, saveDraft, saveQuotes } from '@/core/storage/resume';
import { addQuote, MAX_QUOTES, validPageQuote } from '@/shared/selection';
import { uid } from '@/core/util/id';
import { errorMessage } from '@/core/util/async';
import { pageAccess } from '@/core/browser/pageAccess';
import { identifyPdf, isPdfTab, readerId } from '@/core/pdf/address';
import { DEFAULT_QUICK_PROMPTS } from '@/shared/constants';
import { askReader, showReader } from '@/core/pdf/session';
import { rememberTab, restoreTab } from '@/core/browser/tabIndex';
import { enabledModel, loadSettings, modelToolEnabled, modelToolsKey, normalizeSettings, resolveModel, saveSettings, SETTINGS_KEY } from '@/shared/settings';
import type { Attachment, ChatMessage, Conversation, ConversationDigest, ModelRef, PageQuote, PendingAction, QuickPrompt, Settings as Config, TabRef } from '@/shared/types';
import './style.css';

const emptyDraft = (): Draft => ({ input: '', quotes: [], mentions: [], attachments: [] });
function savedDraft(id?: string): Draft {
  return { ...emptyDraft(), input: readDraft(id), quotes: readQuotes(id) };
}
function fresh(): Conversation {
  return { id: uid('chat'), title: '新对话', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
}
interface Approval { title: string; detail: string; decide: (yes: boolean) => void }
const focusInput = () => requestAnimationFrame(() => document.getElementById('chatInput')?.focus());

function quotePrompts(quotes: PageQuote[]) {
  if (quotes.length > 1) return ['比较这几段的异同', '它们有什么关联？', '整理成要点'];
  switch (quotes[0].result?.action) {
    case 'translate': return ['为什么这样翻译？', '还有哪些译法？', '给我一个例句'];
    case 'explain': return ['举个例子', '换个通俗的说法', '容易误解的地方有哪些？'];
    case 'summarize': return ['展开讲讲关键点', '对照原文检查遗漏', '提炼成一句话'];
    default: return ['解释这段话', '翻译成中文', '提炼要点'];
  }
}

function Welcome({ settings, setup, prompt, quotes, suggest, pdf }: { settings: Config; setup: () => void; prompt: (p: QuickPrompt) => void; quotes: PageQuote[]; suggest: (text: string) => void; pdf:boolean }) {
  const selected = resolveModel(settings);
  const actions = [
    { id: 'qp-summary', Icon: FileText, title: pdf ? '总结当前 PDF' : '总结当前网页' }, { id: 'qp-zh', Icon: Languages, title: pdf ? '对照翻译 PDF' : '翻译网页正文' },
    { id: 'qp-explain', Icon: ScanText, title: '解释选中文字' }, { id: 'qp-compare', Icon: TextSearch, title: '对比多个页面' },
  ];
  return <main className="scroll welcome"><div className="inner">
    <Boat/>
    <h2>{!selected ? '欢迎使用页舟' : quotes.length ? '想问点什么？' : '今天想了解什么？'}</h2>
    {!selected ? <>
      <p>连接你的模型服务，开始阅读网页、<br/>对比资料，或和 AI 聊聊。</p>
      <button className="primary setup" onClick={setup}>连接模型服务<ArrowUpRight/></button>
      <small>支持 OpenAI 兼容接口，自动获取模型列表</small>
    </> : quotes.length ? <>
      <p>已引用 {quotes.length} 段选文，点击下方引用可查看详情</p>
      <div className="quote-prompts">{quotePrompts(quotes).map(text => <button key={text} onClick={() => suggest(text)}>{text}</button>)}</div>
    </> : <>
      <p>{pdf ? selected.model.tools ? '直接提问，或在阅读器顶部点「翻译全文」' : '打开「阅读」后点「翻译全文」，或点「附全文」预览文字' : selected.model.tools ? '直接提问，或从当前网页开始' : '点「附整页」预览网页文字，再和问题一起发送'}</p>
      {selected.model.tools && <div className="shortcuts">{actions.map(({ id, Icon, title }) => {
        let item = settings.quickPrompts.find(x => x.id === id);
        if (pdf && id === 'qp-summary' && item && item.prompt === DEFAULT_QUICK_PROMPTS.find(x => x.id === id)?.prompt) {
          item = {...item,prompt:'概括这份 PDF 的主要内容，标出阅读范围，并给每个要点注明页码。'};
        }
        const custom = pdf && id === 'qp-zh' && item?.prompt !== DEFAULT_QUICK_PROMPTS.find(x => x.id === id)?.prompt;
        return item?.prompt.trim() && <button key={id} onClick={() => prompt(item)}><span className="shortcut-icon"><Icon/></span><span>{custom ? item.name : title}</span><ChevronRight/></button>;
      })}</div>}
    </>}
  </div></main>;
}

function App({ initial, restored }: { initial: Config; restored?: Conversation }) {
  const [settings, setSettings] = useState(initial);
  const [screen, setScreen] = useState<'chat' | 'history' | SettingsTab>('chat');
  const [picker, setPicker] = useState(false);
  const [compare, setCompare] = useState<ModelRef[]>([]);
  const [conversation, setConversation] = useState(() => restored ?? fresh());
  const [draft, setDraft] = useState<Draft>(() => initial.ui.resumeChat ? savedDraft(restored?.id) : emptyDraft());
  const resumeId = conversation.messages.length ? conversation.id : undefined;
  useLayoutEffect(() => {
    if (settings.ui.resumeChat) rememberConversation(resumeId);
  }, [resumeId, settings.ui.resumeChat]);
  useLayoutEffect(() => {
    if (settings.ui.resumeChat) saveDraft(resumeId, draft.input);
  }, [resumeId, draft.input, settings.ui.resumeChat]);
  const quotesRef = useRef(draft.quotes);
  useLayoutEffect(() => {
    quotesRef.current = draft.quotes;
    if (settings.ui.resumeChat) saveQuotes(resumeId, draft.quotes);
  }, [resumeId, draft.quotes, settings.ui.resumeChat]);
  const [options, setOptions] = useState<Switches>({ web: initial.webSearchDefault, pages: true, mcp: true });
  const [current, setCurrent] = useState<TabRef | null>(null);
  useEffect(() => () => { clearPageCache(); clearUndo(); }, [conversation.id, options.pages]);
  const pageChanges = pageControls(settings, isPdfTab(current) ? null : current, options.pages);
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [switching, setSwitching] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [notice, setNotice] = useState('');
  const [approval, setApproval] = useState<Approval | null>(null);
  const [form, setForm] = useState<PendingForm | null>(null);
  const [review, setReview] = useState<PendingDraft | null>(null);
  const draftInUse = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const taskPage = useRef<TabRef | undefined>(undefined);
  const docs = useRef(new Map<string, StoredDocument>());
  const busy = sending || parsing || switching;
  const locked = busy || !!editing;
  const patch = (value: Partial<Draft>) => {
    if (value.attachments) {
      const keep = new Set(value.attachments.map(a=>a.id));
      for (const id of docs.current.keys()) if (!keep.has(id)) docs.current.delete(id);
    }
    setDraft(prev => ({ ...prev, ...value }));
  };
  const selected = resolveModel(settings);
  const close = () => { setScreen('chat'); focusInput(); };
  function reset(c?: Conversation) {
    if (c?.id === conversation.id) { close(); return; }
    docs.current.clear(); setCompare([]);
    setConversation(c ?? fresh());
    setDraft(c && settings.ui.resumeChat ? savedDraft(c.id) : emptyDraft());
    if (!c) { saveDraft(undefined, ''); saveQuotes(undefined, []); }
    setNotice(''); close();
  }
  function toggle(v: Partial<Switches>) {
    setOptions(prev => ({ ...prev, ...v }));
    if (v.pages === false) patch({ mentions: [], page: undefined });
  }
  async function save(s: Config, editModelTools = false) {
    try {
      await saveSettings(s, settings, editModelTools);
      if (settings.ui.resumeChat && !s.ui.resumeChat) clearResume();
      if (settings.webSearchDefault !== s.webSearchDefault) toggle({ web: s.webSearchDefault });
      mcpManager.prune(s.mcp.servers);
      if (s.defaultModel?.providerId !== settings.defaultModel?.providerId || s.defaultModel?.modelId !== settings.defaultModel?.modelId) setCompare([]);
      else setCompare(prev => prev.filter(ref => !!enabledModel(s, ref)));
      setSettings(s);
    } catch (err) { setNotice(`设置保存失败：${errorMessage(err)}`); throw err; }
  }
  useEffect(() => {
    document.documentElement.dataset.theme = settings.ui.theme;
    document.documentElement.dataset.size = settings.ui.fontSize;
  }, [settings.ui]);
  useEffect(() => {
    let revision = 0;
    async function refresh() {
      const seq = ++revision;
      const active = await getActiveTab();
      if (seq !== revision) return;
      const tab = active && pageAccess(active.url).kind !== 'blocked' ? toTabRef(active) : null;
      const next = tab && options.pages && active?.status === 'complete' && !active.pendingUrl && !active.discarded && !active.frozen
        ? await identifyPdf(tab) : tab;
      if (seq === revision) setCurrent(next);
    }
    function onUpdate(_id: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
      if (tab.active && (change.title || change.url || change.status === 'complete')) void refresh();
    }
    void refresh();
    chrome.tabs.onActivated.addListener(refresh); chrome.tabs.onUpdated.addListener(onUpdate);
    return () => { revision++; chrome.tabs.onActivated.removeListener(refresh); chrome.tabs.onUpdated.removeListener(onUpdate); };
  }, [options.pages]);

  // 右键和快捷键只填入草稿。由用户确认后再把选区发送给服务商。
  useEffect(() => {
    let key = '';
    let disposed = false;
    let lastId = '';
    function consume(action?: PendingAction) {
      if (disposed || !action || action.id === lastId) return;
      lastId = action.id;
      void chrome.storage.session.remove(key);
      if (Date.now() - action.createdAt > 120000) return;
      const lead = { summarize: '总结当前页面的主要观点，并列出关键信息。', translate: '请把引用的原文翻译成中文。', explain: '请解释引用的原文。', ask: '' };
      const quote = action.quote;
      if (action.type === 'summarize' ? quote !== undefined : !validPageQuote(quote)) return;
      const quotes = quote ? addQuote(quotesRef.current, quote) : quotesRef.current;
      if (quote && quotes === quotesRef.current) {
        setNotice(`每条消息最多引用 ${MAX_QUOTES} 段。移除一段后再引用。`);
      } else {
        quotesRef.current = quotes;
        const prompt = lead[action.type];
        setDraft(prev => ({ ...prev, quotes, input: prompt ? [prev.input, prompt].filter(Boolean).join('\n\n') : prev.input }));
      }
      setScreen(prev => prev === 'history' ? 'chat' : prev);
      setPicker(false);
      if (!document.querySelector('.question-edit')) focusInput();
    }
    function listen(changes: { [k: string]: chrome.storage.StorageChange }, area: string) {
      if (area === 'session' && key && changes[key]) consume(changes[key].newValue as PendingAction);
      if (area === 'local' && changes[SETTINGS_KEY]) {
        const { newValue, oldValue } = changes[SETTINGS_KEY];
        const next = normalizeSettings(newValue), previous = normalizeSettings(oldValue);
        if (modelToolsKey(next) !== modelToolsKey(previous)) {
          clearUndo();
          if (draftInUse.current) abort.current?.abort();
          if (receiptScopeKey(previous) !== receiptScopeKey(next)) {
            clearPageCache();
            if (previous.useHistory) abort.current?.abort();
          }
          if (modelToolEnabled(previous,'stage_file') && (!modelToolEnabled(next,'stage_file')
            || next.tools.disabled.some(name=>!previous.tools.disabled.includes(name) && ['list_links','fetch_url','list_images','read_content'].includes(name)))) {
            clearAddresses();
            setConversation(c=>({...c,messages:c.messages.map(m=>m.role==='assistant' ? {...m} : m)}));
          }
          setSettings(next); // 另一个窗口撤权后，本窗口也立即断开。
        }
      }
    }
    chrome.storage.onChanged.addListener(listen);
    void chrome.windows.getCurrent().then(async w => {
      key = `action-${w.id}`; consume((await chrome.storage.session.get(key))[key] as PendingAction);
    });
    return () => { disposed = true; chrome.storage.onChanged.removeListener(listen); };
  }, []);

  const canImport = modelToolEnabled(settings, 'stage_file');
  const canLocate = options.pages && (['read_content', 'search_content', 'get_outline'] as const).some(name => !settings.tools.disabled.includes(name));
  function reuseFile({ name, data }: { name: string; data: Blob }) {
    if (busy || !canImport) return;
    if (draft.attachments.length >= 6) { setNotice('每条消息最多 6 个附件。'); return; }
    if (draft.attachments.some(a => a.workfile === data)) { focusInput(); return; }
    if (draft.attachments.reduce((n,a) => n + (a.workfile?.size ?? 0), data.size) > WORKSPACE_LIMIT) {
      setNotice(`每次最多添加 ${WORKSPACE_LIMIT / MB} MB 工作文件，请分批处理。`); return;
    }
    patch({ attachments: [...draft.attachments, { id: uid('attachment'), name, size: data.size,
      kind: 'workfile', workfile: data, mime: data.type, summary: '上次生成 · 工作文件' }] });
    setNotice(''); focusInput();
  }
  async function openPdf(translationOptions=false) {
    if (busy || !current || !options.pages || !isPdfTab(current)) return;
    if (readerId(current.url)) {
      if (translationOptions) await askReader(current,'translationOptions').catch(error=>setNotice(errorMessage(error)));
      return;
    }
    setNotice(''); setParsing(true);
    const store = new SourceStore(() => settings);
    const navigation = watchNavigation([current]);
    try {
      const page = {tab:current,manual:true,reader:true,checkNavigation:navigation.check,approve:(title:string,detail:string) => new Promise<boolean>(resolve => {
        setApproval({title,detail,decide(yes) { setApproval(null); resolve(yes); }});
      })};
      const source = await store.openPdf(`tab:${current.tabId}`,page);
      await checkPageTarget(current);
      navigation.check(current.tabId);
      await showReader({tab:current,title:source.title,key:source.book.key,data:source.data,translationOptions});
    } catch (err) { setNotice(errorMessage(err)); }
    finally { store.dispose(); navigation.dispose(); setParsing(false); }
  }
  async function attachPage() {
    if (busy || !current || !options.pages) return;
    setNotice(''); setParsing(true);
    try {
      const snapshot = await capturePageText(current, settings, (title, detail) => new Promise(resolve => {
        setApproval({ title, detail, decide(yes) { setApproval(null); resolve(yes); } });
      }), liveOnlyRequest(draft.input));
      patch({ page: { target: current, snapshot } });
    } catch (err) { setNotice(errorMessage(err)); }
    finally { setParsing(false); focusInput(); }
  }
  async function attach(files: File[], asWorkfile = false) {
    if (!files.length || busy) return;
    setNotice(''); setParsing(true);
    const additions: Attachment[] = [];
    try {
      if (draft.attachments.length + files.length > 6) throw new Error('每条消息最多 6 个附件。');
      for (const file of files) {
        const raw = asWorkfile || /^(audio|video)\//.test(file.type) || /\.(mp3|wav|m4a|flac|ogg|mp4|mov|mkv|webm|aac|opus|m4v|m4s|mka|flv|mpeg|mpg)$/i.test(file.name)
          || (canImport && /\.(srt|vtt)$/i.test(file.name));
        const limit = raw ? IMPORT_LIMIT : 24 * MB;
        if (file.size > limit) throw new Error(`${file.name} 超过 ${limit / MB} MB。`);
        const base = { id: uid('attachment'), name: file.name, mime: file.type, size: file.size };
        if (raw) {
          if (!canImport) throw new Error('请在「设置 → 工具」开启「导入工作文件」并保存。');
          const total = [...draft.attachments, ...additions].reduce((n,a) => n + (a.workfile?.size ?? 0), file.size);
          if (total > WORKSPACE_LIMIT) throw new Error(`每次最多添加 ${WORKSPACE_LIMIT / MB} MB 工作文件，请分批处理。`);
          additions.push({ ...base, kind: 'workfile', workfile: file, summary: '本地原件 · 工作文件' });
        } else if (/^image\/(jpeg|png|webp)$/.test(file.type)) {
          const dataUrl = await downscaleImage(await blobToDataUrl(file));
          if (dataUrl.length > 6000000) throw new Error('图片过大，请压缩后再添加。');
          additions.push({ ...base, kind: 'image', dataUrl });
        } else {
          const parsed = await parseDocument({ data: await file.arrayBuffer(), name: file.name, mime: file.type });
          if (!parsed.text.trim() || (parsed.meta.scanned && (!selected?.model.vision || !selected.model.tools || settings.tools.disabled.includes('screenshot')))) {
            throw new Error(`${file.name} 可提取的文字太少。请添加 OCR 文字版。扫描件也可用支持工具和视觉输入的模型，开启「页面截图」后按页查看。`);
          }
          if (parsed.kind === 'pdf') base.mime = 'application/pdf';
          const { text, title, summary, meta } = parsed;
          docs.current.set(base.id, { id: base.id, conversationId: conversation.id, name: file.name, title, summary, meta, text,
            ...(parsed.kind === 'pdf' && {pdf:file.slice(0,file.size,'application/pdf')}), createdAt: Date.now() });
          additions.push({ ...base, kind: 'file', textLength: text.length, summary });
        }
      }
    } catch (err) { setNotice(errorMessage(err)); }
    finally { setDraft(prev => ({ ...prev, attachments: [...prev.attachments, ...additions] })); setParsing(false); }
  }
  async function setDigest(value: ConversationDigest | null) {
    if (locked || abort.current) throw new Error('当前任务仍在进行。');
    const saved = await updateDigest(conversation, value);
    setConversation(prev => prev === conversation ? saved : prev);
  }
  async function changeVersion(id: string, index: number) {
    if (locked || abort.current) return;
    setSwitching(true); setNotice('');
    try {
      const next = switchVersion(conversation, id, index, settings.ui.autoTitle);
      await putConversation(next);
      setConversation(next);
    } catch (err) { setNotice(errorMessage(err)); }
    finally { setSwitching(false); }
  }
  async function ask(text = draft.input, mode: 'new' | 'retry' | 'edit' = 'new') {
    const freshInput = mode === 'new';
    if (abort.current || busy || (mode !== 'edit' && editing)) return;
    if (freshInput && !text.trim() && !draft.attachments.length) return;
    if (!selected) { setScreen('models'); return; }
    // 编辑/重试沿用原问题的资料，底部正在写的草稿、附件和对比模型属于下一条新提问。
    const extra = freshInput ? compare : [];
    const editAt = mode === 'edit' ? conversation.messages.findIndex(m => m.role === 'user' && m.id === editing) : -1;
    if (mode === 'edit' && editAt < 0) return;
    const originalQuestion = mode === 'edit' ? conversation.messages[editAt] : conversation.messages.at(-2);
    const attachments = freshInput ? draft.attachments : originalQuestion?.attachments || [];
    if (attachments.some(f => f.kind === 'workfile') && !canImport) {
      setNotice('请在「设置 → 工具」开启「导入工作文件」，或移除工作文件。'); return;
    }
    if (attachments.some(f => f.kind === 'image') && (!selected.model.vision || extra.some(ref => !enabledModel(settings, ref)?.model.vision))) {
      setNotice('发送图片时，所有模型都需开启视觉输入。请更换模型或移除图片。'); return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setSending(true); setNotice('');
    const signal = controller.signal;
    const approve = (title: string, detail: string) => new Promise<boolean>(resolve => {
      if (signal.aborted) return resolve(false);
      function reject() { decide(false); }
      function decide(yes: boolean) { signal.removeEventListener('abort', reject); setApproval(null); resolve(yes); }
      signal.addEventListener('abort', reject, { once: true });
      setApproval({ title, detail, decide });
    });
    const reviewForm: ReviewForm = proposal => new Promise(resolve => {
      if (signal.aborted) return resolve(null);
      const cancel = () => finish(null);
      function finish(changes: FormChange[] | null) {
        signal.removeEventListener('abort', cancel); setForm(null); resolve(changes);
      }
      signal.addEventListener('abort', cancel, { once: true });
      setForm({ ...proposal, finish });
    });
    const reviewDraft: ReviewDraft = proposal => new Promise(resolve => {
      if (signal.aborted) return resolve(null);
      draftInUse.current = true;
      const cancel = () => finish(null);
      function finish(choice: number | null) {
        signal.removeEventListener('abort', cancel); setReview(null); resolve(choice);
      }
      signal.addEventListener('abort', cancel, { once: true });
      setReview({ ...proposal, finish });
    });
    try {
      let next = conversation;
      // 仅在本轮内保留发问窗口的标签索引；不把未引用页面发给模型或写进历史。
      const all = options.pages && selected.model.tools ? await listTabs() : [];
      const available = all.filter(t => t.id != null && pageAccess(t.url).kind !== 'blocked').map(toTabRef);
      const windowTabs = available.filter(t => /^https?:/i.test(t.url) || isPdfTab(t));
      let liveTabs: TabRef[] | undefined;
      if (!freshInput) {
        const original = mode === 'edit' ? conversation.messages[editAt + 1] : conversation.messages.at(-1);
        const page = originalQuestion?.pageText;
        if (page && !options.pages) throw new Error('这条问题附有网页快照。请开启网页读取，或另发新问题。');
        if (original?.model?.providerId !== selected.provider.id) {
          const detail = page ? `${selected.provider.name} 也会收到「${page.title}」的 ${page.text.length.toLocaleString()} 个字符。`
            : `原问题的资料和相关对话会按需发给 ${selected.provider.name}。`;
          if ((page || mode === 'edit') && !await approve(page ? '将已保存的网页快照发给另一家供应商？' : '使用当前供应商重新发送？', detail)) return;
        }
        signal.throwIfAborted();
        if (mode === 'edit' && originalQuestion) {
          next = editQuestion(conversation, originalQuestion.id, text, settings.ui.autoTitle);
          await putConversation(next);
          setEditing(undefined);
        } else next = { ...conversation, messages: conversation.messages.slice(0, -1) };
      } else {
        const tabs: TabRef[] = [];
        let activeTabId: number | undefined;
        if (options.pages && selected.model.tools) {
          const active = all.find(t => t.active);
          if (active && pageAccess(active.url).kind !== 'blocked') { activeTabId = active.id; tabs.push(toTabRef(active)); }
          for (const t of draft.mentions) {
            const live = all.find(x => x.id === t.tabId);
            // @ 引用按标签编号和地址核对，非当前页的失效引用保留原目标。
            if (t.tabId === activeTabId) {
              if (!live || t.url !== live.url) throw new Error(`「${t.title}」已跳转，引用已失效。`);
            } else tabs.push(live?.url === t.url ? toTabRef(live) : t);
          }
        }
        if (draft.page) {
          await checkPageTarget(draft.page.target);
          if (selected.model.tools && activeTabId !== draft.page.target.tabId) throw new Error('当前页与附加网页不一致。');
          if (!selected.model.tools && !draft.page.snapshot.viaUrl && pageAccess(draft.page.target.url).kind === 'page') {
            // 仅用于给主动附加的原文定位。纯对话模型不获得页面索引或其它网页工具。
            tabs.push(draft.page.target);
            activeTabId = draft.page.target.tabId;
          }
        }
        liveTabs = tabs;
        const question: ChatMessage = { role: 'user', text: text.trim() || '请分析附件内容。', id: uid('user'), createdAt: Date.now(),
          pageText: draft.page?.snapshot, quotes: draft.quotes, attachments: draft.attachments, contextTabs: await Promise.all(tabs.map(rememberTab)), activeTabId,
          mentionedCurrent: draft.mentions.some(t => t.tabId === activeTabId) || undefined };
        signal.throwIfAborted();
        const first = messageTitle(question.text);
        const title = !conversation.messages.length && settings.ui.autoTitle && first ? first : conversation.title;
        next = { ...conversation, title, messages: [...conversation.messages, question], updatedAt: Date.now() };
        const attached = draft.attachments.map(a => docs.current.get(a.id)).filter((d): d is StoredDocument => !!d);
        await putConversation(next, attached);
        if (settings.ui.resumeChat) {
          saveDraft(resumeId, ''); saveQuotes(resumeId, []);
          rememberConversation(next.id);
        }
        // 只移走已经发送的引用，保留保存消息期间刚从网页带进来的下一段。
        setDraft(prev => ({ ...emptyDraft(), input: prev.input === draft.input ? '' : prev.input,
          quotes: prev.quotes.filter(q => !draft.quotes.some(sent => sent.id === q.id)) }));
        docs.current.clear();
      }
      setConversation(next);
      const last = next.messages.at(-1)!;
      if (!liveTabs && options.pages) liveTabs = await Promise.all((last.contextTabs ?? []).map(t => restoreTab(t, available)));
      if (liveTabs && options.pages && selected.model.tools) {
        liveTabs = await Promise.all(liveTabs.map(tab => {
          const t = all.find(row => row.id === tab.tabId && row.url === tab.url);
          return t && !t.discarded && !t.frozen && !t.pendingUrl ? identifyPdf(tab) : tab;
        }));
        for (const tab of liveTabs) {
          const entry = windowTabs.find(t => t.tabId === tab.tabId && t.url === tab.url);
          if (entry && tab.pdf != null) entry.pdf = tab.pdf;
        }
      }
      // 真实地址只留在本轮任务中；重新生成时按标签和地址指纹恢复引用。
      const messages = [...next.messages.slice(0,-1), { ...last, contextTabs:liveTabs }];
      taskPage.current = liveTabs?.find(t => t.tabId === last.activeTabId);
      let frame = 0;
      let pending: ChatMessage;
      const render = () => { frame = 0; setConversation({ ...next, messages: [...next.messages, pending] }); };
      if (freshInput) setCompare([]);
      const answer = await runComparison({ ...options, settings, conversationId: next.id, messages, signal, approve, reviewForm, reviewDraft, windowTabs, connectPage: pageChanges.connect, update(message) {
        pending = message;
        if (!frame) frame = requestAnimationFrame(render);
      } }, extra);
      cancelAnimationFrame(frame);
      const finished = { ...next, messages: [...next.messages, answer], updatedAt: Date.now() };
      setConversation(finished);
      await putConversation(finished);
    } catch (err) { if (!signal.aborted) setNotice(errorMessage(err)); }
    finally {
      draftInUse.current = false;
      setSending(false); setApproval(null); setForm(null); setReview(null); abort.current = null; taskPage.current = undefined;
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.question-edit textarea, #chatInput')?.focus());
    }
  }
  function prompt(p: QuickPrompt) {
    if (busy) return;
    // 默认 PDF 快捷入口与阅读器共用翻译任务；有草稿、选文或用户自定义提示时不替换成整篇翻译。
    if (options.pages && isPdfTab(current) && p.id === 'qp-zh' && p.prompt === DEFAULT_QUICK_PROMPTS.find(x => x.id === p.id)?.prompt) {
      if (!draft.input.trim() && !draft.quotes.length && !draft.page && !draft.mentions.length && !draft.attachments.length) {
        void openPdf(true); return;
      }
      p = {...p, prompt:'请翻译成中文。',autoSend:false};
    }
    if (!selected?.model.tools) { setScreen('models'); return; }
    if (p.autoSend && !draft.input.trim() && !draft.quotes.length && !draft.page && options.pages) void ask(p.prompt);
    else {
      patch({ input: [draft.input, p.prompt].filter(Boolean).join('\n') });
      if (!options.pages) setNotice('点输入框上方的网页按钮，开启网页读取。');
      focusInput();
    }
  }
  const edit: EditControls = {
    id: editing, sendKey: settings.ui.sendKey,
    model: selected ? modelLabel(settings, { providerId: selected.provider.id, modelId: selected.model.id }) : '未连接模型',
    start(id) {
      if (busy) return;
      if (id && !selected) { setScreen('models'); return; }
      setNotice(''); setEditing(id);
    },
    resend: (id, value) => { if (editing === id) void ask(value, 'edit'); },
    switchTo: changeVersion,
  };
  const target = taskPage.current;
  if (screen === 'history') return <History active={conversation.id} back={close} select={reset} update={(id, c) => {
    if (id === conversation.id) {
      if (c) setConversation(prev => ({ ...prev, title: c.title, pinned: c.pinned, renamed: c.renamed }));
      else { setConversation(fresh()); setDraft(emptyDraft()); setCompare([]); docs.current.clear(); }
    }
  }}/>;
  if (screen !== 'chat') return <Settings settings={settings} save={save} initial={screen} close={close} quoteCount={draft.quotes.length}/>;
  return <div className="screen chat">
    <header className="topbar">
      <div className="wordmark"><Brand/><h1>页舟</h1></div>
      {editing ? <>
        <button type="button" className="chat-title grow truncate" title="回到正在编辑的消息" onClick={() => {
          const field = document.querySelector<HTMLTextAreaElement>('.question-edit textarea');
          field?.parentElement?.scrollIntoView({ block: 'nearest' }); field?.focus({ preventScroll: true });
        }}>正在编辑提问</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => edit.start()}>退出编辑</button>
      </> : <>
        {resumeId ? <button type="button" className="chat-title grow truncate" title={conversation.title} disabled={busy} onClick={() => setScreen('history')}>{conversation.title}</button> : <div className="grow"/>}
        <IconButton title="新建对话" disabled={busy} onClick={() => reset()}><MessageSquarePlus/></IconButton>
        <IconButton title="历史对话" disabled={busy} onClick={() => setScreen('history')}><HistoryIcon/></IconButton>
        <IconButton title="设置" disabled={busy} onClick={() => setScreen('models')}><Settings2/></IconButton>
      </>}
    </header>
    {conversation.messages.length ? <ReuseFile.Provider value={canImport && !locked ? reuseFile : null}>
      <PageLinks key={conversation.id} enabled={canLocate}>
        <Messages messages={conversation.messages} versions={conversation.versions} edit={edit} retry={() => ask('', 'retry')}
          trail={settings.ui.trail} busy={busy} resumeId={settings.ui.resumeChat ? resumeId : undefined}/>
      </PageLinks>
    </ReuseFile.Provider> :
      <Welcome settings={settings} pdf={options.pages && isPdfTab(current)} setup={() => setScreen('models')} prompt={prompt} quotes={draft.quotes} suggest={text => { patch({ input: [draft.input, text].filter(Boolean).join('\n') }); focusInput(); }}/>}
    {notice && <div className="warning notice" role="alert"><span className="grow">{notice}</span><IconButton title="关闭提示" onClick={() => setNotice('')}><X/></IconButton></div>}
    <Composer draft={draft} set={patch} settings={settings} options={options} toggle={toggle} tab={current} pageChanges={pageChanges} context={{ messages: conversation.messages, setDigest, conversationId: conversation.id, documents: docs.current }} sending={sending} parsing={parsing} inactive={!!editing || switching}
      compare={compare} removeCompare={i => setCompare(prev => prev.filter((_, idx) => idx !== i))}
      send={() => ask()} stop={() => abort.current?.abort()} prompt={prompt} attach={attach} attachPage={attachPage} openPdf={()=>void openPdf()}
      choose={() => selected ? setPicker(true) : setScreen('models')} configure={setScreen}/>
    {picker && <ModelPicker settings={settings} save={save} compare={compare} onCompare={setCompare} initial={compare.length ? 'compare' : 'chat'} close={() => { setPicker(false); focusInput(); }} manage={() => { setPicker(false); setScreen('models'); }}/>}
    {form && <FormReview proposal={form} active={!!current && current.tabId === target?.tabId && current.url === target.url}/>}
    {review && <DraftReview proposal={review} active={!!current && current.tabId === target?.tabId && current.url === target.url}/>}
    {approval && <Modal title={approval.title} close={() => approval.decide(false)}>
      <pre className="approval">{approval.detail}</pre>
      <footer className="actions"><button className="secondary" autoFocus onClick={() => approval.decide(false)}>拒绝</button><button className="primary" onClick={() => approval.decide(true)}>允许本次</button></footer>
    </Modal>}
  </div>;
}

const root = createRoot(document.getElementById('root')!);
root.render(<div className="loading"><LoaderCircle className="spin"/>正在加载页舟…</div>);
loadSettings().then(async initial => {
  // 先恢复会话，再挂载界面，避免首页闪烁和空草稿覆盖原值。
  const restored = await restoreConversation(initial.ui.resumeChat).catch(() => undefined);
  root.render(<App initial={initial} restored={restored}/>);
}).catch(e => {
  root.render(<div className="loading">请从 Edge 扩展侧栏打开页舟。{errorMessage(e)}</div>);
});
