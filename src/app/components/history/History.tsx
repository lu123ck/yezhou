import { useEffect, useState } from 'react';
import { ArrowLeft, Download, MessageSquare, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import type { Conversation, ConversationMeta } from '@/shared/types';
import { deleteConversation, getConversation, listConversations, putConversation } from '@/core/storage/db';
import { assistantText } from '@/core/agent/run';
import { forgetConversation, hasDraft, withInterruptedReply } from '@/core/storage/resume';
import { storedModelLabel } from '@/shared/settings';
import { SELECTION_ACTIONS } from '@/shared/selection';
import { IconButton, Modal, SearchBox } from '../ui';

function download(c: Conversation) {
  const content = c.messages.flatMap(m => {
    if (m.role !== 'user') return [m, ...(m.alternatives || [])].map(a => `## ${storedModelLabel(a.model?.label) || '页舟'}\n\n${assistantText(a)}`);
    const quotes = (m.quotes || []).map(q => {
      const label = [q.title, q.site].filter(Boolean).join(' · ');
      const text = [`引用：${label}`, q.text + (q.originalLength ? '（已截断）' : '')];
      if (q.context) text.push(`上下文：${q.context.before}${q.text}${q.context.after}`);
      if (q.result) text.push(`${SELECTION_ACTIONS[q.result.action]}结果${q.result.partial ? '（部分）' : ''}：${q.result.text}`);
      return text.join('\n\n').replace(/^/gm, '> ');
    });
    if (m.pageText) quotes.unshift(`${m.pageText.viaUrl ? '网址版' : '网页'}快照：${m.pageText.title}（${m.pageText.text.length} 字符${m.pageText.truncated || m.pageText.total > m.pageText.text.length ? '，部分' : ''}）`);
    return [['## 我', ...quotes, m.text].join('\n\n')];
  }).join('\n\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([`# ${c.title}\n\n${content}`], { type: 'text/markdown;charset=utf-8' }));
  link.download = `${c.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 50)}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

interface Props {
  back: () => void;
  select: (c: Conversation) => void;
  update: (id: string, data?: Conversation) => void;
  active: string;
}
export function History({ back, select, update, active }: Props) {
  const [list, setList] = useState<ConversationMeta[]>([]);
  const [query, setQuery] = useState('');
  const [action, setAction] = useState<{ item: ConversationMeta; remove: boolean }>();
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const refresh = async () => setList((await listConversations()).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt));
  useEffect(() => { void refresh().catch(e => setError(e.message)); }, []);
  const visible = list.filter(m => `${m.title} ${m.preview}`.toLowerCase().includes(query.trim().toLowerCase()));
  async function apply(id: string, mode: 'select' | 'download' | 'pin' | 'rename' | 'delete') {
    try {
      const c = await getConversation(id);
      if (!c) throw new Error('未找到这段对话。');
      if (mode === 'select') return select(withInterruptedReply(c));
      if (mode === 'download') return download(c);
      if (mode === 'delete') { await deleteConversation(id); forgetConversation(id); update(id); }
      else {
        if (mode === 'pin') c.pinned = !c.pinned;
        else { c.title = title.trim(); c.renamed = true; }
        await putConversation(c); update(id, c);
      }
      setAction(undefined); await refresh();
    } catch (err) { setError(String(err)); }
  }
  return <div className="screen history"><header className="topbar"><IconButton title="返回对话" onClick={back}><ArrowLeft/></IconButton><h1>历史对话</h1></header>
    <main className="scroll"><div className="inner stack">
      <SearchBox value={query} change={setQuery} placeholder="搜索标题和首条提问"/>
      {error && <div role="alert" className="warning">{error}</div>}
      {!visible.length && <div className="empty-small"><MessageSquare/><b>{list.length ? '没有匹配的对话' : '还没有历史对话'}</b><small>对话和附件会保存在此浏览器中。</small></div>}
      {visible.map(m => <section className={`history-item ${m.id === active ? 'active' : ''}`} key={m.id}>
        <button className="history-select" onClick={() => apply(m.id, 'select')}><strong className="truncate">{m.pinned && <Pin size={14}/>}{m.title}</strong><small className="truncate">{hasDraft(m.id) && <span className="draft-flag">草稿</span>}{m.preview}</small></button>
        <div className="split"><small>{new Date(m.updatedAt).toLocaleDateString('zh-CN')} · {m.messageCount} 条</small>
          <div className="line"><IconButton title={m.pinned ? '取消置顶' : '置顶'} onClick={() => apply(m.id, 'pin')}>{m.pinned ? <PinOff/> : <Pin/>}</IconButton>
            <IconButton title="重命名" onClick={() => { setTitle(m.title); setAction({ item: m, remove: false }); }}><Pencil/></IconButton>
            <IconButton title="导出 Markdown" onClick={() => apply(m.id, 'download')}><Download/></IconButton>
            <IconButton title="删除对话" onClick={() => setAction({ item: m, remove: true })}><Trash2/></IconButton></div>
        </div>
      </section>)}
    </div></main>
    {action && <Modal title={action.remove ? '删除这段对话？' : '重命名对话'} close={() => setAction(undefined)}>
      {action.remove ? <p>将永久删除此浏览器中「{action.item.title}」的所有版本和附件。</p> : <input aria-label="对话名称" value={title} maxLength={100} onChange={e => setTitle(e.target.value)}/>}
      <footer className="actions"><button className="ghost" onClick={() => setAction(undefined)}>取消</button>
        <button className={action.remove ? 'danger' : 'primary'} disabled={!action.remove && !title.trim()} onClick={() => apply(action.item.id, action.remove ? 'delete' : 'rename')}>{action.remove ? '确认删除' : '保存'}</button></footer>
    </Modal>}
  </div>;
}
