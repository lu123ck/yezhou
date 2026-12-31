import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ChatMessage, QuestionVersions, UiSettings } from '@/shared/types';
import { IconButton } from '../ui';

export interface EditControls {
  id?: string;
  model: string;
  sendKey: UiSettings['sendKey'];
  start: (id?: string) => void;
  resend: (id: string, text: string) => void;
  switchTo: (id: string, index: number) => void;
}

export function QuestionEdit({ message, edit, busy }: { message: ChatMessage; edit: EditControls; busy: boolean }) {
  const [value, setValue] = useState(message.text || '');
  const input = useRef<HTMLTextAreaElement>(null);
  const ready = !busy && !!value.trim() && value.trim() !== message.text?.trim();
  const ctrl = edit.sendKey === 'ctrlEnter';
  useLayoutEffect(() => {
    const el = input.current!;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  useLayoutEffect(() => {
    const el = input.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    el.parentElement?.scrollIntoView({ block: 'nearest' });
  }, []);
  return <div className="question-edit" role="group" aria-label="修改已发消息">
    <textarea ref={input} rows={2} value={value} aria-label="编辑提问" dir="auto" disabled={busy}
      onChange={e => setValue(e.target.value)} onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || busy) return;
        if (e.key === 'Escape') { e.preventDefault(); edit.start(); }
        if (e.key === 'Enter' && !e.shiftKey && (!ctrl || e.ctrlKey || e.metaKey)) {
          e.preventDefault(); if (ready) edit.resend(message.id, value);
        }
      }}/>
    <small>从这里重新回答，旧版本仍可切回。</small>
    <div className="line"><small className="grow truncate" title={edit.model}>{edit.model}</small>
      <button className="ghost" disabled={busy} onClick={() => edit.start()}>取消</button>
      <button className="primary" title={`${ctrl ? 'Ctrl + ' : ''}Enter 重新发送`} disabled={!ready} onClick={() => edit.resend(message.id, value)}>重新发送</button>
    </div>
  </div>;
}

export function VersionPicker({ version, change, disabled }: { version: QuestionVersions; change: (index: number) => void; disabled: boolean }) {
  const { index, others } = version;
  return <div className="version-picker" role="group" aria-label="提问版本">
    <IconButton title="上一版" disabled={disabled || index === 0} onClick={() => change(index - 1)}><ChevronLeft/></IconButton>
    <small aria-live="polite">{index + 1} / {others.length + 1}</small>
    <IconButton title="下一版" disabled={disabled || index === others.length} onClick={() => change(index + 1)}><ChevronRight/></IconButton>
  </div>;
}
