import type { ApiMessage, ApiTool } from '@/core/llm/chat';

// 兼容接口没有统一分词器。正文、代码符号、数字和宽字符分别估算，图片按张而不是按 base64 长度估算。
export function estimate(text: string) {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 127) units += c < 0x3000 ? 7 : 12;
    else if (c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 32) units += 3;
    else if (c >= 48 && c <= 57) units += 4;
    else units += 6;
  }
  return Math.ceil(units / 10);
}
export const pictureTokens = 1536;
export function messageTokens(m: ApiMessage) {
  const content = Array.isArray(m.content)
    ? m.content.reduce((n,p) => n + (p.type === 'text' ? estimate(p.text) : pictureTokens), 0) : estimate(m.content || '');
  return 5 + content + estimate(m.reasoning_content || '') + estimate(m.tool_call_id || '')
    + (m.tool_calls?.length ? estimate(JSON.stringify(m.tool_calls)) : 0);
}
export function toolTokens(tools: ApiTool[]) {
  return tools.length ? estimate(JSON.stringify(tools)) + 8 : 0;
}

/** 摘要按预算保留首尾；当前输入与工具参数保持原样。 */
export function excerpt(text: string, tokens: number) {
  if (tokens < 1) return '';
  if (estimate(text) <= tokens) return text;
  let low = 0, high = Math.min(text.length, tokens * 4);
  function sample(count: number) {
    const left = Math.ceil(count * 0.55), right = count - left;
    const start = text.slice(0, left).replace(/[\ud800-\udbff]$/, '');
    const end = text.slice(text.length - right).replace(/^[\udc00-\udfff]/, '');
    return `${start} … ${end}`;
  }
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (estimate(sample(mid)) > tokens) high = mid - 1;
    else low = mid;
  }
  return low ? sample(low) : '';
}
