import { articlePage, type ArticleVersion } from './article';
import { gridTables,parallelTables } from './articleGrid';
import { contains, inside, rowsOf, textAtoms } from './articleLayout';
import type { PdfPage } from './document';
import type { FlowBlock, FlowRun, InlineExpression } from './flowTypes';
import { padded, union } from './flowMath';
import { texIssue, formulaNumber, mathEvidence, transcribe, transcriptionIssue } from './refineMath';

const kinds=['title','heading','subheading','minorheading','body','byline','abstract','keywords','caption','reference','metadata','footnote','table','image','algorithm','formula'] as const;
type Kind=typeof kinds[number];
const names:Record<Kind,string>={title:'篇名',heading:'一级标题',subheading:'二级标题',minorheading:'三级标题',body:'正文',
  byline:'署名',abstract:'摘要',keywords:'关键词',caption:'题注',reference:'文献',footnote:'脚注',metadata:'页边信息',
  image:'插图',table:'表格',algorithm:'算法框',formula:'公式'};
export function kindName(kind:unknown) {
  return typeof kind==='string' && Object.hasOwn(names,kind)?names[kind as Kind]:undefined;
}
interface Group { ids:number[]; kind:Kind; tex?:string; number?:string }
interface InlineEdit { id:number; tex:string }
export interface PageEdits {
  page:number;
  edits:Group[];
  order?:number[];
  inline?:InlineEdit[];
}
export type Refinement=ReadonlyMap<number,PageEdits>;
// 候选行版本由本机读取旧库时标记。新排版和空校对记录使用当前版。
export const legacyEdits=new WeakMap<PageEdits,ArticleVersion>();
export function hasChanges(patch?:PageEdits) {
  return !!(patch?.edits.length || patch?.order || patch?.inline?.length);
}
const maxRows=1200;
const maxInline=240;
export const invalid='本页排版建议未通过核对，已保留原排版。';
export class LayoutIssue extends Error {
  constructor(readonly reason:string) {super(invalid);}
}
// 定位已核实但转写未通过时保留原式，单独区分页码和行号失配的情况。
export class FormulaIssue extends LayoutIssue {
  constructor(reason:string) {super(`${reason}，保留原式`);}
}
function check(value:unknown,reason='建议与本页的原文位置或图表范围冲突'):asserts value {
  if (!value) throw new LayoutIssue(reason);
}
function fields(obj:unknown,keys:string[]) {
  check(obj && typeof obj==='object' && !Array.isArray(obj) && Object.keys(obj).every(k=>keys.includes(k)),
    '回复结构有误或含多余字段');
}
const idOk=(id:unknown):id is number=>typeof id==='number' && Number.isInteger(id) && id>0 && id<=maxRows;
function unique(ids:unknown):asserts ids is number[] {
  check(Array.isArray(ids) && ids.length>0 && ids.length<=maxRows,'缺少有效行号或编号过多');
  check(new Set(ids).size===ids.length,'同一组建议重复使用行号');
  for (const id of ids) check(idOk(id),'行号无效或超出范围'); // 逐项检查持久化数组，空位也参与校验。
}

const validNumber=(v:unknown)=>typeof v==='string' && /^(?:[A-Z]\.)?\d{1,4}(?:[.-]\d{1,3})?[a-z]?$/i.test(v);
interface ProposedGroup { ids?:unknown; kind?:unknown; tex?:string; number?:string }
interface ProposedInline { id?:unknown; tex:string }
interface LayoutDraft { page:number; edits:ProposedGroup[]; order?:number[]; inline?:ProposedInline[] }
function verifyGroup(e:ProposedGroup):asserts e is Group {
  check(e && kindName(e.kind),'段落类别无效');unique(e.ids);
}

// 资源、宏定义和嵌套字段不属于排版协议。缺式、误填数值和语法问题可留到单式核对。
function checkFormula(tex:unknown,individual:boolean,name:string,id:unknown) {
  const reason=texIssue(tex);
  if (!reason || individual && (tex==null || typeof tex==='number')) return;
  if (individual && typeof tex==='string' && !/<\/?[a-z][^<>]*>|:\/\/|\\(?:html\w*|href|url|includegraphics|def|gdef|edef|xdef|let|newcommand|renewcommand|providecommand|rule|style|class|cssId)\b/i.test(tex)) return;
  check(false,`${name} ${idOk(id)?id:''}：${reason}`);
}

