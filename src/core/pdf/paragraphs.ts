import type { BackgroundInk, PdfPage } from './document';
import { pathPaint, textPaint, type TextPiece } from './geometry';
import type { FlowBlock, FlowRun, InlineExpression } from './flowTypes';
import { articlePage, articleVersion, type ArticleVersion } from './article';
import { mathProse } from './mathProse';
import { sourceRows } from './articleMath';
import { endX, endY, union } from './articleLayout';
import { flowGap } from './flowBase';
import { journalPage } from './articleJournal';
import { originalSheet, intersects } from './sheetGeometry';
import { privateParts } from './sheetTypes';
import type { PdfMark } from './types';

// 原文、译稿、精读和导出共享同一段落边界。模型只见短编号和文字，不指定字位或裁剪区。
export interface Paragraph {
  key:string; id:string; block:string; kind:FlowBlock['kind']; runs:FlowRun[];
  source:string; formulas:InlineExpression[]; box:number[]; em:number; bold:boolean;
  clear:number[][]; hidden:boolean;
  /** 已扣除上下独立式及脚注的排字区，原字形清除区由 clear 单独决定。 */
  frame:number[];
  /** 绕图时只能在原行内排字。旧稿若已将图两侧不同栏合并，不猜测分句。 */
  wrapped?:boolean; crossed?:boolean;
}
const cache=new WeakMap<PdfPage,Map<ArticleVersion,Map<string,Paragraph>>>();
const isText=(s:string)=>/[a-z]{3}/i.test(s);
const keyOf=(s:string)=>{
  let key=2166136261;
  for (let i=0;i<s.length;i++) key=Math.imul(key^s.charCodeAt(i),16777619);
  return (key>>>0).toString(36);
};

// 只替换有实际原文的段落，按坐标和文字共同匹配旧稿。
function paragraph(page:PdfPage,b:FlowBlock,runs:FlowRun[],index:number,hidden:Set<FlowRun>):Paragraph|undefined {
  const block=runs[0].block;
  let source='',box:number[]|undefined,em=0,bold=0;
  const formulas:InlineExpression[]=[],clear:number[][]=[];
  for (const run of runs) {
    const row=sourceRows.get(run);
    if (!row || !run.box || !row.e || !row.parts.length) return;
    const primary=row.parts.reduce((a,p)=>p.r-p.x>a.r-a.x?p:a);
    const size=primary.e;
    em+=size;
    if (primary.bold) bold++;
    const pad=size*page.height/page.width*.11;
    const left=Math.max(0,row.x-pad),right=Math.min(100,row.r+pad);
    const top=Math.max(0,Math.min(row.y-size*.81,...row.parts.map(p=>p.matrix?.[1] ?? p.y-p.e*(p.s==='√'?.13:.77))));
    const bottom=Math.min(100,Math.max(row.y+size*.24,...row.parts.map(p=>p.matrix?endY(p.matrix):p.y+p.e*.23)));
    if (right<=left || bottom<=top) return;
    const area=[left,top,right-left,bottom-top];
    clear.push(area);box=box?union(box,area):area;
    source+=flowGap(source,run.original,run.join || /[A-Za-z]-$/.test(source) && /^\d/.test(run.original));
    let from=0;
    for (const e of run.expressions ?? []) {
      if (e.originalAt<from || !run.original.startsWith(e.text,e.originalAt)) return;
      // 正常字号的数字和百分比直接排字，其他数学片段使用原式占位符。
      if (/^\d+(?:[.,]\d+)*%?$/.test(e.text) && (e.heightEm ?? 1)<1.25 && e.box[3]>=size*.95) continue;
      source+=run.original.slice(from,e.originalAt)+`{{${formulas.push(e)}}}`;
      from=e.originalAt+e.text.length;
    }
    source+=run.original.slice(from);
  }
  em/=runs.length;
  if (!box || !isText(source) || !block || !Number.isFinite(em) || em<.2 || box[2]<=0 || source.length>20000 || formulas.length>160) return;
  const signature=runs.map(r=>[r.original,r.box!.map(x=>Math.round(x*100)),r.expressions?.map(e=>e.originalAt)]);
  return {block,key:keyOf(JSON.stringify(signature)),id:`${block}q${index}`,kind:b.kind,runs,source,formulas,box,clear,em,
    bold:b.kind==='heading' || b.kind==='title' || bold>runs.length/2,hidden:runs.some(r=>hidden.has(r)),frame:box};
}

