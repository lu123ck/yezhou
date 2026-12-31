import { checkModelTool, modelToolEnabled } from '@/shared/settings';
import { runProgram } from '@/core/workbench/worker';
import { deliver, type Workspace } from '@/core/workbench/files';
import { scriptHelp, scriptReceipt, scriptRequest } from '@/core/workbench/script';
import { SCRIPT_LIMIT, type WorkFile } from '@/core/workbench/protocol';
import type { ToolContext, ToolOutput, ToolSpec } from '@/core/tools/types';
import { notifyPdf, askReader, showReader } from './session';
import { isPdfTab, pdfAttachment, readerId, scriptPdfSource } from './address';
import { LIMITS } from '@/shared/constants';
import { detailedPage } from './document';
import type { Refinement } from './refinePlan';
import { pdfAreas, pdfInput, pdfNumber, pdfTextBlock } from './reading';
import { changePdfLayer, PdfRevisionConflict, readPdfLayer } from './layers';
import { layerBaseline, pdfChanges, rememberChanges } from './script';
import { PDF_LIMITS, type PdfLayout, type PdfMark } from './types';
import type { PrintedMark } from './sheetTypes';
import { readSheetProofs, printedItems } from './sheetStore';

const integer = (description: string) => ({type:'integer',minimum:1,description});
const string = (description: string) => ({type:'string',description});
const box = {type:'array',items:{type:'number',minimum:0,maximum:100},minItems:4,maxItems:4,description:'按原始整页左上角计算的 [左,上,宽,高]，0–100 百分比'};
const source = string('当前 PDF 可省略。@ 引用为 tab:编号，附件为 file:附件ID，仅支持编号');
const style = {type:'object',description:'正文排印样式，如 color、backgroundColor、fontFamily、fontSize、fontWeight、lineHeight、textAlign。内容块还可设 border、borderLeft、marginBlock、width。不支持定位或遮盖阅读器。'};
const update = {
  source,group:string('操作组名。相同组名和目标的改动增量更新'),
  layout:{type:'string',enum:['beside','replace'],description:'beside 对照（初始值）或 replace 译文。省略时保持当前模式'},
  theme:{type:'string',enum:['paper','sage','dark']},
  items:{type:'array',maxItems:PDF_LIMITS.maxItems,items:{type:'object',additionalProperties:false,properties:{
    page:integer('原文页码'),block:string('段号，如 p2b3。省略 sentence、block 和 box 时作用于整页'),box,
    sentence:string('句子或片段编号，如 p2b3s1。自动推导 block，与 box 互斥'),
    figure:{type:'object',additionalProperties:false,required:['source','destination'],properties:{source:box,destination:box},
      description:'移动或缩放插图。source 为固定的原图选框，destination 为目标选框，与正文和其他图互不重叠。仅搭配 page 和可选 id'},
    id:string('在原组原页更新对应项'),translation:string('句子或片段的完整译文，省略 sentence 时按段。行内公式占位符按原顺序编号 {{1}}、{{2}}；表格与并列项沿用原制表符和单元格数'),
    note:{...string('贴近目标的笔记，可用 Markdown、$…$、$$…$$，本书原页剪图 ![说明](pdf:2,10,20,50,30) 为页码和 box 百分比'),maxLength:PDF_LIMITS.note},
    tag:{...string('note 或 button 类别，如重点、疑问、公式、复习卡（第一行问题，后续答案）'),maxLength:20},highlight:string('高亮颜色 #RRGGBB'),
    style,content:{type:'object',required:['text'],additionalProperties:false,description:'仅在重排视图显示，默认 after。原件和原版式译文保持原样',properties:{
      text:string('纯文本正文，不支持 HTML 或脚本'),placement:{type:'string',enum:['after','before','beside','replace','prepend','append']},style}},
    button:{type:'object',required:['label','info'],properties:{label:string('可点击标题'),info:string('点击后展开的详细说明')}},
    scene:{type:'object',description:'选框上的叠加动画。相对选框坐标为 0–100。svg 仅支持安全图元，不含外层 svg、链接或脚本。',properties:{
      title:string('演示标题'),svg:string('公共图层，可用 animateMotion'),steps:{type:'array',items:{type:'object',properties:{
        text:string('步骤讲解'),focus:{...box,description:'相对当前选框的 [左,上,宽,高]，0–100 百分比'},svg:string('本步增量图形'),keep:{type:'boolean'},duration:{type:'number'}}}}}},
  }}},
  export:{type:'string',enum:['flow','beside','replace','original','notes','text'],description:'导出需用户本轮明确授权，参数仅含 export、range 和可选 source。flow=段落双语精读 PDF，beside=原版式对照 PDF，replace=原版式译文 PDF，original=标注 PDF，notes=页舟笔记 Markdown，text=译文 TXT。生成本机下载卡，不含个人笔记。HTML 仅在阅读器中手动导出'},
  range:string('export 的必填页码范围，如 2 或 1,3-5，all 为全部'),
  inspect:integer('只读查询的页码。返回本页改动和全书已保存的翻译进度，与写入和导出互斥。paragraph 表示分栏译段，prose 表示以制表符分隔的公式间短语，均按已有 id 定位'),
  offset:{type:'integer',minimum:0,description:'inspect 的改动列表偏移，对应 nextOffset'},
  textOffset:{type:'integer',minimum:0,description:'inspect 的项内文字偏移，对应 nextTextOffset。长译文、笔记或正文按同一 id 分字段返回'},
  remove:{type:'object',required:['group'],properties:{group:string('撤销组名'),id:string('只撤一项时指定')}},
  clear:{type:'boolean',description:'true 永久清除整份文档的阅读层改动，需用户明确授权'},
};

