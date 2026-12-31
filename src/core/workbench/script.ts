import { LIMITS } from '@/shared/constants';
import { PDF_LIMITS } from '@/core/pdf/types';
import { MAX_COMMANDS, MAX_NOTE, MAX_RULES, SELECTOR_GROUP_LIMIT, SELECTOR_LIMIT, plainLabel } from './dom';
import { MAX_BUTTONS, MAX_EFFECTS, MAX_GROUP_NAME, MAX_GROUPS, MAX_QUERY_CHARS, MAX_QUERY_ROWS, MAX_QUERY_TEXT, MAX_REFS, MAX_SCAN, MAX_TEXT_OFFSET } from './program';
import { MAX_SCENES } from './scene';
import { MAX_BLOCKS, MAX_BLOCK_TEXT, MAX_WEB_TEXT, MAX_PAGE_TEXT } from './content';
import { MB, SCRIPT_CODE, SCRIPT_COMPUTE, SCRIPT_FILES, SCRIPT_HEAP_MB, SCRIPT_LIMIT, SCRIPT_LOCAL_TIMEOUT, SCRIPT_OUTPUT, SCRIPT_TIMEOUT, type ScriptJob } from './protocol';

export const scriptFields={
  params:{type:'object',description:'自定义数据为 JSON 对象，脚本内变量名为 params。'},
  help:{type:'boolean',description:'true 仅返回当前目标的方法、用法和额度；脚本内等效示例：return help()。'},
};
export const scriptTip='params 为自定义数据；return help() 查看本次可用接口，help(方法名) 或 方法.help() 查参数和例子，空代码仅返回帮助。';
export function scriptCode(code:unknown,help:unknown) {
  if (help!==undefined && typeof help!=='boolean') throw new Error('help 为布尔值，true 仅返回当前脚本能力。');
  if (help===true || code==null) return '';
  if (typeof code!=='string') throw new Error('code 为 JavaScript 函数体字符串，help:true 仅返回可用方法。');
  if (code.length>SCRIPT_CODE) throw new Error(`脚本有 ${code.length} 字符，超过 ${SCRIPT_CODE}。params 和 inputs 分别支持 JSON 对象和工作文件名数组。`);
  const body=code.trim();
  return (body.match(/^```(?:javascript|js)?[ \t]*\r?\n([\s\S]*?)\n```$/i)?.[1] ?? body).trim();
}
export function scriptParams(params:unknown):Record<string,unknown> {
  if (params==null) return {};
  if (typeof params!=='object' || Array.isArray(params)) throw new Error('params 为 JSON 对象，例如 {"start":1,"end":20}。');
  return params as Record<string,unknown>;
}

export function scriptRequest(a:Record<string,unknown>,pdf=false) {
  const known=['code',...Object.keys(scriptFields),'inputs','publish','page','selectors','tabIds','save'];
  if (pdf) known.push('pdf');
  const unknown=Object.keys(a).filter(k=>!known.includes(k));
  if (unknown.length) {
    const names=unknown.filter(k=>/^[\w-]{1,36}$/.test(k)).slice(0,4).join('、');
    throw new Error(`未知脚本参数${names?'：'+names:''}。params 为自定义数据；${pdf?'PDF 可用 pdf、page、inputs、publish、code、help。':'网页目标参数为 tabIds:[数字编号]。'}`);
  }
  const code=scriptCode(a.code,a.help);
  const params={...scriptParams(a.params)};
  if (a.publish!=null && typeof a.publish!=='boolean') throw new Error('publish 为布尔值，false 只保留在本轮工作区。');
  if (pdf) {
    const supplied=(v:unknown)=>v!=null && !(Array.isArray(v) && !v.length);
    if (supplied(a.tabIds) || supplied(a.selectors) || a.save!=null && a.save!=='page') {
      throw new Error('pdf 指定文档，与网页目标 tabIds、selectors 和网页专用保存范围互斥。pdf.apply 是 PDF 写入接口。');
    }
    if (a.page!=null && typeof a.page!=='boolean') {
      if (!Number.isSafeInteger(a.page) || Number(a.page)<1) throw new Error('PDF 默认页 page 为从 1 开始的整数。');
      params.page=a.page;
    }
  } else if (a.page!=null && typeof a.page!=='boolean') throw new Error('网页模式的 page 为布尔值，true 表示读取快照；数字页码仅适用于指定 pdf 的脚本。');
  return {code,params,show:a.publish!==false};
}

