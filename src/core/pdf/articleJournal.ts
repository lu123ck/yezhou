import type { PdfPage } from './document';
import type { FlowBlock } from './flowTypes';
import { endY,gutter,lanes,rowsOf,type Atom,type Region,type Row } from './articleLayout';

const han=/\p{Script=Han}/u;
const compact=(row:Row)=>row.parts.map(p=>p.s).join('').replace(/\s/g,'');
const references=/^参考文献(?:[（(]references[）)])?[:：]?$/i;
const continued=/^[（(]?(?:上接|接上|续自|接)(?:第)?\d{1,5}页[）)]?$/;
const serial=/(?:ISSN\d{4}|第\d+卷第\d+期|CN\d{2}[-－]\d+)/i;

/** 逐页按汉字数量、占比和期刊特征判断版式，过滤零星中文姓名和图例。 */
export function journalPage(data:PdfPage):boolean {
  const text=data.blocks.map(b=>b.text).join('\n');
  const count=text.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (count<16 || /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3}/u.test(text)) return false;
  const letters=text.match(/\p{L}/gu)?.length ?? 0;
  // 末页常只剩几条中文文献，下面整版都是英文摘要。
  return count>=letters*.35 || count>=letters*.06 && (count>=80 || serial.test(text.replace(/\s/g,'')) || /参考文献|摘\s*要\s*[:：]/.test(text)) ||
    /责任编辑\s*[:：]/.test(text) && /\babstract\s*[:：]/i.test(text) && /\bkey\s*words\s*[:：]/i.test(text);
}

/** 先识别页眉再检测三线表。页眉横线常和通栏表等宽，页码也可能逐字拆成多个字形。 */
export function prepareJournal(data:PdfPage,parts:Atom[],em:number,dx:number) {
  for (const p of parts) p.s=journalLine(p.s);
  // 有些字库用两种编码重复绘制标题的同一个脚注星号。只去掉紧随半角星的异体副本。
  if (data.page===1) {
    const titles=parts.filter(p=>p.y<30 && p.e>em*1.44 && han.test(p.s));
    const stars=parts.filter(p=>p.y<30 && p.s==='*' && titles.some(t=>t.id===p.id && p.y<t.y && Math.abs(t.r-p.x)<dx));
    if (stars.length) parts=parts.filter(p=>p.s!=='＊' || p.y>=30 || !stars.some(q=>
      Math.abs(p.x-q.r)<dx && Math.abs(p.y-q.y)<em && p.e<q.e));
  }
  const rows=rowsOf(parts,em);
  const rules=(data.paths ?? []).filter(b=>b[2]>55 && b[3]<em*.2);
  const marginal=new Set<Atom>();
  // 奇偶页可能交替使用英文刊名与刊头图片。要求图片在版心长线外侧、靠边且不夹正文。
  const masthead=rules.find(b=>b[1]<13 && b[1]>4 && rows[0]?.y>b[1] && data.images?.some(p=>
    endY(p)<=b[1] && b[1]-endY(p)<em && p[2]>p[3]*3 && p[3]<em*4 &&
    (Math.abs(p[0]-b[0])<dx || Math.abs(p[0]+p[2]-b[0]-b[2])<dx)));
  let header=masthead?.[1] ?? 0,continuation=Infinity;
  for (const [i,row] of rows.entries()) {
    const value=compact(row),next=rows[i+1];
    if (row.y>15 && continued.test(value) && i>0) continuation=Math.min(continuation,row.y-em*.35);
    // 花线是一条连续的符号串；间隔数个字宽的星号很可能是各列的显著性标记。
    if (row.r-row.x>50 && /^([■□◆◇●•·＊*-])\1{7,}$/.test(value) &&
        !row.parts.some((p,j,a)=>j>0 && p.x-a[j-1].r>dx)) {
      for (const p of row.parts) marginal.add(p);
      continue;
    }
    if (row.y>15 && row.y<88) continue;
    const rule=rules.find(b=>b[1]>row.y && b[1]-row.y<em*2 && (!next || next.y>b[1]));
    const folio=/^[·•—-]?\d{1,5}[·•—-]?$/.test(value) || row.parts.some((p,k,a)=>k>0 && p.x-a[k-1].r>dx*2 &&
      [a.slice(0,k),a.slice(k)].some(side=>/^\d{1,5}$/.test(side.map(q=>q.s).join(''))));
    const isolated=!next || next.y-row.y>em*2;
    if (row.y<15 && (serial.test(value) || folio && (rule || isolated) ||
        rule && /vol\.?\d+[,，]?no\.?\d+|第[一二三四五六七八九十百零〇\d]+卷(?:第[一二三四五六七八九十百零〇\d]+期)?$/i.test(value))) {
      header=rule?.[1] ?? row.y;
      for (const p of row.parts) marginal.add(p);
    } else if (row.y>=88 && folio && i && (row.y-rows[i-1].y>em*2 ||
        header && !next && row.y>90 && (row.r<25 || row.x>75) && /^\d{1,5}$/.test(value))) {
      for (const p of row.parts) marginal.add(p);
    }
  }
  const paths=header?data.paths?.filter(b=>b[1]>header):data.paths;
  const images=masthead?data.images?.filter(p=>endY(p)>masthead[1]):data.images;
  return {data:header?{...data,paths,images}:data,parts:parts.filter(p=>!marginal.has(p)),marginal,continuation};
}

