import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BrowserError, locateInTab } from '@/core/browser/tabs';
import type { TextLocation } from '@/shared/types';

const Follow = createContext<((location: TextLocation) => void) | null>(null);

export function PageLinks({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [note, setNote] = useState('');
  const pending = useRef<AbortController>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const previous = useRef<{ location: TextLocation; index: number }>(undefined);
  useEffect(() => {
    setNote('');
    return () => { pending.current?.abort(); clearTimeout(timer.current); previous.current = undefined; };
  }, [enabled]);
  const follow = useCallback(async (location: TextLocation) => {
    pending.current?.abort();
    const { signal } = pending.current = new AbortController();
    clearTimeout(timer.current);
    setNote('');
    const next = previous.current?.location === location ? previous.current.index + 1 : 1;
    try {
      if (location.pdf || !location.tab) {
        const {followPdf} = await import('@/core/pdf/session');
        await followPdf(location,signal);
        return;
      }
      const { count, index } = await locateInTab(location.tab, location.query, next, signal);
      if (signal.aborted) return;
      previous.current = { location, index };
      if (count === 1) return;
      setNote(`第 ${index} / ${count} 处 · 再点查看下一处`);
    } catch (err) {
      if (signal.aborted) return;
      setNote(err instanceof BrowserError ? err.message : location.pdf ? '未定位到原 PDF。' : '未定位到原网页。');
    }
    timer.current = setTimeout(() => setNote(''), 3200);
  }, []);
  return <Follow.Provider value={enabled ? follow : null}>
    {children}
    {enabled && note && <span className="location-note" role="status">{note}</span>}
  </Follow.Provider>;
}

export function PageLink({ target, children }: { target: TextLocation; children: ReactNode }) {
  const follow = useContext(Follow);
  if (!follow) return children;
  return <button type="button" className="page-link" title={`定位原文 · ${target.file ? target.file.name : target.tab.title}`}
    aria-description={target.pdf ? `在 PDF 第 ${target.pdf.page} 页定位` : '在原网页中定位并短暂高亮'} onClick={() => follow(target)}>{children}</button>;
}
