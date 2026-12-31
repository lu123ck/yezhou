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
const skip = `${exclude},[form],head,script,style,noscript,template,datalist,[hidden],[inert],[aria-hidden=true i],details:not([open]),[aria-haspopup]`;
const usable = (target: HTMLElement) => target.getRootNode() === document && !target.closest(skip) &&
  !target.isContentEditable && document.designMode !== 'on';
const prose = 'p,h1,h2,h3,h4,h5,h6,pre,blockquote,article,section,aside,div,figure,figcaption,li,dt,dd,table,td,th,ul,ol,dl,header,footer';
const inner = 'li,dt,dd,td,th';
const link = 'a,[role~=link i]';
const action = '[onclick],[onmousedown],[onpointerdown],[aria-expanded],[tabindex]:not([tabindex="-1"])';
const protectedContent = `${nestedControls},${interactive},${action},[aria-haspopup],details,picture,img,svg,map,[data-yezhou-ignore]:not([data-yezhou-scene])`;

// 控制条只挂在链接或 picture 整体之外，不改变原有链接的内容和点击区域。
function anchorFor(target: HTMLElement) {
  return target.closest<HTMLElement>(link) ?? target.closest('picture') ?? target;
}
function insertionParent(anchor: HTMLElement) {
  const parent = anchor.matches(inner) ? anchor : anchor.parentElement;
  if (parent && !parent.shadowRoot && !parent.closest(`${skip},${interactive}`)
    && !parent.matches('tr,thead,tbody,tfoot,table,ul,ol,dl,picture')) return parent;
}
function safeImage(target: HTMLImageElement, anchor: HTMLElement, replace: boolean) {
  return !target.useMap && !target.isMap && !target.matches('[role~=link i]') && !anchor.parentElement?.closest(interactive)
    && (anchor === target || (!anchor.querySelector(nestedControls) && anchor.querySelectorAll('img').length === 1))
    && (!replace || !target.closest(`${interactive},${action}`));
}
export function checkScene(target: HTMLElement, data: Scene) {
  const image = target instanceof HTMLImageElement;
  const scene = sceneFor(data, image);
  if (!usable(target)) throw new Error('演示位置限于普通正文或插图。');
  if (scene.placement === 'float') return scene;
  const anchor = anchorFor(target);
  if (scene.placement === 'before' || scene.placement === 'after') {
    // 只插入相邻的独立宿主，不搬动目标子树。图注的链接、工具条和表单不会被包入播放器。
    if (!target.matches(`${prose},main,picture,img,a,span,strong,em,code`) || !insertionParent(anchor)) {
      throw new Error('演示支持在普通正文或插图前后插入，也可使用浮窗。');
    }
    return scene;
  }
  if (image) {
    if (!imageSignature(target) || !safeImage(target,anchor,scene.placement === 'replace')) {
      throw new Error('叠加或替换需要一张已加载的普通插图。含控件或要保留链接时，可在图前后插入或用浮窗。');
    }
    return scene;
  }
  if (!target.matches(prose) || target.matches(`${protectedRoots},table,ul,ol,dl,article,section,header,footer,h1`)
    || target.closest(`${interactive},${action}`) || target.querySelector(protectedContent) || target.shadowRoot) {
    throw new Error('只能替换单段普通正文或 img。含控件、链接或原图时，可在前后插入或用浮窗。');
  }
  checkBlock(target,{text:scene.title,placement:'replace'});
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
  // 链接上方的图层需完全穿透点击，包括通常可点击的步骤编号。
  const linked = placement === 'overlay' && anchor.matches(link);
  if (linked) for (const point of art.querySelectorAll<HTMLButtonElement>('.point')) {
    point.style.pointerEvents = 'none';
    point.disabled = true;
  }
  const panel = node('div',float ? 'panel float' : 'panel');
  panel.setAttribute('role','region'); panel.setAttribute('aria-label',`页舟：${scene.title}`);
  panel.lang = 'zh-CN';
  panel.append(art,sheet); shadow.append(panel);
  let paired: ReturnType<typeof pair> | undefined;
  let container: Element | null;
  function attached() {
    if (signal.aborted || !host.isConnected || host.parentElement !== container || target.parentElement !== owner
      || !usable(target) || (image && imageSignature(target) !== source)) return false;
    if (float) return container === document.body;
    if (paired) return paired.source.parentElement === target && !target.closest(`${interactive},${action}`)
      && !target.querySelector(protectedContent);
    if (anchorFor(target) !== anchor || insertionParent(anchor) !== container) return false;
    return !glass || (image && safeImage(target,anchor,placement === 'replace'));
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
    else if (anchor.matches(inner)) { if (before) anchor.prepend(host); else anchor.append(host); }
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
