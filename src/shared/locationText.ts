// 回答校对与网页 Range 使用相同的折叠规则。只有空白改变长度，方便映射回原文的 UTF-16 偏移。
export const locationGaps = /[\s\u00ad\u200b\u2060]+/g;
const chinese = /[\p{Script=Han}，。；：、！？（）【】《》“”‘’]/u;
export function locationGap(gap: string, i: number, text: string) {
  return !/\s/.test(gap) || chinese.test(text[i - 1]) || chinese.test(text[i + gap.length]) ? '' : ' ';
}

export function locationText(text: string) {
  return text.replace(locationGaps, locationGap).replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[A-Z]+/g, word => word.toLowerCase());
}
