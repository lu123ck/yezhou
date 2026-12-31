import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Blocks, Check, ChevronDown, ChevronRight, Globe, LoaderCircle, Server, SlidersHorizontal, Wrench } from 'lucide-react';
import { ModelPicker, modelLabel } from './ModelPicker';
import { activeScriptId, enabledModel, isModelTool, modelToolEnabled, providerLabel, resolveModel } from '@/shared/settings';
import { withModelContext, withModelTool } from '@/app/lib/models';
import { MAX_COMPRESS_AT, MAX_CONTEXT_WINDOW, MIN_COMPRESS_AT, MIN_CONTEXT_WINDOW, modelContext, parseContextWindow } from '@/shared/modelContext';
import { Preferences } from './Preferences';
import { BUILTIN_TOOLS, SEARCH_PROVIDERS, TOOL_GROUP_LABELS } from '@/shared/constants';
import { McpSettings } from './McpSettings';
import { TRANSLATION_TARGETS } from '@/shared/selection';
import type { ApprovalMode, SearchProviderId, Settings as Config, UiSettings } from '@/shared/types';
import { serviceUrl } from '@/core/browser/fetch';
import { webSearch } from '@/core/search';
import { errorMessage } from '@/core/util/async';
import { Feedback, Field, IconButton, Modal, Row, Toggle } from '../ui';
import { Models, Secret, type SettingsProps } from './Models';

const tabs = [
  { id: 'models', label: '模型', Icon: Server }, { id: 'search', label: '搜索', Icon: Globe },
  { id: 'mcp', label: 'MCP', Icon: Blocks }, { id: 'tools', label: '工具', Icon: Wrench },
  { id: 'general', label: '通用', Icon: SlidersHorizontal },
] as const;
export type SettingsTab = typeof tabs[number]['id'];

