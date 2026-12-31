import { sceneSize, timeline, type MountedScene } from '@/core/workbench/scene';
import { appendSceneSvg } from '@/core/workbench/sceneSvg';
import { layoutDrawing } from './sceneLayout';

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
}
const ns = 'http://www.w3.org/2000/svg';
const icons = {
  pause:'M8 5v14M16 5v14', play:'M7 4l12 8-12 8Z', prev:'M18 5l-9 7 9 7ZM5 5v14', next:'M6 5l9 7-9 7ZM19 5v14',
  replay:'M3 11a9 9 0 1 1 2 7M3 4v7h7', close:'M5 5l14 14M5 19L19 5', open:'M5 9l7 7 7-7',
};
export function icon(button: HTMLButtonElement, name: keyof typeof icons, label: string) {
  const svg = document.createElementNS(ns,'svg'), path = document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',icons[name]); path.setAttribute('fill',name === 'play' ? 'currentColor' : 'none');
  path.setAttribute('stroke','currentColor'); path.setAttribute('stroke-linecap','round'); path.setAttribute('stroke-linejoin','round');
  path.setAttribute('stroke-width',name === 'pause' ? '3.6' : '2');
  svg.append(path); button.replaceChildren(svg);
  button.setAttribute('aria-label',label); button.title = label;
}
export function control(action: () => void, text = '') {
  const el = node('button', text ? '' : 'icon', text);
  el.type = 'button';
  el.addEventListener('click', e => { if (e.isTrusted) action(); });
  return el;
}
const stamp = (s: number) => `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`;

