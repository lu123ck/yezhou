import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, Quote, X } from 'lucide-react';
import { SELECTION_ACTIONS } from '@/shared/selection';
import type { PageQuote } from '@/shared/types';
import { IconButton, Modal } from '../ui';

interface Props {
  quotes: PageQuote[];
  change?: (quotes: PageQuote[]) => void;
}

export function QuoteList({ quotes, change }: Props) {
  const [selected, select] = useState<string>();
  const active = quotes.find(q => q.id === selected);
  const list = useRef<HTMLDivElement>(null);
  const first = change && quotes[0]?.id;
  useLayoutEffect(() => {
    if (first && list.current) list.current.scrollTop = 0;
  }, [first]);
  return <div className="quote-list" aria-label={change ? '待发送的引用' : '已引用的内容'} role="group" ref={list}>
    {quotes.map((q, i) => <div key={q.id} className="quote-card">
      <button type="button" className="quote-preview" aria-label={`查看引用 ${i + 1}：${q.title}`} onClick={() => select(q.id)}>
        <span className="quote-heading"><Quote size={14}/><strong className="truncate" dir="auto">{q.title}</strong>
          {q.site && q.site !== q.title && <span className="truncate">{q.site}</span>}
          <ChevronRight size={14}/></span>
        <span className="quote-excerpt" dir="auto">{q.text}</span>
        {q.context && <span className="quote-context"><b>含上下文</b><span className="truncate" dir="auto">{q.context.after.trim() || q.context.before.slice(-60)}</span></span>}
        {q.originalLength && <small>仅引用前 {q.text.length.toLocaleString()} 字符</small>}
        {q.result && <span className="quote-result"><b>{SELECTION_ACTIONS[q.result.action]}{q.result.partial && '（部分）'}</b><span className="truncate" dir="auto">{q.result.text}</span></span>}
      </button>
      {change && <IconButton title={`移除引用 ${i + 1}`} onClick={() => change(quotes.filter(item => item.id !== q.id))}><X size={15}/></IconButton>}
    </div>)}
    {active && <Modal title="引用详情" close={() => select(undefined)}>
      <div className="quote-origin"><strong>{active.title}</strong>{active.site !== active.title && <small>{active.site}</small>}</div>
      <section className="quote-full"><h3>原文{active.originalLength && `（共 ${active.originalLength.toLocaleString()} 字符，已截断）`}</h3><p dir="auto">{active.text}</p></section>
      {active.context && <section className="quote-full"><h3>网页上下文</h3>
        <p dir="auto">{active.context.before}<mark>{active.text}</mark>{active.context.after}</p>
      </section>}
      {active.result && <section className="quote-full"><h3>{SELECTION_ACTIONS[active.result.action]}结果{active.result.partial && '（部分）'}</h3><p dir="auto">{active.result.text}</p></section>}
      {change && (active.context || active.result) && <footer className="actions">
        {active.context && active.result && <button className="ghost" onClick={() => {
          change(quotes.map(q => q.id === active.id ? { ...q, context: undefined } : q));
        }}>去掉上下文</button>}
        <button className="secondary" onClick={() => {
          select(undefined); change(quotes.map(q => q.id === active.id ? { ...q, result: undefined, context: undefined } : q));
        }}>只引用原文</button>
      </footer>}
    </Modal>}
  </div>;
}
