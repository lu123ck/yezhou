import { plainLabel } from './dom';
import { parseSceneSvg } from './sceneSvg';

export interface SceneStep {
  text?: string;
  svg?: string;
  /** 本步结束后将图元停在末帧，后续步骤继续叠加；不保留聚焦框。 */
  keep?: boolean;
  focus?: number[];
  at?: number[];
  duration?: number;
}
export interface Scene {
  title?: string;
  placement?: 'overlay' | 'replace' | 'before' | 'after' | 'float';
  width?: number;
  height?: number;
  color?: string;
  text?: string;
  svg?: string;
  steps?: SceneStep[];
  duration?: number;
  loop?: boolean;
}
export type MountedScene = Scene & Required<Pick<Scene, 'placement' | 'title'>>;
export interface SceneDrawing {
  viewBox: number[];
  bounds: number[];
  width: number;
  height: number;
  minTextPx?: number;
  fitted: boolean;
}
export const MAX_SCENES = 32;
export const MAX_SCENE_CHARS = 160000;
export const MAX_SCENE_STEPS = 96;
export const MAX_SCENE_DURATION = 600;
export const MAX_SCENE_TEXT = 32000;
export const MAX_STEP_TEXT = 8000;
export const MAX_SCENE_TITLE = 240;
// 增大整条时间轴的预算，不放宽单个 SVG 片段的校验。
export const MAX_SCENE_SVG = 48000;
function checkSize(value: object) {
  if (JSON.stringify(value).length > MAX_SCENE_CHARS) throw new Error(`单个演示序列化后最多 ${MAX_SCENE_CHARS} 字符。`);
}
const positions = ['overlay', 'replace', 'before', 'after', 'float'];
export function isSceneTask(text = '') {
  return /动画|动图|动效|动起来|演示|浮(?:动)?窗|悬浮(?:框|面板|卡片)|动态(?:展示|图|讲解)|(?:嵌入|替换|换成|插入|覆盖|原位|交互).{0,12}(?:图|面板|网页|组件|卡片|内容|可视化)|(?:图|页面|网页).{0,14}(?:替换|换成|嵌入|浮层|可视化)|\b(?:animat(?:e|ed|ion)|widget|overlay|floating panel|slideshow)\b/i.test(text);
}
export function sceneFollowup(text = '') {
  return /刚才|上(?:一|个)步|第\s*[0-9一二三四五六七八九十]+\s*步|慢一点|快一点|放慢|加速|倍速|重播|进度|动线|高亮框|讲解|时间轴|重新画|删掉|移除|撤销|还原|换颜色|重画|循环|速度|时长/.test(text);
}
export function wantsFigures(text = '') {
  return isSceneTask(text) && /原图|此图|[这那](?:张|个|幅|几张)?图|把图|图.{0,8}(?:变成|替换|改成|做成|动起来)|图片|图示|插图|配图|图解|图像|图表|这张|这幅|(?:当前|这里|此处|屏幕|停在|眼前|网页).{0,20}图|\b(?:this|current|visible) (?:image|figure|diagram|chart)\b/i.test(text)
    && !/不要[读看改]取?(?:网页|页面|本页)|只(?:写|要)(?:代码|示例)|别改网页/.test(text);
}
// 讲解眼前的图和独立创作是两类任务。用户明确指定替换、另画、插入或浮窗时不覆盖其选择。
export function explainOnImage(text = '') {
  const request = text.replace(/(?:不[要用必]?|别|无需|禁止)(?:再|去)?(?:替换|换成|另画|重画|重绘|插入|开浮窗|用浮窗)/g, '');
  if (!wantsFigures(text) || /替换|换成|另(?:绘|画|做|外画)|重(?:绘|画)|不(?:用|要|保留)原图|插入|嵌入|图(?:片)?(?:的|之)?(?:前|后|下|旁|左右|左侧|右侧)|浮窗|浮动|悬浮|独立|\b(?:replace|redraw|separate|before|after|float|insert|beside)\b/i.test(request)) return false;
  // 原图叠加仅匹配用户明确指向当前图片的表述。
  return /原图|此图|[这那](?:张|幅|个|几张).{0,14}图|把图|图(?:片)?.{0,6}(?:变成|改成|做成|动起来)|(?:当前|这里|此处|屏幕|停在|眼前|看到|正在看).{0,12}(?:图片|插图|配图|图示|图表|的图)|\b(?:this|current|visible) (?:image|figure|diagram|chart)\b/i.test(request);
}
function fields(raw: unknown, allowed: string[]) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !allowed.includes(k))) {
    throw new Error(`演示参数只支持 ${allowed.join('、')}，svg 为图元片段。`);
  }
  return raw as Record<string, unknown>;
}
function finite(value: unknown, low: number, high: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) throw new Error(`演示数值需要在 ${low}–${high} 之间。`);
  return value;
}
function prose(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(value)) {
    throw new Error(`演示文字或图元片段限 1–${max} 个字符。`);
  }
  return value.trim().replace(/\r\n?/g, '\n');
}