/** 以通栏关键词和接排标记为界，分别判断摘要、正文和接排文章的分栏。 */
export function journalLanes(parts:Atom[],regions:Region[],em:number,dx:number,continuation:number) {
  const rows=rowsOf(parts,em);
  const keywords=rows.findLast(r=>r.r-r.x>50 && /^(?:关键词|關鍵詞|keywords?|indexterms)[:：]/i.test(compact(r)));
  const cuts=[keywords?keywords.y+.24*em:0,continuation,Infinity].sort((a,b)=>a-b);
  let start=-Infinity;
  return cuts.flatMap(end=>{
    const from=start; start=end;
    const band=parts.filter(p=>p.y>=from && p.y<end);
    const plates=regions.filter(r=>endY(r.box)>=from && endY(r.box)<end);
    if (!band.length && !plates.length) return [];
    let split=gutter(band,em,dx);
    // 悬挂缩进会把栏沟向右推到文献编号内部。将有共同空隙的行投影到栏沟中点。
    if (split) {
      const left:number[]=[],right:number[]=[];
      for (const row of rowsOf(band,em)) {
        if (row.x<32 && row.r>split-6 && row.r<split) left.push(row.r);
        if (row.r>68 && row.x<split+6 && row.x>split-dx) right.push(row.x);
      }
      const l=Math.max(...left),r=Math.min(...right);
      if (left.length>=2 && right.length>=2 && r-l>dx*.65 && r-l<dx*5) split=(l+r)/2;
    }
    return lanes(band,plates,em,dx,split ?? 0);
  });
}

export function journalHeading(row:Row,text:string,em:number,dx:number,gap:number,left:number,edge:number) {
  if (references.test(text.replace(/\s/g,''))) return {text:text.replace(/\s+([:：])/,'$1')};
  if (!han.test(text) || text.length>52 || /[，,;；。？！?!:：=]/.test(text)) return;
  const prominent=row.e>em*1.07 || row.parts.some(p=>p.bold);
  const short=row.r<edge-dx*2;
  const chinese=/^([一二三四五六七八九十百零〇]+)\s*、\s*(?=\p{L})/u.exec(text);
  if (chinese && (prominent || short && gap>1.8)) return {text:chinese[1]+'、'+text.slice(chinese[0].length)};
  const sub=/^[（(]\s*([一二三四五六七八九十百零〇]+)\s*[）)]\s*(?=\p{L})/u.exec(text);
  if (sub && (prominent || short && gap>1.25)) return {text:`（${sub[1]}）${text.slice(sub[0].length)}`,role:'subheading' as const};
  const number=/^(\d{1,2}(?:\s*[.．]\s*\d{1,2})*)[、.．]?\s*(?=\p{L})/u.exec(text);
  if (!number) return;
  const label=number[1].replace(/\s/g,'').replaceAll('．','.');
  const space=row.parts.length>1?row.parts[1].x-row.parts[0].r:0;
  const minor=!prominent && short && row.x-left>dx*.7 && gap>1.25 && space>dx*.4 && /^\d+[.．]/.test(number[0]);
  if (!(minor || prominent || space>dx*.65 || gap>1.6 && (label.includes('.') || /\s/.test(number[0])))) return;
  const role=minor || /^\d+\.\d+\.\d/.test(label)?'minorheading' as const:label.includes('.')?'subheading' as const:undefined;
  return {text:`${label}${minor?'.':''} ${text.slice(number[0].length)}`,role};
}

