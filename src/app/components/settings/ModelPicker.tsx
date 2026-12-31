import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Image, RefreshCw, Settings2, Star, Wrench, X } from 'lucide-react';
import { enabledModel, providerLabel, resolveModel, sameModel } from '@/shared/settings';
import type { ModelRef, Settings } from '@/shared/types';
import { discover, modelGroups, withProviders } from '@/app/lib/models';
import { errorMessage } from '@/core/util/async';
import { IconButton, Modal, SearchBox } from '../ui';
import type { SettingsProps } from './Models';

export type Purpose = 'chat' | 'selection' | 'compare';
interface PickerProps extends SettingsProps {
  close: () => void;
  manage?: () => void;
  initial?: Purpose;
  selectionOnly?: boolean;
  compare?: ModelRef[];
  onCompare?: (refs: ModelRef[]) => void;
}

export function modelLabel(settings: Settings, ref?: ModelRef | null) {
  const chosen = enabledModel(settings, ref);
  return chosen ? `${providerLabel(settings, chosen.provider)} · ${chosen.model.id}` : '请重新选择模型';
}

export function ModelAssignments({ settings, save }: SettingsProps) {
  const [purpose, setPurpose] = useState<Purpose | null>(null);
  const picked = resolveModel(settings);
  return <section className="assignments">
    <button className="entry" onClick={() => setPurpose('chat')}><span>主对话模型</span><span className="grow truncate">{picked ? `${providerLabel(settings, picked.provider)} · ${picked.model.id}` : '未选择'}</span><ChevronRight/></button>
    <button className="entry" onClick={() => setPurpose('selection')}><span>划词模型</span><span className="grow truncate">{settings.selectionModel ? modelLabel(settings, settings.selectionModel) : '跟随主模型'}</span><ChevronRight/></button>
    {purpose && <ModelPicker settings={settings} save={save} initial={purpose} close={() => setPurpose(null)}/>}
  </section>;
}