// QuickJS 只生成图形和时间轴数据。新建、更新和本地恢复共用同一份校验，不保存程序或事件回调。
export function checkedScene(raw: unknown, patch = false): Scene {
  const data = fields(raw, ['title','placement','width','height','color','text','svg','steps','loop','duration']);
  checkSize(data);
  const scene: Scene = {};
  if (data.title !== undefined) scene.title = plainLabel(data.title, MAX_SCENE_TITLE, '演示标题');
  if (data.placement !== undefined) {
    if (typeof data.placement !== 'string' || !positions.includes(data.placement)) throw new Error('placement 可选 overlay、replace、before、after 或 float。');
    scene.placement = data.placement as Scene['placement'];
  }
  if (data.width !== undefined || data.height !== undefined) {
    scene.width = finite(data.width, 1, 32000);
    scene.height = finite(data.height, 1, 32000);
    const aspect = scene.width / scene.height;
    if (aspect < .05 || aspect > 20) throw new Error('演示画幅宽高比限 0.05–20。');
  }
  if (data.duration !== undefined) scene.duration = finite(data.duration, .25, MAX_SCENE_DURATION);
  if (data.loop !== undefined) {
    if (typeof data.loop !== 'boolean') throw new Error('loop 为布尔值，true 表示循环播放。');
    scene.loop = data.loop;
  }
  if (data.color !== undefined) {
    if (typeof data.color !== 'string' || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(data.color)) throw new Error('演示强调色 color 的格式为 #RGB 或 #RRGGBB。');
    scene.color = data.color;
  }
  function drawing(value: unknown) {
    const svg = prose(value, MAX_SCENE_SVG);
    parseSceneSvg(svg);
    return svg;
  }
  if (data.text !== undefined) scene.text = prose(data.text, MAX_SCENE_TEXT);
  if (data.svg !== undefined) scene.svg = drawing(data.svg);
  if (data.steps !== undefined) {
    if (!Array.isArray(data.steps) || !data.steps.length || data.steps.length > MAX_SCENE_STEPS) throw new Error(`steps 需要 1–${MAX_SCENE_STEPS} 个演示步骤。`);
    scene.steps = Array.from(data.steps, input => {
      const row = typeof input === 'string' ? {text:input} : fields(input, ['text','svg','keep','focus','at','duration']);
      const step: SceneStep = {};
      if (row.text !== undefined) step.text = prose(row.text, MAX_STEP_TEXT);
      if (row.svg !== undefined) step.svg = drawing(row.svg);
      if (row.keep !== undefined) {
        if (typeof row.keep !== 'boolean') throw new Error('keep 为布尔值，true 表示保留本步图元末帧。');
        step.keep = row.keep;
      }
      if (row.duration !== undefined) step.duration = finite(row.duration, .25, MAX_SCENE_DURATION);
      if (row.at !== undefined) {
        if (!Array.isArray(row.at) || row.at.length !== 2) throw new Error('原图步骤编号坐标格式为 at:[x,y]。');
        step.at = Array.from(row.at, v => finite(v, 0, 32000));
      }
      if (row.focus !== undefined) {
        if (!Array.isArray(row.focus) || row.focus.length !== 4) throw new Error('聚焦区域格式为 focus:[左,上,宽,高]，坐标相对于图。');
        step.focus = Array.from(row.focus, (v, i) => finite(v, i >= 2 ? .01 : 0, 32000));
      }
      if (!step.text && !step.svg && !step.focus) throw new Error('每一步需要文字、SVG 或聚焦区域。');
      return step;
    });
  }
  if (!Object.keys(scene).length || (!patch && !scene.text && !scene.steps && !scene.svg)) throw new Error('需要演示正文、分步讲解或 SVG 图形。');
  checkSize(scene);
  return scene;
}

export function sceneSize(scene: Scene) {
  return { width: scene.width ?? 100, height: scene.height ?? 100 };
}
export function sceneFor(scene: Scene, image: boolean): MountedScene {
  const placement = scene.placement ?? (image ? 'overlay' : 'after');
  const value = { ...scene, placement, title: scene.title ?? '图解' };
  if (placement === 'overlay' && !image) throw new Error('overlay 仅支持 img 目标。其他元素支持 before、after、replace 或 float。');
  // 旧版独立演示未写画幅时使用 800×450。保留超过百分比的旧坐标，SVG 由播放器按实际范围识别。
  if (!value.width && placement !== 'overlay' && value.steps?.some(({focus}) =>
    focus && (focus[0] + focus[2] > 100.001 || focus[1] + focus[3] > 100.001))) {
    value.width = 800; value.height = 450;
  }
  const { width, height } = sceneSize(value);
  for (const {focus, at} of value.steps ?? []) {
    if (at && (placement !== 'overlay' || at[0] > width || at[1] > height)) throw new Error('步骤编号 at 仅支持 overlay，坐标范围限原图画幅内。');
    if (focus && (focus[0] + focus[2] > width + .001 || focus[1] + focus[3] > height + .001)) {
      throw new Error(`聚焦区域超出画幅 ${width}×${height}。`);
    }
  }
  checkSize(value);
  return value;
}

export function timeline(scene: Scene) {
  let time = 0;
  return (scene.steps ?? [{} as SceneStep]).map(step => {
    const start = time;
    time += step.duration ?? scene.duration ?? Math.max(5, Math.min(16, (step.text?.length ?? 0) / 6));
    return { ...step, start, end: time };
  });
}
