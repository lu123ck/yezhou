import { readingSurface } from '@/core/workbench/contrast';
import { sceneFor, type MountedScene, type Scene } from '@/core/workbench/scene';
import { exclude, interactive, markDisplayHost, nestedControls, protectedRoots } from './domElements';
import { clampPosition, floatingControls, freePosition } from './floating';
import { imageSignature } from './locator';
import { checkBlock, pair, unwrap } from './readingBlock';
import { control, icon, node, scenePlayer } from './scenePlayer';
import css from './scene.css?inline';

const style = new CSSStyleSheet();
style.replaceSync(css);
const floating = new Set<HTMLElement>();
const skip = `${exclude},head,[hidden],[inert],[aria-hidden=true i],details:not([open]),[aria-haspopup]`;
const usable = (target: HTMLElement) => target.getRootNode() === document && !target.closest(skip) &&
  !target.isContentEditable && document.designMode !== 'on';

// 图片外层的链接或 picture 元素作为整体定位，控制条挂在外侧。
function anchorFor(target: HTMLElement) {
  if (!(target instanceof HTMLImageElement)) return target;
  return target.closest<HTMLElement>('a') ?? target.closest('picture') ?? target;
}
export function checkScene(target: HTMLElement, data: Scene) {
  const image = target instanceof HTMLImageElement;
  const scene = sceneFor(data, image);
  if (!usable(target)) throw new Error('演示位置限于普通正文或插图。');
  if (scene.placement === 'float') return scene;
  if (image) {
    const anchor = anchorFor(target);
    if (!imageSignature(target) || target.useMap || target.isMap || target.matches('[role~=link i]') || anchor.parentElement?.closest(interactive)
      || (anchor !== target && (anchor.querySelector(nestedControls) || anchor.querySelectorAll('img').length !== 1))) {
      throw new Error('原图演示需要一张加载完成的普通插图。');
    }
    if (scene.placement === 'replace' && anchor.matches('a')) throw new Error('原图本身是链接，不支持 replace。');
    return scene;
  }
  if (target.matches(protectedRoots) || target.closest(interactive) || target.querySelector(nestedControls) || target.shadowRoot ||
    !target.matches('p,h1,h2,h3,h4,h5,h6,pre,blockquote,article,section,aside,div,figure,figcaption,li,dt,dd,table,td,th,ul,ol,dl,header,footer')) {
    throw new Error('嵌入式演示位置限于普通段落、图表或局部内容。');
  }
  if (scene.placement === 'replace') {
    if (target.matches('table,ul,ol,dl,article,section,header,footer,h1') || target.querySelector('a,img,svg,[data-yezhou-ignore]:not([data-yezhou-scene])')) {
      throw new Error('替换目标限于单段普通正文或 img。');
    }
    checkBlock(target,{text:scene.title,placement:'replace'});
  }
  return scene;
}

function floatPanel(host: HTMLElement, panel: HTMLElement, scene: MountedScene, cover: (value: boolean) => void,
  close: () => void, signal: AbortSignal) {
  const head = node('div','head'), title = node('strong','',scene.title);
  title.dir = 'auto';
  const fold = control(() => {
    const off = fold.getAttribute('aria-expanded') === 'true';
    fold.setAttribute('aria-expanded',String(!off));
    icon(fold,'open',off ? '展开' : '收起');
    for (const el of panel.children) if (el instanceof HTMLElement && el !== head) el.hidden = off || el.dataset.empty === 'true';
    cover(off); reposition();
  });
  const remove = control(close);
  icon(remove,'close','移除浮窗'); icon(fold,'open','收起'); fold.setAttribute('aria-expanded','true');
  for (const el of panel.children) if (el instanceof HTMLElement && el.hidden) el.dataset.empty = 'true';
  head.append(node('span','','页舟'),title,fold,remove);
  panel.prepend(head);
  const viewport = () => ({width:document.documentElement.clientWidth, height:innerHeight});
  function place(point: {x: number; y: number}) {
    host.style.setProperty('--yz-left',point.x+'px','important');
    host.style.setProperty('--yz-top',point.y+'px','important');
  }
  function reposition() {
    const r = host.getBoundingClientRect();
    place(clampPosition(r,r,viewport()));
  }
  const area = viewport(), box = host.getBoundingClientRect();
  place(freePosition({x:area.width-box.width-18,y:Math.max(20,area.height-box.height-24)},box,area,
    [...floating].map(el => el.getBoundingClientRect())));
  floating.add(host);
  const drag = floatingControls(panel,node('span'),(x,y) => place(clampPosition({x,y},host.getBoundingClientRect(),viewport())));
  const observer = new ResizeObserver(reposition);
  observer.observe(host);
  window.addEventListener('resize',reposition,{signal});
  signal.addEventListener('abort', () => { observer.disconnect(); drag.release(); floating.delete(host); }, {once:true});
}

