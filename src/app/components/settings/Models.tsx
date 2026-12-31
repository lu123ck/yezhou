import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, CirclePlus, Eye, EyeOff, Image, ListChecks, LoaderCircle, Pencil, Plus, RefreshCw, Server, Trash2, Wrench } from 'lucide-react';
import type { ModelInfo, ModelRef, Provider, Settings } from '@/shared/types';
import { enabledModel, guessModelInfo, providerLabel, resolveModel } from '@/shared/settings';
import { CUSTOM_PROVIDER_NAME, PROVIDER_PRESETS } from '@/shared/constants';
import { errorMessage } from '@/core/util/async';
import { uid } from '@/core/util/id';
import { discover, filterModels, setModelsEnabled, verifiedProvider, withModelMode, withProviders } from '@/app/lib/models';
import { Feedback, Field, IconButton, Modal, Row, SearchBox, Toggle } from '../ui';
import { ModelAssignments, modelLabel } from './ModelPicker';

export type Commit = (settings: Settings, editModelTools?: boolean) => Promise<void>;
export interface SettingsProps { settings: Settings; save: Commit }

function blank(): Provider {
  return { id: uid('provider'), name: CUSTOM_PROVIDER_NAME, preset: 'custom', baseUrl: '', apiKey: '', headers: '', extraBody: '', models: [], enabled: true };
}

export function Secret({ value, change, placeholder }: { value: string; change: (s: string) => void; placeholder?: string }) {
  const [show, setShow] = useState(false);
  return <span className="secret"><input autoComplete="off" type={show ? 'text' : 'password'} spellCheck={false} placeholder={placeholder ?? 'sk-…'} value={value} onChange={e => change(e.target.value)}/>
    <IconButton title={show ? '隐藏密钥' : '显示密钥'} onClick={() => setShow(!show)}>{show ? <EyeOff/> : <Eye/>}</IconButton></span>;
}

const PAGE_SIZE = 60;

