import { useRef, useState } from 'react';
import { Blocks, Braces, Copy, Download, FileUp, LoaderCircle, Pencil, PlugZap, Plus, Trash2 } from 'lucide-react';
import type { McpServerConfig } from '@/shared/types';
import { errorMessage } from '@/core/util/async';
import { uid } from '@/core/util/id';
import { mcpManager } from '@/core/mcp/manager';
import { exportServers, formatConfig, importPreview, MAX_CONFIG_SIZE, MCP_EXAMPLE, parseSingle, sameOrigin, serverJson, validateServer, type ImportItem } from '@/core/mcp/config';
import { Feedback, Field, IconButton, Modal, Row, SearchBox, Toggle } from '../ui';
import type { SettingsProps } from './Models';

type Server = McpServerConfig;
type SaveServers = (servers: Server[]) => Promise<void>;
const transportNames = { auto: '自动协商', 'streamable-http': 'Streamable HTTP', sse: 'HTTP + SSE' };
const blank = (): Server => ({ id: uid('mcp'), name: '', url: '', headers: '', transport: 'auto', enabled: true, timeoutSec: 60, disabledTools: [] });

function JsonInput({ text, change }: { text: string; change: (input: string) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [drag, setDrag] = useState(false);
  async function read(f?: File) {
    if (!f) return;
    if (f.size > MAX_CONFIG_SIZE) return setError('配置文件超过 1 MB。');
    try { change(await f.text()); setError(''); } catch { setError('文件读取失败。'); }
  }
  return <div className={`json-editor${drag ? ' drag' : ''}`} onDragOver={e => {
    if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); }
  }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }} onDrop={e => {
    setDrag(false);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    if (e.dataTransfer.files.length > 1) return setError('每次请拖入一个 JSON 文件。');
    if (!file.current?.matches(':disabled')) void read(e.dataTransfer.files[0]);
  }}>
    <div className="split"><strong>{drag ? '松开读取文件' : 'JSON 配置'}</strong><div className="line">
      <input type="file" hidden ref={file} aria-label="选择 JSON 文件" accept=".json,application/json" onChange={e => { void read(e.target.files?.[0]); e.target.value = ''; }}/>
      <button className="ghost" onClick={() => file.current?.click()}><FileUp/>读取文件</button>
      <button className="ghost" disabled={!text.trim()} onClick={() => {
        try { change(formatConfig(text)); setError(''); } catch (err) { setError(errorMessage(err)); }
      }}>格式化</button>
    </div></div>
    <textarea aria-label="JSON 配置" className="json-text" rows={11} autoComplete="off" spellCheck={false} value={text} placeholder={MCP_EXAMPLE} onChange={e => { change(e.target.value); setError(''); }}/>
    {error && <small role="alert" className="error">{error}</small>}
  </div>;
}

interface EditorProps { list: Server[]; update: SaveServers; close: () => void; setDirty: (dirty: boolean) => void }

function ImportServers({ list, update, close, setDirty }: EditorProps) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<ImportItem[]>([]);
  const [skip, setSkip] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const selected = preview.flatMap(item => item.server && !skip.includes(item.server.id) ? [item.server] : []);
  function change(input: string) { setText(input); setDirty(!!input.trim()); setPreview([]); setSkip([]); setError(''); }
  async function submit() {
    if (!preview.length) {
      try {
        setPreview(importPreview(text, list)); setError('');
        requestAnimationFrame(() => summary.current?.scrollIntoView({ block: 'nearest' }));
      } catch (err) { setError(errorMessage(err)); }
      return;
    }
    setBusy(true);
    try { await update([...list, ...selected]); close(); }
    catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return <div className={`stack${preview.length ? ' previewing' : ''}`}><h2>导入 MCP 服务</h2>
    <small>{preview.length ? '请核对服务域名。导入后默认关闭，需在列表中启用。' : '粘贴 JSON、选择或拖入文件。支持 mcpServers、servers、数组及单个远程服务。在本机离线预览，导入后默认关闭。'}</small>
    <JsonInput text={text} change={change}/>
    {!text && <button className="secondary" onClick={() => change(MCP_EXAMPLE)}>填入示例</button>}
    {!!preview.length && <div ref={summary} className="group import-preview"><h3>预览 · 已选 {selected.length} / {preview.length}</h3>
      {preview.map(({ name, server, note, error }, i) => <Row key={i} title={name} note={server ? `${new URL(server.url).host} · ${transportNames[server.transport]}${note ? ` · ${note}` : ''}` : <span className="error">{error}</span>}>
        {server ? <Toggle label={`导入 ${name}`} value={!skip.includes(server.id)} change={v => setSkip(v ? skip.filter(id => id !== server.id) : [...skip, server.id])}/> : <small>跳过</small>}
      </Row>)}
    </div>}
    {error && <Feedback error text={error}/>}
    <footer className="actions sticky"><button className="ghost" onClick={close} disabled={busy}>取消</button>
      <button className="primary" disabled={busy || !text.trim() || (!!preview.length && !selected.length)} onClick={submit}>{preview.length ? `导入 ${selected.length} 个服务` : '预览配置'}</button>
    </footer>
  </div>;
}

