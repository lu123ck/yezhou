import { sceneSize, type MountedScene, type SceneDrawing } from '@/core/workbench/scene';

interface Frame { svg: SVGSVGElement; duration: number }
interface Measurement { drawing?: SceneDrawing; warning?: string }
const round = (n: number) => +n.toFixed(2);
const seconds = (s: string | null) => s ? parseFloat(s) / (s.endsWith('ms') ? 1000 : 1) : 0;

// 除起点外也看运动途中的位置和末帧。按每层自己的时钟采样，避免短动线被整段讲解时长淹没。
function sampleTimes({svg, duration}: Frame) {
  const times = new Set([0]);
  for (const a of svg.querySelectorAll('animate,animateMotion,animateTransform')) {
    const start = seconds(a.getAttribute('begin')), span = seconds(a.getAttribute('dur'));
    if (start >= duration) continue;
    times.add(duration);
    for (const fraction of [0,.25,.5,.75,.9999,1]) times.add(Math.min(start+span*fraction,duration));
    if (times.size >= 14) break;
  }
  return [...times];
}

function extent(frames: Frame[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const samples = frames.filter(f => f.svg.childElementCount).map(f => {
    const {svg} = f;
    const fading = svg.querySelectorAll<SVGGraphicsElement>('[opacity],:has(> animate[attributeName="opacity"])');
    return {svg,times:sampleTimes(f),fading};
  });
  // 按采样次序成批写入和读取，所有步骤共用一个稳定画幅；播放时不做布局测量。
  const count = Math.max(0,...samples.map(s => s.times.length));
  for (let i = 0; i < count; i++) {
    for (const {svg,times} of samples) if (i < times.length) svg.setCurrentTime(times[i]);
    // getBBox 本身也计入完全透明的图元，例如还未出发、暂留在原点的光点。
    const hidden = samples.flatMap(({times,fading}) => i < times.length
      ? [...fading].filter(el => getComputedStyle(el).opacity === '0') : []);
    for (const el of hidden) el.style.display = 'none';
    for (const {svg,times} of samples) if (i < times.length) {
      const {x,y,width,height} = svg.getBBox();
      if ((!width && !height) || ![x,y,width,height].every(Number.isFinite)) continue;
      left = Math.min(left,x); top = Math.min(top,y);
      right = Math.max(right,x+width); bottom = Math.max(bottom,y+height);
    }
    for (const el of hidden) el.style.removeProperty('display');
  }
  for (const {svg} of samples) svg.setCurrentTime(0);
  if (left !== Infinity) return [left,top,right-left,bottom-top];
}

/** 独立画面自动调整取景，叠加层的坐标与原图像素对齐。 */
export function layoutDrawing(scene: MountedScene, art: HTMLElement, frames: Frame[]): (() => Measurement) | undefined {
  if (art.hidden || !frames.some(f => f.svg.childElementCount)) return;
  const overlay = scene.placement === 'overlay';
  const {width,height} = sceneSize(scene);
  let view = [0,0,width,height];
  // 继承讲解栏的 15px 会变成 15 个画幅单位，仅一行文字就可能把正常百分比图误判为旧像素画幅。
  if (!scene.width) for (const {svg} of frames) svg.setAttribute('font-size','3');
  const bounds = extent(frames);
  if (!bounds) return () => ({warning:'未测到图形范围。'});
  const [x,y,w,h] = bounds;
  const legacy = !overlay && !scene.width && (x+w > 125 || y+h > 125);
  const relative = /<[^>]*\d%/.test(scene.svg ?? '') || scene.steps?.some(s => /<[^>]*\d%/.test(s.svg ?? ''));
  if (legacy) view = [0,0,800,450];
  // 旧独立画布也可能显式写了像素画幅，实际却把一整套图画在左上角的 0–100 内。
  const mixed = width >= 400 && height >= 250 && x >= 0 && y >= 0 && x+w <= 101 && y+h <= 101 &&
    Math.max(w,h) >= 45 && art.querySelectorAll('rect,path,text,circle,ellipse,line,polyline,polygon').length >= 3;
  const normalized = !scene.width && !legacy;
  const motion = art.querySelector('animate,animateMotion,animateTransform');
  if (!overlay && !relative && (normalized || mixed)) {
    if (mixed) view = [0,0,100,100];
    // 静态结构适当收掉留白；不裁剪未采样到的运动轨迹、单个点和细线。
    if (!motion && w > 5 && h > 5 && (w < 80 || h < 80 || x < 0 || y < 0 || x+w > 100 || y+h > 100)) {
      const pad = Math.max(w,h)*.04;
      view = [x-pad,y-pad,w+2*pad,h+2*pad];
    }
  }
  const fitted = view[0] !== 0 || view[1] !== 0 || view[2] !== width || view[3] !== height;
  if (fitted) {
    art.style.aspectRatio = `${view[2]}/${view[3]}`;
    for (const {svg} of frames) {
      svg.setAttribute('viewBox',view.join(' '));
      if (legacy) svg.removeAttribute('font-size');
      else if (mixed) svg.setAttribute('font-size','3');
    }
  }
  const actual = fitted && (relative || legacy || mixed) ? extent(frames) ?? bounds : bounds;
  // 先消去根画幅的缩放，保留文字自身和祖先 g 的变换。回读时只需重新投影到当前屏幕。
  let font = Infinity;
  for (const {svg} of frames) {
    const inverse = svg.getCTM()?.inverse();
    if (!inverse) continue;
    for (const el of svg.querySelectorAll<SVGGraphicsElement>('text,tspan')) {
      const matrix = el.getCTM();
      if (!matrix || !el.textContent?.trim()) continue;
      const {c,d} = inverse.multiply(matrix);
      const em = parseFloat(getComputedStyle(el).fontSize)*Math.hypot(c,d);
      if (Number.isFinite(em)) font = Math.min(font,em);
    }
  }
  return () => {
    const matrix = frames[0].svg.getScreenCTM();
    if (!matrix) return {warning:'未测到图形尺寸。'};
    const sx = Math.hypot(matrix.a,matrix.b), sy = Math.hypot(matrix.c,matrix.d);
    const [left,top,bw,bh] = actual, [vx,vy,vw,vh] = view;
    const drawing: SceneDrawing = {viewBox:view.map(round), bounds:actual.map(round), fitted,
      width:Math.round(bw*sx), height:Math.round(bh*sy), ...(font < Infinity && {minTextPx:round(font*sy)})};
    const hints: string[] = [];
    if (left < vx-vw*.01 || top < vy-vh*.01 || left+bw > vx+vw*1.01 || top+bh > vy+vh*1.01) {
      hints.push('图元范围超出画幅');
    }
    if (!overlay && bw < vw*.35 && bh < vh*.35) hints.push('图形宽高均小于画幅对应尺寸的 35%');
    if (drawing.minTextPx != null && drawing.minTextPx < 11) hints.push('图中最小字号低于 11px');
    return {drawing,warning:hints.length ? hints.join('；')+'。' : undefined};
  };
}
