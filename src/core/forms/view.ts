import type { ToolUiData } from '@/shared/types';
import { displayConfig } from './config';
import type { FormEntry, FormField, FormResult } from './protocol';

interface Comparison {
  rows: ({ before?:string; after:string; reading?:boolean }|undefined)[];
  price?:string;
}
// 本次实际核实的改动仅随正在显示的工具卡存在。历史对话只留字段名和状态。
const views=new WeakMap<ToolUiData,Comparison>();
export function configView(ui?:ToolUiData) { return ui && views.get(ui); }
export function withCurrentValues(ui:Extract<ToolUiData,{kind:'form'}>,fields:FormField[]) {
  if (fields.some(f=>f.control)) views.set(ui,{
    rows:fields.map(f=>f.control && f.current!=null && !f.disabled
      ? {reading:true,after:displayConfig(f.current)+(f.kind==='number' && f.hint ? ` ${f.hint}` : '')} : undefined),
  });
  return ui;
}
export function withConfigView(ui:Extract<ToolUiData,{kind:'form'}>,entries:FormEntry[],result:FormResult) {
  views.set(ui,{
    rows:entries.map(({field})=>{
      const verified=result.verified.find(v=>v.id===field.id);
      const unit=field.kind==='number' && field.hint ? ` ${field.hint}` : '';
      if (verified) return {before:field.current===undefined ? undefined : displayConfig(field.current),after:displayConfig(verified.value)+unit};
    }),
    price:result.prices?.slice(0,2).join(' · '),
  });
  return ui;
}