function ExportServers({ list, close }: { list: Server[]; close: () => void }) {
  const [secrets, setSecrets] = useState(false);
  const [feedback, setFeedback] = useState('');
  let text = '';
  let error = '';
  try { text = exportServers(list, secrets); } catch (e) { error = errorMessage(e); }
  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = 'mcp-servers.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return <Modal title={`导出全部 ${list.length} 个服务`} close={close}>
    <Row title="包含完整地址和请求头" note="默认导出服务名称和域名，隐藏请求头值、查询参数和自定义路径。"><Toggle label="包含完整地址和请求头" value={secrets} change={v => { setSecrets(v); setFeedback(''); }}/></Row>
    {secrets && <div className="warning">完整配置可能含密钥。请只在本机备份，勿转发。</div>}
    {error ? <Feedback text={error} error/> : <textarea className="json-text" aria-label="导出预览" spellCheck={false} readOnly rows={10} value={text}/>}
    {feedback && <small role="status">{feedback}</small>}
    <footer className="actions"><button className="secondary" disabled={!text} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setFeedback('已复制'); } catch { setFeedback('请选择上方文本后手动复制。'); }
    }}><Copy/>复制 JSON</button><button className="primary" disabled={!text} onClick={download}><Download/>下载文件</button></footer>
  </Modal>;
}