// 先核对整页边界和权限，字段及公式授权检查覆盖全部分组，包括后续丢弃的组。
function verifyLayoutFields(value:unknown,page:number,vision:boolean,individual=false):asserts value is LayoutDraft {
  fields(value,['page','edits','inline','order']);
  const p=value as LayoutDraft;
  check(Number.isSafeInteger(page) && page>0 && p.page===page,
    Number.isSafeInteger(p.page)?`回复页码为第 ${p.page} 页，当前是第 ${page} 页`:'回复中缺少有效页码');
  check(Array.isArray(p.edits) && p.edits.length<=maxRows,'修改列表格式有误或建议条数超限');
  if (p.order!==undefined) unique(p.order);
  let total=0;
  for (const e of p.edits) {
    if (individual && e==null) continue;
    fields(e,['ids','kind','tex','number']);
    if (Array.isArray(e.ids)) {total+=e.ids.length;check(total<=maxRows);}
    if (e.number!==undefined) check(e.tex!==undefined && (individual || validNumber(e.number)),'式号格式错误或缺少对应公式');
    if (e.tex!==undefined) {
      check(vision && e.kind==='formula',vision?'转写内容应归入公式':'纯文字模式只校对结构，公式保留原样');
      checkFormula(e.tex,individual,'版面行',Array.isArray(e.ids)?e.ids[0]:undefined);
    }
  }
  if (p.inline!==undefined) {
    check(vision && Array.isArray(p.inline) && p.inline.length<=maxInline,vision?'行内公式列表格式错误或数量超限':'纯文字模式只校对结构，行内公式保留原样');
    for (const e of p.inline) {
      if (individual && e==null) continue;
      fields(e,['id','tex']);
      checkFormula(e.tex,individual,'行内式',e.id);
    }
  }
}

// 外部回复和持久化数据走同一个封闭协议。缓存只有页内序号、类别和经核对的 TeX。
export function verifyEdits(value:unknown,page:number,vision=true):asserts value is PageEdits {
  verifyLayoutFields(value,page,vision);
  const used:number[]=[];
  for (const e of value.edits) {
    verifyGroup(e);
    used.push(...e.ids);
  }
  check(new Set(used).size===used.length,'多组建议引用了同一行');
  if (value.inline?.length) {
    const ids=value.inline.map(e=>e.id);
    unique(ids);check(ids.every(id=>id<=maxInline));
  }
}

interface Row { id:number; parent:FlowBlock; runs:FlowRun[]; box:number[] }
const isNote=(b:FlowBlock)=>b.role==='metadata' || b.role==='footnote';
function role(b:FlowBlock) { return b.byline?'byline':b.role==='translatedTitle'?'body':b.role ?? b.kind; }
function rowText(row:Row) {return row.runs.map(r=>r.original).join(' ');}
const rounded=(box:number[])=>box.map(v=>Math.round(v*10)/10);

// 按版面行而不是旧段号分配索引。图、表、已有独立式作为整体，防止图内文字被重复抽出。
function candidates(blocks:FlowBlock[]) {
  const rows:Row[]=[],inline:InlineExpression[]=[];
  for (const parent of blocks) {
    if (parent.crop || parent.kind==='table' || !parent.runs.length) {
      rows.push({id:rows.length+1,parent,runs:parent.runs,box:parent.crop ?? parent.box});
    } else for (const run of parent.runs) {
      rows.push({id:rows.length+1,parent,runs:[run],box:run.box ?? parent.box});
      for (const e of run.expressions ?? []) if (!e.typeset && !e.mathml && inline.length<maxInline) inline.push(e);
    }
  }
  return {rows,inline};
}

