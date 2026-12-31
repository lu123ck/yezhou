import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { MountedScene } from '@/core/workbench/scene';
import { scenePlayer } from '@/inject/scenePlayer';
import sceneCss from '@/inject/scene.css?inline';

const styles = new CSSStyleSheet();
styles.replaceSync(sceneCss + `
  :host([data-art-host]) { height: 100% !important; pointer-events: none !important; }
  :host([data-art-host]) .panel { height: 100%; }
  :host([data-art-host]) .glass { inset: 0; width: 100%; height: 100%; }
  .sheet { border: 0; margin: 0; padding: 0; background: transparent; }
`);

function mount(host: HTMLElement, dark: boolean) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [styles];
  const panel = document.createElement('div');
  panel.className = dark ? 'panel dark' : 'panel';
  root.replaceChildren(panel);
  return panel;
}

// 同一个时间轴，画面挂在 PDF 的百分比坐标系内，播放和原图切换控件留在页外。
export function PageScene({ scene, id, dark, plane, position }: {
  scene: MountedScene; id: string; dark: boolean; plane: HTMLElement | null; position?: CSSProperties;
}) {
  const host = useRef<HTMLDivElement>(null);
  const art = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const overlay = scene.placement === 'overlay';
  useLayoutEffect(() => {
    if (!host.current || (overlay && !art.current)) return;
    const life = new AbortController();
    const panel = mount(host.current, dark);
    const drawing = overlay ? mount(art.current!, dark) : panel;
    try {
      const player = scenePlayer(scene, life.signal);
      if (overlay) player.art.classList.add('glass');
      drawing.append(player.art);
      panel.append(player.sheet);
      if (panel.isConnected && drawing.isConnected) player.start();
      setFailed(false);
    } catch {
      life.abort();
      panel.replaceChildren(); drawing.replaceChildren();
      setFailed(true);
    }
    return () => {
      life.abort();
      drawing.remove(); panel.remove();
    };
  }, [scene, dark, overlay, plane]);
  return <>
    {overlay && plane && createPortal(<div className="pdf-scene-art" data-scene-overlay={id} style={position}>
      <div data-art-host="" ref={art}/>
    </div>, plane)}
    <div ref={host} data-scene={id} role="region" aria-label={`演示：${scene.title}`}/>
    {failed && <p role="alert">演示加载失败。</p>}
  </>;
}