const visibleLayout = (layout: PdfLayout) => layout === 'paragraph' ? 'beside' : layout;

// textOffset 先走译文，再走笔记和内容正文，沿用旧译文游标；各段仍留在自己的字段内。
function inspectPart(mark:PdfMark,from:number,limit:number) {
  const {translation,note,content,button,scene,...item}=mark;
  const text=[translation,note,content?.text].join('');
  const split=(at:number)=>/[\uD800-\uDBFF]/.test(text[at-1]) && /[\uDC00-\uDFFF]/.test(text[at]);
  if (from && (from>=text.length || split(from))) throw new Error('改动文字偏移超出范围。');
  let end=Math.min(text.length,from+limit);
  if (split(end)) end--;
  let pos=0;
  function part(s?:string) {
    if (!s) return;
    const start=pos;
    pos+=s.length;
    return s.slice(Math.max(0,from-start),Math.max(0,end-start)) || undefined;
  }
  const tr=part(translation),annotation=part(note),body=part(content?.text);
  const row={...item,translation:tr,note:annotation,content:body?{...content,text:body}:undefined,button:button?.label,scene:scene?.title};
  return {row,size:JSON.stringify(row).length,more:end<text.length?end:undefined};
}

function inspectBatch(items: PdfMark[], offset: unknown = 0, textOffset: unknown = 0) {
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > items.length) throw new Error('改动列表偏移超出范围。');
  if (typeof textOffset !== 'number' || !Number.isSafeInteger(textOffset) || textOffset < 0 || textOffset && !items[offset]) throw new Error('改动文字偏移超出范围。');
  const batch = [], budget=LIMITS.toolResultMax-1800;
  let next = offset, size = 0, nextTextOffset: number | undefined;
  while (next < items.length && batch.length < 16) {
    const from = next === offset ? textOffset : 0;
    let part=inspectPart(items[next],from,5000);
    // 单个 UTF-16 码元转义后至多 6 个字符。不截断 JSON，更不因个别转义密集的项卡住续读。
    if (!batch.length && part.size>budget) part=inspectPart(items[next],from,2500);
    if (size+part.size>budget) break;
    size+=part.size;
    batch.push(part.row);
    if (part.more!==undefined) {nextTextOffset=part.more;break;}
    next++;
  }
  return {total:items.length,items:batch,nextOffset:next < items.length ? next : null,nextTextOffset};
}