export function Models({ settings, save, done }: SettingsProps & { done: () => void }) {
  const [draft, setDraft] = useState<Provider | null>(() => settings.providers.length ? null : blank());
  const [preferred, setPreferred] = useState<ModelRef | null>(settings.defaultModel);
  const [manual, setManual] = useState('');
  const catalog = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // 两个模式互切时可找回刚才的勾选。只记开关，不备份模型对象、能力或权限。
  const otherMode = useRef<Map<string, boolean> | undefined>(undefined);
  const [query, setQuery] = useState('');
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  function filter(text = '', only = false) {
    setQuery(text); setEnabledOnly(only); setShown(PAGE_SIZE);
    list.current?.scrollTo(0, 0);
  }
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<Provider | null>(null);
  const controller = useRef<AbortController | null>(null);
  const original = settings.providers.find(p => p.id === draft?.id);
  function changedHost(raw: string) {
    if (!original) return false;
    try { return new URL(raw).origin !== new URL(original.baseUrl).origin; }
    catch { return true; }
  }
  useEffect(() => () => controller.current?.abort(), []);
  const current = resolveModel(settings);
  function edit(p: Provider | null, choose = false) {
    otherMode.current = undefined;
    setDraft(p); setStatus(''); setError(''); filter(); setManual(''); setPreferred(settings.defaultModel);
    if (choose) requestAnimationFrame(() => {
      catalog.current?.focus({ preventScroll: true });
      catalog.current?.scrollIntoView({ block: 'start' });
    });
  }
  if (!draft) return <div className="stack">
    <h2>默认模型</h2>
    <ModelAssignments settings={settings} save={save}/>
    <div className="split"><h2>模型服务</h2><button className="secondary" onClick={() => edit({ ...blank(), name: `${CUSTOM_PROVIDER_NAME} ${settings.providers.length + 1}` })}><Plus/>添加服务</button></div>
    <small>可添加多个供应商，分别为主对话和划词选择模型。</small>
    {settings.providers.map(p => <div className="server" key={p.id}>
      <div className="line"><span className="tile"><Server/></span><div className="grow"><b>{providerLabel(settings, p)}</b><small className="truncate">{p.baseUrl}</small></div>
        <Toggle label={`启用 ${providerLabel(settings, p)}`} value={p.enabled} change={enabled => save(withProviders(settings, settings.providers.map(x => x.id === p.id ? { ...x, enabled } : x)))}/></div>
      <div className="split provider-models"><small>{p.modelMode === 'selected' ? '仅选' : '已启用'} {p.models.filter(m => m.enabled).length} / {p.models.length}</small>
        <button className="ghost" onClick={() => edit(p, true)}><ListChecks/>选择模型</button></div>
      {current?.provider.id === p.id && <div className="hint truncate">主对话：{current.model.id}</div>}
      {settings.selectionModel?.providerId === p.id && <small className="truncate">划词：{enabledModel(settings, settings.selectionModel) ? settings.selectionModel.modelId : '请重新选择模型'}</small>}
      <div className="split"><button className="ghost" onClick={() => edit(p)}><Pencil/>编辑服务</button><IconButton title={`删除 ${providerLabel(settings, p)}`} onClick={() => setRemoving(p)}><Trash2/></IconButton></div>
    </div>)}
    {removing && <Modal title="删除模型服务？" close={() => setRemoving(null)}><p>将移除 {removing.name} 的配置和密钥，保留本地对话。</p><footer className="actions"><button className="ghost" onClick={() => setRemoving(null)}>取消</button><button className="danger" onClick={async () => {
      const rest = settings.providers.filter(x => x.id !== removing.id);
      await save(withProviders(settings, rest)); setRemoving(null); if (!rest.length) edit(blank());
    }}>删除服务</button></footer></Modal>}
  </div>;

  const p = draft;
  const patch = (data: Partial<Provider>) => setDraft({ ...p, ...data });
  const preset = PROVIDER_PRESETS.find(x => x.key === p.preset);
  const adding = !original;
  const preview = (next: Provider) => withProviders(settings, adding
    ? [...settings.providers, next] : settings.providers.map(x => x.id === p.id ? next : x), preferred);
  const pending = preview(p);
  const selected = p.modelMode === 'selected';
  const count = p.models.filter(m => m.enabled).length;
  const matches = filterModels(p.models, query, enabledOnly);
  const useModel = (id: string) => setPreferred({ providerId: p.id, modelId: id });
  function switchMode(only: boolean) {
    // 不把新服务自动推荐的首项当成用户选择。
    if (only === selected) return;
    const primary = current && { providerId: current.provider.id, modelId: current.model.id };
    const keep = [preferred, primary, settings.selectionModel, ...settings.favoriteModels];
    setDraft(withModelMode(p, only ? 'selected' : 'all', keep, otherMode.current));
    otherMode.current = new Map(p.models.map(m => [m.id, m.enabled]));
    filter(query);
  }
  function checkResults(enabled: boolean) {
    patch({ models: setModelsEnabled(p.models, matches, enabled) });
  }
  function more() {
    setShown(shown + PAGE_SIZE);
    // 让键盘用户从刚展开的第一项继续，不会跳过整批按钮。
    requestAnimationFrame(() => list.current?.children[shown]?.querySelector('button')?.focus());
  }
  function updateModel(m: ModelInfo, change: Partial<ModelInfo>) {
    patch({ models: p.models.map(x => x.id === m.id ? { ...x, ...change } : x) });
  }
  function addModel() {
    const id = manual.trim();
    if (!id) return;
    const before = p.models.find(x => x.id === id);
    const model = { ...(before || guessModelInfo(id)), enabled: true, custom: true };
    patch({ models: [model, ...p.models.filter(m => m.id !== id)] });
    setManual(''); filter(); setError(''); useModel(id);
  }
  async function run(saveNow: boolean) {
    if (busy) return;
    const abort = new AbortController();
    controller.current = abort;
    const timeout = setTimeout(() => abort.abort(), 18000);
    setBusy(true); setStatus(''); setError('');
    try {
      let next = verifiedProvider(p);
      if (!saveNow || !p.models.length) {
        next = await discover(next, abort.signal);
        abort.signal.throwIfAborted();
        setDraft(next); filter(); setStatus(`已获取 ${next.models.length} 个模型。选好默认模型后点保存。`);
      }
      if (!saveNow) return;
      if (next.enabled && !next.models.some(m => m.enabled)) throw new Error('请至少启用一个对话模型。');
      const models = next.models.map(m => m.tools || !(m.scriptId || m.importFiles || m.ffmpeg)
        ? m : { ...m, scriptId: undefined, importFiles: false, ffmpeg: false });
      await save(preview({ ...next, models }));
      done();
    } catch (err) { setError(abort.signal.aborted ? '获取模型列表超时。' : errorMessage(err)); }
    finally { clearTimeout(timeout); setBusy(false); }
  }
  return <div className="stack">
    <h2>{adding ? '连接模型服务' : '编辑模型服务'}</h2>
    <small>获取列表后可选择要启用的模型。密钥只保存在此浏览器的扩展存储中。</small>
    <fieldset disabled={busy} className="stack">
      <Field label="服务类型"><select value={p.preset || 'custom'} onChange={e => {
        const x = PROVIDER_PRESETS.find(x => x.key === e.target.value)!;
        edit({ ...blank(), id: p.id, name: x.name, preset: x.key, baseUrl: x.baseUrl });
      }}>{PROVIDER_PRESETS.map(x => <option value={x.key} key={x.key}>{x.name}</option>)}</select></Field>
      <Field label="服务名称"><input value={p.name} onChange={e => patch({ name: e.target.value })} placeholder="我的自定义供应商"/></Field>
      <Field label="接口地址 · Base URL"><input type="url" spellCheck={false} value={p.baseUrl} onChange={e => {
        const baseUrl = e.target.value;
        otherMode.current = undefined;
        const clear = changedHost(baseUrl) && (p.apiKey || p.headers);
        patch({ baseUrl, models: [], modelsFetchedAt: undefined, transcriptionModel: undefined, ...(clear ? { apiKey: '', headers: '', extraBody: '' } : {}) });
        setStatus(''); setError('');
      }} placeholder="https://api.example.com/v1"/></Field>
      {changedHost(p.baseUrl) && <small>服务地址已更换，请重新填写此服务的密钥和额外请求头。</small>}
      <Field label="API Key"><Secret value={p.apiKey} change={apiKey => { patch({ apiKey }); setStatus(''); }} placeholder={p.preset === 'ollama' ? '本地服务可留空' : 'sk-…'}/></Field>
      {preset?.keyUrl && <a className="inline-link" href={preset.keyUrl} target="_blank" rel="noreferrer">前往 {preset.name} 获取密钥</a>}
      <details className="disclosure"><summary>高级请求参数<ChevronDown/></summary>
        <Field label="额外请求头 · JSON"><textarea rows={2} value={p.headers} onChange={e => patch({ headers: e.target.value })} placeholder="{}"/></Field>
        <Field label="额外请求体 · JSON"><textarea rows={2} value={p.extraBody} onChange={e => patch({ extraBody: e.target.value })} placeholder="{}"/></Field>
      </details>
      <button className="secondary wide" onClick={() => run(false)}>{busy ? <LoaderCircle className="spin"/> : <RefreshCw/>}{busy ? '正在获取…' : '获取模型列表'}</button>
      {status && <Feedback text={status}/>}
      {error && <Feedback text={error} error/>}
      <details className="disclosure" open={error ? true : undefined}><summary>手动添加模型<ChevronDown/></summary>
        <div className="line"><input aria-label="自定义模型 ID" value={manual} onChange={e => setManual(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addModel(); }} placeholder="输入供应商提供的模型 ID"/>
          <IconButton title="添加模型" onClick={addModel} disabled={!manual.trim()}><CirclePlus/></IconButton></div>
      </details>
      {!!p.models.length && <section className="provider-catalog" ref={catalog} tabIndex={-1} aria-label="选择模型">
        <div className="split"><h3 className="truncate">{providerLabel(pending, p)} · 模型列表</h3>
          <small role="status">已启用 {count} / {p.models.length}</small></div>
        <div className="segments" role="group" aria-label="模型启用方式">
          <button aria-pressed={!selected} onClick={() => switchMode(false)}>完整目录</button>
          <button aria-pressed={selected} onClick={() => switchMode(true)}>仅启用所选模型</button>
        </div>
        <small>{selected ? '只启用下方选中的模型。刷新后新增的模型默认关闭。'
          : '自动启用新增的对话模型。切到「仅启用所选模型」时，保留已启用的默认、划词、收藏和手动添加的模型。'}</small>
        <div className="catalog-default">
          <small>主对话默认：{pending.defaultModel ? modelLabel(pending, pending.defaultModel) : '未选择'}</small>
          {p.enabled && !count && <small className="error">请至少启用一个对话模型。</small>}
          {settings.selectionModel?.providerId === p.id && !enabledModel(pending, settings.selectionModel) &&
            <small className="error">请重新启用划词模型 {settings.selectionModel.modelId}，或另选模型。</small>}
        </div>
        <div className="line catalog-search"><SearchBox value={query} change={v => filter(v, enabledOnly)} placeholder="搜索模型 ID 或归属"/>
          <button className="secondary" aria-pressed={enabledOnly} onClick={() => filter(query, !enabledOnly)}>只看已启用</button></div>
        <div className="split catalog-batch"><small role="status">共 {matches.length} 项</small>
          <div className="line">
            <button className="ghost" disabled={!matches.some(m => !m.enabled)} onClick={() => checkResults(true)}>全选结果</button>
            <button className="ghost" disabled={!matches.some(m => m.enabled)} onClick={() => checkResults(false)}>取消全选</button>
          </div>
        </div>
        <div className="models-list" ref={list}>{matches.slice(0, shown).map(m => {
          const chosen = pending.defaultModel?.modelId === m.id && pending.defaultModel.providerId === p.id;
          return <div className="model-config" key={m.id}>
            <Toggle label={`启用 ${m.id}`} value={m.enabled} change={enabled => updateModel(m, { enabled })}/>
            <button className={`model-choice ${chosen ? 'chosen' : ''}`} onClick={() => { useModel(m.id); updateModel(m, { enabled: true }); }}
              title={`${m.id} · 启用并设为主对话默认`} aria-label={`设为主对话默认 ${m.id}`} aria-pressed={chosen} disabled={!p.enabled}>
              <span className="grow">{m.id}{(m.custom || m.ownedBy) && <small className="truncate">{m.custom ? '手动添加' : String(m.ownedBy)}</small>}</span>{chosen && <Check/>}</button>
            <div className="line"><IconButton title={`${m.id} 工具调用`} aria-pressed={m.tools} onClick={() => updateModel(m, { tools: !m.tools })}><Wrench/></IconButton>
              <IconButton title={`${m.id} 视觉输入`} aria-pressed={m.vision} onClick={() => updateModel(m, { vision: !m.vision })}><Image/></IconButton></div>
          </div>;
        })}
          {!matches.length && <small>{enabledOnly ? '已启用的模型中没有匹配项。关闭「只看已启用」可查看其他模型。' : '没有匹配的模型。'}</small>}
          {matches.length > shown && <button className="ghost wide" onClick={more}>显示更多（还剩 {matches.length - shown} 项）<ChevronDown/></button>}
        </div>
        <small className="legend">点模型名设为默认。<Wrench/>工具调用和 <Image/>视觉输入按模型名预估，可手动调整。</small>
      </section>}
      <Row title="启用此服务"><Toggle label="启用此服务" value={p.enabled} change={enabled => patch({ enabled })}/></Row>
    </fieldset>
    <footer className="actions sticky">{settings.providers.length > 0 && <button className="ghost" onClick={() => edit(null)} disabled={busy}>返回列表</button>}
      <button className="primary grow" disabled={busy} onClick={() => run(true)}>{p.models.length ? '保存并返回对话' : '获取模型并保存'}</button></footer>
  </div>;
}
