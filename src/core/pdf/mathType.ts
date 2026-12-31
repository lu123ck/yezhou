import type { PdfPage } from './document';
import type { Atom } from './articleLayout';
import type { MathChar } from './geometry';
import type { TypesetMath } from './flowTypes';

// TeX 扩展字库使用专用编码。按字体和已核实的字位映射符号。
// 第三项为 PDF 顶端基线到网页数学字体基线的偏移（em）。
type Letter=[text:string,font:number,offset?:number,stretch?:number];
const extension:Record<number,Letter>={
  12:['∣',5,.606],13:['∥',5,.606],16:['(',6,1.11],17:[')',6,1.11],
  56:['⎧',8,.90],57:['⎫',8,.90],58:['⎩',8,0],59:['⎭',8,0],60:['⎨',8,1.15],61:['⎬',8,1.15],62:['⎪',8,.30],
  80:['∑',5,.75],81:['∏',5,.75],88:['∑',6,.95],89:['∏',6,.95],
  98:['ˆ',5],99:['ˆ',6],100:['ˆ',7],
};
for (const [i,text] of [...'()[]⌊⌋⌈⌉{}⟨⟩'].entries()) {
  extension[i]=[text,5,.81];
  extension[i+18]=[text,7,1.41];
  extension[i+32]=[text,8,1.71];
  if (i>=2 && i<=9) extension[i+102]=[text,6,1.11];
}

// 同名子集也会重新编码，例如 24 可能是左圆括号而不是上取整。核对标准字宽和 Unicode，
// 只在字码本身被当作文字或确有对应符号时采用字位表。宽度来自 CMEX10 的 em 千分值。
const widths:Record<number,number>={12:333,13:555,16:597,17:597,80:1055,81:944,88:1444,89:1277,98:555,99:1000,100:1444};
for (const [base,pairs] of [[0,[458,416,472,472,583,472]],[18,[736,527,583,583,750,750]],
  [32,[791,583,638,638,805,805]],[104,[472,527,527,666]]] as const) {
  pairs.forEach((w,i)=>{widths[base+2*i]=widths[base+2*i+1]=w;});
}
function extended(c:MathChar) {
  const {code,value}=c,mapped=extension[code];
  if (!mapped) return;
  const brace=code>=56 && code<=62;
  if (value!==mapped[0] && value!==String.fromCharCode(code) && !(brace && /^[-]$/.test(value)) &&
      !(mapped[0]==='ˆ' && value==='̂')) return;
  if (c.face==='CMEX10' && Math.abs((c.end-c.x)/c.em*1000-(brace?888:widths[code]))<=3) return mapped;
}

function letter(c:MathChar):Letter|undefined {
  const {face,code,value}=c;
  if (/^CMEX\d+$/.test(face)) return extended(c);
  if (/^MSBM\d+$/.test(face)) {
    if (code===92 && value==='\\' && Math.abs((c.end-c.x)/c.em-2.333)<.004) return ['ˆ',8,0,1.235];
    if (code===63 && value==='∅' || /^[A-Z]$/.test(value) && code===value.charCodeAt(0)) return [value,4];
  }
  if (/^MSAM\d+$/.test(face) && code===44 && value==='≜') return [value,4];
  if (/^CMBX\d+$/.test(face)) return /^[a-zA-Z0-9]$/.test(value)?[value,2]:undefined;
  if (/^CMMI\d+$/.test(face)) {
    if (/^[a-zA-Zα-ωϕϑϵϱϖµ]$/.test(value)) return [value==='µ'?'μ':value,1];
    if (/^[.,<>/ℓ]$/.test(value)) return [value,0];
    return;
  }
  if (/^CMSY\d+$/.test(face)) {
    if (/^[A-Z]$/.test(value) && code===value.charCodeAt(0)) return [value,3];
    if (code===54 && value==='̸') return ['',0];
    if (code===110 && value==='\\') return ['∖',0];
    if (code===106 && value==='|') return ['∣',0];
    if (code===14 && /^[◦∘]$/.test(value)) return ['∘',0];
    return /^[∈∋⊂⊃⊆⊇≤≥≡≈≃∼≺≻→←⇒⇔∞±×∗−∧∨∩∪∥{}⊤⊥∀∃∇∂∅′⋅⊗⊕]$/.test(value)?[value,0]:undefined;
  }
  if (/^CMR\d+$/.test(face)) {
    if (value==='∆') return ['Δ',0];
    if (value==='¯') return ['ˉ',0];
    if (/^(?:ff|fi|fl|[A-Za-z0-9ΓΔΘΛΞΠΣΥΦΨΩ+()=\[\]ˆ˙.,:;!?%])$/.test(value)) return [value,0];
  }
  if (/^(?:NimbusRomNo9L-Regu|Times-Roman|TimesNewRomanPSMT)$/.test(face) && /^[A-Za-z0-9(),.:;]$/.test(value)) return [value,9];
}

