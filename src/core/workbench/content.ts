import { plainLabel, mergeStyle, styleOf, type Style } from './dom';
import { richFragment } from './rich';

export interface ContentBlock {
  text: string;
  html?: string;
  key?: string;
  placement?: 'after' | 'before' | 'append' | 'prepend' | 'beside' | 'replace';
  style?: Style;
}
export const MAX_BLOCKS = 6000;
export const MAX_BLOCK_TEXT = 32000;
export const MAX_WEB_TEXT = 256000;
export const MAX_PAGE_TEXT = 2_000_000;
export const blockSize = (block: Partial<ContentBlock>) => (block.text?.length ?? 0) + (block.html?.length ?? 0);
export const blockIdentity = (block: Partial<ContentBlock>) =>
  `${block.key ?? ''}\0${block.html ? `html:${block.html}` : `text:${block.text?.trim()}`}`;

function prose(input: unknown) {
  if (typeof input !== 'string' || !input.trim() || input.length > MAX_WEB_TEXT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(input)) {
    throw new Error(`每段正文需要 1–${MAX_WEB_TEXT} 个普通字符，可分行分段。`);
  }
  return input.replace(/\r\n?/g, '\n');
}

export function checkedContent(raw: unknown, patch = false): Partial<ContentBlock> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length
    || Object.keys(raw).some(k => !['text','html','key','style','placement'].includes(k))) throw new Error('content 支持 text、html、key、placement、style。');
  const { text, html, key, placement, style } = raw as ContentBlock;
  const result: Partial<ContentBlock> = {};
  if (html !== undefined) {
    const input = prose(html);
    if (typeof document !== 'undefined') {
      const clean = richFragment(input);
      result.html = prose(clean.innerHTML);
      result.text = clean.textContent.trim() || clean.querySelector('img')?.alt || '图文';
    } else {
      // 后台只保存数据，显示和恢复时均由页面重新创建展示节点。
      result.html = input;
      result.text = prose(text);
    }
  } else if (!patch || text !== undefined) result.text = prose(text);
  if (key !== undefined) result.key = plainLabel(key, 128, '正文位置名');
  if (placement !== undefined) {
    if (!['after','before','append','prepend','beside','replace'].includes(placement)) throw new Error('content.placement 可选 after、before、append、prepend、beside 或 replace。');
    result.placement = placement;
  }
  if (style !== undefined) result.style = styleOf(style);
  return result;
}
export function mergeContent(previous: Partial<ContentBlock> | undefined, patch: Partial<ContentBlock>): ContentBlock {
  const text = patch.text ?? previous?.text;
  if (!text) throw new Error('新内容缺少正文 text。');
  const style = patch.style ? mergeStyle(previous?.style, patch.style) : previous?.style;
  const html = patch.text === undefined ? previous?.html : patch.html;
  const key = patch.key ?? previous?.key;
  return { text, placement: patch.placement ?? previous?.placement ?? 'after', ...(key && { key }), ...(html && { html }), ...(style && { style }) };
}
