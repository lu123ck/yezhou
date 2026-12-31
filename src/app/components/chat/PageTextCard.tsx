import { useState } from 'react';
import { ChevronRight, FileText, X } from 'lucide-react';
import { pageTextLabel } from '@/core/content/pageText';
import type { PageText } from '@/shared/types';
import { IconButton, Modal } from '../ui';

export function PageTextCard({ page, remove, compare }: { page: PageText; remove?: () => void; compare?: boolean }) {
  const [open, setOpen] = useState(false);
  const partial = page.truncated || page.text.length < page.total;
  return <div className="page-text-card">
    <div className="line">
      <button className="page-preview grow" onClick={() => setOpen(true)} aria-label="预览网页文字">
        <span className="line"><FileText size={15}/><strong className="truncate grow">{page.title}</strong><ChevronRight size={14}/></span>
        <small className={partial ? 'error' : ''}>{pageTextLabel(page)}</small>
      </button>
      {remove && <IconButton title="移除网页文字" onClick={remove}><X size={15}/></IconButton>}
    </div>
    {remove && compare && <small>正文将发给主模型和所选对比模型</small>}
    {open && <Modal title="网页文字快照" close={() => setOpen(false)}>
      <div className="quote-origin"><strong>{page.title}</strong><small>{pageTextLabel(page)}</small></div>
      {page.viaUrl && <small>来源：未登录时读取的网址版。</small>}
      <p className="page-text-preview" dir="auto" tabIndex={0}>{page.text}</p>
      {partial && <small className="warning">这里只附了部分文字。要查看其余已加载的内容，可用支持工具的模型搜索或分段阅读。</small>}
      {remove && <small>快照只含上方文字，随本次提问发送，重新生成时沿用。</small>}
      {remove && <footer className="actions"><button className="secondary" onClick={remove}>移除快照</button><button className="primary" onClick={() => setOpen(false)}>保留</button></footer>}
    </Modal>}
  </div>;
}