// 无框数表有时把系数和括号内的统计量识别成独立式。只给纯数字多列碎片
// 第二次归表的机会；恢复范围取原始字框而非数学裁片，后者可能已被上下行截短。
function numericFragment(row:Row) {
  if (row.parent.kind!=='formula' || row.parent.typeset || row.parent.mathml) return false;
  const text=rowText(row);
  return /^[\s\d.,，．()（）−－+*＊%\-]+$/.test(text) && (text.match(/\d[.．]\s*\d/g)?.length ?? 0)>=2;
}
type GetAtoms=()=>ReturnType<typeof textAtoms>;
function numericTable(data:PdfPage,group:Row[],atoms:GetAtoms) {
  check(group.length>=2 && group.every(r=>r.parent.kind==='body' && !r.parent.role && !r.parent.byline && rowText(r).length<80 ||
    r.parent.kind==='table' && !r.parent.role || numericFragment(r)));
  const box=group.map(r=>numericFragment(r)?union(r.box,r.parent.box):r.box).reduce(union);
  const {parts,em,dx}=atoms();
  const grid=gridTables(data.paths ?? [],parts,em).find(t=>contains(t.box,box,.5));
  if (grid) return grid.box;
  const lines=rowsOf(mathEvidence(parts,box).filter(p=>/\d[.．]\s*\d/.test(p.s)),em);
  // 不依赖模型提供的数值或坐标。至少两排印刷数字在两个不同列位上重复出现。
  const columns=lines.filter(r=>r.parts.length>=2 && r.r-r.x>dx*4);
  check(columns.some((r,i)=>columns.slice(i+1,i+6).some(q=>{
    if (q.y-r.y<em*.65 || q.y-r.y>em*5) return false;
    const hits=r.parts.filter(a=>q.parts.some(b=>Math.abs(a.x-b.x)<dx || Math.abs(a.r-b.r)<dx));
    return hits.length>=2 && hits.at(-1)!.x-hits[0].x>dx*2;
  })));
  return box;
}

function combine(data:PdfPage,group:Row[],edit:Group|undefined,rows:Row[],atoms:GetAtoms):FlowBlock {
  const parent=group[0].parent;
  if (!edit && group.length===1 && group[0].runs===parent.runs) return {...parent};
  const recovery=edit?.kind==='table' && group.some(r=>r.parent.kind==='formula');
  const box=recovery?numericTable(data,group,atoms):group.map(r=>r.box).reduce(union);
  const runs=group.flatMap(r=>r.runs);
  // 拆分局部时，余下各行仍按原顺序归段；不继承标题/摘要开头之外的标记。
  if (!edit) {
    if (runs[0]!==parent.runs[0] && !isNote(parent)) return {kind:'body',page:data.page,runs,box};
    return {...parent,runs,box:runs.length===parent.runs.length?parent.box:box};
  }
  const {kind}=edit;
  check(!group.some(r=>r.parent.structure),'已核实的图表应保持原有类型，单独成块');
  check(kind!=='algorithm'); // 算法框只支持原样确认已有区域。
  const b:FlowBlock={kind:'body',page:data.page,box,runs};
  const text=runs.map(r=>r.original).join('');
  const plates=group.filter(r=>r.parent.crop || r.parent.kind==='table');
  if (kind==='image' || kind==='table' || kind==='formula') {
    if (group.length===1 && parent.kind===kind && (parent.crop || kind==='table')) return {...parent};
    if (group.length===1 && parent.crop && (kind==='table' || kind==='image') && (parent.kind==='table' || parent.kind==='image')) return {...parent,kind};
    check(plates.every(r=>!r.parent.typeset && !r.parent.mathml && r.parent.kind!=='scan' && !isNote(r.parent) &&
      ((kind==='formula')===(r.parent.kind==='formula') || recovery && numericFragment(r))));
    if (kind==='table') check(group.every(r=>r.parent.kind!=='caption' && !/^注\s*[:：]/.test(rowText(r))));
    check(box[2]>0 && box[3]>0 && box[2]<100 && box[3]<(kind==='formula'?27:80));
    if (kind==='formula') check(/[=≈≠≤≥∫∑∏√∞]/.test(text) && !/\p{Script=Han}{4}/u.test(text));
    else {
      const drawing=data.paths?.some(([x,y,w,h])=>inside(box,x+w/2,y+h/2,.4));
      const columns=group.filter(r=>/\t| {2,}|\d[.．]\d/.test(rowText(r))).length>=2;
      check(plates.length || group.length>=2 && (drawing || kind==='table' && columns));
    }
    // 不允许一个大框跨过未选中的正文、图或表。裁片仅由原件坐标生成。
    const own=new Set(group);
    for (const r of rows) if (!own.has(r)) {
      const [x,y,w,h]=r.box;
      check(!inside(box,x+w/2,y+h/2,0));
    }
    // 新圈定的区域可能包含多张表，按裁片保留，移除原单表的单元格和跨列信息。
    if (runs.some(r=>r.cells)) b.runs=runs.map(({cells,colSpan,...run})=>run);
    b.kind=kind;b.crop=padded(box,.1);
    if (kind==='formula') b.widthEm=b.crop[2]/atoms().dx;
    return b;
  }
  check(!plates.length && !!text.trim());
  if (kind==='heading' || kind==='subheading' || kind==='minorheading' || kind==='title') {
    check(text.length<=1200 && group.length<=12,'单个标题超过 12 行或 1200 个字符');
  }
  if (kind==='metadata' || kind==='footnote') check(group.every(r=>isNote(r.parent) || r.box[1]<18 || r.box[1]+r.box[3]>66 || rowText(r).length<65));
  switch (kind) {
    case 'subheading':case 'minorheading': b.kind='heading'; b.role=kind;break;
    case 'byline': b.byline=true;break;
    case 'abstract':case 'keywords':case 'metadata':case 'footnote': b.role=kind;break;
    default: b.kind=kind;
  }
  return b;
}