// 仅人名、关键词等并列项目保留一个字左右的实空间，正文仍消除字库人为拉开的字距。
export function journalList(row:Row,dx:number) {
  const groups:string[]=[];
  let text='';
  for (const [i,p] of row.parts.entries()) {
    if (i && p.x-row.parts[i-1].r>dx*.74) {groups.push(text);text='';}
    text+=p.s;
  }
  groups.push(text);
  if (groups.length>1 && groups.every(s=>/^[\p{Script=Han}：:·]+$/u.test(s))) return groups.join('　').replace(/\s*[:：]\s*/,'：');
}

/** 带点序号既可能是三级小节，也可能是跨页文献。需有文献标题或连续编号和出版信息。 */
export function journalReferences(rows:Row[],dx:number) {
  const result=new Set<Row>(),values=rows.map(compact);
  const ids=values.map(s=>Number(/^(\d{1,4})[.．](?=\p{L})/u.exec(s)?.[1]));
  let section=false;
  for (const [i,row] of rows.entries()) {
    const prev=rows[i-1];
    if (references.test(values[i])) {section=true;continue;}
    if (prev && (row.e>prev.e*1.16 || row.y-prev.y>prev.e*2.7)) section=false;
    if (!ids[i]) continue;
    if (!section) {
      const distance=ids.slice(i+1,i+5).indexOf(ids[i]+1);
      if (distance<0) continue;
      const next=i+1+distance;
      if (Math.abs(rows[next].x-row.x)>dx || !/[《》]|\b(?:vol\.|pp\.)|[,，](?:19|20)\d{2}/i.test(values.slice(i,next+1).join(''))) continue;
      section=true;
    }
    result.add(row);
  }
  return result;
}

// 字母和单层脚标都有可读字形、彼此紧邻且基线明确时可直接排成正文数学。
// 缺码重音、复合上下标和横线保留原式，PDF 内容按纯文本处理。
export function journalScript(group:Atom[],dx:number) {
  const [base,...script]=group;
  if (!base || base.math && /(?:CMMI|CMEX|CMSY|MS[AB]M)/i.test(base.face) || !/^[A-Za-zΑ-Ωα-ω]$/.test(base.s) || !script.length || script.length>6 ||
      !script.every((p,i)=>p.e<base.e*.79 && p.e>=base.e*.42 && Math.abs(p.y-script[0].y)<base.e*.1 &&
        Math.abs(p.x-group[i].r)<dx*.28 && /^[A-Za-zΑ-Ωα-ω0-9+−-]{1,5}$/.test(p.s))) return;
  const offset=(script[0].y-base.y)/base.e;
  const tag=offset>.15 && offset<.48?'msub':offset<-.24 && offset>-.72?'msup':undefined;
  if (!tag) return;
  const letters=script.map(p=>p.s).join('').replace(/-/g,'−');
  const suffix=Array.from(letters,s=>/\d/.test(s)?`<mn>${s}</mn>`:/[+−]/.test(s)?`<mo>${s}</mo>`:`<mi>${s}</mi>`).join('');
  return `<math xmlns="http://www.w3.org/1998/Math/MathML"><${tag}><mi>${base.s}</mi><mrow>${suffix}</mrow></${tag}></math>`;
}

export function journalLine(text:string) {
  return text.replace(/[Ａ-Ｚａ-ｚ０-９]/g,c=>c.normalize('NFKC'))
    .replace(/(\d\.)\s+(?=\d)/g,'$1')
    .replace(/([a-z\d])\s*_\s*(?=[a-z\d])/gi,'$1_')
    .replace(/\s+(?=[，。！？：；、）》”])/g,'')
    .replace(/([\p{Script=Han}，。！？：；、（“])\s+(?=[\p{Script=Han}，。！？：；、）”])/gu,'$1');
}

