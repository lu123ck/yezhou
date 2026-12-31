// sRGB 通道为 0–255，透明度为 0–1；叠色时保留小数，最后才量化成屏幕颜色。
export type Color = readonly [red: number, green: number, blue: number, alpha?: number];
const black: Color = [0, 0, 0], white: Color = [255, 255, 255];
const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const hex = (n: number) => byte(n).toString(16).padStart(2, '0');
export function colorHex([r, g, b, a = 1]: Color) {
  return `#${hex(r)}${hex(g)}${hex(b)}${a < 1 ? hex(a * 255) : ''}`;
}
export function composite([r, g, b, a = 1]: Color, base: Color): Color {
  return [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)];
}
function linear(n: number) {
  const c = byte(n) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance([r, g, b]: Color) {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}
export function contrastRatio(a: Color, b: Color) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** 只替换能遮住下层的近中性底色。暗色和接近白色的纸面允许轻微偏色，保留彩色提示和半透明遮罩。 */
export function readingBase([r, g, b, alpha = 1]: Color) {
  const high = Math.max(r, g, b), low = Math.min(r, g, b);
  return alpha >= 0.6 && high - low <= (high <= 80 || low >= 210 ? 36 : 22);
}

// opacity 是整层合成，而不是分别乘给背景和文字。把层内底色换成新颜色时，
// 屏幕上的差量才乘以累计 opacity；这样嵌套透明容器不会重复透出自己的底色。
function replaceLayer(screen: Color, layer: Color, next: Color, opacity: number): Color {
  if (opacity === 1) return next;
  return [screen[0] + (next[0] - layer[0]) * opacity, screen[1] + (next[1] - layer[1]) * opacity,
    screen[2] + (next[2] - layer[2]) * opacity];
}

/** 仅在低对比且换字色能解决时给出替代色。全透明字可能是遮蔽文本，不显露。 */
export function readableInk(ink: Color, background: Color, layer = background, opacity = 1): Color | undefined {
  if (!opacity || ink[3] === 0) return;
  const visible = composite(ink, layer);
  const ratio = (c: Color) => contrastRatio(replaceLayer(background, layer, c, opacity), background);
  if (ratio(visible) >= 4.5) return;
  // 仅不合格时追求 7:1；中灰底、透明组达不到时，采用可达的最大对比。
  const dark = ratio(black), light = ratio(white);
  const goal = Math.min(7, Math.max(dark, light));
  if (goal < 4.5) return;
  // 朝黑、白混合保持 sRGB 色相。用量化后的候选色二分，避免 4.49 被四舍五入为达标。
  function nearest(from: Color, to: Color): Color {
    let lo = 0, hi = 255;
    const channel = (i: 0 | 1 | 2, t: number) => byte(from[i] + (to[i] - from[i]) * t / 255);
    const at = (t: number): Color => [channel(0, t), channel(1, t), channel(2, t)];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ratio(at(mid)) >= goal) hi = mid;
      else lo = mid;
    }
    return at(hi);
  }
  if (ratio(ink) >= goal) return nearest(layer, ink);
  return nearest(ink, dark > light ? black : white);
}

let pixel: OffscreenCanvasRenderingContext2D | null | undefined;
export function computedColor(value: string): Color | undefined {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(value);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  // oklch、display-p3 等让浏览器转换成 sRGB；只画计算颜色，不采集页面像素。
  if (typeof OffscreenCanvas === 'undefined' || !CSS.supports('color', value)) return;
  if (pixel === undefined) pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (!pixel) return;
  pixel.globalCompositeOperation = 'copy';
  pixel.fillStyle = value;
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a / 255];
}

// Edge 的 Canvas 默认为白色。根画布取色只考虑文档级 color-scheme，
// 文档声明支持深色时才考虑系统偏好。
function canvasColor(root: Element, css: CSSStyleDeclaration): Color {
  const scheme = css.colorScheme === 'normal'
    ? root.ownerDocument.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content || '' : css.colorScheme;
  const tokens = scheme.toLowerCase().split(/\s+/);
  return tokens.includes('dark') && (!tokens.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches)
    ? [18, 18, 18] : white;
}
interface Surface {
  css: CSSStyleDeclaration;
  background: Color;
  layer: Color;
  opacity: number;
  filtered: boolean;
  uncertain: boolean;
}
/** 祖先缓存仅在单次只读扫描内有效，写样式或换主题后失效。 */
export function measureSurface(el: Element, cache = new Map<Element, Surface>()): Surface {
  const path: Element[] = [];
  for (let p: Element | null = el; p && !cache.has(p); p = p.parentElement) path.push(p);
  for (const node of path.reverse()) {
    const css = getComputedStyle(node);
    const parent = node.parentElement ? cache.get(node.parentElement) : undefined;
    const base = parent?.layer ?? canvasColor(node, css);
    const paint = computedColor(css.backgroundColor);
    const layer = paint && css.display !== 'contents' ? composite(paint, base) : base;
    const opacity = (parent?.opacity ?? 1) * Number(css.opacity);
    const background = replaceLayer(parent?.background ?? base, base, layer, opacity);
    const filtered = !!parent?.filtered || css.filter !== 'none' || css.mixBlendMode !== 'normal';
    // 祖先背景图可被不透明色遮住；作用于整组文字的滤镜则不行。
    const transparent = css.display === 'contents' || paint?.[3] !== 1;
    const uncertain = filtered || !paint || css.backgroundImage !== 'none' || css.backgroundClip === 'text'
      || (transparent && (!!parent?.uncertain || css.backdropFilter !== 'none'));
    cache.set(node, { css, background, layer, opacity, filtered, uncertain });
  }
  return cache.get(el)!;
}

export function readingSurface(el: HTMLElement) {
  const { background, uncertain } = measureSurface(el);
  const theme: 'dark' | 'light' = contrastRatio(background, white) > contrastRatio(background, black) ? 'dark' : 'light';
  return { background: colorHex(background), theme, uncertain };
}