export function Settings({ settings, save, initial, close, quoteCount }: SettingsProps & { initial: SettingsTab; close: () => void; quoteCount: number }) {
  const [tab, setTab] = useState(initial);
  const [draft, setDraft] = useState(settings);
  const [dirty, setDirty] = useState(false);
  const [windowInput, setWindowInput] = useState<string>();
  const invalidWindow = windowInput !== undefined && parseContextWindow(windowInput) === undefined;
  const [notice, setNotice] = useState('');
  const [leave, setLeave] = useState<SettingsTab | 'chat'>();
  const change = (s: Config) => { setDraft(s); setDirty(true); setNotice(''); };
  function editWindow(text?: string) {
    setWindowInput(text);
    const contextWindow = text === undefined ? undefined : parseContextWindow(text);
    change(text !== undefined && contextWindow === undefined ? draft : withModelContext(draft, { contextWindow }));
  }
  // 同步其他侧栏的模型与授权变更，仅在模型和上下文设置一致时保留容量草稿。
  const previous = useRef(settings);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = settings;
    if (old === settings) return;
    const before = resolveModel(old), after = resolveModel(settings);
    const sameWindow = before && after && before.provider.id === after.provider.id && before.provider.baseUrl === after.provider.baseUrl
      && before.model.id === after.model.id && before.model.contextWindow === after.model.contextWindow
      && before.model.compressAt === after.model.compressAt;
    if (!sameWindow) setWindowInput(undefined);
    setDraft(prev => {
      const model = resolveModel(prev)?.model;
      const next = { ...prev, providers: settings.providers, defaultModel: settings.defaultModel,
        useHistory: old.useHistory === settings.useHistory ? prev.useHistory : settings.useHistory,
        preferences: JSON.stringify(old.preferences) === JSON.stringify(settings.preferences) ? prev.preferences : settings.preferences,
        maxTokens: old.maxTokens === settings.maxTokens ? prev.maxTokens : settings.maxTokens,
        tools: { ...prev.tools, disabled: settings.tools.disabled } };
      return sameWindow && model ? withModelContext(next, { contextWindow: model.contextWindow, compressAt: model.compressAt }) : next;
    });
  }, [settings]);
  // 从输入区的用量面板直接定位到窗口，不让用户在通用设置里重新寻找。
  useLayoutEffect(() => {
    if (initial === 'general') document.getElementById('context-window')?.closest('section')?.scrollIntoView({ block: 'center' });
  }, [initial]);
  function go(id: SettingsTab | 'chat') {
    setLeave(undefined); setDirty(false); setDraft(settings); setWindowInput(undefined); setNotice('');
    if (id === 'chat') close(); else setTab(id);
  }
  const request = (id: SettingsTab | 'chat') => { if (tab !== id) dirty ? setLeave(id) : go(id); };
  async function commit() {
    try {
      if (tab === 'search') validateSearch(draft.search);
      const voice = resolveModel(draft)?.provider.transcriptionModel;
      if (tab === 'tools' && voice && !/^[\p{L}\p{N}._:@+\/-]{1,128}$/u.test(voice)) throw new Error('请去掉转写模型 ID 中的空格、网址参数或其他无效字符。');
      const preferences = [...new Set(draft.preferences.map(p => p.trim()).filter(Boolean))];
      const next = { ...draft, preferences };
      await save(next, tab === 'tools'); setDraft(next); setDirty(false); setNotice('设置已保存');
    } catch (err) { setNotice(errorMessage(err)); }
  }
  useEffect(() => {
    const handle = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) request('chat'); };
    document.addEventListener('keydown', handle);
    return () => document.removeEventListener('keydown', handle);
  });
  return <div className="screen settings">
    <header className="topbar"><IconButton title="返回对话" onClick={() => request('chat')}><ArrowLeft/></IconButton><h1>设置</h1>
      {quoteCount > 0 && <button className="quote-return" onClick={() => request('chat')}>查看 {quoteCount} 段引用</button>}
    </header>
    <nav className="sections" aria-label="设置分类">{tabs.map(({ id, label, Icon }) => <button key={id} onClick={() => request(id)} aria-current={tab === id ? 'page' : undefined}><Icon/>{label}</button>)}</nav>
    <main key={tab} className="scroll settings-body"><div className="inner">
      {tab === 'models' && <Models settings={settings} save={save} done={close}/>}
      {tab === 'mcp' && <McpSettings settings={settings} save={save} setDirty={setDirty}/>}
      {tab === 'search' && <SearchSettings settings={draft} change={change}/>}
      {tab === 'tools' && <Tools settings={draft} change={change} savedScriptId={activeScriptId(settings)}/>}
      {tab === 'general' && <General settings={draft} change={change} windowInput={windowInput} invalidWindow={invalidWindow} editWindow={editWindow}/>}
    </div></main>
    {!['models','mcp'].includes(tab) && <footer className="actions bottom">
      <small role="status" className={invalidWindow || (notice && dirty) ? 'error' : ''}>{invalidWindow ? '请检查上下文窗口' : notice || (dirty ? '有未保存的修改' : '')}</small>
      <button className="primary" onClick={commit} disabled={!dirty || invalidWindow}><Check/>保存设置</button>
    </footer>}
    {leave && <Modal title="放弃未保存的修改？" close={() => setLeave(undefined)}><footer className="actions"><button className="ghost" onClick={() => setLeave(undefined)}>继续编辑</button><button className="danger" onClick={() => go(leave)}>放弃修改</button></footer></Modal>}
  </div>;
}

type Editor = { settings: Config; change: (s: Config) => void };
function validateSearch(s: Config['search']) {
  const meta = SEARCH_PROVIDERS.find(p => p.id === s.provider)!;
  if (meta.needsKey && !s.keys[s.provider]?.trim()) throw new Error(`请填写 ${meta.name} 的密钥。`);
  if (meta.needsUrl) serviceUrl(s.searxngUrl);
}