const units=(s:string)=>s.normalize('NFKC').replace(/[\s­]/g,'');
function firstAt(chars:MathChar[],y:number) {
  let lo=0,hi=chars.length;
  while (lo<hi) { const i=(lo+hi)>>>1; if (chars[i].y<y) lo=i+1;else hi=i; }
  return lo;
}

export function closingBrace(page:PdfPage,x:number,y:number,em:number,right:number) {
  const chars=page.mathChars;
  if (!chars) return;
  const sx=page.width/100,sy=page.height/100;
  for (let i=firstAt(chars,(y-.91*em)*sy);i<chars.length && chars[i].y<(y-.71*em)*sy;i++) {
    const c=chars[i];
    if (c.code===9 && c.face==='CMEX10' && c.value==='\t' && Math.abs(c.x-x*sx)<.14*em*sy && c.end<=right*sx && extended(c)) return c;
  }
}

/** 直接以原字形坐标排网页文字。二维位置来自绘制层，文字层用来核实覆盖范围，任一不匹配则整式保留原件。 */
export function typesetMath(page:PdfPage,atoms:Atom[],box:number[],em:number,baseline?:number):TypesetMath|undefined {
  const chars=page.mathChars;
  if (!chars?.length || atoms.length>300 || !atoms.some(a=>a.math) || !atoms.every(a=>a.face)) return;
  const sx=page.width/100,sy=page.height/100,unit=em*sy;
  const x=box[0]*sx,y=box[1]*sy,w=box[2]*sx,h=box[3]*sy;
  if (unit<=0 || w/unit>60 || h/unit>24 || h/unit<.5) return;
  const glyphs:MathChar[]=[];
  for (let i=firstAt(chars,y-.05);i<chars.length && chars[i].y<=y+h+.05;i++) {
    const c=chars[i],cx=(c.x+c.end)/2;
    if (cx<x || cx>x+w) continue;
    if (glyphs.length>=480 || !(c.em>=unit*.3 && c.em<=unit*1.6 && c.x>=x-.22*unit && c.end<=x+w+.22*unit)) return;
    glyphs.push(c);
  }
  if (!glyphs.length || !glyphs.some(c=>/^CM(?:MI|SY|R|BX|EX)\d+$/.test(c.face))) return;
  // 文字层合成的 ≠ 需要等号位置上的零宽斜线与之对应。
  const slashes=glyphs.filter(g=>g.value==='̸' && g.end===g.x);
  if (atoms.some(a=>a.s.includes('≠')) && !slashes.length) return;
  const used=new Set<MathChar>();
  for (const a of atoms) {
    const face=a.face.split('+').at(-1),left=a.x*sx,right=a.r*sx;
    const found=glyphs.filter(g=>g.face===face && Math.abs(g.y-a.y*sy)<(face?.startsWith('CMEX')?.85:.35) &&
      g.x>=left-.4 && g.end<=right+.55).sort((a,b)=>a.x-b.x);
    if (!found.length || units(found.map(c=>c.value).join(''))!==units(a.s.replace(/≠/g,'='))) return;
    if (a.s.includes('≠') && found.filter(g=>g.value==='=' && slashes.some(s=>Math.abs(g.x-s.x)+Math.abs(g.y-s.y)<.1)).length!==a.s.split('≠').length-1) return;
    for (const c of found) used.add(c);
  }
  const letters:TypesetMath['letters']=[],bars:TypesetMath['bars']=[];
  for (const g of glyphs) {
    // 文字提取器可能将这些字位过滤为空白。其余额外字形通常来自邻行或批注，按不匹配处理。
    if (!used.has(g) && !(g.face.startsWith('CMEX') && [9,12,13,32].includes(g.code)) && g.value!=='̸') {
      if (g.y-y<.12*unit && g.em<unit*.8 && !g.face.startsWith('CMEX')) continue;
      return;
    }
    const mapped=letter(g);
    if (!mapped) return;
    const [text,font,offset=0,stretch]=mapped;
    letters.push({text,font,x:(g.x-x)/unit,y:(g.y-y+offset*g.em)/unit,size:g.em/unit,stretch});
  }
  for (const [l,t,width,height] of page.paths ?? []) {
    const start=l*sx,top=t*sy,end=start+width*sx;
    if (end<=x || start>=x+w || top+height*sy<=y || top>=y+h) continue;
    if (height>em*.08 || start<x-.05 || end>x+w+.05 || width<=0 || bars.length>=24) return;
    const sides=glyphs.filter(c=>c.x>=start-.1 && c.end<=end+.1);
    if (!sides.some(c=>c.y<top) || !sides.some(c=>c.y>top)) return;
    bars.push({x:(start-x)/unit,y:(top-y)/unit,width:width*sx/unit});
  }
  return {width:w/unit,height:h/unit,descent:baseline==null?0:(y+h-baseline*sy)/unit,letters,bars};
}