export function ModelPicker({ settings, save, close, manage, initial = 'chat', compare, onCompare, selectionOnly }: PickerProps) {
  const [purpose, setPurpose] = useState<Purpose>(selectionOnly ? 'selection' : initial);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [extra, setExtra] = useState(compare ?? []);
  const [shown, setShown] = useState(80);
  const refreshController = useRef<AbortController | null>(null);
  useEffect(() => () => refreshController.current?.abort(), []);
  const current = resolveModel(settings);
  const primary = current ? { providerId: current.provider.id, modelId: current.model.id } : null;
  const enabled = settings.providers.filter(p => p.enabled);
  const groups = modelGroups(settings, query, filter);
  const isFavorite = (ref: ModelRef) => settings.favoriteModels.some(f => sameModel(f, ref));
  async function commit(data: Settings, finish: boolean) {
    if (busy) return;
    setBusy(true);
    try { await save(data); if (finish) close(); }
    catch (err) { setStatus(errorMessage(err)); } finally { setBusy(false); }
  }
  function star(ref: ModelRef) {
    const favoriteModels = isFavorite(ref) ? settings.favoriteModels.filter(x => !sameModel(x, ref)) : [ref, ...settings.favoriteModels];
    void commit({ ...settings, favoriteModels }, false);
  }
  async function refresh() {
    if (busy) return;
    const targets = enabled.filter(p => filter === 'all' || filter === 'stars' || p.id === filter);
    if (!targets.length) return;
    setBusy(true); setStatus('正在更新模型列表…');
    try {
      const controller = new AbortController();
      refreshController.current = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]);
      const responses = await Promise.allSettled(targets.map(p => discover(p, signal)));
      if (controller.signal.aborted) return;
      const failed: string[] = [];
      const providers = settings.providers.map(p => {
        const result = responses[targets.indexOf(p)];
        if (!result) return p;
        if (result.status === 'fulfilled') return result.value;
        failed.push(providerLabel(settings, p));
        return p;
      });
      if (failed.length < targets.length) {
        const updated = withProviders(settings, providers);
        await save(updated);
        setExtra(prev => prev.filter(ref => enabledModel(updated, ref) && !sameModel(ref, updated.defaultModel)));
      }
      setStatus(`已更新 ${targets.length - failed.length} 个服务${failed.length ? `；${failed.join('、')} 获取失败，保留原列表` : ''}`);
    } catch (err) { setStatus(errorMessage(err)); } finally { setBusy(false); }
  }
  function pick(ref: ModelRef) {
    if (purpose === 'compare') {
      if (sameModel(primary, ref)) return;
      setExtra(prev => prev.some(m => sameModel(m, ref)) ? prev.filter(m => !sameModel(m, ref)) : [...prev, ref]);
      return;
    }
    if (purpose === 'chat') onCompare?.([]);
    void commit(purpose === 'selection' ? { ...settings, selectionModel: ref } : { ...settings, defaultModel: ref }, true);
  }
  return <Modal title={purpose === 'selection' ? '划词默认模型' : purpose === 'compare' ? '多模型对比' : '切换模型'} close={close}>
    {!selectionOnly && <nav className="segments" aria-label="模型用途">{(['chat','selection', ...(onCompare ? ['compare'] : [])] as Purpose[]).map(p =>
      <button type="button" key={p} aria-pressed={purpose === p} onClick={() => { setPurpose(p); setStatus(''); }}>{p === 'chat' ? '主对话' : p === 'selection' ? '划词' : '多模型对比'}</button>)}</nav>}
    {purpose === 'selection' && <button className={`entry ${!settings.selectionModel ? 'chosen' : ''}`} disabled={busy} onClick={() => commit({ ...settings, selectionModel: null }, true)}>
      <span className="grow">跟随主模型</span>{!settings.selectionModel && <Check/>}</button>}
    {purpose === 'compare' && <div className="compare-note">
      <small>下一条提问会同时发给主模型和最多 2 个对比模型。各模型分别计费，都可能收到对话历史、附件和引用页。只有主模型能联网、截图、运行脚本、处理工作文件和调用 MCP。</small>
      <div className="chips"><span className="chip">主 · <span className="truncate">{modelLabel(settings, primary)}</span></span>
      {extra.map((ref, i) => <button className="chip" key={i} onClick={() => pick(ref)}><span className="truncate">{modelLabel(settings, ref)}</span><X/></button>)}</div></div>}
    <SearchBox placeholder="搜索模型或供应商" value={query} change={v => { setQuery(v); setShown(80); }}/>
    <div className="filters">{[{ id: 'all', label: '全部' }, { id: 'stars', label: '收藏' }, ...enabled.map(p => ({ id: p.id, label: providerLabel(settings, p) }))].map(item =>
      <button key={item.id} aria-pressed={filter === item.id} onClick={() => { setFilter(item.id); setShown(80); }}>{item.label}</button>)}</div>
    <div className="picker-list">{groups.map(({ provider, models }) => <section key={provider.id}>
      <h3 className="split"><span className="truncate">{providerLabel(settings, provider)} · {models.length}</span><small className="truncate">{provider.baseUrl.replace(/^https?:\/\//, '').split('/')[0]}</small></h3>
      {models.slice(0, shown).map(m => {
        const ref = { providerId: provider.id, modelId: m.id };
        const isMain = sameModel(primary, ref);
        const chosen = purpose === 'selection' ? sameModel(settings.selectionModel, ref) : isMain || (purpose === 'compare' && extra.some(x => sameModel(x, ref)));
        const favorite = isFavorite(ref);
        return <div className="picker-row" key={m.id}>
          <button type="button" className={`entry ${chosen ? 'chosen' : ''}`} aria-pressed={chosen} disabled={busy || (purpose === 'compare' && (isMain || (!chosen && extra.length >= 2)))} onClick={() => pick(ref)}>
            <span className="grow truncate" title={m.id}>{m.id}</span>{m.tools && <Wrench size={14} aria-label="工具"/>}{m.vision && <Image size={14} aria-label="视觉"/>}{chosen && <Check/>}
          </button>
          <IconButton title={`${favorite ? '取消收藏' : '收藏'} ${m.id}`} disabled={busy} className={favorite ? 'starred' : ''} onClick={() => star(ref)}><Star fill={favorite ? 'currentColor' : 'none'}/></IconButton>
        </div>;
      })}
      {models.length > shown && <button className="ghost" onClick={() => setShown(shown + 100)}>显示更多</button>}
    </section>)}{!groups.length && <p className="muted">{filter === 'stars' ? '点击模型旁的星标，将常用模型放到这里。' : '没有匹配的可用模型。'}</p>}</div>
    {status && <small role="status">{status}</small>}
    {selectionOnly ? <small>选好后回到「通用」保存设置。在浮窗里切换只对当前浮窗生效。</small> : purpose === 'compare' ? <footer className="actions"><button className="ghost" onClick={() => { onCompare?.([]); close(); }}>仅主模型</button><button className="primary" disabled={busy || !extra.length || extra.some(ref => !enabledModel(settings, ref))} onClick={() => { onCompare?.(extra); close(); }}>使用 {extra.length + 1} 个模型</button></footer> :
      <footer className="actions"><button className="ghost" disabled={!enabled.length || busy} onClick={refresh}><RefreshCw className={busy ? 'spin' : ''}/>{enabled.length > 1 && ['all', 'stars'].includes(filter) ? '刷新全部服务' : '刷新当前服务'}</button>{manage && <button className="secondary" onClick={manage} disabled={busy}><Settings2/>管理模型</button>}</footer>}
  </Modal>;
}