function SearchSettings({ settings, change }: Editor) {
  const s = settings.search;
  const patch = (x: Partial<Config['search']>) => change({ ...settings, search: { ...s, ...x } });
  const [query, setQuery] = useState('Microsoft Edge');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const provider = SEARCH_PROVIDERS.find(p => p.id === s.provider)!;
  async function test() {
    setBusy(true); setResult('');
    try {
      validateSearch(s);
      const data = await webSearch(s, query.trim(), { count: 3 });
      setResult(data.results.length ? `返回 ${data.results.length} 条 · ${data.results[0].title}` : '没有搜到结果。');
    } catch (err) { setResult(errorMessage(err)); } finally { setBusy(false); }
  }
  return <div className="stack">
    <h2>联网搜索</h2>
    <small>开启后，模型可自行搜索。下方服务会收到搜索词，模型会收到搜索结果。来源显示在回答下方。</small>
    <Row title="默认开启联网" note="可在输入框下方随时切换"><Toggle label="默认开启联网" value={settings.webSearchDefault} change={v => change({ ...settings, webSearchDefault: v })}/></Row>
    <fieldset disabled={busy} className="stack">
      <Field label="搜索服务"><select value={provider.id} onChange={e => { setResult(''); patch({ provider: e.target.value as SearchProviderId }); }}>
        {SEARCH_PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.name} · {p.needsUrl ? '自建' : p.needsKey ? 'API' : '免密钥'}</option>)}</select></Field>
      <div className="hint">{provider.note}</div>
      {provider.needsKey && <><Field label={`${provider.name} API Key`}><Secret value={s.keys[provider.id] || ''} change={v => patch({ keys: { ...s.keys, [provider.id]: v } })} placeholder="填写搜索服务的 API Key"/></Field><a className="inline-link" target="_blank" rel="noreferrer" href={provider.keyUrl}>前往 {provider.name} 获取密钥</a></>}
      {provider.needsUrl && <Field label="实例地址"><input type="url" value={s.searxngUrl} onChange={e => patch({ searxngUrl: e.target.value })} placeholder="https://search.example.org"/></Field>}
      {provider.id === 'bing' && <Field label="必应地区"><select value={s.bingDomain} onChange={e => patch({ bingDomain: e.target.value as typeof s.bingDomain })}><option value="auto">自动</option><option value="cn">国内版</option><option value="global">国际版</option></select></Field>}
      {provider.id === 'zhipu' && <Field label="智谱搜索引擎"><input value={s.zhipuEngine} onChange={e => patch({ zhipuEngine: e.target.value })} placeholder="search_std"/></Field>}
      <Field label={`每次最多返回 ${s.maxResults} 条`}><input type="range" min="1" max="15" value={s.maxResults} onChange={e => patch({ maxResults: Number(e.target.value) })}/></Field>
      <h3>测试搜索</h3>
      <div className="line"><input aria-label="测试搜索词" value={query} onChange={e => setQuery(e.target.value)} placeholder="输入测试搜索词"/><button className="secondary" disabled={!query.trim()} onClick={test}>{busy && <LoaderCircle className="spin"/>}测试搜索</button></div>
    </fieldset>
    {result && <Feedback text={result}/>}
    {settings.tools.disabled.includes('web_search') && <div className="warning">请在「工具」中开启「联网搜索」。</div>}
    <small>免密钥服务读取公开搜索页。遇到验证码时，可切换搜索服务。</small>
  </div>;
}

