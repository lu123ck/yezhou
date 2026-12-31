import type { TokenizerAndRendererExtension } from 'marked';

// 只识别 KaTeX 的数学环境，保留 begin/end 本身（对齐、编号、矩阵括号都需要它们）。
const environment = /^(?:(?:equation|align(?:at)?|gather|[pbBvV]?matrix)\*?|aligned(?:at)?|gathered|split|d?r?cases|smallmatrix|d?array|subarray|CD)$/;
const opening = /^(\${1,2}|\\[([]|\\begin\{([a-zA-Z]+\*?)\})/;

function readMath(src: string, fenced = false) {
  const match = opening.exec(src);
  if (!match) return;
  const [, left, env] = match;
  if (env && !environment.test(env)) return;
  const right = env ? `\\end{${env}}` : left === '\\(' ? '\\)' : left === '\\[' ? '\\]' : left;
  const display = left !== '$' && left !== '\\(';
  if (left === '$' && !fenced && /\s/.test(src.charAt(1))) return;

  // 扫描到第一个未转义的配对符，遇到代码或空段落时停止。
  let braces = 0;
  let nested = 0;
  for (let i = left.length; i < src.length; i++) {
    const ch = src[i];
    if (ch === '`' || (ch === '\n' && /^[ \t]*(?:\n|~~~)/.test(src.slice(i + 1)))) return;
    if (!braces && src.startsWith(right, i)) {
      if (nested) {
        nested--;
        i += right.length - 1;
        continue;
      }
      const body = src.slice(left.length, i);
      if (!body.trim()) return;
      if (left === '$' && !fenced) {
        // 价格之间的 $ 不是结束符；允许中文紧贴 $x$，也允许 $2x+1$ 和 $2$。
        if (/\s$/.test(body) || /\d/.test(src.charAt(i + 1))) return;
        if (/^\d[\d.,]*(?:\s*\/?[\p{Script=Han}，。、；：！？]|\s+[a-z]{2,}|\/[a-z]{2,})/iu.test(body)) return;
      }
      const raw = src.slice(0, i + right.length);
      return { raw, text: env ? raw : body.trim(), display };
    }
    if (ch === '\\') {
      if (!braces && src.startsWith(left, i)) {
        if (!env) return;
        nested++;
      }
      i++; // 跳过 \$、\、\{、\} 等转义序列。
    } else if (ch === '{') braces++;
    else if (ch === '}' && braces) braces--;
    else if (ch === '$' && !braces && left === '$$') return;
  }
}

export const mathExtensions: TokenizerAndRendererExtension[] = [
  {
    name: 'blockMath', level: 'block',
    start(src) {
      const at = src.search(/\n {0,3}(?:\$\$|\\\[|\\begin\{)/);
      if (at >= 0) return at + 1;
    },
    tokenizer(src, tokens) {
      const indent = /^ {0,3}(?=\$\$|\\\[|\\begin\{)/.exec(src)?.[0];
      if (indent === undefined) return;
      // start 收到的文本缺少首字符，这里用上一段原文检查段首反引号等标记。
      // 可能跨行的代码或公式由 Marked 合并段落，再交给 inline 识别。
      const prev = tokens.at(-1);
      if ((prev?.type === 'paragraph' || prev?.type === 'text') && /`|\$\$|\\\[|\\begin\{/.test(prev.raw)) return;
      const math = readMath(src.slice(indent.length));
      if (!math) return;
      const tail = /^[ \t]*(?=\n|$)/.exec(src.slice(indent.length + math.raw.length));
      if (tail) return { ...math, type: 'blockMath', raw: indent + math.raw + tail[0] };
    },
  },
  {
    name: 'inlineMath', level: 'inline',
    start(src) { return src.search(/\$|\\[([]|\\begin\{/); },
    tokenizer(src) {
      if (this.lexer.state.inRawBlock) return;
      const math = readMath(src);
      if (math) return { type: 'inlineMath', ...math };
      // 未闭合的 $$ 和反斜杠起始符整体保留为文本。
      const literal = /^(?:\$\$|\\[([])/.exec(src)?.[0];
      if (literal) return { type: 'text', raw: literal, text: literal };
    },
  },
];

// 这里只识别数学围栏，KaTeX 延迟到渲染时加载。
export function mathFence(source: string, language: string): string | undefined {
  if (!/^(?:math|tex|latex)$/i.test(language.trim())) return;
  const tex = source.trim();
  if (!tex || /\\(?:documentclass|usepackage|input|include|newcommand|renewcommand|def|title|author|maketitle|chapter|(?:sub)*section|paragraph|item|caption|bibliography)\b/.test(tex)) return;
  for (const match of tex.matchAll(/\\(?:begin|end)\{([^}]+)\}/g)) {
    if (!environment.test(match[1])) return;
  }
  if (/^(?:\$|\\[([]|\\begin\{)/.test(tex)) {
    const math = readMath(tex, true);
    return math?.raw === tex ? math.text : undefined;
  }
  if (/[`"#;]|\/\/|<\/?[a-zA-Z][^<>]*>|(?<!\\)\$|^\s*(?:const|let|var|function|return|import|export|class|def|print|console|if|for|while)\b/m.test(tex)) return;
  if (/\\(?:text(?:bf|it)?|emph|url|href|includegraphics)\b/.test(tex) && !/[=+^_]/.test(tex)) return;
  if (/[=+*/^_<>≤≥≠≈±×÷∑∫√]|\\[a-zA-Z]+|\w\s*-\s*\w|^\w\(.+\)$/.test(tex) || /^(?:\d+(?:\.\d+)?|[a-zA-Zα-ωΑ-Ω])$/.test(tex)) return tex;
}