export function mountScene(target: HTMLElement, data: Scene, close: () => void) {
  const scene = checkScene(target,data);
  const {placement} = scene;
  const float = placement === 'float', image = target instanceof HTMLImageElement;
  const glass = placement === 'overlay' || (image && placement === 'replace');
  const anchor = anchorFor(target), owner = target.parentElement, source = image ? imageSignature(target) : '';
  const before = placement === 'before';
  const host = node('span');
  host.setAttribute('data-yezhou-ignore',''); host.dataset.yezhouScene = placement;
  markDisplayHost(host);
  const shadow = host.attachShadow({mode:'closed'});
  shadow.adoptedStyleSheets = [style];
  const life = new AbortController(), {signal} = life;
  const player = scenePlayer(scene,signal,image);
  const {art,sheet} = player;
  const panel = node('div',float ? 'panel float' : 'panel');
  panel.setAttribute('role','region'); panel.setAttribute('aria-label',`页舟：${scene.title}`);
  panel.lang = 'zh-CN';
  panel.append(art,sheet); shadow.append(panel);
  let paired: ReturnType<typeof pair> | undefined;
  let container: Element | null;
  function attached() {
    return !signal.aborted && host.isConnected && host.parentElement === container && target.parentElement === owner && usable(target)
      && (!image || (imageSignature(target) === source && anchorFor(target) === anchor && (float || anchor.parentElement === container)))
      && (!paired || (paired.source.parentElement === target && !target.querySelector(`${nestedControls},a,img,svg`)))
      && (float || (!!container && !container.closest(`${skip},${interactive}`)));
  }
  function dispose() {
    life.abort();
    if (paired) paired.undo(); else unwrap(host);
    shadow.replaceChildren();
  }
  function align() {
    if (!glass) return;
    const r = target.getBoundingClientRect(), box = panel.getBoundingClientRect();
    // 同属局部排版上下文，滚动不需逐帧测量。保留图片边框和内边距，图层与图像内容对齐。
    const css = getComputedStyle(target);
    const inset = (edge: 'Top' | 'Right' | 'Bottom' | 'Left') => parseFloat(css[`border${edge}Width`]) + parseFloat(css[`padding${edge}`]);
    const scale = panel.offsetWidth ? box.width/panel.offsetWidth : 1;
    if (!scale) return;
    const w = r.width/scale - inset('Left') - inset('Right'), h = r.height/scale - inset('Top') - inset('Bottom');
    let left = (r.left-box.left)/scale + inset('Left'), top = (r.top-box.top)/scale + inset('Top');
    let width = w, height = h;
    if (placement === 'overlay' && image && (css.objectFit === 'contain' || css.objectFit === 'scale-down')) {
      const ratio = Math.min(w/target.naturalWidth,h/target.naturalHeight,css.objectFit === 'scale-down' ? 1 : Infinity);
      width = target.naturalWidth*ratio; height = target.naturalHeight*ratio;
      const [x,y] = css.objectPosition.split(' ');
      const offset = (value: string, room: number) => value?.endsWith('%') ? room*parseFloat(value)/100 : value?.endsWith('px') ? parseFloat(value) : room/2;
      left += offset(x,w-width); top += offset(y,h-height);
    }
    art.style.left = `${left}px`; art.style.top = `${top}px`;
    art.style.width = `${Math.max(0,width)}px`; art.style.height = `${Math.max(0,height)}px`;
    if (w > 180) {
      sheet.style.maxWidth = `${w}px`;
      sheet.style.marginLeft = `${Math.max(0,(r.left - box.left)/scale)}px`;
    } else { sheet.style.maxWidth = ''; sheet.style.marginLeft = ''; }
  }
  function refresh() {
    panel.classList.toggle('dark',readingSurface(target).theme === 'dark');
    align();
  }
  function measure() {
    align();
    const rect = (glass ? art : host).getBoundingClientRect();
    const visible = {checkOpacity:true, checkVisibilityCSS:true};
    const issue = !attached() || !rect.width || !rect.height || !host.checkVisibility(visible) || (glass && !target.checkVisibility(visible))
      ? '网页演示当前不可见。' : panel.scrollWidth > panel.clientWidth + 3 && !glass ? '演示超出容器。' : undefined;
    return {layout:placement, issue, width: Math.round(rect.width), height: Math.round(rect.height),
      steps:player.steps, seconds:player.moving ? +player.duration.toFixed(2) : 0, ...player.measure()};
  }
  try {
    if (float) document.body.append(host);
    else if (glass) {
      art.classList.add('glass');
      if (placement === 'replace') {
        art.hidden = false;
        art.classList.add('cover');
        if (!scene.svg && !scene.steps?.some(s => s.svg || s.focus)) {
          const text = node('div','replacement');
          const copy = sheet.querySelector('.copy')!, caption = sheet.querySelector('.caption')!;
          const block = node('div'); block.append(copy,caption); text.append(block); art.append(text);
        }
      }
      anchor.after(host);
    } else if (placement === 'replace') paired = pair(target,host,true);
    else if (target.matches('li,dt,dd,td,th')) { if (before) target.prepend(host); else target.append(host); }
    else if (before) anchor.before(host); else anchor.after(host);
    container = host.parentElement;
    if (!attached()) throw new Error('原位置已失效。');
    // 不把演示交互交给网页的点击代理或快捷键。
    for (const type of ['click','dblclick','pointerdown','pointerup','mousedown','mouseup','input','change','keydown','keyup']) {
      shadow.addEventListener(type, e => e.stopPropagation(), {signal});
    }
    if (float) floatPanel(host,panel,scene,player.cover,close,signal);
    if (glass) {
      const observer = new ResizeObserver(align);
      observer.observe(target); observer.observe(panel);
      signal.addEventListener('abort', () => observer.disconnect(), {once:true});
    }
    window.addEventListener('resize',refresh,{signal});
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change',refresh,{signal});
    refresh(); player.start();
    const graphics = scene.svg || scene.steps?.some(step => step.svg || step.focus || step.at);
    const mode = graphics ? '自定义图层' : glass && placement === 'overlay' ? '原图配分步文字讲解' : '文字讲解';
    return {host, attached, dispose, refresh, measure, mode};
  } catch (error) { dispose(); throw error; }
}
