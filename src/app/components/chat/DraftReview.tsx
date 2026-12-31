import { useState } from 'react';
import { FileText, Globe, PenLine } from 'lucide-react';
import type { DraftProposal } from '@/core/drafts/protocol';
import { Modal } from '../ui';
import './draftReview.css';

export type PendingDraft = DraftProposal & { finish: (choice: number | null) => void };

export function DraftReview({ proposal, active }: { proposal: PendingDraft; active: boolean }) {
  const { origin, finish } = proposal;
  const read = proposal.type === 'read';
  const [selection, setSelection] = useState<{ proposal: PendingDraft; index: number }>();
  let choice = 0;
  if (read && proposal.editors.length !== 1) {
    const focused = proposal.editors.filter(editor => editor.focused);
    choice = selection?.proposal === proposal ? selection.index
      : focused.length === 1 ? proposal.editors.indexOf(focused[0]) : -1;
  }
  const ready = active && (read ? !!proposal.editors[choice] : proposal.changes.length > 0);
  const cancel = () => finish(null);
  const Icon = read ? FileText : PenLine;

  return <Modal title={read ? '读取网页文稿' : '核对文稿修改'} close={cancel}>
    <div className="form-site line"><Globe size={15}/><b dir="ltr">{origin}</b></div>
    {read ? <>
      <small>{proposal.editors.length > 1 && '请选择一份文稿。'}本轮可多次读取所选文稿，所需片段会发给主模型 <bdi>{proposal.model}</bdi>。回答会保存在对话历史中。</small>
      <div className="form-fields draft-list" role="radiogroup" aria-label="选择文稿">
        {proposal.editors.map(({ label, kind, focused }, index) => <label key={index}>
          <input type="radio" name="draft-editor" checked={choice === index} onChange={() => setSelection({ proposal, index })}/>
          <span className="grow"><bdi>{label || `${kind === 'textarea' ? '多行文本框' : '网页编辑器'} ${index + 1}`}</bdi>
            {focused && <small>识别时光标所在的文稿</small>}
          </span>
        </label>)}
        {!proposal.editors.length && <small>当前网页没有可选的文稿。</small>}
      </div>
    </> : <>
      <div>
        <h3 dir="auto">{proposal.label}</h3>
        <small>一次把 {proposal.changes.length} 处修改写入文稿。网站可能自动保存，发送和提交由你操作。</small>
      </div>
      <ol className="form-fields draft-list" aria-label="修改前后对照" tabIndex={0}>
        {proposal.changes.map(({ startLine, endLine, before, after, contextBefore, contextAfter }, index) => <li key={index}>
          <h3 className="split"><span>第 {startLine}{endLine !== startLine && `–${endLine}`} 行</span>
            <small>{!before ? '插入' : !after ? '删除' : '替换'}</small>
          </h3>
          <div className="draft-before">
            <small>{before ? '原文' : '插入位置'}</small>
            <pre dir="auto">{contextBefore}<mark>{before || '▏'}</mark>{contextAfter}</pre>
          </div>
          <div className="draft-after">
            <small>{after ? '修改后' : '删除后'}</small>
            <pre dir="auto">{contextBefore}<mark>{after}</mark>{contextAfter || (!contextBefore && !after ? '（空）' : '')}</pre>
          </div>
        </li>)}
        {!proposal.changes.length && <li>没有待应用的修改。</li>}
      </ol>
    </>}
    {!active && <small className="warning" role="alert">请回到原网页继续。</small>}
    <footer className="actions form-actions">
      <button type="button" className="ghost" onClick={cancel}>取消</button>
      <button type="button" className="primary" disabled={!ready} onClick={() => { if (ready) finish(choice); }}>
        <Icon size={15}/>{read ? '允许本轮读取' : '应用修改'}
      </button>
    </footer>
  </Modal>;
}
