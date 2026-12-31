import { ChevronDown, Plus, X } from 'lucide-react';
import { IconButton } from '../ui';
import type { Settings } from '@/shared/types';

export function Preferences({ settings, change }: { settings: Settings; change: (next: Settings) => void }) {
  const items = settings.preferences;
  function update(preferences: string[]) { change({ ...settings, preferences }); }
  return <details className="disclosure preferences">
    <summary>长期偏好{items.length ? `（${items.length}）` : ''}<ChevronDown size={15}/></summary>
    <small>这些偏好会随对话发给所选模型。当次要求优先。请把隐私和密钥留在本机。</small>
    {items.map((value, i) => <div className="line" key={i}>
      <textarea className="grow" aria-label={`偏好 ${i+1}`} rows={2} maxLength={500} value={value} autoFocus={!value}
        placeholder="例如：论文保留原文，中文译文紧跟每段。"
        onChange={e => update(items.map((v, index) => i === index ? e.target.value : v))}/>
      <IconButton title={`删除偏好 ${i+1}`} onClick={() => update(items.filter((_, index) => index !== i))}><X/></IconButton>
    </div>)}
    {items.length < 20 && <button className="ghost" type="button" disabled={items.some(item => !item.trim())} onClick={() => update([...items,''])}><Plus/>添加偏好</button>}
  </details>;
}
