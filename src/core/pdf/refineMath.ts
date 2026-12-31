import katex from 'katex';
import { decodeHTML, escapeUTF8 } from 'entities';
import { inside, type Atom } from './articleLayout';
import type { PdfPage } from './document';

// 不接受 HTML、资源、定义、间距尺寸或任意 TeX 命令。即使从缓存恢复也只用本地解析器重新生成。
const commands=new Set(('lim limits nolimits sin cos tan cot arcsin arccos arctan sinh cosh tanh log ln exp min max arg det dim sup inf gcd '+
  'vdots left right big Big bigg Bigg bigl bigr Bigl Bigr '+
  'sqrt frac dfrac tfrac binom hat widehat bar vec dot ddot tilde widetilde overline prime mathrm mathit mathsf mathbf mathcal mathbb boldsymbol operatorname text '+
  'begin end quad qquad displaystyle textstyle scriptstyle').split(' '));
const options={output:'mathml',throwOnError:true,strict:'error',trust:false,maxExpand:240,maxSize:12} as const;
// 数学符号交给已安装的 KaTeX 识别，避免手列数百个符号。只探测单个无参数命令，
// 结果必须是一个普通数学字形；带参数的结构仍须由上面的语法明确支持。
const symbols=new Map<string,boolean>();
function mathSymbol(command:string) {
  if (!/^[A-Za-z]{1,48}$/.test(command)) return false;
  const known=symbols.get(command);
  if (known!==undefined) return known;
  let ok=false;
  try {
    const math=katex.renderToString('\\'+command,options);
    const value=/<semantics><mrow><(mi|mo|mn)(?: [^>]*)?>([^<>]+)<\/\1><\/mrow><annotation/.exec(math)?.[2];
    ok=!!value && Array.from(decodeHTML(value)).length===1;
  } catch { /* 不是独立数学符号 */ }
  if (symbols.size>=1024) symbols.clear();
  symbols.set(command,ok);
  return ok;
}
export function texIssue(tex:unknown) {
  if (typeof tex!=='string' || !tex.trim()) return '没有公式内容';
  if (tex.length>1500) return `公式共 ${tex.length} 个字符，单式上限为 1500 个`;
  if (/[\p{Cc}\p{Cf}$%#`"~]|:\/\/|<\/?[a-z][^<>]*>/iu.test(tex)) return '公式含标记、链接或控制字符';
  const source=tex.replace(/\\(?:begin|end)\{(?:[pbvBV]?matrix|aligned|gathered|cases)\}/g,'');
  if (/\\(?:begin|end)\b/.test(source)) return '公式中的数学环境超出排版器支持的范围';
  for (const m of source.matchAll(/\\([A-Za-z]+|.)/g)) {
    if (!commands.has(m[1]) && !/^[,;:! {}|\\]$/.test(m[1]) && !mathSymbol(m[1])) return `公式命令 ${m[0].slice(0,50)} 超出排版器支持的范围`;
  }
}
export function allowedTex(tex:unknown):tex is string {return !texIssue(tex);}

// 仅在单式回退时诊断。直接透传解析器消息会夹带原始输入，这里只取字符位置。
export function transcriptionIssue(tex:string,inline=false) {
  const reason=texIssue(tex);
  if (reason) return reason;
  try {katex.renderToString(tex,{...options,displayMode:!inline});}
  catch (e) {
    if (e instanceof katex.ParseError && Number.isInteger(e.position)) {
      return e.position>=tex.length?'公式在末尾不完整':`公式第 ${e.position+1} 个字符附近有语法错误`;
    }
    return '公式解析失败';
  }
  return inline?'转写的符号或上下标与原件不符':'转写的符号、式号或上下标与原件不符';
}

// ℓ 与普通字母 l 在 NFKC 下相同，但论文里常是两个不同变量。
const clean=(s:string)=>s.split('ℓ').map(p=>p.normalize('NFKC')).join('ℓ').replace(/[−‐–]/g,'-').replace(/ϵ/g,'ε').replace(/′/g,"'").replace(/∣/g,'|').replace(/~/g,'∼');
const significant=(s:string)=>clean(s).replace(/[√∛∜]/g,'').replace(/[^\p{L}\p{Sm}\d*/\-†‡■□◊·⋅'!?]/gu,'');
const inventory=(s:string)=>Array.from(significant(s)).sort().join('');

// 读的是 KaTeX 刚生成的有限 MathML，不解析模型提供的标签。记录脚标内的字符，
// 防止把正文基线上的 -1 顺手移到下标里，或把幂和下标互换。
function scripts(html:string) {
  const stack:{tag:string;child:number;small:boolean;sup:boolean;index?:number}[]=[];
  const fractions:string[][]=[],radicals:string[]=[],limits:string[][]=[];
  let main='',small='',sup='';
  for (const m of html.matchAll(/<(\/?)(\w+)[^>]*>|([^<]+)/g)) {
    const parent=stack.at(-1);
    if (m[3]) {
      const value=decodeHTML(m[3]);
      if (parent?.small) small+=value; else main+=value;
      if (parent?.sup) sup+=value;
      for (const node of stack) if (node.index!=null) {
        if (node.tag==='msqrt') radicals[node.index]+=value;
        else if (node.tag==='mfrac') fractions[node.index][node.child-1]+=value;
        else limits[node.index][node.child-1]+=value;
      }
    } else if (m[1]) stack.pop();
    else {
      const child=parent?parent.child++:0;
      const script=!!parent && /^(?:msub|msup|msubsup|munderover|munder)$/.test(parent.tag) && child>0;
      const index=m[2]==='msqrt'?radicals.push('')-1:m[2]==='mfrac'?fractions.push(['',''])-1:
        m[2]==='munderover'||m[2]==='munder'?limits.push(['','',''])-1:undefined;
      if (!m[0].endsWith('/>')) stack.push({tag:m[2],child:0,index,small:!!parent?.small || script,
        sup:!!parent?.sup || script && (parent!.tag==='msup' || child===2)});
    }
  }
  return {main,small,sup,fractions,radicals,limits};
}

export function mathEvidence(atoms:Atom[],box:number[]) {
  return atoms.filter(p=>inside(box,(p.x+p.r)/2,p.y-p.e*.28,0));
}

const suffix=/[（(]((?:[A-Z]\.)?\d{1,4}(?:[.-]\d{1,3})?[a-z]?)[)）]$/i;
export function formulaNumber(parts:Atom[]) {
  if (!parts.length || parts.length>360) return;
  const right=Math.max(...parts.map(p=>p.r));
  const edge=parts.filter(p=>right-p.r<.22 && /[)）]$/.test(p.s));
  const tags=edge.flatMap(last=>{
    const row=parts.filter(p=>Math.abs(p.y-last.y)<last.e*.17 && p.r<=last.r+.05).sort((a,b)=>a.x-b.x);
    const end=row.map(p=>p.s).join('').replace(/\s/g,'');
    const tag=suffix.exec(end);
    if (!tag) return [];
    // 右边独立排印的式号，而非函数最后的实参。
    let i=row.length-1,length=tag[0].length;
    while (i>=0 && length>0) length-=row[i--].s.replace(/\s/g,'').length;
    return length===0 && (i<0 || row[i+1].x-row[i].r>last.e*.4)?[tag[1]]:[];
  });
  return tags.length===1?tags[0]:undefined;
}

// 返回值只活在显示计划里。任一证据冲突（含原式编号）即保留整块原式。
export function transcribe(data:PdfPage,parts:Atom[],box:number[],tex:string,number?:string,inline=false) {
  if (!allowedTex(tex) || !parts.length || parts.length>360 || number!==(inline?undefined:formulaNumber(parts))) return;
  let html:string;
  try {
    html=katex.renderToString(tex,{...options,displayMode:!inline})
      .replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g,'');
  } catch { return; }
  if (html.length>52000 || !html.includes('<math ') || /<(?!\/?(?:m[a-z]+|semantics|span)\b)|\b(?:href|src|style|id)=/i.test(html)) return;
  const text=decodeHTML(html.replace(/<[^>]*>/g,''));
  const raw=parts.map(p=>p.s).join('');
  if (!inventory(raw) || inventory(raw)!==inventory(text+(number ?? ''))) return;
  const delimiters=(s:string)=>Array.from(clean(s).replace(/[^()[\]{},;:]/g,'')).sort().join('');
  const sourceBrackets=delimiters(raw),targetBrackets=delimiters(text+(number?`(${number})`:''));
  if (!raw.includes('■') && sourceBrackets!==targetBrackets) return;
  if (/[︙⋮]/.test(raw) && raw.includes('■') && targetBrackets!==delimiters(raw+'()')) return;
  const size=inline?Math.max(...parts.map(p=>p.e)):parts.map(p=>p.e).sort((a,b)=>a-b)[Math.floor(parts.length*.72)];
  const smaller=parts.filter(p=>p.e<size*.79);
  const base=parts.filter(p=>p.e>=size*.79 && p.e<=size*1.15);
  const {small,sup,main:baselineText,fractions,radicals,limits}=scripts(html);
  if (inventory(small)!==inventory(smaller.map(p=>p.s).join(''))) return;
  // MathML 的求和上下界在 munderover 中，不是 msup/msub。按大算子的真实中心和
  // 主基线分别比对上下两排，防止相同字形的上、下限被对调。
  if (limits.length) {
    const operators=base.filter(p=>/^[∑∏⋂⋃]$/.test(p.s)).sort((a,b)=>a.x-b.x);
    const axis=base.filter(p=>!operators.includes(p)).map(p=>p.y).sort((a,b)=>a-b);
    if (!axis.length || operators.length!==limits.length) return;
    const baseline=axis[Math.floor(axis.length/2)];
    for (const [i,op] of operators.entries()) {
      const [sign,lower,upper]=limits[i];
      const over=smaller.filter(p=>p.r>op.x && p.x<op.r && p.y<baseline-size*.5);
      const under=smaller.filter(p=>p.r>op.x && p.x<op.r && p.y>baseline+size*.45);
      const ordered=(group:Atom[])=>significant(group.sort((a,b)=>a.x-b.x).map(p=>p.s).join(''));
      if (sign!==op.s || ordered(over)!==significant(upper) || ordered(under)!==significant(lower)) return;
    }
    const main=base.slice().sort((a,b)=>a.x-b.x).map(p=>p.s).join('');
    if (significant(main)!==significant(baselineText+(number ?? ''))) return;
  }
  const lines=data.paths?.filter(([x,y,w,h])=>inside(box,x+w/2,y+h/2,0)) ?? [];
  const bars=lines.filter(([, ,w,h])=>w>size*.35 && h<size*.1);
  const roots=lines.filter(([, ,w,h])=>w>size*1.35 && h>size*.55 && h<4*size);
  const count=(tag:string)=>html.split('<'+tag).length-1;
  const matrix=/[■︙⋮]/.test(raw);
  if (matrix && !count('mtable') || /[︙⋮]/.test(raw) && !text.includes('⋮') ||
      (raw.match(/\x00|ˆ|̂/g)?.length ?? 0)!==count('mover') ||
      count('msqrt')!==(raw.match(/√/g)?.length ?? 0)+roots.length || count('mfrac')!==bars.length) return;
  if (lines.filter(([, ,w,h])=>w<size*.1 && h>size*.55).length===4 && (text.match(/∥/g)?.length ?? 0)!==2) return;
  // 数字符号集合相同仍可能上下颠倒。分别核对线段上下和根号内部的文字，不凭变量名猜测。
  const span=(x:number,w:number)=>parts.filter(p=>Math.abs((p.x+p.r)/2-(x+w/2))<=w/2+.06);
  const symbols=(group:Atom[])=>inventory(group.map(p=>p.s).join(''));
  const remaining=fractions.slice();
  for (const [x,y,w] of bars) {
    const above=span(x,w).filter(p=>p.y-p.e*.28<y && y-p.y<size*1.65);
    const below=span(x,w).filter(p=>p.y-p.e*.28>=y && p.y-y<size*1.75);
    const top=symbols(above),bottom=symbols(below);
    const i=remaining.findIndex(([a,b])=>inventory(a)===top && inventory(b)===bottom);
    if (i<0 || !top || !bottom) return;
    remaining.splice(i,1);
  }
  for (const [x,y,w,h] of roots) {
    const value=symbols(span(x,w).filter(p=>p.y-p.e*.22>=y && p.y-p.e*.22<=y+h));
    const i=radicals.findIndex(r=>inventory(r)===value);
    if (!value || i<0) return;
    radicals.splice(i,1);
  }
  if (!matrix && !count('mfrac') && base.length) {
    const baseline=base.map(p=>p.y).sort((a,b)=>a-b)[Math.floor(base.length/2)];
    const single=base.every(p=>Math.abs(p.y-baseline)<size*.38);
    if (single) {
      const power=smaller.filter(p=>p.y<baseline-size*.18).map(p=>p.s).join('');
      if (inventory(sup)!==inventory(power)) return;
      // 脚标与基线分开比较；同一行的括号和字母在 PDF 中的编码顺序可能与显示顺序不同。
      const main=parts.filter(p=>!smaller.includes(p)).sort((a,b)=>a.x-b.x).map(p=>p.s).join('');
      const lower=smaller.filter(p=>p.y>=baseline-size*.18).sort((a,b)=>a.x-b.x).map(p=>p.s).join('');
      if (significant(main)!==significant(baselineText+(number ?? '')) || /[|∣]/.test(raw)!==/[|∣]/.test(text)) return;
      if (!significant(sup) && significant(lower)!==significant(small)) return;
    }
  }
  // Edge 的 MathML Core 有时忽略 mathvariant 粗体。有对应码位时直接用粗体数学字母。
  html=html.replace(/<mi mathvariant="(bold|bold-italic)">([a-zA-ZΑ-Ωα-ω])<\/mi>/g,(_,style:string,c:string)=>{
    const latin=/[a-z]/i.test(c),small=c===c.toLowerCase(),italic=style==='bold-italic';
    const start=latin?(italic?0x1d468:0x1d400):(italic?0x1d71c:0x1d6a8);
    const diff=c.charCodeAt(0)-(latin?(small?97:65):(small?945:913));
    return `<mi>${String.fromCodePoint(start+(small?26:0)+diff)}</mi>`;
  });
  const no=number?`<span class="yz-number">(${escapeUTF8(number)})</span>`:'';
  return inline?html:`<span class="yz-line">${html}${no}</span>`;
}