export function describePlan(data:PdfPage,blocks:FlowBlock[],vision:boolean,sample:(text:string)=>string) {
  const {rows,inline}=candidates(blocks);
  if (rows.length>maxRows) throw new Error('该页版面片段过多，已保留本地排版。');
  if (!rows.length || rows.every(r=>r.parent.kind==='scan') || !rows.some(r=>rowText(r).trim())) return;
  const atoms=rows.some(r=>r.parent.kind==='formula')?textAtoms(data).parts:[];
  // 网址、路径及参数可能跨行，先隐去完整地址再截断文本。
  const omit=new Set<FlowBlock>();
  for (const block of blocks) {
    const joined=block.runs.map(r=>r.original).join('').replace(/\s+/g,'');
    if (block.kind==='image' || block.kind==='table' || /:\/\/|[a-z]:\\|\\\\[^\\]+\\|\/(?:Users|home)\//i.test(joined)) omit.add(block);
  }
  const hidden=new Set([...omit].flatMap(b=>b.runs.flatMap(r=>r.expressions ?? [])));
  return {page:data.page,rows:rows.map(({id,parent,box},i)=>{
    const kind=role(parent),text=omit.has(parent)?'':sample(rowText(rows[i]));
    const row=[id,i && parent===rows[i-1].parent?'...':kind,...rounded(box),text];
    if (numericFragment(rows[i])) row.push('numeric');
    else if (kind==='formula' && !omit.has(parent)) row.push(parent.typeset || parent.mathml?'local':formulaNumber(mathEvidence(atoms,box)) ?? '');
    return row;
  }),...(vision && inline.length?{inline:inline.map((e,i)=>[i+1,...rounded(e.box),hidden.has(e)?'':sample(e.text)])}:{})};
}

// 单组预检和整页应用使用相同的原页候选、顺序及证据规则，不逐组重建整页。
function layoutContext(data:PdfPage,local:FlowBlock[],requested?:number[]) {
  const {rows,inline}=candidates(local);
  check(rows.length && rows.length<=maxRows);
  const order=requested ?? rows.map(r=>r.id);
  check(order.length===rows.length,`阅读顺序须覆盖本页全部 ${rows.length} 行，回复给出 ${order.length} 个编号`);
  check(order.every(i=>i<=rows.length),`阅读顺序中有编号超出本页的 ${rows.length} 行`);
  const positions=new Map(order.map((id,i)=>[id,i]));
  const captions=new Set<FlowBlock>();
  for (const r of rows) if (r.parent.structure==='panel') {
    const next=rows[r.id]?.parent;
    if (next?.kind!=='caption') continue;
    captions.add(next);
    const pos=positions.get(r.id)!;
    check(next.runs.every((_,i)=>order[pos+1+i]===r.id+1+i),'并排图须连同自己的题注一起移动');
  }
  function checkPosition(g:Group) {
    const start=positions.get(g.ids[0]);
    check(start!==undefined && g.ids.every(id=>positions.has(id)),`建议引用了本页 ${rows.length} 行以外的编号`);
    check(g.ids.every((id,i)=>order[start+i]===id),'要合并的行在阅读顺序中不相邻');
  }
  let cached:ReturnType<typeof textAtoms>|undefined;
  const atoms=()=>cached??=textAtoms(data);
  const evidence=(box:number[])=>mathEvidence(atoms().parts,box);
  function inlineFor(item:InlineEdit) {
    const e=inline[item.id-1];check(e,'本页没有对应编号的行内式');
    return {e,mathml:transcribe(data,evidence(e.box),e.box,item.tex,undefined,true)};
  }
  function blockFor(group:Row[],g?:Group) {
    // 类型和原行分组都相同时沿用本地结果，包括已排印的文字公式。
    const row=group[0],parent=row.parent;
    if (g && (g.kind==='algorithm' || group.some(r=>r.parent.role==='algorithm'))) {
      check(group.length===1 && parent.role==='algorithm' && (g.kind==='algorithm' || g.kind===parent.kind),'算法框应整块保留，与正文分开');
      return {b:{...parent},edit:undefined};
    }
    const unchanged=g && (g.kind===parent.kind && parent.crop || g.kind===role(parent)) &&
      group.every(r=>r.parent===parent) && (group.length===1 && row.runs===parent.runs ||
        group.length===parent.runs.length && group.every((r,i)=>r.runs[0]===parent.runs[i]));
    check(!g || unchanged || !group.some(r=>captions.has(r.parent)),'并排图的题注应独立成段，保留完整内容');
    const edit=unchanged && (!g.tex || parent.typeset || parent.mathml)?undefined:g;
    const b=combine(data,group,edit,rows,atoms);
    if (edit?.tex && !b.typeset && !b.mathml && b.crop) b.mathml=transcribe(data,evidence(b.crop),b.crop,edit.tex,edit.number);
    return {b,edit};
  }
  return {rows,order,checkPosition,blockFor,inlineFor};
}

export function reviewLayout(value:unknown,data:PdfPage,local:FlowBlock[],vision:boolean) {
  verifyLayoutFields(value,data.page,vision,true);
  const {rows,checkPosition,blockFor,inlineFor}=layoutContext(data,local,value.order);
  return {draft:value,group(g:ProposedGroup) {
    verifyGroup(g);checkPosition(g);
    const group=g.ids.map(id=>rows[id-1]);
    const reason=g.number!==undefined && !validNumber(g.number)?'式号格式与原件不符':g.tex!==undefined && texIssue(g.tex);
    if (reason) {
      if (group.length===1 && group[0].parent.kind==='formula') throw new FormulaIssue(reason);
      throw new LayoutIssue(reason);
    }
    const {b,edit}=blockFor(group,g);
    if (edit?.tex && !b.mathml) {
      const issue=transcriptionIssue(edit.tex);
      if (group.length===1 && group[0].parent.kind==='formula') throw new FormulaIssue(issue);
      throw new LayoutIssue(issue);
    }
    return g;
  },inline(item:ProposedInline) {
    check(idOk(item?.id),'行内式编号无效');
    const edit={id:item.id,tex:item.tex};
    const {mathml}=inlineFor(edit);
    if (!mathml) throw new FormulaIssue(transcriptionIssue(edit.tex,true));
    return edit;
  }};
}

// 单页重建时保留未列出的候选。重做时只有通过核对的公式才替换旧结果。
export function applyEdits(data:PdfPage,local:FlowBlock[],patch:PageEdits,strict=false) {
  verifyEdits(patch,data.page);
  const {rows,order,checkPosition,blockFor,inlineFor}=layoutContext(data,local,patch.order);
  const groups=new Map<number,Group>();
  for (const g of patch.edits) {
    checkPosition(g);
    for (const id of g.ids) groups.set(id,g);
  }
  const accepted:PageEdits={page:data.page,edits:[]};
  if (patch.order && order.some((id,i)=>id!==i+1)) accepted.order=order;
  const out:FlowBlock[]=[];
  const substitutions=new Map<InlineExpression,string>();
  let missed=0;
  for (const item of patch.inline ?? []) {
    const {e,mathml}=inlineFor(item);
    if (!mathml) {missed++;continue;}
    (accepted.inline??=[]).push(item);substitutions.set(e,mathml);
  }
  for (let i=0;i<order.length;) {
    const id=order[i++],row=rows[id-1],g=groups.get(id);
    const group=g?g.ids.map(n=>rows[n-1]):[row];
    if (g) i+=group.length-1;
    else while (i<order.length && order[i]===order[i-1]+1 && !groups.has(order[i]) && rows[order[i]-1].parent===row.parent) {
      group.push(rows[order[i++]-1]);
    }
    const {b,edit}=blockFor(group,g);
    if (edit?.tex && !b.mathml) missed++;
    if (edit) {
      if (!edit.tex || b.mathml) accepted.edits.push(edit);
      else if (group.length!==1 || row.parent.kind!=='formula') accepted.edits.push({kind:edit.kind,ids:edit.ids});
    }
    if (substitutions.size && !b.crop) b.runs=b.runs.map(r=>!r.expressions?r:{...r,expressions:r.expressions.map(e=>
      substitutions.has(e)?{...e,mathml:substitutions.get(e)}:e)});
    out.push(b);
  }
  check(out.some(b=>!isNote(b)) || local.every(isNote));
  check(!missed || !strict && hasChanges(accepted),'公式与原件的字形、编号或上下标不一致');
  return {blocks:[...out.filter(b=>!isNote(b)),...out.filter(isNote)],accepted,missed};
}

// 不重写旧缓存。新图表可能吸收了数十个旧候选；只迁移原文、类型和位置唯一相同的行。
function relocate(patch:PageEdits,prior:FlowBlock[],local:FlowBlock[]):PageEdits {
  const old=candidates(prior),now=candidates(local);
  function map<T>(from:T[],to:T[],key:(item:T)=>string) {
    const index=new Map<string,number>(),seen=new Set<string>();
    to.forEach((item,i)=>{const s=key(item);index.set(s,index.has(s)?0:i+1);});
    const keys=from.map(key);
    for (const s of keys) {if (seen.has(s)) index.delete(s);seen.add(s);}
    return (id:number)=>index.get(keys[id-1]) ?? 0;
  }
  const row=map(old.rows,now.rows,r=>JSON.stringify([role(r.parent),r.box,r.runs.map(q=>[q.block,q.original])]));
  const inline=map(old.inline,now.inline,e=>JSON.stringify([e.text,e.box,e.originalAt]));
  const fixed=new Set<FlowBlock>();
  for (const [i,b] of local.entries()) if (b.structure) {
    fixed.add(b);
    if (b.structure==='panel' && local[i+1]?.kind==='caption') fixed.add(local[i+1]);
  }
  const movable=(id:number)=>id && !fixed.has(now.rows[id-1].parent);
  const migrated:PageEdits={page:patch.page,edits:[]};
  const order=now.rows.map(r=>r.id);
  if (patch.order?.length===old.rows.length) {
    const moved=patch.order.map(row).filter(movable),slots=new Set(moved);
    let i=0;
    migrated.order=order.map(id=>slots.has(id)?moved[i++]:id);
  }
  const positions=new Map((migrated.order ?? order).map((id,i)=>[id,i]));
  for (const g of patch.edits) {
    const ids=g.ids.map(row);
    if (ids.every(movable) && ids.every((id,i)=>positions.get(id)===positions.get(ids[0])!+i)) migrated.edits.push({...g,ids});
  }
  for (const e of patch.inline ?? []) {
    const id=inline(e.id);
    if (id) (migrated.inline??=[]).push({...e,id});
  }
  return migrated;
}

export function refinedPage(data:PdfPage,patch?:PageEdits) {
  const version=patch && hasChanges(patch)?legacyEdits.get(patch):undefined;
  let local=articlePage(data);
  if (patch && hasChanges(patch)) {
    try {
      if (version) {
        const prior=articlePage(data,version);
        if (local.some(b=>b.structure)) {
          verifyEdits(patch,data.page);
          patch=relocate(patch,prior,local);
        } else local=prior;
      }
      const {blocks,accepted}=applyEdits(data,local,patch);
      return accepted.order?blocks:parallelTables(blocks);
    } catch { /* 旧记录与当前文字层不再对应。 */ }
  }
  return parallelTables(local);
}
