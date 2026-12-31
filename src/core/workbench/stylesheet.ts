import { MAX_COMMANDS, type Style } from './dom';
import { parsedProperties } from './css';

// 用浏览器解析 CSS；只输出普通声明数据，解析用的样式表不加入文档。
function properties(css: CSSStyleDeclaration) {
  const style = parsedProperties(css);
  if (!Object.keys(style).length) throw new Error('没有可识别的 CSS 声明。');
  return style;
}
export function cssDeclarations(text:string) {
  if (typeof document === 'undefined' || text.length > 128000) throw new Error('CSS 声明需要浏览器环境，最多 128000 字符。');
  const css = document.createElement('span').style;
  css.cssText = text;
  return properties(css);
}

export function cssRules(text:unknown) {
  if (typeof text !== 'string' || !text.trim() || text.length>256000) throw new Error('样式表需要 1–256000 个字符。');
  if (typeof CSSStyleSheet === 'undefined') throw new Error('当前环境缺少样式表解析器。');
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  const rules: {op:'style';selector:string;style:Style;media?:string}[]=[];
  const errors: string[] = [];
  function parse(input:CSSRuleList, media?:string) {
    for (const row of Array.from(input)) {
      if (rules.length+errors.length>=MAX_COMMANDS) throw new Error(`样式表最多 ${MAX_COMMANDS} 条规则。`);
      if (row instanceof CSSMediaRule && !media) { parse(row.cssRules,row.conditionText); continue; }
      if (!(row instanceof CSSStyleRule)) { errors.push('仅应用普通样式与 @media 规则。');continue; }
      if (row.cssRules?.length) errors.push('已略过嵌套选择器。');
      try { rules.push({op:'style',selector:row.selectorText,style:properties(row.style),...(media && {media})}); }
      catch { errors.push(`${row.selectorText.slice(0,90)} 没有可识别的 CSS 声明。`); }
    }
  }
  parse(sheet.cssRules);
  if (!rules.length) throw new Error(errors[0] || '没有可识别的 CSS 规则。');
  return {rules,errors};
}
