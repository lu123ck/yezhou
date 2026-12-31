import type { PdfPage } from './document';
import type { FlowBlock } from './flowTypes';
import { applyEdits, FormulaIssue, hasChanges, invalid, kindName, LayoutIssue, reviewLayout, type PageEdits } from './refinePlan';
import type { Decision } from './proofReport';

// 先统计所有声明，再核对单项。重复声明同一行的各组都按冲突处理，包括越界或类别有误的组。
function independent<T extends {kind?:unknown;tex?:string},U>(items:T[],ids:(item:T)=>unknown[],review:(item:T)=>U,decisions:Decision[],name:string) {
  const counts=new Map<unknown,number>();
  for (const item of items) for (const id of ids(item)) counts.set(id,(counts.get(id) ?? 0)+1);
  const kept:U[]=[];
  let originals=0;
  for (const item of items) {
    const values=ids(item),numbers=values.filter(id=>Number.isSafeInteger(id));
    const title=name+(numbers.length?' '+numbers.slice(0,8).join('、'):'');
    const after=typeof item?.tex==='string'?item.tex:kindName(item?.kind);
    if (values.some(id=>counts.get(id)!>1)) {
      decisions.push({title,after,reason:'编号重复，冲突的建议都未采用'});continue;
    }
    try {kept.push(review(item));} catch (e) {
      if (!(e instanceof Error && e.message===invalid)) throw e;
      if (e instanceof FormulaIssue) originals++;
      decisions.push({title,after,reason:e instanceof LayoutIssue?e.reason:'原页中未找到对应内容'});
    }
  }
  return {kept,originals};
}

// 只供首次精排的整页校验失败时使用。不修补 JSON、不猜测行序，也不回写未经整页复核的草案。
export function recoverLayout(reply:string,data:PdfPage,local:FlowBlock[],vision:boolean,strict:boolean,decisions:Decision[]=[]):ReturnType<typeof applyEdits> {
  if (strict || reply.length>48000) throw new Error(invalid);
  try {
    const raw=reply.trim();
    const json=/^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw)?.[1] ?? raw;
    const {draft,group,inline}=reviewLayout(JSON.parse(json),data,local,vision);
    const groups=independent(draft.edits,e=>Array.isArray(e?.ids)?e.ids:[],group,decisions,'版面行');
    const formulas=independent(draft.inline ?? [],e=>e?.id===undefined?[]:[e.id],inline,decisions,'行内式');
    const patch:PageEdits={page:data.page,edits:groups.kept};
    if (draft.order) patch.order=draft.order;
    if (formulas.kept.length) patch.inline=formulas.kept;
    const dropped=draft.edits.length-groups.kept.length+(draft.inline?.length ?? 0)-formulas.kept.length;
    const result=applyEdits(data,local,patch,true);
    // 整页没有采纳项时，仅接受所有丢弃项均为定位已核实且回退到原式的公式。
    if (!hasChanges(result.accepted) && (!dropped || groups.originals+formulas.originals!==dropped)) throw new Error(invalid);
    return {...result,missed:result.missed+dropped};
  } catch {throw new Error(invalid);}
}