function Tools({ settings, change, savedScriptId }: Editor & { savedScriptId?: string }) {
  const { tools } = settings;
  const current = resolveModel(settings);
  const patch = (v: Partial<typeof tools>) => change({ ...settings, tools: { ...tools, ...v } });
  const rows = (group: string) => BUILTIN_TOOLS.filter(t => t.group === group).map(({ name, label, description }) => {
    if (name === 'fill_form') return null;
    if (name === 'inspect_form') {
      const mode = tools.disabled.includes('inspect_form') ? 'off' : tools.disabled.includes('fill_form') ? 'read' : 'fill';
      return <div className="input-mode" key={name}>
        <Field label="网页输入"><select aria-label="网页输入" value={mode} onChange={e => {
          const next: typeof tools.disabled = tools.disabled.filter(t => t !== 'inspect_form' && t !== 'fill_form');
          if (e.target.value !== 'fill') next.push('fill_form');
          if (e.target.value === 'off') next.push('inspect_form');
          patch({ disabled: next });
        }}>
          <option value="fill">核对后填写</option><option value="read">仅识别</option><option value="off">关闭</option>
        </select></Field>
        {mode !== 'off' && <small>{mode === 'fill' ? '可展开选项，读取非敏感配置和报价。你核对后再填写，联动项可分批处理。文稿单独确认，提交和下单由你操作。' : '只查看输入框、已加载的选项、配置和报价，不读取原稿。展开和填写由你操作。'}</small>}
      </div>;
    }
    const perModel = isModelTool(name);
    const unavailable = perModel && !current?.model.tools;
    const enabled = perModel ? modelToolEnabled(settings, name) : !tools.disabled.includes(name);
    const turningOff = name === 'run_script' && savedScriptId && !enabled;
    return <Row key={name} title={label} note={turningOff ? '保存后隐藏网页改动，保留本地记录。重新开启并刷新网页即可恢复。' : description}>
      <Toggle label={label} disabled={unavailable} value={!unavailable && enabled} change={v => {
        if (perModel) change(withModelTool(settings, name, v, savedScriptId));
        else patch({ disabled: v ? tools.disabled.filter(x => x !== name) : [...tools.disabled, name] });
      }}/>
    </Row>;
  });
  return <div className="stack">
    <section className="approval-settings">
      <h2>工具调用</h2>
      <Field label="执行方式"><select aria-describedby="mode-description" value={tools.approvalMode} onChange={e => patch({ approvalMode: e.target.value as ApprovalMode })}>
        <option value="read">自动读取（默认）</option>
        <option value="all">全部自动</option>
        <option value="ask">保留原确认</option>
      </select></Field>
      <div id="mode-description" role="note" className={tools.approvalMode === 'all' ? 'warning' : 'hint'}>
        {tools.approvalMode === 'read' && '自动读取网页、请求与异常摘要、图片、截图和只读 MCP 结果。点击控件、控制播放、打开链接、导入远程文件和其他 MCP 操作前先询问。'}
        {tools.approvalMode === 'all' && '按你的要求直接操作常用查看和播放控件。其他点击和填表仍需核对。启用的 MCP 工具可直接发送消息、修改或删除数据，请只启用可信工具。'}
        {tools.approvalMode === 'ask' && '自动读取当前页和 @ 引用页的实时文字。观察网络请求、读取网址版、查看其他标签页、图片、截图、操作网页控件或播放、打开链接、导入远程文件或调用 MCP 前先询问。'}
      </div>
      <small>读取的资料可能发给模型服务。访问疑似私人地址、导入请求方式不明的网页文件、转写音轨和查阅其他对话前会单独询问。</small>
    </section>
    <section className="group model-tools">
      <h3 className="split">{TOOL_GROUP_LABELS.workbench}{current && <small className="truncate" title={current.model.id}>{providerLabel(settings, current.provider)} · {current.model.id}</small>}</h3>
      {!current?.model.tools && <small>{current ? '当前模型未启用工具调用。' : '尚未连接模型服务。'}</small>}
      {rows('workbench')}
      {current && modelToolEnabled(settings,'stage_file') && modelToolEnabled(settings,'run_ffmpeg') && <details className="disclosure">
        <summary>语音转文字<ChevronDown size={15}/></summary>
        <small>已有字幕在本机提取。语音转写经你确认后才把音轨发给 {providerLabel(settings, current.provider)}，转写可能另行计费。</small>
        <Field label="转写模型 ID"><input aria-label="转写模型 ID" placeholder="whisper-1" maxLength={128} spellCheck={false}
          value={current.provider.transcriptionModel ?? ''} onChange={e => change({ ...settings, providers: settings.providers.map(p => p === current.provider
            ? { ...p, transcriptionModel: e.target.value.trim() || undefined } : p) })}/>
          <small>留空使用 whisper-1，需该供应商支持 /audio/transcriptions。</small>
        </Field>
      </details>}
    </section>
    <h2>内置工具</h2>
    {Object.entries(TOOL_GROUP_LABELS).filter(([group]) => group !== 'workbench').map(([group, label]) => <section className="group" key={group}><h3>{label}</h3>
      {rows(group)}
    </section>)}
    <Row title="正文保留链接" note="方便引用，可能增加上下文长度"><Toggle label="正文保留链接" value={tools.keepLinks} change={keepLinks => patch({ keepLinks })}/></Row>
    <Field label={`最多调用 ${tools.maxRounds} 轮工具`}><input type="range" min={1} max={30} value={tools.maxRounds} onChange={e => patch({ maxRounds: Number(e.target.value) })}/></Field>
  </div>;
}