// 原式裁片含少量边缘留白，中文排字时为相邻公式和脚注留出这部分空间。
function restrict(p:Paragraph,obstacles:number[][],images:Set<number[]>) {
  const [x,y,w,h]=p.box,mid=y+h/2;
  let top=y,bottom=y+h;
  for (const b of obstacles) {
    if (b[0]>=x+w || endX(b)<=x) continue;
    if (images.has(b) && intersects(b,p.box,p.em*.2)) {
      // 外框可能包含插图，但实际墨迹在它旁边。清底和换行都只用避开插图的原行。
      if (p.clear.every(line=>!intersects(line,b,0))) {p.wrapped=true;continue;}
      if (p.clear.some(line=>intersects(line,b,p.em*.25) && line[0]<b[0]-p.em && endX(line)>endX(b)+p.em)) p.crossed=true;
    }
    if (endY(b)<=mid) top=Math.max(top,endY(b)+p.em*.07);
    else if (b[1]>=mid) bottom=Math.min(bottom,b[1]-p.em*.07);
    else bottom=top;
  }
  p.frame=[x,top,w,Math.max(0,bottom-top)];
}

// 公式前的单行引语、换栏后的半句经常只占栏宽的一小部分。至少有两行正文
// 证实同一栏边，才允许向右使用同行空白；不移动起点，也不扩大原文清除区。
function lineSpace(page:PdfPage,groups:Paragraph[],obstacles:number[][]) {
  const lines=groups.filter(p=>p.kind==='body' && p.clear.length>=2 && !p.crossed).flatMap(p=>p.clear);
  if (lines.length<2) return;
  const guards=[...obstacles,...page.displayMath ?? [],...page.images ?? [],...page.forms ?? [],...page.paths ?? [],...groups.map(p=>p.frame)];
  const fx=100/page.width,fy=100/page.height;
  for (const b of page.blocks) for (const l of b.lines) {
    if (!l.pieces?.length || l.pieces.some(q=>!q.horizontal)) guards.push(l.box);
    else for (const q of l.pieces) guards.push([q.x*fx,(q.y-q.em*.85)*fy,q.advance*fx,q.em*1.1*fy]);
  }
  if (guards.length>12000) return;
  for (const p of groups) {
    if (p.kind!=='body' || p.clear.length!==1 || p.bold || p.formulas.length || p.frame[3]<=0) continue;
    const [x,y,w,h]=p.frame,dx=p.em*page.height/page.width;
    const edges=lines.filter(b=>Math.abs(b[0]-x)<dx*.45 && Math.abs(y-b[1])<p.em*16 && b[2]>dx*12)
      .map(endX).sort((a,b)=>a-b);
    const edge=edges.find((r,i)=>edges[i+1]-r<dx*.65);
    if (!edge || edge<x+w+dx) continue;
    let right=edge;
    for (const b of guards) {
      if (b[1]>=y+h+p.em*.08 || endY(b)<=y-p.em*.08 || endX(b)<=x+w || b[0]>=right+dx*.25) continue;
      right=Math.min(right,b[0]-dx*.25);
    }
    if (right>x+w+dx) p.frame[2]=right-x;
  }
}

// 只有确实落版的正文才从底板消失。紧邻或重叠的脚注、独立式等仍由原件指令绘制。
export function backgroundInk(page:PdfPage,placed:Paragraph[]):BackgroundInk {
  const keepText=new Set<number>(),hidePaths=new Set<number>(),removed=new Set<number>(),used=new Set<TextPiece>();
  for (const p of placed) {
    for (const run of p.runs) for (const a of sourceRows.get(run)!.parts) if (a.piece) {
      used.add(a.piece);
      for (const n of textPaint.get(a.piece) ?? []) removed.add(n);
    }
    for (const {box} of p.formulas) for (const line of page.paths ?? []) {
      // 只随原式移走框内的分数线和根号横线，不改纸面底色、表格线或脚注分隔线。
      if (line[3]>.1 || line[2]<=0 || line[0]<box[0] || endX(line)>endX(box) || line[1]<=box[1] || endY(line)>=endY(box)) continue;
      const n=pathPaint.get(line);
      if (n) hidePaths.add(n);
    }
  }
  for (const b of page.blocks) for (const l of b.lines) for (const piece of l.pieces ?? []) {
    if (!used.has(piece)) for (const n of textPaint.get(piece) ?? []) if (!removed.has(n)) keepText.add(n);
  }
  return {keepText,hidePaths};
}