/** 公共底图走整段时间轴，各步独立计时；回退和拖动进度都从目标时刻重建可见层。 */
export function scenePlayer(scene: MountedScene, signal: AbortSignal, image = false) {
  const {width, height} = sceneSize(scene);
  const overlay = scene.placement === 'overlay';
  const steps = timeline(scene), duration = steps.at(-1)!.end;
  const moving = !!scene.steps || /<animate/.test(scene.svg ?? '');
  const art = node('div','art'), sheet = node('div','sheet');
  const info = node('div','info'), title = node('strong','',scene.title), count = node('small');
  title.dir = 'auto';
  if (scene.placement !== 'float') info.append(title);
  if (steps.length > 1) info.append(count);
  const copy = node('div','copy',scene.text), caption = node('div','caption');
  caption.dir = copy.dir = 'auto';
  if (info.childNodes.length) sheet.append(info);
  sheet.append(copy,caption);
  function layer() {
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio',overlay ? 'none' : 'xMidYMid meet');
    svg.setAttribute('aria-hidden','true');
    art.append(svg);
    return svg;
  }
  const shared = layer();
  if (scene.svg) appendSceneSvg(shared, scene.svg);
  const accent = scene.color ?? '#08796f';
  const layers = steps.map(step => {
    const svg = layer();
    let focus: SVGRectElement | undefined;
    if (step.focus) {
      const [x,y,w,h] = step.focus;
      focus = document.createElementNS(ns,'rect');
      for (const [key,value] of Object.entries({x,y,width:w,height:h,rx:Math.min(w,h)*.12,
        stroke:accent,fill:accent,'fill-opacity':'.06','stroke-width':2.5,'vector-effect':'non-scaling-stroke'})) {
        focus.setAttribute(key,String(value));
      }
      svg.append(focus);
    }
    if (step.svg) appendSceneSvg(svg,step.svg);
    if (step.keep) for (const animation of svg.querySelectorAll('animate,animateMotion,animateTransform')) {
      if (!animation.hasAttribute('fill')) animation.setAttribute('fill','freeze');
    }
    return { svg, focus, step };
  });
  art.hidden = !overlay && !scene.svg && !steps.some(s => s.svg || s.focus);
  art.style.aspectRatio = `${width}/${height}`;
  // 纯文字模型没有像素依据：只在原图边缘标示步骤，不虚构图内热点。
  const track = node('div','track');
  if (overlay && !scene.svg && steps.length > 1 && steps.every(s => !s.svg && !s.focus && !s.at)) {
    for (const [i,step] of steps.entries()) track.append(node('span','', steps.length > 7 ? String(i+1) : step.text!.split(/[：:，。]/)[0]));
    art.append(track);
  }
  let drawing: ReturnType<typeof layoutDrawing>;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let time = 0, index = -1, frame = 0, last = 0, intersecting = false, covered = false;
  let running = moving && !reduced.matches;
  const controls = node('div','controls'), transport = node('div','transport');
  const points = new Map<number, HTMLButtonElement>();
  for (const [i,step] of steps.entries()) if (step.at) {
    const point = control(() => seek(step.start,!reduced.matches),String(i+1));
    point.className = 'point'; point.title = `第 ${i+1} 步`;
    point.setAttribute('aria-label',point.title + (step.text ? `：${step.text.slice(0,72)}` : ''));
    point.style.left = `${100*step.at[0]/width}%`;
    point.style.top = `${100*step.at[1]/height}%`;
    art.append(point); points.set(i,point);
  }
  const slider = node('input'), clock = node('span','clock');
  slider.type = 'range'; slider.min = '0'; slider.max = String(duration); slider.value = '0'; slider.step = '0.05';
  slider.setAttribute('aria-label','演示进度');
  slider.addEventListener('input', () => seek(slider.valueAsNumber, false));
  const toggle = control(() => seek(time >= duration ? 0 : time,!running));
  toggle.classList.add('primary');
  const previous = control(() => seek(steps[Math.max(0,index-1)].start,false));
  const next = control(() => seek(steps[Math.min(steps.length-1,index+1)].start,false));
  const replay = control(() => seek(0,true));
  icon(previous,'prev','上一步'); icon(next,'next','下一步'); icon(replay,'replay','重播');
  if (moving) {
    transport.append(previous,toggle,next,replay);
    previous.hidden = next.hidden = steps.length === 1;
    controls.append(transport,slider,clock);
  }
  const peek = control(() => {
    const off = peek.getAttribute('aria-pressed') !== 'true';
    peek.setAttribute('aria-pressed',String(off)); peek.textContent = off ? '看演示' : '看原图';
    art.style.visibility = off ? 'hidden' : '';
    art.inert = off;
    toggle.disabled = previous.disabled = next.disabled = replay.disabled = slider.disabled = off;
    seek(time,false);
  },'看原图');
  peek.className = 'preview';
  if (overlay || (image && scene.placement === 'replace')) controls.append(peek);
  if (controls.childNodes.length) sheet.append(controls);

  function paint() {
    const i = Math.max(0, steps.findLastIndex(s => time >= s.start));
    const step = steps[i], t = time - step.start;
    if (index !== i) {
      index = i;
      // 独立演示的纯讲解步骤没有底图时，沿用最近一幅图，不把聚焦框或临时动线逐步累加。
      const previousArt = !overlay && !scene.svg && !step.svg && !step.focus && !steps.some((s,n) => n < i && s.keep && s.svg)
        ? steps.findLastIndex((s,n) => n < i && !!s.svg) : -1;
      for (const [n,{svg, focus, step:s}] of layers.entries()) {
        const current = n === i;
        const kept = n < i && s.svg && (s.keep ?? (n === previousArt));
        svg.toggleAttribute('data-current',current);
        svg.style.display = current || kept ? '' : 'none';
        if (focus) focus.style.display = current ? '' : 'none';
        if (kept) svg.setCurrentTime(s.end-s.start);
      }
      caption.textContent = step.text ?? '';
      caption.scrollTop = 0;
      count.textContent = `${i+1} / ${steps.length}`;
      for (const [n,point] of points) {
        if (i === n) point.setAttribute('aria-current','step'); else point.removeAttribute('aria-current');
      }
      for (const [n,el] of Array.from(track.children).entries()) {
        el.classList.toggle('current',n === i);
        (el as HTMLElement).hidden = steps.length > 7 && Math.abs(n-i) > 2;
      }
    }
    const {svg, focus} = layers[i];
    if (focus) focus.setAttribute('fill-opacity',String(reduced.matches ? .06 : .06 + .14*Math.max(0,1-t/1.2)));
    if (shared.isConnected) {
      if (scene.svg) shared.setCurrentTime(time);
      if (step.svg) svg.setCurrentTime(t);
    }
    if (moving) {
      slider.value = String(time);
      const elapsed = `${stamp(time)} / ${stamp(duration)}`;
      if (clock.textContent !== elapsed) { clock.textContent = elapsed; slider.setAttribute('aria-valuetext',elapsed); }
      if (!slider.disabled) { previous.disabled = !i; next.disabled = i === steps.length-1; }
    }
  }
  function tick(now: number) {
    frame = 0;
    time += Math.min(.15,Math.max(0,(now-last)/1000)); last = now;
    if (time >= duration) {
      if (scene.loop) time %= duration;
      else return seek(duration,false);
    }
    paint();
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (!signal.aborted && running && !covered && !document.hidden && intersecting) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  function seek(value: number, play: boolean) {
    time = value; running = play;
    icon(toggle,play ? 'pause' : 'play', play ? '暂停' : '播放');
    paint(); sync();
  }
  function start() {
    const frames = [{svg:shared, duration}, ...layers.map(({svg,step}) => ({svg, duration:step.end-step.start}))];
    for (const {svg} of frames) svg.pauseAnimations();
    drawing = layoutDrawing(scene,art,frames);
    seek(0,running);
    if (!moving) return;
    const observer = new IntersectionObserver(([entry]) => { intersecting = entry.isIntersecting; sync(); });
    observer.observe(art.hidden ? sheet : art);
    document.addEventListener('visibilitychange',sync,{signal});
    reduced.addEventListener('change', () => { if (reduced.matches) seek(time,false); }, {signal});
    signal.addEventListener('abort', () => { observer.disconnect(); sync(); }, {once:true});
  }
  return { art, sheet, start, moving, duration, steps:steps.length, measure: () => drawing?.() ?? {},
    cover(value: boolean) { covered = value; sync(); } };
}