const contextSource = { manual: '手动设置', provider: '接口返回', estimate: '估算' };

type WindowEditor = { windowInput?: string; invalidWindow: boolean; editWindow: (text?: string) => void };
function General({ settings, change, windowInput, invalidWindow, editWindow }: Editor & WindowEditor) {
  const [choosingModel, setChoosingModel] = useState(false);
  const { ui, selectionModel } = settings;
  const primary = resolveModel(settings);
  const context = primary && modelContext(primary.model);
  const selectionLabel = selectionModel ? modelLabel(settings, selectionModel) : '跟随主模型';
  const patch = (v: Partial<UiSettings>) => change({ ...settings, ui: { ...ui, ...v } });
  return <div className="stack"><h2>通用设置</h2>
    <section className="group">
      <Row title="打开时继续上次对话" note="在本地记住草稿、待发送的引用与阅读位置。关闭后清除这些记录，保留历史对话。"><Toggle label="打开时继续上次对话" value={ui.resumeChat} change={resumeChat => patch({ resumeChat })}/></Row>
    </section>
    <section className="selection-settings" aria-label="网页划词">
      <Row title="网页划词工具栏" note="点击工具后才发送。解释会把选文和附近原文一起发给模型，翻译和总结只发选文。"><Toggle label="网页划词工具栏" value={ui.selectionToolbar} change={selectionToolbar => patch({ selectionToolbar })}/></Row>
      {ui.selectionToolbar && <>
        <div className="field"><span>划词默认模型</span>
          <button type="button" className="entry" aria-label={`划词默认模型：${selectionLabel}`} aria-haspopup="dialog" onClick={() => setChoosingModel(true)}>
            <span className="grow truncate" title={selectionLabel}>{selectionLabel}</span><ChevronRight/>
          </button>
          <small>{!primary ? '尚未启用主模型。' : selectionModel && !enabledModel(settings, selectionModel) ? '请另选划词模型，或切回「跟随主模型」。' : selectionModel ? '此选择只用于新开的划词浮窗。' : `当前使用 ${providerLabel(settings, primary.provider)} · ${primary.model.id}，也可单独选择。`}</small>
        </div>
        <Field label="划词翻译语言"><select value={ui.translationTarget} onChange={e => patch({ translationTarget: e.target.value as UiSettings['translationTarget'] })}>
          {Object.entries(TRANSLATION_TARGETS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></Field>
        {choosingModel && <ModelPicker selectionOnly settings={settings} save={async next => change(next)} close={() => setChoosingModel(false)}/>}
      </>}
    </section>
    <Field label="外观"><select value={ui.theme} onChange={e => patch({ theme: e.target.value as UiSettings['theme'] })}><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></Field>
    <Field label="对话字号"><select value={ui.fontSize} onChange={e => patch({ fontSize: e.target.value as UiSettings['fontSize'] })}><option value="small">小</option><option value="medium">标准</option><option value="large">大</option></select></Field>
    <Field label="发送快捷键"><select value={ui.sendKey} onChange={e => patch({ sendKey: e.target.value as UiSettings['sendKey'] })}><option value="enter">Enter 发送，Shift + Enter 换行</option><option value="ctrlEnter">Ctrl + Enter 发送，Enter 换行</option></select></Field>
    <Field label="工具记录"><select value={ui.trail} onChange={e => patch({ trail: e.target.value as UiSettings['trail'] })}><option value="auto">执行时展开</option><option value="expanded">始终展开</option><option value="collapsed">默认折叠</option></select></Field>
    <Field label="自定义指令"><textarea rows={4} value={settings.customInstructions} onChange={e => change({ ...settings, customInstructions: e.target.value })} placeholder="例如：用中文回答，专业术语附英文原名。"/></Field>
    <Preferences settings={settings} change={change}/>
    <Row title="带入对话历史" note="同一对话、同一主模型可复用已读网页、检索片段和工具结果。关闭后停用历史检索，发送时跳过历史消息、旧附件和摘录。长期偏好仍生效。"><Toggle label="带入对话历史" value={settings.useHistory} change={useHistory => change({ ...settings, useHistory })}/></Row>
    <section className="group stack" aria-label="模型上下文">
      <div><h3>模型上下文</h3><small>{primary ? `仅用于 ${providerLabel(settings, primary.provider)} · ${primary.model.id}` : '尚未启用主模型。'}</small></div>
      {context && <>
        <div className="field">
          <span className="split"><label htmlFor="context-window">上下文窗口 · Token</label><small>{invalidWindow ? '输入无效' : contextSource[context.source]}</small></span>
          <div className="line">
            <input id="context-window" className="grow" aria-label="上下文窗口" aria-invalid={invalidWindow} aria-describedby="window-help" spellCheck={false}
              value={windowInput ?? context.window} onChange={e => editWindow(e.target.value)}/>
            <button type="button" className="ghost" disabled={!invalidWindow && context.source !== 'manual'} onClick={() => editWindow()}>恢复自动</button>
          </div>
          <small id="window-help" className={invalidWindow ? 'error' : ''}>{invalidWindow
            ? `请输入 ${MIN_CONTEXT_WINDOW}–${MAX_CONTEXT_WINDOW} 的整数，或填写 128K。`
            : '输入与输出的总容量，可填 128000 或 128K。'}</small>
        </div>
        <Field label={`自动压缩阈值 · ${context.percent}%`}>
          <input type="range" aria-label="自动压缩阈值" aria-valuetext={`${context.percent}%`} min={MIN_COMPRESS_AT} max={MAX_COMPRESS_AT} step={1} value={context.percent}
            onChange={e => change(withModelContext(settings, { compressAt: Number(e.target.value) }))}/>
          {!invalidWindow && <small>输入达到约 {Math.floor(context.window * context.percent / 100).toLocaleString('zh-CN')} Token 时在本机压缩历史，保留原文。为回答预留空间时可能提前压缩。</small>}
        </Field>
      </>}
    </section>
    <Field label="温度 · 0 到 2"><input type="number" min="0" max="2" step="0.1" value={settings.temperature ?? ''} placeholder="使用模型默认值" onChange={e => change({ ...settings, temperature: e.target.value ? Math.min(2, Math.max(0, Number(e.target.value))) : null })}/></Field>
    <Field label="最大输出 Token"><input type="number" min="1" value={settings.maxTokens ?? ''} placeholder="使用模型默认值" onChange={e => change({ ...settings, maxTokens: e.target.value ? Math.max(1, Math.floor(Number(e.target.value))) : null })}/></Field>
    <Row title="请求用量统计" note="向服务商查询实际用量。关闭后仍会在本机估算并自动压缩。"><Toggle label="请求用量统计" value={settings.includeUsage} change={v => change({ ...settings, includeUsage: v })}/></Row>
    <Row title="按首条消息命名会话" note="在本机生成，无需调用模型"><Toggle label="自动标题" value={ui.autoTitle} change={autoTitle => patch({ autoTitle })}/></Row>
    <details className="disclosure"><summary>编辑快捷提示<ChevronDown/></summary>{settings.quickPrompts.map((p, i) => <Field key={p.id} label={p.name}><textarea rows={3} value={p.prompt} onChange={e => change({ ...settings, quickPrompts: settings.quickPrompts.map((x, j) => j === i ? { ...x, prompt: e.target.value } : x) })}/></Field>)}</details>
    <small>页舟 {chrome.runtime.getManifest().version} · 设置和对话只保存在此浏览器中。发送消息时，所选模型服务会按需收到正文、引用和对话历史。</small>
  </div>;
}