function buildParagraphs(data:PdfPage,version:ArticleVersion=articleVersion) {
  const page=originalSheet(data),store=cache.get(page) ?? new Map<ArticleVersion,Map<string,Paragraph>>();
  const prior=store.get(version);
  if (prior) return prior;
  const result=new Map<string,Paragraph>();store.set(version,result);cache.set(page,store);
  const blocks=page.blocks;
  if (!blocks.length || blocks.length>1400 || blocks.some(b=>!b.lines.length || b.lines.some(l=>!l.pieces?.length)) || journalPage(page)) return result;
  const lines=blocks.flatMap(b=>b.lines);
  if (lines.length>1400 || !lines.some(l=>l.glyphs?.length) || lines.reduce((n,l)=>n+l.pieces!.length,0)>12000) return result;
  // 干净的逐句层与独立表格仍走原路径。只有存在连续论文正文和分栏/错行/数学结构才需要重建。
  const long=lines.filter(l=>l.box[2]>19 && /[a-z]{3,} [a-z]{2,} [a-z]{2,}/i.test(l.text));
  const split=long.some(l=>l.box[0]<28 && endX(l.box)<51) && long.some(l=>l.box[0]>43 && endX(l.box)>63);
  const rules=page.paths?.filter(([,y,w,h])=>y<18 && w>55 && h<.22) ?? [];
  const header=rules.some(([,y])=>y<10 && blocks.some(b=>b.text.length>12 && b.lines.length===1 && endY(b.box)<=y+.15 && y-endY(b.box)<1.3));
  const fragmented=blocks.filter(b=>b.math?.length && b.text.includes('\t'));
  const folio=blocks.some(b=>b.box[1]<5 && b.box[2]>55 && /[a-z]{3,} [a-z]{2,}.*\s\d{1,5}$/i.test(b.text));
  const columns=split && long.length>=16 && (rules.length || folio);
  const plates=page.forms?.some(b=>b[2]>55 && b[3]>5) && long.length>=8 && fragmented.length>=4;
  const rebuild=header || columns || plates || long.length>=32 && fragmented.length>=3 ||
    long.length>=4 && fragmented.length>=4 && mathProse(page).size;
  // 并排图题常共用旧段号。正文仍需完整、图题确实串行时才按独立自然段处理；
  // 另有表格时保留逐格翻译路径，按实测字间隙分开同一行的图题。
  if (!rebuild && (version<6 || (page.forms?.length ?? 0)+(page.images?.length ?? 0)<2 ||
      !lines.some(l=>l.box[2]>40 && (l.pieces?.length ?? 0)>1 && /(?:fig|图)/i.test(l.text)))) return result;
  const article=articlePage(page,version);
  if (!rebuild) {
    const labels=article.filter((b,i)=>b.kind==='caption' && article[i-1]?.structure==='panel');
    if (article.some(b=>b.kind==='table') || !lines.some(l=>labels.filter(c=>intersects(c.box,l.box,.2)).length>1)) return result;
  }
  const all=article.flatMap(b=>b.runs),hidden=privateParts(all,r=>r.original);
  const seen=new Set<string>();
  for (const b of article) {
    if (!b.runs.length || b.crop || b.byline || b.role==='metadata' || b.kind==='formula' || b.kind==='table' || b.kind==='image') continue;
    // 署名、邮箱、链接、孤立式号都保留原件。断栏和脚注的排字框限于本栏。
    const text=b.runs.map(r=>r.original).join(' ');
    if (/\S+@\S+/.test(text) || /\{\{\d+\}\}/.test(text) || page.page===1 && b.box[1]<25 && b.runs.length===1 && (b.runs[0].expressions?.length ?? 0)>=3 && !/[.?!]$/.test(text)) continue;
    let start=0;
    for (let i=1;i<=b.runs.length;i++) {
      const last=b.runs[i-1],next=b.runs[i];
      if (next && last.box && next.box && next.box[1]>last.box[1]+.2 && next.box[0]<endX(last.box) && last.box[0]<endX(next.box) &&
          hidden.has(last)===hidden.has(next) && next.box[1]-endY(last.box)<last.box[3]*1.1) continue;
      const p=paragraph(page,b,b.runs.slice(start,i),result.size+1,hidden);start=i;
      if (!p) continue;
      if (seen.has(p.key)) {result.clear();return result;}
      seen.add(p.key);result.set(p.key,p);
    }
  }
  if (!result.size || result.size>240 || ![...result.values()].some(p=>p.runs.length>=2 && p.source.length>65)) result.clear();
  if (result.size) {
    const obstacles=article.filter(b=>b.crop).map(b=>b.kind==='formula'?b.crop!:b.box);
    for (const b of article) if (b.role==='footnote' && b.runs.some(r=>hidden.has(r))) {
      obstacles.push(b.box);
      for (const line of page.paths ?? []) if (line[3]<.2 && line[0]<=b.box[0] && endX(line)>b.box[0] &&
          line[1]<b.box[1] && b.box[1]-line[1]<2) obstacles.push(line);
    }
    const groups=[...result.values()].filter(p=>!p.hidden);
    const images=new Set(article.filter(b=>b.kind==='image' && b.crop).map(b=>b.box));
    for (const p of groups) restrict(p,obstacles,images);
    // 旧稿的一行可能横跨两张图题。旧键用于查找和去重，清底和排字按当前分栏核对。
    if (version<articleVersion && (page.forms?.length || page.paths?.length || page.images?.length)) {
      const current=articlePage(page);
      const labels=current.filter((b,i)=>b.kind==='caption' && current[i-1]?.structure==='panel');
      const grids=current.filter(b=>b.structure==='grid');
      for (const p of groups) if (p.clear.some(line=>labels.filter(b=>intersects(b.box,line,p.em*.25)).length>1 ||
        grids.some(b=>intersects(b.box,line,p.em*.25)))) p.crossed=true;
    }
    // 对相邻段仅在上下标造成的微小重叠处分摊空间，不移动原字形清除区。
    // 按原页顺序一次确定两侧边界，消除翻译完成顺序对可用空间的影响。
    groups.sort((a,b)=>a.box[1]-b.box[1]);
    for (const [i,a] of groups.entries()) for (let j=i+1;j<groups.length;j++) {
      const b=groups[j];
      if (b.box[1]>=endY(a.box)) break;
      if (!intersects(a.frame,b.frame)) continue;
      const overlap=endY(a.frame)-b.frame[1];
      if (overlap>Math.min(a.em,b.em)*.35) continue;
      const trim=overlap/2+.02;
      a.frame[3]-=trim;b.frame[1]+=trim;b.frame[3]-=trim;
    }
    lineSpace(page,groups,obstacles);
  }
  return result;
}