// 公式里的函数名可能包含多段直立文字，式号也可能来自三个独立字串。
// 只认栏末式号和数学结构，不依赖函数词典，不把中文句中的编号引用提升成公式。
export function journalMath(rows:Row[],em:number,dx:number,prose:Set<Row>,math:Set<Row>,tags:Row[]) {
  const edge=Math.max(...rows.map(r=>r.r));
  const formula=/[=＝≤≥≈≠∑∫∏]/;
  const values=rows.map(compact);
  tags.length=0;
  for (const [i,r] of rows.entries()) {
    const s=values[i];
    if (han.test(s) || r.e>=em*.8 && /^\d[\d(),.:;\-–/]*[.:。]$/.test(s) && (s.includes(':') || /[.,]\d{2}/.test(s))) {
      math.delete(r); prose.add(r);
      continue;
    }
    if (r.e<em*.76) continue;
    const tag=/[（(]\d{1,4}(?:[.\-]\d+)*[a-z]?[）)]$/i.exec(s);
    const numbered=tag && r.r>=edge-dx*2 && (formula.test(s) ||
      /[a-zα-ω][(（]/i.test(s.slice(0,tag.index)) && r.parts.some(p=>p.math) ||
      !tag.index && rows.slice(Math.max(0,i-5),i+6).some(q=>Math.abs(q.y-r.y)<em && q.parts.some(p=>formula.test(p.s) && !han.test(p.s))));
    if (numbered) tags.push(r);
    if (numbered || formula.test(s) && /\p{L}[（(].*[）)]/u.test(s) && !/[.!?;:]$/.test(s) && !/\b[a-z]{3,} [a-z]{3,}\b/.test(r.parts.map(p=>p.s).join(' '))) {
      math.add(r); prose.delete(r);
    }
  }
}

// 中文期刊对英文网址也会拉开字距。只处理参考文献末尾明确的 URL，不生成链接，不合并原段或句号。
export function journalReference(b:FlowBlock) {
  if (b.runs.some(r=>r.expressions?.length)) return;
  const text=b.runs.map(r=>r.original).join('');
  const match=/\bhttps?:\s*\/\s*\/[\w./?=&%~+#: -]+$/i.exec(text);
  if (!match) return;
  let offset=0;
  for (const r of b.runs) {
    const at=match.index-offset;
    offset+=r.original.length;
    if (at<0) r.join=true;
    const from=Math.max(0,at);
    r.original=r.original.slice(0,from).replace(/(\d) *- *(?=\d)/g,'$1-')+r.original.slice(from).replace(/\s/g,'');
  }
}

// 左栏最后一条文献可在右栏续排。要求下一个文献号连续，且续行保持悬挂缩进。
export function journalNotes(blocks:FlowBlock[],continuation:number,previous?:FlowBlock) {
  const keywords=blocks.findIndex(b=>b.role==='keywords' && han.test(b.runs[0].original));
  const second=blocks.findIndex((b,i)=>i>keywords && b.role==='keywords' && /^key\s*words?/i.test(b.runs[0].original));
  const translated=keywords>=0 && second>keywords && blocks.slice(keywords+1,second).some(b=>b.role==='abstract');
  for (const [i,b] of blocks.entries()) {
    if (b.box[1]+b.box[3]*.5>=continuation || translated && i>keywords && i<=second) {
      if (b.kind==='reference' || b.kind==='heading' || b.kind==='title') b.kind='body';
      b.role='metadata';
    }
  }
  if (previous?.kind!=='reference' || blocks[0]?.kind!=='body' || previous.role!==blocks[0].role) return;
  const i=blocks.findIndex(b=>b.kind!=='body'),next=blocks[i];
  const index=(b:FlowBlock)=>Number(/^[\[［]\s*(\d+)/.exec(b.runs[0].original)?.[1]);
  if (next?.kind!=='reference' || index(next)!==index(previous)+1 ||
      !blocks.slice(0,i).every(b=>b.box[0]>next.box[0] && b.box[1]<next.box[1])) return;
  return blocks.splice(0,i).flatMap(b=>b.runs);
}

