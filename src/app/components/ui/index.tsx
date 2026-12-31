import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';

export function IconButton({ title, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return <button type="button" className={`icon-button ${className}`} title={title} aria-label={title} {...rest}>{children}</button>;
}

export function Toggle({ value, change, label, disabled }: { value: boolean; change: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" className="switch" role="switch" aria-label={label} aria-checked={value} disabled={disabled} onClick={() => change(!value)}><span /></button>;
}

export function Row({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <div className="setting-row"><div><strong>{title}</strong>{note && <small>{note}</small>}</div>{children}</div>;
}

export function SearchBox({ value, change, placeholder }: { value: string; change: (s: string) => void; placeholder: string }) {
  return <div className="search-box"><Search/><input type="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => change(e.target.value)}/></div>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={ref} className="modal" aria-label={title} onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === ref.current) close(); }}>
    <div className="modal-inner"><header><h2>{title}</h2><IconButton title="关闭" onClick={close}><X /></IconButton></header>{children}</div>
  </dialog>;
}

// 反馈可能刚好出现在粘性保存栏后面，滚到中间让后续可选项也可见。
export function Feedback({ text, error = false }: { text: string; error?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ block: 'center' }); }, [text]);
  return <div ref={ref} className={error ? 'warning' : 'hint'} role={error ? 'alert' : 'status'}>{text}</div>;
}

export function Brand({ size = 28 }: { size?: number }) {
  return <svg className="brand" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="9" fill="var(--brand)" />
    <path d="M12 17 19 5l8.5 12.5L17 19Z" fill="white"/><path d="m12 17 7-12-2 14Z" fill="#89e6d1" />
    <path d="m3 14.5 14 3.4-5 7Z" fill="#bbf6e9"/><path d="m12 25 5-7 11-1-5 6Z" fill="white" />
    <path d="m3 14.5 14 3.4L28 17" fill="none" stroke="var(--brand)" strokeWidth=".9" />
  </svg>;
}

/** 纸张折成的小舟；水纹、折痕和投影都在同一坐标系下。 */
export function Boat() {
  return <svg className="boat" viewBox="0 0 300 140" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="paper" x1="0" y1="0" x2=".7" y2="1"><stop stopColor="#f1fffc"/><stop offset="1" stopColor="#8cd8cc"/></linearGradient>
      <linearGradient id="hull" x1="0" y1="0" x2="1" y2=".5"><stop stopColor="#53c3ad"/><stop offset="1" stopColor="#068078"/></linearGradient>
      <linearGradient id="wake"><stop stopColor="#60bcb9" stopOpacity="0"/><stop offset=".55" stopColor="#66cbb8"/><stop offset="1" stopColor="#60bcb9" stopOpacity="0"/></linearGradient>
    </defs>
    <g stroke="currentColor" strokeWidth="1" strokeLinecap="round">
      <path d="M6 106q52-12 95-2t86-4 106-1M32 116q30-6 61-3m109 2q24-6 63-4M60 126q43-6 76 0t69-2M35 95l27-2m159-6 26-2" opacity=".48"/>
      <path d="M39 70c25 0 48-19 37-30-15-14-24 25 17 16 20-4 34-21 45-34" strokeDasharray="2 5" opacity=".84"/>
    </g>
    <ellipse cx="146" cy="107" rx="101" ry="7" fill="url(#wake)" opacity=".4"/>
    <path d="m71 61 54-8 94 7-72 28Z" fill="#02766e" />
    <path d="m98 83 64-69 37 65Z" fill="url(#paper)" stroke="#75c6b8" strokeWidth=".6"/>
    <path d="m98 83 64-69-20 76Z" fill="#48ae9e" />
    <path d="m117 78 45-64-20 76Z" fill="#64c9b5"/>
    <path d="m71 61 90 23-27 22Z" fill="url(#paper)" />
    <path d="m71 61 63 45-25-4Z" fill="#62c1ae"/>
    <path d="m134 106 16-25 85-28-48 48Z" fill="url(#hull)" />
    <path d="m134 106 101-53-48 48Z" fill="#086d69" opacity=".5" />
    <path d="m71 61 79 20 85-28" stroke="#ebfff9" strokeWidth="1.4" />
    <path d="m134 106 16-25" stroke="#f3fffc" strokeOpacity=".8" />
    <path d="M98 111q28-6 48-2t49-2m-72 9h36m13-2h12" stroke="currentColor" strokeLinecap="round"/>
    <g fill="#e6a34c"><circle cx="212" cy="33" r="3.5"/><path d="M193 11q0 7 7 7-7 0-7 7 0-7-7-7 7 0 7-7Z"/></g>
  </svg>;
}