// 缩短样例和日志，保留完整 JSON 结构、已保存的数量与文件回执。
export function scriptReceipt(receipt:Record<string,unknown> & {output?:string;items?:unknown[];actions?:string[]}) {
  let text=JSON.stringify(receipt);
  if (text.length<=LIMITS.toolResultMax) return text;
  const compact={...receipt,truncated:true,items:receipt.items?.slice(0,16),actions:receipt.actions?.slice(0,40).map(a=>a.slice(0,100)),
    ...(Array.isArray(receipt.failed) && {failed:receipt.failed.slice(0,12)}),...(Array.isArray(receipt.adjusted) && {adjusted:receipt.adjusted.slice(0,8)})};
  for (let n=SCRIPT_OUTPUT; n>=1; n>>=1) {
    text=JSON.stringify({...compact,output:receipt.output?.slice(0,n).replace(/[\uD800-\uDBFF]$/,'')});
    if (text.length<=LIMITS.toolResultMax) return text;
  }
  return JSON.stringify({changed:receipt.changed,failedCount:receipt.failedCount,recovery:receipt.recovery,actions:compact.actions?.slice(0,4),items:[],output:'',truncated:true});
}

// 只列本次实际绑定的接口，不把模型、页面快照、文件内容或文档标识交给帮助查询。
export function scriptHelp(job:Pick<ScriptJob,'pdfPages'|'currentPage'|'pdfAvailable'|'access'|'domRules'> & {canQuery:boolean;page?:ScriptJob['page']}) {
  const {pdfPages,domRules,access,canQuery}=job;
  return {
    mode:pdfPages?'pdf':domRules?'web':'local',
    usage:`JS 函数体支持 await、return、console.log 和 params。help() 查当前能力；${pdfPages ? 'help("pdf.apply") 或 pdf.elements.help()' : domRules ? 'help("css") 或 dom.style.help()' : 'help("files") 或 write.help()'} 查用法和示例。`,
    topics:pdfPages ? ['pdf','page','elements','items','apply','item','cards','display','state','example','options','limits','files']
      : domRules ? ['dom','css','style','theme','note','hide','restore','rules','on','native','allowCopy','off',...(job.page ? ['page','scroll','media','highlight'] : []),...(canQuery ? ['query','queryAll','apply','content','html','items','update','button','scene','range','example',...(access?.selection?['selection']:[]),...(access?.figure?['figure']:[]),...(access?.fields?['fields']:[]),...(access?.fill?['fill']:[])] : []),'limits','files'] : ['files','limits','result'],
    files:'files 为本轮文件清单。read(name) / bytes(name) 读取 inputs 中的文件。write(name,string 或 Uint8Array) 写入新文件，csv(rows) 返回 CSV 字符串。默认生成下载卡，publish:false 仅存入本轮工作区。',
    result:'return 和 log 的内容写入 output，truncated:true 表示结果已截短。',
    limits:{computeMs:SCRIPT_COMPUTE,totalMs:canQuery?SCRIPT_TIMEOUT:SCRIPT_LOCAL_TIMEOUT,heapMB:SCRIPT_HEAP_MB,fileMB:SCRIPT_LIMIT/MB,inputs:8,outputs:SCRIPT_FILES,code:SCRIPT_CODE,output:SCRIPT_OUTPUT},
    ...(canQuery && {query:'查询次数不限，支持循环 await 和 Promise.all，返回数据副本。所有改动在程序正常结束后校验提交。'}),
    ...(job.pdfAvailable && !pdfPages && {pdfMode:'本次未指定 PDF。run_script 的 pdf 可选 "current"、"tab:编号" 或 "file:附件ID"，help:true 返回对应文档的可用接口。'}),
    ...(!pdfPages && {quotes:'quotes 是本次引用数组，含 text、before?、after? 和 result?。'}),
    ...(pdfPages && {pdf:{pages:pdfPages,currentPage:job.currentPage,read:'await pdf.page(n) → {page,width,height,images,displayMath,blocks:[{id,box,text,math?,sentences:[{id,text,reliable,math?}]}]}；页码从 1 起。await pdf.items(n) → 运行前本页已存改动数组，每项含 group 和 id，不含个人笔记。',
      state:'await pdf.state() → {pages,currentPage?,layout,theme,total}',
      write:'pdf.apply(组名,数组或单项,可选布局) 或 pdf.apply({group,items,layout,theme})。可循环调用，校验后一起保存；空项跳过。',
      elements:'await pdf.elements(n) → 本页重排元素数组 [{kind,role?,page,box,text,target}]，如 title/heading/body/image/table/formula/caption。...e.target 包含元素定位字段和对应段号，图和公式也支持 box 定位。',
      item:'{page,block 或 sentence 或 box,translation?,note?,tag?,style?,content?,highlight?,button?,scene?,figure?}；可由段号、句号或已有 id 推断页码。box 是整页百分比 [左,上,宽,高]。',
      cards:'note 是可编辑段旁批注，支持 Markdown、$公式$、$$独立式$$、![图注](pdf:页码,左,上,宽,高)。tag 如重点、疑问、公式、复习卡（首行问题，其余答案）。',
      display:'重排元素支持 style:{color,backgroundColor,fontSize,fontWeight,…} 或 content:{text,placement,style?}；placement 为 before/after(默认)/prepend/append/beside/replace。替换仅作用于重排视图，保留原件。',
      example:'const list=await pdf.elements(1);pdf.apply("标题",list.filter(e=>e.kind==="heading").map(e=>({...e.target,style:{color:"#08796f"}})))',
      options:'省略 n 时默认取 page、params.page 或提问时的 pdf.currentPage。await pdf.state() → {pages,currentPage?,layout,theme,total}；layout:beside/replace，theme:paper/sage/dark，默认保持原样。译文中的 {{1}} 等占位符对应公式编号，表格列以制表符分隔。',
      limits:{...PDF_LIMITS,translation:MAX_BLOCK_TEXT,content:MAX_BLOCK_TEXT,tag:20,scenes:MAX_SCENES}}}),
    ...(domRules && {dom:{
      rules:'dom.rules 和 dom.groups 为已有改动。dom.on(selector,"hover"或"dblclick",style)、dom.native(selector,events)、dom.allowCopy(selector)、dom.off(selector)。',
      theme:'dom.theme({backgroundColor:"#faf8f0",color:"#232826",fontFamily:"serif",lineHeight:1.8}) 设置整页配色和排印。dom.theme(null) 还原。',
      css:`dom.css("article { max-width: 72ch; } @media (max-width: 600px) { article { padding: 1rem; } }")、dom.css("p", "line-height:1.8") 或 dom.style(selector,style)。style 支持 CSS 声明字符串或对象，用原名、驼峰、变量、渐变、阴影、弹性布局、网格、clamp() 和 calc()。浏览器校验普通规则和 @media，外部资源与脚本隔离。dom.restore(selector) 还原该选择器。`,
      style:`dom.style("article p:not(:empty)", {fontFamily:"Georgia, serif",fontSize:"clamp(1rem,2vw,1.4rem)",lineHeight:1.7,marginBlock:"1em"}); dom.style(".cards", {display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(16rem,1fr))",gap:"1rem"})`,
      note:'dom.note("article h2", "章节提示")；批注支持多行纯文字。',
      hide:'dom.hide(".promo") 隐藏普通内容。',
      restore:'dom.remove(组名,id?) 撤销一项或一组；dom.restore(selector) 撤销选择器规则；dom.restore() 还原本页。',
      ...(canQuery && {
        read:'await dom.query(selector,{limit,offset,textLimit,textOffset,within,closest,missing}) → {items:[{ref,text,truncated?,tag,classes,cells?,style,surface,rect,owner?,support}],next}。support 含 after、before、beside、replace 和 reason?。missing:组名 排除已有译文。next 是下一页 offset 或 null。',
        queryAll:'await dom.queryAll("article :is(p,h2,li)",{missing:"双语"}) → 元素数组，自动分页。limit 为合计上限，next 为下一页 offset。',
        write:'dom.apply(name,[{target:ref,style?,note?},{target:ref,content:{text,placement?,style?}},{target:ref,button:{title?,info}},{target:ref,scene},{target:ref,hide:true}])。组内可混合多种项目。同脚本同名组合并。逐项校验，回执 changed、failed、adjusted、recovery?。',
        content:'正文为 text 或 html。placement 默认 after；支持 before、prepend、append、beside、replace。可选 key 标识同段的多个内容块。同组同位置更新，其余译文保留。例：dom.apply("双语",items.map((p,i)=>({target:p.ref,content:{text:params.texts[i],style:{lineHeight:1.7}}})))',
        html:`dom.apply("知识卡",{target:p.ref,content:{html:'<details><summary>重点</summary><p style="color:teal">要点</p></details>'}})。支持静态富文本、表格、折叠、行内 CSS、MathML 和内嵌位图。外链、脚本和表单会移除。`,
        items:'await dom.items(group?,{limit,offset,textLimit}) → 已有对象数组，含 ref、owner、kind、group、id、key、text、computed、layout、issue 等；数组的 next 为下一页偏移。',
        update:'dom.update(ref,{content:{style:{fontSize:"1.2em"}}})；也可批量 dom.update([{target:ref,button:{info:"新说明"}}])。ref 仅本次脚本有效。',
        button:'dom.apply("解释",{target:p.ref,button:{label:"查看",title:"提示",info:"多行说明"}})。确认按钮用 confirm 代替 info。',
        scene:'dom.scene("讲解",ref,{title:"概览",placement:"float",steps:["起点","结果"]})。支持 text、steps、svg；原图支持 overlay。',
        range:`query.limit 1–${MAX_QUERY_ROWS}，offset 0–${MAX_SCAN}，textLimit 0–${MAX_QUERY_TEXT}，textOffset 0–${MAX_TEXT_OFFSET}。例：article h2:nth-child(2)、li:has(> p)、[role=article]、a[href]。`,
        example:'const items=await dom.queryAll("article p"); return items.map(p=>[p.text,p.support])',
        selection:access?.selection?'await dom.selection() → {ref,text,context,owner,surface}，精确标色或按钮使用 ref，整段排版使用 owner。':false,
        figure:access?.figure?'await dom.figure(index) → {ref,rect,image}':false,
        fields:access?.fields?'await dom.fields(options?) → 字段数组':false,
        fill:access?.fill?'dom.fill([{id,value}])，单独提交核对':false}),
      snapshot:job.page?'page 快照，media(index,patch)、scroll(y)、highlight(group,index)。例如 scroll(0) 回到页首。':false,
      limits:{commands:MAX_COMMANDS,groups:MAX_GROUPS,groupName:MAX_GROUP_NAME,rules:MAX_RULES,effects:MAX_EFFECTS,blocks:MAX_BLOCKS,blockText:MAX_WEB_TEXT,totalText:MAX_PAGE_TEXT,note:MAX_NOTE,buttons:MAX_BUTTONS,scenes:MAX_SCENES,refs:MAX_REFS,queryChars:MAX_QUERY_CHARS,selector:SELECTOR_LIMIT,selectorGroups:SELECTOR_GROUP_LIMIT}}}),
  };
}