type Anchor=Pick<PdfMark,'paragraph'|'block'>;
// 字形校正可能改变行内式原文和段落键。只有新版定位失败且整页旧稿均能精确复现时，
// 才沿用旧分段继续翻译，不根据相似度猜位置，也不把已译段作为新段再次发出。
export function paragraphVersion(data:PdfPage,saved:Anchor[]):ArticleVersion {
  for (const version of [articleVersion,5,4,3] as const) {
    const groups=buildParagraphs(data,version);
    if (saved.every(m=>!m.paragraph || groups.get(m.paragraph)?.block===m.block)) return version;
  }
  return articleVersion;
}
export function paragraphs(data:PdfPage,saved:Anchor[]=[]) {
  return buildParagraphs(data,saved.length?paragraphVersion(data,saved):articleVersion);
}
export function paragraphFor(page:PdfPage,m:Anchor) {
  const p=m.paragraph ? paragraphs(page,[m]).get(m.paragraph):undefined;
  return p && p.block===m.block?p:undefined;
}
export function paragraphText(p:Paragraph,text:string) {
  return text.replace(/\{\{(\d+)\}\}/g,(s,n)=>p.formulas[+n-1]?.text ?? s);
}
// 分批时沿用原编号。每个公式在本段中恰好出现一次，段内顺序可调。
export function sameFormulas(source:string,value:string) {
  const marker=/\{\{[1-9]\d*\}\}/g;
  if (/[{}\r\n\t]/.test(value.replace(marker,''))) return false;
  const codes=source.match(marker) ?? [],expected=new Set(codes);
  if (codes.length!==expected.size) return false;
  for (const code of value.match(marker) ?? []) if (!expected.delete(code)) return false;
  return !expected.size;
}
export function matchesParagraph(p:Paragraph,value:string) {
  return sameFormulas(p.source,value);
}

// 按段号、原文和相交的行框逐行匹配。单栏重排后失配的译段另列为附加项。
export function pairParagraphs(data:PdfPage,article:FlowBlock[],items:PdfMark[]) {
  const runs=article.filter(b=>!b.crop && b.kind!=='table' && b.role!=='metadata').flatMap(b=>b.runs);
  function matches(run:FlowRun|undefined,old:FlowRun) {
    return run && run.translation===undefined && run.block===old.block && run.original===old.original && run.box && intersects(run.box,old.box!);
  }
  for (const m of items) {
    const p=paragraphFor(data,m),value=m.translation!;
    const start=p?runs.findIndex(r=>matches(r,p.runs[0])):-1;
    if (!p || p.crossed || start<0 || !matchesParagraph(p,value) || !p.runs.every((r,i)=>matches(runs[start+i],r))) {
      article.push({kind:'extra',page:data.page,box:p?.box ?? [0,0,100,100],runs:[{page:data.page,block:m.block!,original:'',
        translation:p?paragraphText(p,value):value,mark:m}]});continue;
    }
    const first=runs[start];
    first.mark=m;first.translation=paragraphText(p,value);
    let delta=0;
    const shifted=Array.from(value.matchAll(/\{\{(\d+)\}\}/g),match=>{
      const e=p.formulas[Number(match[1])-1],translatedAt=match.index+delta;
      delta+=e.text.length-match[0].length;
      return {...e,translatedAt,originalAt:-1};
    });
    first.expressions=[...first.expressions ?? [],...shifted];
    for (let i=1;i<p.runs.length;i++) runs[start+i].translation='';
  }
}
