import type { PdfPage } from './document';
import type { FlowBlock, FlowRun, InlineExpression } from './flowTypes';
import { padded } from './flowMath';
import { closingBrace,typesetMath } from './mathType';
import { area,plain,rowsOf,endX,endY,type Atom,type Row } from './articleLayout';
import { journalLine,journalMath,journalScript } from './articleJournal';
import { linearLabel,linearMath } from './articleLinear';

const mathFunction=/^(?:diag|col|log|ln|exp|sig|sgn|cosh?|sinh?|tanh?|max|min|sup|inf|lim|det|arg|softmax|ReLU|Transformer|Attention|MultiHead|Concat|FFN|rank|tr|Pr|proj|mod|dist|vec|Re|Im|dim)(?=$|[\s(])/;
const extension=/(?:CMEX|LMEX|txex)/i;
const number=/^\((?:[A-Z]\.)?\d{1,4}(?:[.\-]\d+)*[a-z]?\)$/i;
function language(a:Atom) {
  if (a.math || mathFunction.test(a.s.replace(/^[^a-zA-Z]+/,'')) && !/\p{L}{2,} +\p{L}{2,}/u.test(a.s) || /^(?:[=≤≥+− ]*)arg (?:min|max)\b/.test(a.s)) return false;
  return /\p{L}{2}|\p{Script=Han}|\p{L}\.\s+\p{L}/u.test(a.s);
}
function isProse(row:Row,em:number,legacy:boolean) {
  if (row.e<em*.5) return false;
  if (row.e<em*.82 && row.parts.every(p=>p.s.length<=9 && !/\s/.test(p.s))) {
    // 小字号的脚注有时逐词绘制。连续普通单词不是一行数学脚标。
    if (legacy || row.parts.some(p=>p.math) || row.parts.filter(p=>/^[A-Za-z][a-z]{2,}[-.,]?$/.test(p.s)).length<4) return false;
  }
  // 只有行末独立的式号才是分界。段中、段首的 (n) 往往是对前式的引用。
  const tag=row.parts.at(-1)!;
  if (number.test(tag.s) && row.parts.some(p=>p.math) && !row.parts.some(p=>!p.math && /\p{L}{2} +\p{L}{2}/u.test(p.s))) return false;
  const words=row.parts.filter(language);
  if (!words.length) return row.parts.some(p=>/^\[\d+\]$/.test(p.s)) && !row.parts.some(p=>p.math);
  // lim sup、lim inf 和直立量名可与求和上下限共处一个数学区域。
  if (!legacy && row.parts.some(p=>/^lim\s+(?:sup|inf)$/.test(p.s)) && row.parts.some(p=>/[≥≤=]/.test(p.s)) &&
      words.every(p=>/^(?:lim\s+(?:sup|inf)|[A-Za-z]{1,5})$/.test(p.s) && /(?:CMR|CMSS|Math)/i.test(p.face))) return false;
  if (!row.parts.some(p=>p.math || /[=∑≥≤∫]/.test(p.s) || number.test(p.s))) return true;
  if (row.parts.slice(0,-1).some(p=>number.test(p.s)) && words.some(p=>/\p{L}{3}/u.test(p.s))) return true;
  if (words.length===1 && !/\s/.test(words[0].s.trim()) && /(?:CMR|Math)/i.test(words[0].face) &&
      row.parts.filter(p=>p.math).length>=4 && row.parts.some(p=>/[=≥≤]/.test(p.s))) return false;
  const text=words.map(p=>p.s).join(' ');
  // 分段函数的 if/otherwise 与伸缩大括号、条件共用一行，不是正文段落。
  if (/^(?:if|otherwise|else|for)$/i.test(text) && row.parts.some(p=>/[≤≥<>=]/.test(p.s) || extension.test(p.face))) return false;
  if (/^where$/i.test(text) && row.parts.filter(p=>p.math).length>9 && row.parts.some(p=>p.s==='=')) return false;
  return /\p{L}{4,}|\p{Script=Han}{2,}|\p{L}{2,}\s+\p{L}{2,}/u.test(text) ||
    /\b(?:and|as|the|in|for|by|is|are|or|if|we|at|to|let|of|can|on|has|be|it)\b/i.test(text);
}

function inline(row:Row,top:number,low:number,dx:number,data:PdfPage,host?:Map<Atom,Row>,journal=false):FlowRun {
  const {parts,y}=row;
  const words=parts.filter(language);
  const primary=words.reduce((a,b)=>a.r-a.x>b.r-b.x?a:b,words[0] ?? parts.find(p=>p.e===row.e) ?? parts[0]);
  const em=primary.e;
  const marked=parts.map(p=>p.s!=='•' && (p.math || Math.abs(p.y-y)>em*.13 || /[=∑∫√≥≤≈≠∈∉∏∥]/.test(p.s) && !language(p)));
  // 单独标记上标文献，相邻的单词和标点仍归正文。
  const citations=new Set<Atom>();
  const chinese=journal && parts.some(p=>/\p{Script=Han}/u.test(p.s));
  if (journal) for (const [i,p] of parts.entries()) {
    if (chinese && (/^[①-⑳]$/.test(p.s) || /^[*＊]{1,3}$/.test(p.s) && p.y<y-em*.12 &&
        (!i || /[\p{Script=Han}，。！？、；：）”]$/u.test(parts[i-1].s)))) {
      marked[i]=false;citations.add(p);continue;
    }
    if (!/^[\[［]/.test(p.s) || p.e>em*.9 || p.y>=y) continue;
    let s='';
    for (let j=i;j<parts.length && parts[j].e<=em*.9 && parts[j].y<y && j-i<24;j++) {
      s+=parts[j].s;
      if (/^[\[［]\d+(?:\s*[,，−–-]\s*\d+)*[\]］]$/.test(s)) {
        marked.fill(false,i,j+1);for (let k=i;k<=j;k++) citations.add(parts[k]);break;
      }
    }
  }
  // 不让紧邻数学式的引文、正文标点和单位一并变成裁片。
  const near=(p:Atom)=>!language(p) && !p.cap && !number.test(p.s) && !/^\[\d+\]$|^[,.;:•]$/.test(p.s) &&
    !(journal && (citations.has(p) || /^[。！？，、；：]$/.test(p.s))) &&
    !(/NimbusRom|Times(?:-Roman|NewRoman)/i.test(p.face) && !p.math);
  for (const sign of [1,-1]) {
    for (let i=sign>0?1:parts.length-2;i>=0 && i<parts.length;i+=sign) {
      const p=parts[i],q=parts[i-sign];
      if (marked[i-sign] && near(p) && Math.max(p.x-q.r,q.x-p.r)<dx*.52) marked[i]=true;
    }
  }
  // 数学字体排出的英文序数连字符属于正文，如 h-th 中的连字符。
  for (let i=1;i+1<parts.length;i++) if (/^[−-]$/.test(parts[i].s) && marked[i-1] &&
      !parts[i+1].math && /^(?:st|nd|rd|th)\b/.test(parts[i+1].s) && Math.abs(parts[i+1].x-parts[i].r)<dx*.12) marked[i]=false;
  // 同一对括号内的逗号属于参数列表，中文逗号和句号仍留给正文。
  if (journal) for (const [i,p] of parts.entries()) {
    if (p.s!=='(' || !marked[i]) continue;
    const end=i+1+parts.slice(i+1,i+40).findIndex(q=>/[)\p{Script=Han}。；]/u.test(q.s));
    if (end>i && parts[end].s===')' && parts.slice(i+1,end).every(q=>near(q) || q.s===',' || q.math)) marked.fill(true,i,end+1);
  }
  const expressions:InlineExpression[]=[];
  let original='';
  for (let start=0;start<parts.length;) {
    let end=start+1;
    const matrix=parts[start].matrix;
    while (end<parts.length && parts[end].matrix===matrix && (matrix ||
        marked[start]===marked[end] && (!marked[start] || parts[end].x-parts[end-1].r<dx*.9))) end++;
    const group=parts.slice(start,end), first=group[0];
    let text=matrix?'['+plain(group,dx)+']':plain(group,dx);
    if (journal && !marked[start]) text=journalLine(text);
    if (first.s==='\x02') text=(start===0?'•':'□')+text;
    else if (!text && marked[start]) text='⋯';
    if (text && original && first.x-parts[start-1].r>dx*.125 && !/^[,.;:!?，。；：）)\]]/.test(text) && !/[(（\[]$/.test(original)) original+=' ';
    const plainEquals=journal && (/^(?:[A-Za-z]\s*)?=\s*(?:\d+(?:\.\d+)?|[a-zA-Z])$/.test(text) ||
      /^[=＝]\s*[(（]?$/.test(text) && /^\p{Script=Han}/u.test(parts[end]?.s ?? '')) &&
      group.every(p=>Math.abs(p.y-y)<em*.12 && !p.math);
    if (marked[start] && !plainEquals && text && first.s!=='\x02') {
      const prev=parts[start-1],next=parts[end];
      const bounds=area(group);
      const left=Math.max(0,first.x-dx*.06,prev?Math.min(first.x,(prev.r+first.x)/2):0);
      let right=Math.min(100,endX(bounds)+dx*.065,next?Math.max(endX(bounds),(next.x+endX(bounds))/2):100);
      // CMEX 的右花括号字位是制表符，常被文字层吞掉；只接回本行紧随末字且未越过下一段的笔画。
      if (data.mathChars && group.some(p=>p.math) && (!next || next.x-right>dx*.4)) {
        const close=closingBrace(data,endX(bounds),y,em,next?.x ?? 100);
        if (close) right=Math.min(next?.x ?? 100,close.end*100/data.width+dx*.05);
      }
      const a=Math.max(0,top,Math.min(y-.85*em,...group.map(p=>p.y-p.e*(extension.test(p.face) || /^\.{2,}$/.test(p.s)?.15:.82))));
      // 紧排的行内分式可能略低于下一行名义字框的上沿。只为分数线确认的分母借用少量空白。
      let limit=low;
      for (const p of group) if (p.y>y && host?.get(p)===row) {
        limit=Math.max(limit,Math.min(low+.07*em,p.y+.06*p.e));
      }
      const b=Math.min(100,limit,Math.max(y+.25*em,...group.map(p=>p.y+p.e*(extension.test(p.face) && !/^[b-e]$/.test(p.s)?1.34:.25))));
      if (right>left && b>y && a<y) {
        const box=matrix ?? [left,a,right-left,b-a], aspect=box[2]*data.width/(box[3]*data.height);
        const typeset=matrix?undefined:typesetMath(data,group,box,em,y);
        const mathml=journal && !typeset?journalScript(group,dx):undefined;
        expressions.push({text,originalAt:original.length,box,aspect,heightEm:box[3]/em,descentEm:(endY(box)-y)/em,typeset,mathml});
      }
    }
    original+=text; start=end;
  }
  return {block:primary.id,page:data.page,box:area(parts),original,...(expressions.length && {expressions})};
}

// 先用分数线和栏末式号确定二维公式的范围，保留式内直立排印的分子和条件词。
function classify(data:PdfPage,rows:Row[],em:number,dx:number,legacy:boolean) {
  const edge=Math.max(...rows.map(r=>r.r)),start=Math.min(...rows.map(r=>r.x));
  const prose=new Set(rows.filter(r=>isProse(r,em,legacy)));
  const math=new Set<Row>(),tags:Row[]=[];
  const host=new Map<Atom,Row>();
  for (const [i,r] of rows.entries()) {
    const tag=r.parts.at(-1)!;
    if (tag.e<.85*em || !number.test(tag.s) || tag.r<edge-dx*2 || r.parts.some(a=>!a.math && /\p{L}{2} +\p{L}{2}/u.test(a.s))) continue;
    const left=r.parts.at(-2);
    if (left && tag.x-left.r<.52*dx && !r.parts.some(a=>a.math)) continue;
    if (!rows.slice(Math.max(0,i-8),i+9).some(q=>Math.abs(q.y-r.y)<2.5*em && q.parts.some(a=>a.math || /[=≥≤∑]/.test(a.s)))) continue;
    tags.push(r); math.add(r);
    for (const sign of [-1,1]) {
      for (let j=i+sign;rows[j] && Math.abs(rows[j].y-r.y)<2.25*em;j+=sign) {
        const q=rows[j];
        if (prose.has(q)) {
          const words=q.parts.filter(language);
          if (words.length!==1 || /\s/.test(words[0].s) || !q.parts.some(a=>a.math || /[=≥≤+∞]/.test(a.s))) break;
        }
        math.add(q);
      }
    }
  }
  for (const [x,y,w,h] of data.paths ?? []) {
    if (h>em*.12 || w<dx*.3 || w>dx*35) continue;
    const adjacent=rows.filter(r=>Math.abs(r.y-y)<em*1.4 && r.r>x-dx && r.x<x+w+dx);
    const axis=adjacent.find(r=>r.e>em*.83 && r.y-y>em*.08 && r.y-y<em*.43 && r.parts.some(a=>a.math || a.s.includes('=')));
    const inside=(p:Atom)=>p.x>=x-dx*.14 && p.r<=x+w+dx*.14;
    const sides=adjacent.filter(r=>r!==axis && r.parts.some(inside));
    if (!sides.some(r=>r.y<y) || !sides.some(r=>r.y>(axis?.y ?? y))) continue;
    const proseAxis=axis && prose.has(axis) && !math.has(axis);
    const centered=axis && axis.parts.every(p=>!language(p) || !/\p{L} +\p{L}/u.test(p.s)) &&
      !axis.parts.slice(0,-1).some(p=>number.test(p.s)) && axis.x>start+dx && axis.parts.some(p=>p.s.includes('='));
    if (axis && (!proseAxis || centered)) {
      math.add(axis);
      for (const r of sides) if (!r.parts.some(a=>!a.math && /\p{L}{3,} +\p{L}{3,}/u.test(a.s))) math.add(r);
      for (const r of adjacent) if (Math.abs(r.y-axis.y)<em && r.parts.every(p=>extension.test(p.face))) math.add(r);
    } else {
      // 行内分式（含指数里的小分式）的两侧只绑定到相交的正文宿主，不把短下标提升为独立式。
      const target=axis ?? adjacent.find(r=>prose.has(r) && r.y>y && r.y-y<em && r.parts.some(a=>a.math && a.x<x && a.r>x-dx));
      if (!target && !legacy) {
        // 行首分式右侧可能紧接一个求和号，真正的数学基线在更远处。分数线两边
        // 若各有一排相交的小字，分子和分母都归入该式。
        const compact=sides.filter(r=>!prose.has(r) && r.e<em*.85 && Math.abs(r.y-y)<em*.85 &&
          r.parts.some(p=>p.math && inside(p)));
        if (compact.length===2 && compact[0].y<y && compact[1].y>y) for (const row of compact) math.add(row);
      }
      if (!target || math.has(target)) continue;
      for (const r of sides) if (r!==target && r.e<em*.85) for (const p of r.parts) if (inside(p)) host.set(p,target);
    }
  }
  for (const r of math) prose.delete(r);
  // 行尾换行后可能只剩带上标的短式。让它自己做行内式的宿主，避免脚标挂到上一行。
  for (const [i,r] of rows.entries()) {
    if (prose.has(r) || math.has(r) || r.x>start+dx*.4 || r.e<em*.86 || r.r-r.x>dx*14 ||
        !r.parts.some(p=>p.math) || !/[.,;:]$/.test(r.parts.at(-1)!.s)) continue;
    for (let j=i-1;j>=0 && r.y-rows[j].y<em*1.4;j--) if (prose.has(rows[j]) && !/[.?!:]$/.test(rows[j].parts.at(-1)!.s)) prose.add(r);
  }
  return {prose,math,tags,host};
}

// 有些期刊将式号向栏内缩进，组内仅末行带号。只沿相邻、对齐且各有下标的等式回溯，
// 不以 PDF 段号分组（同一段可含多行，末式也可能另起一段）。
function classifyLinear(rows:Row[],em:number,dx:number,prose:Set<Row>,math:Set<Row>,tags:Row[]) {
  const edge=Math.max(...rows.map(r=>r.r));
  const small=(q:Row)=>q.e<em*.8 && !q.parts.some(p=>/\p{Script=Han}/u.test(p.s));
  const axis=(i:number)=>{
    const base=rows[i],lower=rows[i+1];
    return lower && base.e>=em*.8 && base.e<=em*1.25 && small(lower) && lower.y-base.y<base.e*.55 &&
      base.parts.some(p=>/[=＝]/.test(p.s)) && !base.parts.some(p=>/[\p{Script=Han}∑∏∫√∥∞∂∇]/u.test(p.s));
  };
  for (const [i,r] of rows.entries()) {
    if (r.r<edge-dx*3.25 || !axis(i) || !linearLabel(r,dx)) continue;
    if (!tags.includes(r)) tags.push(r);
    // 此处只认布局。多层小字或缺码也应保留在原框内，由整式校验决定能否转写。
    let start=i,end=i+1;
    while (rows[end+1] && small(rows[end+1]) && rows[end+1].y-r.y<em*.6) end++;
    while (start>0) {
      let j=start-1;
      while (j>=0 && small(rows[j]) && rows[start].y-rows[j].y<em*2.2) j--;
      if (j<0 || !axis(j) || Math.abs(rows[j].x-r.x)>dx*.8 || rows[start].y-rows[j].y>em*2.2 ||
          rows[start].y-rows[j].y<em || linearLabel(rows[j],dx)) break;
      start=j;
    }
    for (let j=start;j<=end;j++) { prose.delete(rows[j]);math.add(rows[j]); }
  }
  tags.sort((a,b)=>a.y-b.y);
}

// 双行矩阵的两排通常分居正文基线上下。按成对的 CMEX 方括号、实际字宽和
// 两排内部字形识别行内矩阵，通栏独立式与相邻正文仍按原结构处理。
function inlineMatrices(rows:Row[],prose:Set<Row>,dx:number) {
  for (const row of rows) for (const [i,left] of row.parts.entries()) {
    if (left.s!=='\x14' || left.matrix || prose.has(row) || !/CMEX10$/.test(left.face) || Math.abs((left.r-left.x)/dx-.528)>.02) continue;
    const right=row.parts.slice(i+1).find(p=>p.face===left.face && p.s==='\x15');
    if (!right || right.x-left.r<dx || Math.abs((right.r-right.x)-(left.r-left.x))>.02) continue;
    const host=rows.find(r=>prose.has(r) && Math.abs(r.y-left.y-1.41*left.e)<left.e*.15 &&
      r.parts.some(p=>language(p) && (p.r<=left.x || p.x>=right.r)));
    if (!host) continue;
    const box=[left.x,left.y-left.e*.04,right.r-left.x,left.e*2.48];
    const within=(p:Atom)=>p.x>=left.x-.01 && p.r<=right.r+.01 && p.y>=box[1] && p.y<endY(box);
    const inner=rows.filter(r=>r.y>=box[1] && r.y<endY(box)+.1).flatMap(r=>r.parts.filter(within));
    if (inner.some(language) || !inner.some(p=>p.y>left.y+left.e*.4 && p.y<host.y-left.e*.3) ||
        !inner.some(p=>p.y>host.y+left.e*.3)) continue;
    for (const p of inner) p.matrix=box;
    host.parts.push(...inner.filter(p=>!host.parts.includes(p)));
  }
  for (const row of rows) if (!prose.has(row) && row.parts.some(p=>p.matrix)) row.parts=row.parts.filter(p=>!p.matrix);
}

// 仅在本机量排时按原字形确定可清除范围，不把字形列表放进精排请求。
export const sourceRows=new WeakMap<FlowRun,Row>();
export interface Line { row:Row; run:FlowRun }
/** 正文基线作为上下界：之间的分子、分母、伸缩括号、式号和多行推导按二维区域一起取出。 */
export function linesAndMath(data:PdfPage,parts:Atom[],em:number,dx:number,journal=false,legacy=false,caption=false) {
  const rows=rowsOf(parts,em);
  const {prose:selected,math,tags,host}=classify(data,rows,em,dx,legacy);
  // 已经按题注的字号和行距收齐的续行，即使只有变量和数字，也不是另一块独立式。
  if (caption) for (const row of rows) selected.add(row);
  // 有 TeX 字位证据时仍以逐字形排版为准，不在核对失败后退回文字层猜测。
  const linearJournal=journal && !data.mathChars?.length;
  if (journal) journalMath(rows,em,dx,selected,math,tags);
  if (linearJournal) classifyLinear(rows,em,dx,selected,math,tags);
  if (!journal && data.mathChars?.length) inlineMatrices(rows,selected,dx);
  const prose=rows.filter(r=>selected.has(r));
  const gaps:Atom[][]=Array.from({length:prose.length+1},()=>[]);
  let i=0;
  for (const r of rows) {
    if (selected.has(r)) { i++; continue; }
    const prev=prose[i-1],next=prose[i];
    const upperLine=next && next.y-r.y<em*1.38 && r.parts.every(p=>/^[√∑∫∏˙¨ˆ˜¯]$/.test(p.s));
    if (math.has(r) && !upperLine && (r.e>=em*.82 || ![prev,next].some(q=>q && Math.abs(q.y-r.y)<.65*q.e))) {
      gaps[i].push(...r.parts); continue;
    }
    for (const p of r.parts) {
      // 根号的基线靠近被开方数的上沿，常比上一行的基线更近。分离的脚标则以其宿主的 x 范围消歧。
      const upper=/^[√∑∫∏]$/.test(p.s) || /^\.{2,}$/.test(p.s) && prev && p.y-prev.y>em*.2;
      const high=next && next.y-p.y<next.e*(p.s==='√'?1.38:1.18) && (upper || extension.test(p.face) && next.y-p.y>next.e*.67);
      const assigned=host.get(p);
      // 大算子的下标分行绘制时，先检查正上方是否有相交的独立数学基线。
      if (p.math && !assigned && next && p.e<em*.85 && next.y-p.y>em*.74 &&
          rows.some(q=>q.y<p.y && p.y-q.y<em*.5 && q.e>=em*.9 && !selected.has(q) &&
            q.parts.filter(a=>a.math).length>=5 && q.x<=p.x && q.r>=p.r)) {gaps[i].push(p);continue;}
      if (!p.math && p.e<em*.85 && /^\d{1,2}$/.test(p.s) && next && next.y-p.y<em*.8 &&
          /^(?:https?:|www\.)/i.test(next.parts[0].s) && Math.abs(next.x-p.r)<dx*.4) {
        next.parts.push(p);continue;
      }
      // 极小上标可能更靠近上一行文字；先找下方同一横坐标的数学基线，不跨过独立式。
      const raised=p.math && p.e<em*.65 && /^[∗*′]+$/.test(p.s) && next && next.y-p.y<em*1.08 &&
        next.parts.some(a=>a.math && a.x<p.x+dx*.3 && a.r>p.x-dx*1.15);
      if (p.math && p.e<em*.86 && prev && p.y-prev.y>em*.3 && p.x>prev.r && !assigned && !high && !raised &&
          rows.some(q=>!selected.has(q) && q.y>p.y && q.y-p.y<em*.65 && q.e>=em*.9 && q.parts.some(a=>a.math && a.x<=p.x && a.r>p.x-dx*.45))) {
        gaps[i].push(p);continue;
      }
      const target=assigned && selected.has(assigned)?assigned:high || raised?next:!prev?next:!next?prev:p.y-prev.y<(next.y-p.y)*.95?prev:next;
      if (prev && target===prev && upper && !assigned && p.y-prev.y>.34*em) { gaps[i].push(p); continue; }
      const delta=target && (p.y-target.y)/target.e;
      const script=target && p.e<=target.e*.82 && p.x>=target.x-dx && p.x<=target.r+dx;
      if (target && (target===assigned || high || raised || delta>=(script?-.91:-.69) && delta<=(script?.78:.6)) && !(number.test(p.s) && p.x>target.r-dx)) {
        target.parts.push(p); target.x=Math.min(target.x,p.x); target.r=Math.max(target.r,p.r);
      } else gaps[i].push(p);
    }
  }
  const lines:Line[]=[],display:FlowBlock[]=[];
  for (const [i,r] of prose.entries()) {
    r.parts.sort((a,b)=>a.x-b.x); r.x=r.parts[0].x; r.r=Math.max(...r.parts.map(p=>p.r));
    const prev=prose[i-1],next=prose[i+1];
    const top=prev?prev.y+prev.e*.255:0,low=next?next.y-next.e*.76:100;
    const run=inline(r,top,low,dx,data,host,journal);
    if (run.original) lines.push({row:r,run});
  }
  for (const [i,rest] of gaps.entries()) {
    if (!rest.length) continue;
    const prev=prose[i-1],next=prose[i];
    const groups:Atom[][]=[];
    const labels=tags.filter(r=>r.y>(prev?.y ?? 0) && r.y<(next?.y ?? 100));
    const cuts:number[]=[];
    for (let k=1;k<labels.length;k++) {
      const a=labels[k-1],b=labels[k];
      const stem=(r:Row)=>r.parts.at(-1)!.s.replace(/[a-z]\)$/i,')');
      // 共用一个编号的子式和跨行推导保留原对齐。仅在相邻独立式之间有明确空隙时拆开。
      if (b.y-a.y<em*1.4 || b.y-a.y>em*5.5 || Math.abs(a.r-b.r)>dx ||
          stem(a)===stem(b) && (b.y-a.y>em*3 || labels.length>2)) continue;
      if (a.parts.some(p=>p.s.includes('=')) && rest.some(p=>p.y>a.y+em*.6 && p.y<b.y-em*.6 && p.s.includes('='))) continue;
      const middle=(a.y+b.y)/2;
      let cut=middle,best=0;
      for (let j=1;j<rest.length;j++) {
        const l=rest[j-1],r=rest[j];
        if (l.y<a.y-.01 || r.y>b.y+.01) continue;
        const top=r.y-r.e*(extension.test(r.face)?.08:.78),low=l.y+l.e*.24;
        const score=top-low-Math.abs(middle-(top+low)/2)*.25;
        if (score>best) { best=score;cut=(l.y+r.y)/2; }
      }
      if (best>em*.13) cuts.push(cut);
    }
    let split=0;
    for (const p of rest) {
      const last=groups.at(-1);
      if (p.y>cuts[split]) { groups.push([p]);split++; }
      else if (!last || p.y-last.at(-1)!.y>em*3.5) groups.push([p]);
      else last.push(p);
    }
    for (const [j,g] of groups.entries()) {
      const box=area(g);
      const text=plain(g,dx);
      if (prev && box[2]<dx*4 && Math.abs(box[0]-prev.x)<dx && g[0].y-prev.y<em*1.6 && g.some(p=>p.math)) {
        const line={parts:g.slice().sort((a,b)=>a.x-b.x),x:box[0],r:endX(box),e:em,y:Math.max(...g.filter(p=>p.e>=em*.82).map(p=>p.y))};
        if (Number.isFinite(line.y)) {
          lines.push({row:line,run:inline(line,prev.y+prev.e*.25,next?next.y-next.e*.75:100,dx,data)}); continue;
        }
      }
      if (!g.some(p=>p.math || /[=∑∫√≥≤≈≠∈∉∏∥]/.test(p.s)) && g.length<4 && text && (!number.test(text) || /^\((?:19|20)\d\d\)$/.test(text))) {
        lines.push({row:{parts:g,x:box[0],r:endX(box),e:g[0].e,y:g[0].y},run:{page:data.page,block:g[0].id,box,original:text}});
        continue;
      }
      const crop=padded(box,dx*.18);
      // 上下两行很紧时，字框的空白部分会盖到原式：以下一行上标的实际字号留出墨迹范围。
      const boundary=(k:number)=>{
        const p=groups[k].at(-1)!,q=groups[k+1][0];
        return (p.y+p.e*.27+q.y-q.e*(extension.test(q.face)?.08:.78))/2;
      };
      let above=j?boundary(j-1):prev?prev.y+prev.e*(box[3]<2.5*em?.25:.3):0;
      if (prev && !j && !journal) for (const p of prev.parts) {
        if (p.y>prev.y && p.x<endX(box) && p.r>box[0] && p.e<prev.e*.9) above=Math.max(above,p.y+p.e*.27);
      }
      let below=j+1<groups.length?boundary(j):100;
      if (next && j+1===groups.length) {
        // 汉字字面通常高于拉丁小写字母，名义上沿会带入下一行字头。
        const ascent=journal ? (next.parts.some(p=>/\p{Script=Han}/u.test(p.s))?.94:.76) : .82;
        below=next.y-next.e*ascent;
        for (const p of next.parts) if (p.x<endX(box) && p.r>box[0] && p.y<next.y) {
          const ascent=extension.test(p.face)?.1:/^[aceimnorsuvwxz]+$/.test(p.s)?.56:.71;
          below=Math.min(below,p.y-ascent*p.e);
        }
      }
      // CMEX 的基线在伸缩括号的顶端，字形实际下沿常远低于 TextItem 的名义字框。
      const top=Math.max(0,above,box[1]-em*.35);
      const bottom=Math.min(100,below,Math.max(endY(box)+em*.45,...g.filter(p=>extension.test(p.face)).map(p=>p.y+p.e*(/[{}]/.test(p.s)?4:2.65))));
      if (bottom>top) { crop[1]=top; crop[3]=bottom-top; }
      if (crop[2]<=0 || crop[3]<=0) continue;
      const typeset=typesetMath(data,g,crop,em);
      const linear=linearJournal && labels.some(r=>g.includes(r.parts[0]))?linearMath(data,g,crop,em,dx):undefined;
      const runs=linear?linear.lines.map(line=>({page:data.page,block:line[0].id,box:area(line),original:plain(line,dx)})):
        [{page:data.page,block:g[0].id,box,original:text}];
      display.push({kind:'formula',page:data.page,box,crop,widthEm:crop[2]/dx,typeset,runs,...(linear && {mathml:linear.mathml})});
    }
  }
  for (const {run,row} of lines) sourceRows.set(run,row);
  return {lines:lines.sort((a,b)=>a.row.y-b.row.y),display};
}