type PdfScript = ReturnType<typeof scriptRequest> & {work: Workspace; inputs: WorkFile[]};
async function edit(ctx: ToolContext, input: Record<string,unknown>, script?: PdfScript): Promise<ToolOutput> {
  const {source:target,inspect,offset,textOffset,export:format,range,...raw} = input;
  if (ctx.comparison || ctx.resourceLookup || ctx.inspectedFields || ctx.formAccessed || ctx.draftOnly) throw new Error('本轮 PDF 为只读。');
  if (format !== undefined || range !== undefined) {
    if (script || Object.keys(input).some(k=>!['source','export','range'].includes(k)) ||
      typeof format!=='string' || typeof range!=='string') {
      throw new Error('导出参数为 export（格式）、range（页码或 all）和可选 source，与其他操作互斥。');
    }
    const request=ctx.requestText ?? '';
    if (!/(?:导出|下载|另存|存为|保存为|生成.{0,10}(?:文件|副本|pdf|markdown|txt)|\b(?:export|download|save as)\b)/i.test(request) ||
      /(?:不(?:必|需?要|想)|无需|别|禁止|先不).{0,8}(?:导出|下载|另存|保存|生成)|(?:如何|怎[么样]|[能可]否|([能可])不\1).{0,5}导出|(?:do not|don’t|don't) (?:export|download)/i.test(request)) {
      throw new Error('生成下载卡需用户在本轮明确要求导出副本。');
    }
  }
  if (target !== undefined && typeof target !== 'string') throw new Error('PDF 来源格式为 tab:编号 或 file:附件ID。');
  await checkModelTool(ctx.settings,'run_script');
  const {source:file,check} = await pdfInput(ctx,target,'read_content');
  const {book,tab,attachment,data,title} = file;
  const checkWrite = async () => {
    await check();
    const latest = await checkModelTool(ctx.settings,'run_script');
    if (latest.tools.disabled.includes('read_content')) throw new Error('分段阅读已关闭。');
    if (tab ? (await chrome.tabs.get(tab.tabId)).incognito : (await chrome.windows.getCurrent()).incognito) throw new Error('隐私窗口不保存 PDF 改动。');
    ctx.signal.throwIfAborted();
  };
  await checkWrite();
  const currentPage=tab && ctx.pdfViews?.get(tab.tabId)?.page;
  if (script && !script.code) {
    const capabilities=scriptHelp({pdfPages:book.pages,currentPage,canQuery:true});
    return {text:JSON.stringify({output:JSON.stringify(capabilities),changed:0}),ui:{kind:'text',preview:'已查看 PDF 脚本帮助'}};
  }
  const before = await readPdfLayer(book.key);
  const displayed=async()=>{
    if (typeof indexedDB==='undefined' || !before.items.some(m=>m.translation && m.block)) return before.items;
    const proofs=await readSheetProofs(book,before.items);
    return printedItems(before.items,proofs);
  };
  if (typeof format==='string' && typeof range==='string') {
    // 对话下载卡只取模型本来可见的阅读层；既不打开个人笔记库，也不把本地文件传给模型。
    const [{exportReading,formats,planExport},{renderSheet}]=await Promise.all([import('./export'),import('./composition')]);
    if (format==='web' || format==='html') throw new Error('原文网页和双语精读 HTML 仅支持在 PDF 阅读器中手动导出。');
    if (!Object.hasOwn(formats,format)) throw new Error('导出格式无效。');
    const kind=format as keyof typeof formats;
    const options={book,title:'页舟',page:1,items:await displayed(),notes:[],format:kind,scope:range==='all'?'all' as const:'range' as const,range};
    const plan=planExport(options);
    if (!plan.translationCount && (kind==='flow' || (kind==='replace'||kind==='beside') && !plan.pages.some(p=>p.items.some(m=>m.figure)))) {
      throw new Error('所选页缺少此格式所需的已保存译文或图形调整。');
    }
    const edits=kind==='flow'?await (await import('./refineStore')).readRefinement(book):undefined;
    const result=await exportReading({...options,edits},renderSheet,ctx.signal,p=>ctx.progress?.({kind:'workbench',files:[],detail:`导出 ${p.index}/${p.total} · 第 ${p.page} 页`}));
    await checkWrite();
    if ((await readPdfLayer(book.key)).revision!==before.revision) throw new Error('导出时内容已更新，未生成下载卡。');
    ctx.signal.throwIfAborted();
    const files=deliver([{name:result.name,data:result.file}]);
    const detail=`${formats[kind]} · ${plan.pages.length} 页资料，不含个人笔记`;
    return {text:JSON.stringify({detail,downloads:[result.name],size:result.file.size,translatedItems:plan.translationCount}),
      ui:{kind:'workbench',files,detail}};
  }
  const versions = ctx.pdfRevision ??= new Map(), baselines = ctx.pdfBaseline ??= new Map();
  const prior=baselines.get(book.key),seen=new Set<number>();
  const byPage=new Map<number,PdfMark[]>();
  if (inspect!==undefined || script) for (const {printAlign:_,...item} of await displayed() as PrintedMark[]) {
    if (!byPage.has(item.page)) byPage.set(item.page,[]);
    byPage.get(item.page)!.push(item);
  }
  const pageItems = (n: unknown) => {
    const page = pdfNumber(n,book.pages);
    seen.add(page);
    return byPage.get(page) ?? [];
  };
  if (inspect !== undefined) {
    if (Object.keys(raw).length || script) throw new Error('inspect 为只读查询，与修改参数互斥。');
    const items = pageItems(inspect), batch = inspectBatch(items,offset,textOffset);
    const translated = before.items.filter(item=>item.translation);
    const last = translated.at(-1);
    const progress = {translatedItems:translated.length,pagesWithTranslation:new Set(translated.map(i=>i.page)).size,
      pageTranslations:items.filter(i=>i.translation).length,pageSentences:items.filter(i=>i.translation && i.sentence).length,
      lastAdded:last && {page:last.page,block:last.block,sentence:last.sentence,group:last.group}};
    await checkWrite(); versions.set(book.key,before.revision);
    const partial=offset || textOffset || batch.nextOffset!==null ? new Set(batch.items.map(m=>m.id)) : undefined;
    baselines.set(book.key,layerBaseline(prior,before,seen,true,partial));
    return {text:JSON.stringify({page:inspect,layout:visibleLayout(before.layout),theme:before.theme,progress,...batch}),
      ui:{kind:'list',count:items.length,noun:'项 PDF 改动'}};
  }
  if (offset !== undefined || textOffset !== undefined) throw new Error('offset 和 textOffset 只用于查看已保存的改动。');
  let actions:unknown[]=[raw], files:WorkFile[]=[], output:string|undefined, truncated:boolean|undefined;
  let settingsRead=false;
  if (script) {
    const {code,params,work,inputs}=script;
    // 每次运行只在首次语义查询时读精排快照。缓存不可用时仍按原件在本机分段。
    let edits:Promise<Refinement | undefined> | undefined;
    let checked=performance.now();
    const result = await runProgram({code,params,currentPage,pdfPages:book.pages,tabId:tab?.tabId,page:null,files:work.list(),inputs,quotes:[]},ctx.signal,async query=>{
      ctx.signal.throwIfAborted();
      if (performance.now()-checked>1000) {await checkWrite();checked=performance.now();}
      if (!query || typeof query !== 'object' || Object.keys(query).length !== 1) throw new Error('PDF 查询参数无效。pdf.page(n)、pdf.elements(n) 和 pdf.items(n) 的 n 为页码，默认值取自 page。');
      if ('state' in query && query.state===true) {
        settingsRead=true;
        return {pages:book.pages,currentPage,layout:visibleLayout(before.layout),theme:before.theme,total:before.items.length};
      }
      if ('items' in query) return pageItems(query.items);
      if (!('page' in query || 'elements' in query)) throw new Error('缺少 PDF 查询页码。');
      const page = pdfNumber('elements' in query ? query.elements : query.page,book.pages);
      const p = await detailedPage(book,page);
      if (p.page !== page) throw new Error('PDF 原文页与请求页码不匹配。');
      if ('elements' in query) {
        edits ??= import('./refineStore').then(m=>m.readRefinement(book)).catch(()=>undefined);
        const [{pdfElements},snapshot]=await Promise.all([import('./elements'),edits]);
        ctx.signal.throwIfAborted();
        return pdfElements(file,p,snapshot?.get(page));
      }
      return {page,width:p.width,height:p.height,...pdfAreas(p,Infinity),blocks:p.blocks.map(b=>pdfTextBlock(file,b))};
    });
    await checkWrite();
    ({output,files,actions,truncated}=result);
    work.check(files,true);
  }
  const downloads=script?.show ? deliver(files) : [];
  function finishFiles() {
    if (!script || !files.length) return {};
    script.work.add(files,true);
    ctx.webFiles=ctx.pdfWork=true;
    if (script.show) for (const f of files) script.work.published.add(f.data);
    return {files:script.work.list(),downloads:downloads.map(f=>f.name)};
  }
  const base=layerBaseline(prior,before,seen,settingsRead);
  const {patches,skipped}=pdfChanges(actions,base,!!script);
  ctx.signal.throwIfAborted();
  if (!patches.length) {
    if (!script) await checkWrite();
    versions.set(book.key,before.revision);
    baselines.set(book.key,base);
    const detail=skipped ? `PDF 无改动，已跳过 ${skipped} 个空项` : '已查询 PDF';
    return {text:scriptReceipt({output,truncated,changed:0,skipped,...finishFiles()}),
      ui:files.length ? {kind:'workbench',files:downloads,detail} : {kind:'text',preview:detail}};
  }
  // 首次提交前保留基线，整批因并发冲突取消后，后续提交仍按原基线检测冲突。
  if (!prior) baselines.set(book.key,before);
  const undo=!!(patches[0].remove || patches[0].clear);
  if (!undo && tab && readerId(tab.url) && (await askReader(tab,'status',undefined,ctx.signal)).paused) {
    throw new Error('阅读器的「显示改动」已关闭，当前仅显示原文，本批未写入。');
  }
  // 同轮已经执行过程序，竞争时只重新核对它生成的数据；不重跑程序，不重复生成文件。
  let previous=before,after;
  for (let attempt=0;;attempt++) {
    if (previous.revision < (versions.get(book.key) ?? 0)) throw new Error('阅读层版本回退，未写入。');
    try {
      after=await changePdfLayer(book,previous.revision,patches,checkWrite,base);
      break;
    } catch (error) {
      if (!(error instanceof PdfRevisionConflict) || attempt>=2) throw error;
      await checkWrite();
      previous=await readPdfLayer(book.key);
    }
  }
  const {baseline,old,changes,added,removed}=rememberChanges(base,previous,after);
  versions.set(book.key,after.revision);
  baselines.set(book.key,baseline);
  const changed = previous.revision !== after.revision;
  const groups=[...new Set(patches.flatMap(p=>p.group ? [p.group] : []))];
  const groupSummary=groups.length>20 ? {groups:groups.slice(0,20),groupCount:groups.length,groupsTruncated:true} : {groups};
  const count = changes.length+removed;
  const translations = changes.filter(i=>i.translation && i.translation !== old.get(i.id)?.translation).length;
  const notes = changes.filter(i=>i.note && i.note !== old.get(i.id)?.note).length;
  const figures = changes.filter(i=>i.figure).length;
  const detail = changed ? '改动已保存到本机' : '内容相同，已保留现有版本';
  if (changed) notifyPdf(book.key);
  const reflow=!(translations || figures) && changes.find(m=>{
    const prior=old.get(m.id);
    return m.style && JSON.stringify(m.style)!==JSON.stringify(prior?.style) || m.content && JSON.stringify(m.content)!==JSON.stringify(prior?.content);
  });
  const first = reflow || changes[0];
  const open = changed && !!(after.items.length || after.theme !== 'paper') && !undo;
  if (open && (!tab || tab.tabId === ctx.activeTabId)) {
    const focus = first && {page:first.page,block:first.block,sentence:first.sentence,box:first.figure?.destination ?? first.box,
      translated:!!(translations || figures),...(reflow && {reflow:true}),nonce:Date.now()};
    const queue: NonNullable<ToolContext['openPdfs']> = ctx.openPdfs ??= new Map();
    queue.set(file,async () => {
      await checkWrite();
      await showReader({tab,attachment,title,key:book.key,data,focus},ctx.signal);
    });
  } else if (!after.items.length && after.theme === 'paper') ctx.openPdfs?.delete(file);
  const summary = {detail,layout:visibleLayout(after.layout),theme:after.theme,total:after.items.length,
    ...(changes.some(m=>m.style || m.content) && {display:'样式和正文按元素匹配，仅在网页、精读和仅译文重排中显示。批注位于段旁页签。'}),
    view:open ? (tab && tab.tabId!==ctx.activeTabId ? readerId(tab.url) ? '后台阅读器已收到更新通知' : '已保存到对应标签页的阅读层' : '回答结束后显示') : undefined,
    group:groups.length===1 ? groups[0] : undefined, ...groupSummary,
    changed:count,added,removed,translations,notes,figures,skipped, saved:changed};
  const items = changes.map(({id,page,block,sentence,group})=>({id,page,block,sentence,group}));
  return {text:scriptReceipt({...summary,items,output,truncated,...finishFiles()}),
    ui:{kind:'workbench',files:downloads,detail:'PDF · '+detail,domChanges:count,readingChanges:changed ? 'PDF 阅读层' : undefined}};
}

function extend(tool: ToolSpec, description:string, fields:Record<string,unknown>, available=()=>true):ToolSpec {
  return {...tool,
    get description() {return available() ? tool.description+' '+description : tool.description;},
    get brief() {return available() && tool.brief ? tool.brief+' '+description : tool.brief;},
    get parameters() {
      const schema=tool.parameters;
      if (!available()) return schema;
      return {...schema,properties:{...(schema.properties as Record<string,unknown>),...fields}};
    }};
}

// 不加授权开关。只在已选 PDF 上扩展现有阅读、截图和脚本能力。
export function addPdfTools(ctx:ToolContext, specs:ToolSpec[], pages:boolean, work:Workspace) {
  const present = pages && ctx.contextTabs.some(isPdfTab);
  if (!present && !ctx.attachments.some(pdfAttachment)) return;
  const canEdit = scriptPdfSource(ctx,pages) && modelToolEnabled(ctx.settings,'run_script');
  for (const [i,tool] of specs.entries()) {
    if (tool.name==='read_content') specs[i]=extend(tool,'按页读取 PDF 原文、段号和选框（整页百分比）。nextPage、nextOffset 对应当前分句设置下的 page、offset。',{
      page:integer('PDF 起始页'),endPage:integer('PDF 结束页，含本页，每批最多 10 页'),
      sentences:{type:'boolean',description:'true 时按 page 返回句子编号、公式顺序和插图位置'}});
    if (tool.name==='screenshot') specs[i]=extend(tool,'截取指定 PDF 的原页（含纯图页），保持当前标签页不变。page 与 pages 互斥，crop 为局部裁剪区域。截图不含译文和批注。',{
      source,page:integer('PDF 页码'),pages:{type:'array',items:integer('PDF 页码'),maxItems:4},crop:box});
    if (canEdit && tool.name==='run_script') {
      const pdf = string('PDF 目标：current、tab:17 或 file:附件ID。pdf.pages 为总页数。await pdf.page(n) 返回 images、displayMath 与 blocks[{id,box,text,math?,sentences:[{id,text,reliable,math?}]}]（math 从 {{1}} 起编号）。await pdf.items(n) 返回已有改动。pdf.apply(组名,修改项数组,可选布局) 支持多次调用，项格式同 edit_pdf。');
      const page={anyOf:[integer('PDF 默认页，从 1 开始。'),{type:'boolean',description:'仅网页：获取页面快照。'}]};
      const script=extend(tool,'指定 pdf 后可循环读写 PDF，脚本结束时统一保存改动。pdf.state() 返回布局和主题。await pdf.elements(n) 返回标题、段落、图表和公式数组 [{kind,role?,text,box,target}]。修改项可含 ...e.target 及 note、重排 style 或 content。支持 params、inputs、文件读写和 publish，与网页命令互斥。',{pdf,page},()=>scriptPdfSource(ctx,pages));
      script.execute=async(args,context)=>{
        if (args.pdf === undefined) return tool.execute(args,context);
        const source=Number.isSafeInteger(args.pdf) ? `tab:${args.pdf}` : args.pdf;
        if (typeof source!=='string' || !source.trim()) throw new Error('pdf 的取值为 current、tab:编号 或 file:附件ID。');
        const request=scriptRequest(args,true);
        return edit(ctx,{source},{...request,work,inputs:request.code ? work.take(args.inputs ?? [],SCRIPT_LIMIT) : []});
      };
      specs[i]=script;
    }
  }
  if (canEdit) specs.push({name:'edit_pdf',label:'PDF 阅读层',exclusive:true,
    description:'查询或修改本机 PDF 阅读层，原件保持原样。支持译文和阅读模式设置。写入笔记、高亮、讲解按钮、动画、插图调整和主题需用户明确授权。items 按 group 和目标增量更新，页码可由句子编号、段号或已有 id 推导。整段译文转为逐句译文时，原组同一批次须包含整段所有句子和片段的译文。export 和 range 可生成本机下载卡，需用户本轮明确要求导出。个人笔记仅限用户在工具栏手动导出。',
    parameters:{type:'object',properties:update,additionalProperties:false},execute:args=>edit(ctx,args)});
}
