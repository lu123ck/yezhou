import type { PdfPage } from './document';
import { rowsOf,type Atom,type Row } from './articleLayout';

// 只折叠全角 ASCII，上标数字和圈号等兼容字符保留原形。
const narrow=(s:string)=>s.replace(/[Ａ-Ｚａ-ｚ０-９＝＋－（）]/g,c=>c.normalize('NFKC'));

/** 式号可以分成多个字形，行末的 (n) 与前文之间须有独立间隔。 */
export function linearLabel(row:Row,dx:number) {
  let text='';
  for (let i=row.parts.length-1;i>0;i--) {
    const p=row.parts[i],next=row.parts[i+1];
    if (p.s.length>20 || p.e<row.e*.8 || !(p.r>p.x) || next && (next.x-p.r>dx*.48 || next.x<p.r-dx*.08)) return;
    text=narrow(p.s).replace(/ /g,'')+text;
    if (text.length>20) return;
    if (/^\(\d{1,4}(?:[.\-]\d{1,3})*[a-z]?\)$/i.test(text) && p.x-row.parts[i-1].r>dx*.8) return {text,x:p.x,index:i};
  }
}

// 所有可变文本均由下面的封闭词法产生。不接受标签、样式、TeX 命令或缺字占位符。
const operator=/^[=+−,]$/;
function symbol(value:string) {
  const tag=operator.test(value)?'mo':/^\d/.test(value)?'mn':'mi';
  return `<${tag}>${value}</${tag}>`;
}

function equation(base:Row,lower:Row,dx:number,last:boolean) {
  const label=last?linearLabel(base,dx):undefined;
  if (last && (!label || label.x-lower.r<dx*.65)) return;
  const parts=[...base.parts.slice(0,label?.index),...lower.parts].sort((a,b)=>a.x-b.x);
  const tokens:{value:string;sub:string}[]=[];
  let host:Atom|undefined,equals=0;
  for (const [i,p] of parts.entries()) {
    const prev=parts[i-1],gap=prev?(p.x-prev.r)/dx:0;
    if (!(p.r>p.x && gap>=-.06 && gap<=.95) || p.s.length>60 || p.bold || /(?:CMEX|CMMI|CMSY|MS[AB]M|LMEX|txex)/i.test(p.face)) return;
    const s=narrow(p.s).replace(/-/g,'−');
    if (p.e<base.e*.8) {
      // 以实际宿主而非整行最上方的基线为准；希腊字母常比同排拉丁字母略低。
      const target=tokens.at(-1);
      if (!host || !target || !/^[A-Za-zΑ-ΡΣ-Ωα-ω]/.test(target.value) || gap>(target.sub ? .16 : .28) ||
          p.e<host.e*.42 || p.e>=host.e*.79 || p.y-host.y<host.e*.15 || p.y-host.y>host.e*.48) return;
      target.sub+=s;
      continue;
    }
    if (p.e<base.e*.88 || Math.abs(p.y-base.y)>base.e*.11 || /[a-z]{2} +[a-z]{2}/i.test(s)) return;
    // 一个片段可同时包含运算符和下一项系数。只有最右端的字母能接该片段右侧的下标。
    const words=s.match(/[A-Za-z]+|[Α-ΡΣ-Ωα-ω]|\d+(?:\.\d+)?|[=+−]/g);
    if (!words || words.join('')!==s.replace(/ /g,'')) return;
    for (const value of words) {
      if (operator.test(value) && (!tokens.length || operator.test(tokens.at(-1)!.value))) return;
      if (value==='=') equals++;
      tokens.push({value,sub:''});
    }
    host=p;
  }
  if (equals!==1 || operator.test(tokens.at(-1)!.value) || !tokens.some(t=>t.sub)) return;
  let body='';
  for (const {value,sub} of tokens) {
    if (!sub) { body+=symbol(value);continue; }
    if (sub.length>10 || !/^[A-Za-zΑ-ΡΣ-Ωα-ω\d]+(?:[,+−][A-Za-zΑ-ΡΣ-Ωα-ω\d]+)*$/.test(sub)) return;
    const suffix=sub.match(/\d+|./g)!.map(symbol).join('');
    body+=`<msub>${symbol(value)}<mrow>${suffix}</mrow></msub>`;
  }
  const math=`<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><mrow>${body}</mrow></math>`;
  const number=label?`<span class="yz-number">${label.text}</span>`:'';
  if (label) parts.push(...base.parts.slice(label.index));
  return {parts,html:`<span class="yz-line"><span class="katex">${math}</span>${number}</span>`};
}

/** 整块核对：每行恰有一条主基线、一条较小的下标基线；不丢掉不明笔画或多余的行。 */
export function linearMath(data:PdfPage,parts:Atom[],crop:number[],em:number,dx:number) {
  if (parts.length>360) return;
  const [x,y,w,h]=crop;
  if (data.paths?.some(([l,t,width,height])=>l<x+w && l+width>x && t<y+h && t+height>y)) return;
  const rows=rowsOf(parts,em);
  if (rows.length%2) return;
  const lines:Atom[][]=[];
  let mathml='';
  for (let i=0;i<rows.length;i+=2) {
    const base=rows[i],lower=rows[i+1];
    if (base.e<em*.8 || base.e>em*1.25 || lower.e>=base.e*.8 || Math.abs(base.x-rows[0].x)>dx*.8 ||
        i && (base.y-rows[i-2].y<em || base.y-rows[i-2].y>em*2.2)) return;
    const line=equation(base,lower,dx,i+2===rows.length);
    if (!line) return;
    mathml+=line.html;lines.push(line.parts);
  }
  return {mathml,lines};
}
