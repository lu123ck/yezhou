import { styleOf, type Style } from './dom';

export interface ContentBlock {
  text: string;
  placement?: 'after' | 'before' | 'append' | 'prepend' | 'beside' | 'replace';
  style?: Style;
}
export const MAX_BLOCKS = 1200;
export const MAX_BLOCK_TEXT = 32000;
export const MAX_PAGE_TEXT = 2_000_000;
const border = /^(?:none|[1-6]px (?:solid|dotted|dashed) #(?:[a-f\d]{3}|[a-f\d]{6}))$/i;
const extras: Record<string, RegExp> = {
  border, borderLeft: border, marginBlock: /^(?:[0-9]|[1-3]\d|40)px$/,
  width: /^(?:auto|(?:[1-9]\d\d|1\d{3})px|(?:[2-9]\d|1\d\d)ch|(?:[2-9]\d|100)%)$/,
};

// 新建的容器可以有自己的边框和宽度，不给原网页元素放宽样式范围。
function blockStyle(value: unknown): Style {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) throw new Error('content.style 至少要有一项样式。');
  const style: Style = {};
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(extras, key)) Object.assign(style, styleOf({ [key]: v }));
    else if (typeof v === 'string' && v.length <= 24 && extras[key].test(v)) style[key] = v;
    else throw new Error(`内容块的 ${key} 取值无效。`);
  }
  return style;
}
export function checkedContent(raw: unknown, patch = false): Partial<ContentBlock> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length
    || Object.keys(raw).some(k => !['text','style','placement'].includes(k))) throw new Error('content 只接受 text、placement、style。');
  const { text, placement, style } = raw as ContentBlock;
  const result: Partial<ContentBlock> = {};
  if (!patch || text !== undefined) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_BLOCK_TEXT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(text)) {
      throw new Error(`每段正文需要 1–${MAX_BLOCK_TEXT} 个普通字符，可分行分段。`);
    }
    result.text = text.replace(/\r\n?/g, '\n');
  }
  if (placement !== undefined) {
    if (!['after','before','append','prepend','beside','replace'].includes(placement)) throw new Error('content.placement 可选 after、before、append、prepend、beside 或 replace。');
    result.placement = placement;
  }
  if (style !== undefined) result.style = blockStyle(style);
  return result;
}
export function mergeContent(previous: Partial<ContentBlock> | undefined, patch: Partial<ContentBlock>): ContentBlock {
  const text = patch.text ?? previous?.text;
  if (!text) throw new Error('新内容缺少正文 text。');
  const style = patch.style ? { ...previous?.style, ...patch.style } : previous?.style;
  return { text, placement: patch.placement ?? previous?.placement ?? 'after', ...(style && { style }) };
}