type Obj=Record<string,unknown>;
const object=(v:unknown):v is Obj=>!!v && typeof v==='object' && !Array.isArray(v);
const empty=(v:unknown)=>v==null || typeof v==='string' && !v.trim() || object(v) && !Object.keys(v).length;

// 脚本入口归一化会跳过空项，原有操作组、正文和表单保持原样。
export function scriptActions(raw:unknown[], managed?: ReadonlyMap<string, unknown>) {
  const actions:unknown[]=[],batches=new Map<string,Obj[]>();
  // 回执按同组原始数组定位，跳过空项后仍保留原下标。索引只在宿主上使用。
  const indices = new WeakMap<Obj,number>();
  const offsets = new Map<string | undefined,number>();
  let skipped=0,updates:Obj[]|undefined;
  for (const action of raw) {
    if (!object(action)) {actions.push(action);continue;}
    const {op}=action;
    const emptyStyle=(op==='style' || op==='theme' || op==='on') && empty(action.style) &&
      Object.keys(action).every(k=>['op','selector','style'].includes(k) || k==='event' && op==='on');
    const emptyNote=op==='note' && empty(action.text) && Object.keys(action).every(k=>['op','selector','text'].includes(k));
    const emptySheet=op==='css' && empty(action.text) && Object.keys(action).every(k=>k==='op' || k==='text');
    if (emptyStyle || emptyNote || emptySheet) {skipped++;continue;}
    if (op!=='batch' && op!=='update' || Object.keys(action).some(k=>k!=='op' && k!=='items' && !(op==='batch' && k==='name'))) {
      actions.push(action);continue;
    }
    const items:Obj[]=[];
    const list=Array.isArray(action.items) ? action.items : [action.items];
    const key=op==='batch' && typeof action.name==='string' ? action.name.trim().replace(/\s+/g,' ') : undefined;
    const offset=offsets.get(key) ?? 0;
    offsets.set(key,offset+list.length);
    for (const [index,input] of list.entries()) {
      if (input==null) {skipped++;continue;}
      const item:Obj=object(input) ? {...input} : {invalid:true};
      indices.set(item,offset+index);
      if (empty(item.style)) delete item.style;
      if (empty(item.note)) delete item.note;
      if (typeof item.content==='string') item.content={text:item.content};
      if ('content' in item && Object.keys(item).every(k=>k==='target' || k==='content')) {
        if (item.content==null) {skipped++;continue;}
        if (object(item.content)) {
          const c={...item.content};
          if (empty(c.style)) delete c.style;
          if (empty(c.html)) delete c.html;
          if (empty(c.text) && !('html' in c) && Object.keys(c).every(k=>['text','style','placement','key'].includes(k))) {
            const patch = op==='update' || typeof item.target==='string' && managed?.has(item.target);
            if ('text' in c || !patch || !c.style && !c.placement) {skipped++;continue;}
          }
          item.content=c;
        }
      }
      if (Object.keys(item).every(k=>k==='target')) {skipped++;continue;}
      items.push(item);
    }
    if (!items.length) {if (Array.isArray(action.items) && !action.items.length) skipped++;continue;}
    if (op==='batch') {
      const name=plainLabel(action.name,MAX_GROUP_NAME,'操作组名'),prior=batches.get(name);
      if (prior) {for (const item of items) prior.push(item);continue;}
      batches.set(name,items);
    } else {
      if (updates) {for (const item of items) updates.push(item);continue;}
      updates=items;
    }
    actions.push({...action,items});
  }
  return {actions,skipped,indices};
}
