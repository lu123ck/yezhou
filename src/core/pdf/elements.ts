import { redactLinks } from '@/core/content/pageRead';
import type { PdfPage } from './document';
import { flowText } from './flowBase';
import { refinedPage, type PageEdits } from './refinePlan';
import { joined } from './sentences';
import type { PdfSource } from './source';

// 原文字形可能伸出纸面。只裁掉越界部分，不用带留白的 crop 或移动后的插图位置。
function pageBox([left,top,width,height]:number[]) {
  const x=Math.max(0,left),y=Math.max(0,top);
  const w=Math.min(width+(left-x),100-x),h=Math.min(height+(top-y),100-y);
  if (w>0 && h>0 && [x,y,w,h].every(Number.isFinite)) return [x,y,w,h];
}

/** 仅投影原件，不返回阅读器节点、字形、精排缓存、标记或文档身份。 */
export function pdfElements(source:PdfSource,data:PdfPage,edits?:PageEdits) {
  const {page}=data;
  const original=new Map(data.blocks.map(b=>[b.id,b]));
  const blocks=refinedPage(data,edits);
  const owner=new Map<string,typeof blocks[number] | undefined>();
  for (const b of blocks) for (const {block} of b.runs) {
    if (!owner.has(block)) owner.set(block,b);
    else if (owner.get(block)!==b) owner.set(block,undefined);
  }
  const compact=(s:string)=>joined(s).replace(/\s+/g,'');
  return blocks.flatMap(b=>{
    const box=pageBox(b.box);
    if (!box) return [];
    const {kind,runs}=b,role=b.byline?'byline':b.role;
    const raw=kind==='table'?runs.map(r=>r.original).join('\n'):flowText(runs,false);
    // 与 blockText 一样先整段脱敏，不从未脱敏的行/单元格再次切片返回。
    const text=redactLinks(raw,source.tab?.url ?? 'about:blank');
    const block=runs[0]?.block,src=original.get(block);
    // 同一行可合并多个旧段，同一段也可能被拆成两栏。只有一一对应时才用持久段号。
    const single=src && !b.crop && kind!=='table' && owner.get(block)===b &&
      runs.every(r=>r.block===block) && compact(raw)===compact(src.text);
    const target=single?{page,block}:{page,box};
    return [{kind,...(role && {role}),text,box,page,target}];
  });
}