function ServerEditor({ original, list, update, close, setDirty }: EditorProps & { original: Server }) {
  const [s, setServer] = useState(original);
  const [json, setJson] = useState<string | null>(null);
  const [tools, setTools] = useState(mcpManager.getStatus(original.id).tools);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const headersAt = useRef(original.url);
  function patch(data: Partial<Server>, clear = false) {
    setServer({ ...s, ...data }); setError(''); setDirty(true);
    if (clear) { setTools([]); setResult(''); }
  }
  function changeAddress(url: string) {
    const changed = headersAt.current && !sameOrigin(headersAt.current, url);
    if (changed || !s.headers) headersAt.current = '';
    patch(changed ? { url, headers: '' } : { url }, true);
  }
  function showForm(value: Server) {
    headersAt.current = value.url;
    setServer(value); setJson(null);
  }
  function switchMode(toJson: boolean) {
    if (toJson === (json !== null)) return;
    try {
      if (toJson) setJson(serverJson(s));
      else if (json === serverJson(s)) setJson(null);
      else showForm(parseSingle(json!, s));
      setError('');
    } catch (err) { setError(errorMessage(err)); }
  }
  async function submit(test: boolean) {
    setBusy(true); setResult(''); setError('');
    try {
      const value = json === null ? validateServer(s) : parseSingle(json, s);
      if (test) {
        const { info, tools } = await mcpManager.test(value);
        showForm(value); setTools(tools); setResult(`已连接 ${info.name} · ${info.transport} · ${tools.length} 个工具`);
      } else {
        await mcpManager.disconnect(s.id);
        const next = list.some(x => x.id === value.id) ? list.map(x => x.id === value.id ? value : x) : [...list, value];
        await update(next); close();
      }
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return <div className="stack"><h2>配置 MCP 服务</h2>
    <fieldset disabled={busy} className="stack">
      <div className="segments"><button aria-pressed={json === null} onClick={() => switchMode(false)}>表单</button><button aria-pressed={json !== null} onClick={() => switchMode(true)}>JSON</button></div>
      {json === null ? <>
        <Field label="服务名称"><input value={s.name} onChange={e => patch({ name: e.target.value })} placeholder="例如：团队知识库"/></Field>
        <Field label="MCP 地址"><input type="url" spellCheck={false} placeholder="https://example.com/mcp" value={s.url} onChange={e => changeAddress(e.target.value)} onBlur={() => { headersAt.current = s.url; }}/></Field>
        {original.headers && !s.headers && !sameOrigin(original.url, s.url) && <small>已清除原站点的请求头，请填写新站点的请求头。</small>}
        <Field label="传输方式"><select value={s.transport} onChange={e => patch({ transport: e.target.value as Server['transport'] }, true)}>
          {Object.entries(transportNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></Field>
        <Field label="请求头 · 可选 JSON"><textarea autoComplete="off" spellCheck={false} rows={3} value={s.headers} onChange={e => patch({ headers: e.target.value }, true)} placeholder={'{"Authorization":"Bearer 你的令牌"}'}/></Field>
        <Field label="调用超时（秒）"><input type="number" min={5} max={180} value={s.timeoutSec || ''} onChange={e => patch({ timeoutSec: Number(e.target.value) })}/></Field>
      </> : <JsonInput text={json} change={v => { setJson(v); setDirty(true); setTools([]); setResult(''); setError(''); }}/>}
      <small>{json === null ? '支持 Streamable HTTP 和 SSE。' : '粘贴单个服务或只含一项的 mcpServers。保存前请核对地址、令牌和启用状态。'} 暂不支持 stdio 命令和 OAuth 登录。</small>
      <button className="secondary wide" onClick={() => submit(true)} disabled={json === null && !s.url.trim()}>{busy ? <LoaderCircle className="spin"/> : <PlugZap/>}测试连接并获取工具</button>
      {result && <Feedback text={result}/>}
      {json === null && <>
        {tools.map(t => <Row title={t.name} note={String(t.description || '').slice(0, 120)} key={t.name}><Toggle label={t.name} value={!s.disabledTools.includes(t.name)} change={on => patch({ disabledTools: on ? s.disabledTools.filter(x => x !== t.name) : [...s.disabledTools, t.name] })}/></Row>)}
        <Row title="在对话中启用"><Toggle label="在对话中启用" value={s.enabled} change={enabled => patch({ enabled })}/></Row>
      </>}
    </fieldset>
    {error && <Feedback error text={error}/>}
    <footer className="actions sticky"><button className="ghost" disabled={busy} onClick={close}>取消</button><button className="primary" disabled={busy || (json === null && !s.url.trim())} onClick={() => submit(false)}>保存服务</button></footer>
  </div>;
}

export function McpSettings({ settings, save, setDirty }: SettingsProps & Pick<EditorProps, 'setDirty'>) {
  const [editor, setEditor] = useState<Server | 'import' | null>(null);
  const [exporting, setExporting] = useState(false);
  const [removing, setRemoving] = useState<Server>();
  const [query, setQuery] = useState('');
  const list = settings.mcp.servers;
  const update: SaveServers = servers => save({ ...settings, mcp: { servers } });
  const visible = list.filter(s => `${s.name} ${new URL(s.url).host}`.toLowerCase().includes(query.toLowerCase().trim()));
  function close() { setEditor(null); setQuery(''); setDirty(false); }
  const props = { list, update, close, setDirty };
  if (editor === 'import') return <ImportServers {...props}/>;
  if (editor) return <ServerEditor original={editor} {...props}/>;
  return <div className="stack">
    <div className="split"><h2>MCP 服务</h2><button className="primary" onClick={() => setEditor(blank())}><Plus/>添加服务</button></div>
    <div className="line mcp-buttons"><button className="secondary grow" onClick={() => setEditor('import')}><Braces/>导入 JSON</button><button className="secondary grow" disabled={!list.length} onClick={() => setExporting(true)}><Download/>导出 JSON</button></div>
    <div className={settings.tools.approvalMode === 'all' ? 'warning' : 'hint'}>
      {settings.tools.approvalMode === 'all' ? '全部自动：启用的 MCP 工具会直接执行，包括写入和删除。' : settings.tools.approvalMode === 'read' ? '自动读取：标为只读且无破坏性标记的 MCP 工具自动运行，其余先询问。' : '保留原确认：每次调用 MCP 工具前都会询问。'} 可在「工具」中更改。
    </div>
    {list.length > 0 && <SearchBox value={query} change={setQuery} placeholder="搜索名称或服务域名"/>}
    {!list.length && <div className="empty-small"><Blocks size={32}/><b>还没有连接服务</b><small>手动配置或粘贴 mcpServers。支持 Streamable HTTP 与 SSE。</small></div>}
    {!!list.length && !visible.length && <small>没有匹配的服务。</small>}
    {visible.map(s => <div key={s.id} className="server"><div className="line"><span className="tile"><Blocks/></span><div className="grow"><b>{s.name}</b><small className="truncate">{new URL(s.url).host}</small></div><Toggle label={`启用 ${s.name}`} value={s.enabled} change={v => update(list.map(x => x.id === s.id ? { ...s, enabled: v } : x))}/></div>
      <div className="split"><small>{transportNames[s.transport]} · {s.disabledTools.length} 项已停用</small><div className="line"><button className="ghost" onClick={() => setEditor(s)}><Pencil/>编辑</button><IconButton title={`删除 ${s.name}`} onClick={() => setRemoving(s)}><Trash2/></IconButton></div></div>
    </div>)}
    <small>只读标记由服务商提供。启用后模型会收到工具说明，请只连接可信服务。</small>
    {exporting && <ExportServers list={list} close={() => setExporting(false)}/>}
    {removing && <Modal title={`删除 ${removing.name}？`} close={() => setRemoving(undefined)}><footer className="actions"><button className="ghost" onClick={() => setRemoving(undefined)}>取消</button><button className="danger" onClick={async () => { await update(list.filter(s => s.id !== removing.id)); setRemoving(undefined); }}>删除服务</button></footer></Modal>}
  </div>;
}
