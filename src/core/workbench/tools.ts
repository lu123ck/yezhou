import { LIMITS, type BuiltinToolMeta } from '@/shared/constants';
import type { GeneratedFile, PageOutcome, TabRef } from '@/shared/types';
import { errorMessage } from '@/core/util/async';
import { closed as formClosed, fieldSummary, fillForm, inspectFields } from '@/core/forms/tools';
import type { DomSession, DomTarget } from './domSession';
import type { SourceDoc } from '@/core/content/sources';
import { parseSourceRef } from '@/core/content/sources';
import { resourceTools } from './resources';
import { browserTools } from '@/core/tools/browser';
import { fileTools } from './fileTools';
import { ToolError, type Permit, type ToolContext, type ToolOutput, type ToolSpec } from '@/core/tools/types';
import { deliver, fileName, mediaJob, type Workspace } from './files';
import { MAX_COMMANDS, MAX_NOTE, MAX_RULES, SELECTOR_LIMIT, SELECTOR_GROUP_LIMIT } from './dom';
import { formatBatch, isObject, type ItemProblem } from './formatBatch';
import { applyActions, checkedActions, describeAction, queryGroups, snapshot } from './page';
import { checkTab } from '@/core/browser/tabs';
import { checkedQuery, itemQuery, MAX_BUTTONS, MAX_EFFECTS, MAX_GROUPS, MAX_QUERY_ROWS, readingChanges, type ManagedItem, type PageQuery } from './program';
import { MAX_BLOCKS, MAX_WEB_TEXT } from './content';
import { scriptRequest, scriptTip, scriptHelp, scriptFields, scriptActions, scriptReceipt } from './script';
import { uid } from '@/core/util/id';
import { isRestrictedUrl, safeJsonParse } from '@/core/util/text';
import { activeScriptId, checkModelTool, resolveModel, sameModel } from '@/shared/settings';
import { IMPORT_LIMIT, MB, SCRIPT_CODE, SCRIPT_COMPUTE, SCRIPT_LIMIT, SCRIPT_OUTPUT, SCRIPT_TIMEOUT, type MediaProbe, type WorkFile } from './protocol';
import { runMedia, runProgram } from './worker';
import { explainOnImage, isSceneTask, sceneFollowup } from './scene';
import { modelContext } from '@/shared/modelContext';
import { sceneHelp, sceneTool } from './sceneTool';
import { isPdfTab, scriptPdfSource } from '@/core/pdf/address';

type Resolve = (ctx: ToolContext, source: unknown) => Promise<SourceDoc>;
const names = { type: 'array', items: { type: 'string' }, description: '本轮工作文件名数组，最多 8 项，顺序对应输入编号。stage_file 支持从网址或附件导入。' };
const publish = { type: 'boolean', description: 'true 生成下载卡，false 仅存入本轮工作区。' };
const string = (description: string) => ({ type: 'string', description });
const schema = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });

const SELECTION_HELP = `const s=await dom.selection() 返回用户提问时的精确选区 {ref,text,context,owner,surface}，例如 return [s.text,s.context] 读取选文和所在行或段落。s.ref 支持精确标色或按钮，跨段和链接内选文可标色；s.owner 为所在段落的 ref，支持段落样式和批注。介绍弹窗例 dom.apply('词条介绍',[{target:s.ref,button:{title:s.text,info:'词义和示例'}}])。确认框仅限用户明确要求，例 button:{confirm:'确认选择「'+s.text+'」吗？'}。标色例 style:{backgroundColor:'#ffe49d',color:'#372800',fontWeight:700}。选区对象挂载后，本轮 dom.selection() 返回同一对象及 kind，dom.update(ref,patch) 支持原位更新。`;
const CONTENT_HELP = `content:{text 或 html,placement?,style?,key?}。text 最多 ${MAX_WEB_TEXT} 字符；html 支持静态富文本、折叠、表格、MathML、行内 CSS 和内嵌位图。placement 为 after(默认)、before、append、prepend、beside、replace。例 dom.apply('双语',items.map((p,i)=>({target:p.ref,content:{text:params.译文[i]}})))。同组按原文位置和可选 key 增量更新，保留前批内容。`;
const BUTTON_HELP = `button:{label,title?,info} 为介绍弹窗（多行纯文字，最多 16000 字），button:{label,confirm} 为用户要求的确认框（最多 500 字）。每次脚本最多 ${MAX_BUTTONS} 个按钮。`;
const UPDATE_HELP = `const list=await dom.items() 或 await dom.items('组名') 返回本页有效对象数组。按钮与选文标记含 {ref,kind:'button'或'mark',group,index,text,context,rect,latest?,button?,style?,computed?}。rect 为视口位置，标记的 style 为指定值、computed 为第一段实际样式。latest 仅标记最近一次单项创建或编辑。dom.update(b.ref,{button:{title:'标题',info:'新正文'}}) 原位更新对象 b 的介绍弹窗；button:{label:'新按钮名'} 仅改按钮文字，button:{title:'新标题'} 仅改已有介绍的标题。标记更新例 dom.update(b.ref,{style:{color:'#087970'}})。批量更新例 dom.update([{target:b.ref,button:{info:'新正文'}}])。保留位置、原分组和其他项。ref 仅在当前脚本有效。`;
const QUERY_HELP = `await dom.query('main p',{limit:100,offset:0,textLimit:512,missing:'双语'}) 返回 {items,next}；await dom.queryAll(selector,options) 自动翻页返回数组。支持 within、closest、textOffset。每项含 ref、tag、text、truncated、cells?、rect、style、surface、support（after/before/beside/replace 和 reason?）。limit 1–${MAX_QUERY_ROWS}。dom.apply('操作组名',[{target:ref,style,note},{target:ref,hide:true}])，when:{event:'click'或'dblclick'或'hover',trigger:ref}。ref 仅本次有效，dom.groups 列出已有组，dom.remove(组名,id?) 撤销。每页普通改动 ${MAX_EFFECTS} 项、正文 ${MAX_BLOCKS} 块。空项跳过，逐项回执 changed、failed、adjusted。recovery 为本轮工作区未排入正文的 JSON 文件名。`;
const DOM_HELP = `dom.css('article { max-width:70ch }') 支持多条样式和 @media。dom.help('css')、dom.style.help() 查当前接口和例子。dom.theme({backgroundColor:'#e7f1e4'}) 设置整页配色和排印，dom.theme(null) 撤销。dom.style('article',{fontSize:'1.25rem',lineHeight:1.8,maxWidth:'70ch',marginInline:'auto'}) 持续匹配。CSS 接受驼峰和原名，包括布局、渐变、阴影、变量、calc 和 clamp。控件区域保留原布局。dom.on(selector,'hover'或'dblclick',style)，dom.hide(selector)，dom.note(selector,多行批注)，dom.allowCopy(selector)，dom.native(selector,events)，dom.off(selector)，dom.restore(selector?)。选择器支持 :not、:is、:has、:nth-child、[role]、a[href] 等，每层 ${SELECTOR_GROUP_LIMIT} 组共 ${SELECTOR_LIMIT} 字符。单次 ${MAX_COMMANDS} 个操作或组，每页 ${MAX_RULES} 条规则、${MAX_GROUPS} 组，批注 ${MAX_NOTE} 字。`;

function layoutReport(problems: ItemProblem[]) {
  const failed = problems.filter(p=>!p.adjusted), adjusted = problems.filter(p=>p.adjusted);
  const first = failed[0] ?? adjusted[0];
  const at = first && `${first.group ? `「${first.group}」` : ''}第 ${first.index+1} 项${first.tag ? ` <${first.tag}>` : ''}`;
  const counts = [failed.length && `${failed.length} 项未应用`, adjusted.length && `${adjusted.length} 项已调整`].filter(Boolean).join('，');
  const summary = first && `${counts}。${at}：${first.reason.slice(0,180)}`;
  const project = ({index,group,tag,queryIndex,reason}:ItemProblem) => ({index,group,tag,queryIndex,reason});
  const data = {...(failed.length && {failedCount:failed.length, failed:failed.slice(0,32).map(project)}),
    ...(adjusted.length && {adjustedCount:adjusted.length,adjusted:adjusted.slice(0,16).map(project)}),
    ...((failed.length>32 || adjusted.length>16) && {truncated:true})};
  return {failed,summary,data};
}

function mediaStatus(output: string) {
  const probe = safeJsonParse<MediaProbe>(output);
  if (!probe?.streams?.length) return { warning: '文件已生成，时长和轨道信息未读出。' };
  const types = new Set(probe.streams.filter(s => !s.disposition?.attached_pic).map(s => s.codec_type));
  const tracks = [types.has('video') && '画面', types.has('audio') && '音轨', types.has('subtitle') && '字幕'].filter(Boolean).join('和');
  const seconds = Math.round(Number(probe.format?.duration));
  const pad = (n: number) => String(n).padStart(2,'0');
  const minutes = Math.floor(seconds / 60);
  const time = seconds > 0 && Number.isFinite(seconds)
    ? `${minutes >= 60 ? `${Math.floor(minutes/60)}:${pad(minutes%60)}` : minutes}:${pad(seconds%60)}` : '';
  return { detail: [tracks, time].filter(Boolean).join(' · ') };
}

type BatchEntry = PageOutcome & { response?: ToolOutput; recoveryFiles?: GeneratedFile[] };

// 保留每个目标的状态，按页缩短长输出，不让一张页面占满消息、截断后续页面的 JSON。
function batchResult(entries: BatchEntry[]): ToolOutput {
  const files: GeneratedFile[] = [], pages: PageOutcome[] = [];
  const changes = new Set<string>();
  let contrastFixes = 0, domChanges = 0, done = 0, skipped = 0;
  const results = entries.map(({ response, recoveryFiles, ...item }) => {
    if (recoveryFiles) files.push(...recoveryFiles);
    pages.push(item);
    if (item.status === 'skipped') skipped++;
    const ui = response?.ui;
    if (!response || ui?.kind !== 'workbench') return { tabId: item.tabId, status: item.status, error: item.detail };
    done++;
    files.push(...ui.files);
    for (const name of ui.readingChanges?.split('、') || []) changes.add(name);
    domChanges += ui.domChanges || 0;
    contrastFixes += ui.contrastFixes || 0;
    const { output, actions, downloads, skipped:empty, changed, truncated, failed, failedCount, recovery, adjusted, adjustedCount } = JSON.parse(response.text);
    item.detail = [ui.warning, ui.detail, actions.length ? actions.join('；') : output].filter(Boolean).join(' ').slice(0, 300);
    return { tabId: item.tabId, status: item.status, output, actions, skipped:empty, changed, truncated, failed, failedCount, recovery, adjusted, adjustedCount, warning: ui.warning, contrastFixes: ui.contrastFixes, downloads };
  });
  const summary = { done, skipped, failed: entries.length - skipped - done };
  let text = JSON.stringify({ ...summary, pages: results });
  for (let n = 4096; n > 0 && text.length > LIMITS.toolResultMax; n >>= 1) {
    const clip = (s: string) => s.length <= n ? s : s.slice(0, n) + '…';
    const compact = results.map(r => 'error' in r ? { ...r, error: clip(r.error!) }
      : { ...r, failed:r.failed?.slice(0,1).map((e:ItemProblem)=>({index:e.index,reason:clip(e.reason)})),adjusted:undefined,warning:r.warning && clip(r.warning), output: clip(r.output), actions: [clip(r.actions.join('；'))], downloads: n < 128 ? undefined : r.downloads });
    text = JSON.stringify({ ...summary, truncated: true, pages: compact });
  }
  const warnings = entries.filter(e => e.response?.ui?.kind === 'workbench' && e.response.ui.warning).length;
  return { text, isError: !done, ui: { kind: 'workbench', pages, files, domChanges, contrastFixes, readingChanges: [...changes].join('、') || undefined,
    warning: warnings ? `${warnings} 页有保存或排版提示。` : undefined } };
}

// 工作区和资源句柄的生命周期严格限定为一个主模型的一轮问答，不跨会话或服务共享。
export function workbenchTools(ctx: ToolContext, pages: boolean, commands: BuiltinToolMeta[], permit: Permit, resolve: Resolve, work: Workspace, preview = false): ToolSpec[] {
  const {published} = work;
  ctx.workProgress = () => {
    const files = work.list().map(f => `${f.name}${published.has(work.take([f.name],IMPORT_LIMIT)[0].data) ? '（已发布）' : ''}`);
    return files.length ? `本轮工作区：${files.join('、')}` : '';
  };
  const assets = new Map<string, { url: string; session: DomSession }>();
  const disabled = ctx.settings.tools.disabled;
  const current = resolveModel(ctx.settings);
  const ref = pages ? ctx.contextTabs.find(t => t.tabId === ctx.activeTabId && !isRestrictedUrl(t.url) && !isPdfTab(t)) : undefined;
  const multi = pages && (!!ctx.targets || preview) && ((!disabled.includes('list_tabs') && (!ctx.windowTabs || ctx.windowTabs.some(t => !isRestrictedUrl(t.url) && !isPdfTab(t))))
    || ctx.contextTabs.some(t => t.tabId !== ctx.activeTabId && !isRestrictedUrl(t.url) && !isPdfTab(t)));
  const noDom = !pages ? '网页读取已关闭。'
    : !ref ? '当前没有可操作的普通网页。' : ctx.targets?.get(ref.tabId)?.error || '未连接到原网页。';
  async function unavailable(): Promise<never> {
    if (ref && ctx.targets) {
      await checkTab(ref, ctx.signal);
      ctx.targets.assertUnchanged(ref.tabId);
    }
    throw new Error(noDom);
  }
  function connected(tab?: TabRef, target?: DomTarget, session?: DomSession): session is DomSession {
    return !!(pages && session?.active && current && target && tab && session.tab.tabId === tab.tabId && session.tab.url === tab.url
      && target.tab.tabId === tab.tabId && target.tab.url === tab.url && session.documentId === target.documentId
      && session.scriptId && session.scriptId === activeScriptId(ctx.settings) && session.baseUrl === current.provider.baseUrl
      && sameModel(session.model, { providerId: current.provider.id, modelId: current.model.id }));
  }
  // 草稿只按普通网页预计可用的声明，不建立连接，也不假设有选区、插图或已有分组。
  const primary = () => preview ? !!ref && /^https?:/i.test(ref.url) : connected(ref, ctx.domTarget, ctx.domSession);
  const request = ctx.requestText ?? '';
  const temporary = /临时|暂时|只(?:限|在)?这一次|仅(?:限)?本次|(?:不(?:要|用|必)?|别)(?:保存|记住)|\btemporar(?:y|ily)\b|just this once|don['’]t save/i.test(request);
  const siteRequested = !temporary && !/(?:不[要能]|别).{0,10}(?:全站|整站|整个网站)|只(?:要|改|在|用)?(?:这|本|当前)页/.test(request)
    && /全站|整站|整个(?:网?站点?|域名)|(?:这个|该|此|本)(?:网站|站点|域名).{0,12}(?:每|都|所有|全部)|site[- ]?wide|entire (?:web)?site/i.test(request);
  const canQuery = () => !disabled.includes('read_content') && (primary() || multi);
  const canSelect = () => primary() && !!ctx.domTarget?.selection && !disabled.includes('get_selection') && canQuery();
  const canInspect = () => primary() && canQuery() && !disabled.includes('inspect_form');
  const canFill = () => canInspect() && !ctx.liveOnly && !!ctx.reviewForm && !disabled.includes('fill_form');
  const scenes = () => isSceneTask(request) || (sceneFollowup(request) && ctx.domSession?.groups.some(g => g.scenes));
  const simple = !ctx.vision && !!current && modelContext(current.model).window <= 8192 && ctx.domSession?.figures?.images.length === 1
    && !ctx.domSession.figures.more && !ctx.domSession.groups.some(g => g.scenes) && !/浮窗|浮动窗|替换|换成|插入|嵌入|overlay|svg|float/i.test(request);
  function domHelp() {
    const selection = canSelect() ? SELECTION_HELP : disabled.includes('get_selection') || disabled.includes('read_content')
      ? '操作选文需要启用「读取选中文字」和「分段阅读」。'
      : '本轮没有新的选区。';
    if (!primary() && !multi) return noDom;
    const edit = canQuery() && (ctx.domSession?.groups.some(g => g.buttons || g.marks || g.contents || g.scenes) || ctx.targets?.hasItems())
      ? UPDATE_HELP + `内容块查询例 const list=await dom.items('双语',{limit:20,offset:0,textLimit:500})，list.next 为下批 offset 或 null，kind:'content' 有 id、text、truncated、placement、layout、issue?、rect、computed 和原文 context。更新例 dom.update(b.ref,{content:{placement:'beside',style:{fontSize:'18px'}}})，可单改 text；dom.remove(b.group,b.id) 只撤一项。` : '';
    const scope = primary() ? '操作目标固定为发问时的网页，支持后台执行。' : `${noDom}可操作其他已指定的网页。`;
    const batch = multi ? 'tabIds:[数字编号,...] 限用户明确指定的本轮当前页、@ 页面和 list_tabs 已列出的页面。逐页独立运行相同代码，支持 tabId 分支，ref 和变量只在各自页面有效。多页返回 pages 含每页 status、output、actions 或原因。各页共享工作区，write 文件名须唯一，例如 write(tabId+".txt",text)。选区和输入框仅限单独操作提问页。' : '';
    const form = canInspect() ? '前台提问页：const fs=await dom.fields() 返回数组，含 id,label,kind,filled,focused?,inViewport?,rect?,options?,value?；value 仅回读模型此前提供的值。const fs=await dom.fields({config:true}) 返回配置 current、范围和 fs.prices、fs.warnings、fs.truncated。'
      + (canFill() && !formClosed.has(ctx) ? 'await dom.fields({action:"open",target:f.id}) 打开菜单并返回新数组，参数同 inspect_form。dom.fill([{id:f.id,value:字符串}]) 仅接受最新字段编号，一次脚本一批，与 fill_form 共用用户核对流程，和其他操作、文件输出互斥。配置按联动顺序应用。' : '本次字段只读。') : '';
    return scope + batch + form + edit + selection + (canQuery() ? sceneHelp(!!scenes()) + QUERY_HELP + CONTENT_HELP + BUTTON_HELP : '元素查询需要开启「分段阅读」。') + DOM_HELP;
  }
  const allowed = (name: BuiltinToolMeta['name']) => commands.some(t => t.name === name);
  function result(output: string, files: WorkFile[], show: boolean, actions: string[] = [],
    changes?: { domChanges?: number; contrastFixes?: number; readingChanges?: string; warning?: string; detail?: string }, skipped=0, truncated?:boolean, report?: Record<string,unknown>): ToolOutput {
    ctx.signal.throwIfAborted();
    const downloads = show ? deliver(files) : [];
    work.add(files, true);
    if (show) for (const f of files) published.add(f.data);
    const contrast = changes?.contrastFixes ? `已根据页面底色自动校正 ${changes.contrastFixes} 处字色。` : undefined;
    const detail = skipped ? [changes?.detail, `已跳过 ${skipped} 项空操作${actions.length ? '' : '，网页未修改'}。`].filter(Boolean).join(' ') : changes?.detail;
    return { text: scriptReceipt({ output: output.slice(-SCRIPT_OUTPUT), truncated, actions, contrast, files: work.list(), downloads: downloads.map(f => f.name),
      ...report, ...(skipped && {skipped}), ...(changes?.domChanges!==undefined && {changed:changes.domChanges}) }),
      ui: { kind: 'workbench', files: downloads, ...changes, ...(detail && {detail}) } };
  }
  const resources = resourceTools(ctx,pages,permit,work,assets);
  const currentMedia = resources.canList && resources.canFetch && !!ref;
  const pageAttachment = currentMedia && !!ctx.pageAttachment;
  ctx.linkedFiles = allowed('stage_file') && resources.canList && resources.canFetch && ctx.targets ? resources.linkedFiles : undefined;
  async function importFile(source: string, name: string): Promise<Blob> {
    if (source.startsWith('file:')) {
      const file = ctx.inputs?.find(f => `file:${f.id}` === source);
      if (!file) throw new Error('本条消息中未找到对应附件。');
      if (file.kind === 'workfile' && file.workfile) return file.workfile;
      if (file.kind === 'image' && file.dataUrl && /^data:image\/(?:png|jpeg|webp);base64,/i.test(file.dataUrl)) return (await fetch(file.dataUrl, { signal: ctx.signal })).blob();
      if (file.kind !== 'file') throw new Error('未找到附件内容。');
    }
    const parsed = parseSourceRef(source);
    if (!parsed || disabled.includes('read_content') || (parsed.kind === 'file' && !ctx.inputs?.some(f => f.id === parsed.id && f.kind === 'file'))
      || (parsed.kind === 'tab' && (!pages || !ctx.contextTabs.some(t => t.tabId === parsed.tabId)))
      || (parsed.kind === 'url' && disabled.includes('fetch_url'))) throw new Error('来源未授权。正文导入范围为当前页、@ 页面、本轮附件或已读取的 URL 文档。');
    const doc = await resolve(ctx, source);
    const text = new Blob([doc.text], { type: 'text/plain' });
    if (text.size > SCRIPT_LIMIT) throw new Error('导入正文超过 4 MB 上限。');
    return text;
  }
  const specs: ToolSpec[] = [...browserTools(ctx,pages,permit,resources.network,resources.afterAction), ...(resources.network?.specs ?? [])];
  if (allowed('stage_file') && (resources.canList || resources.canFetch)) specs.push(resources.list);
  if (ctx.resourceLookup) return specs;
  if (allowed('stage_file')) specs.push({
    name: 'stage_file', pageAttachment,
    description: '导入本轮原件，最大 256 MB。publish:true 生成下载卡。网页资源可省略 name，工具自动核对后缀。resource:编号 为资源或网络工具返回的 source，request: 仅用于查询请求记录。asset:N=脚本发现的资源，file:ID=本次附件（普通文档为文字），tab:ID=本轮页面正文，url:https://…=fetch_url 已读正文，https://…=本轮用户或搜索提供的公开直链。current:attachment 对应页面唯一文档附件；list_links 或 list_resources 返回各附件的 source。list_resources 支持展开清单。current: 默认发布，其他来源默认保留在工作区。workspace 支持按名称发布。',
    brief:pageAttachment ? '下载当前页面的附件原件。source=current:attachment 对应唯一附件，默认生成下载卡。' : currentMedia ? '提取或下载音乐、视频、文档等原件。source=current:audio 对应当前音频，publish=true 提供下载。' : '按本轮授权的来源导入原件。publish=true 提供下载。',
    parameters: schema({ source: string(pageAttachment ? 'current:attachment 对应当前页面唯一附件，resource:编号 对应指定附件' : currentMedia ? '当前唯一播放原件支持 current:audio、current:video 或 current:media；也支持 resource:编号、file:附件ID 或公开直链' : '来源编号或地址'), name: string('带扩展名的文件名，不含路径。网页资源可省略'), publish }, ['source']),
    async execute(a) {
      ctx.signal.throwIfAborted();
      if (typeof a.source !== 'string' || !a.source.trim() || a.source.length > 4096) throw new Error('source 为 1–4096 个字符的非空来源字符串。');
      const input=a.source.trim();
      const current = input.startsWith('current:');
      if (current && (!resources.canList || !resources.canFetch)) throw new Error('本轮网页资源读取或下载受限，下载未开始。');
      const source=current ? await resources.resolveCurrent(input) : input;
      const publishFile=a.publish===true || (current && a.publish===undefined);
      const remote=/^(?:resource:|asset:|https?:\/\/)/i.test(source);
      const filename=a.name===undefined && remote ? resources.defaultName(source) : a.name;
      const auto = source.startsWith('resource:') && typeof filename === 'string' && /\.auto$/i.test(filename);
      const requested = fileName(filename, publishFile && !auto);
      if (work.list().some(f => f.name === requested)) throw new Error('工作区已有同名文件。');
      if (!work.slots() || !work.remaining()) throw new Error('工作区已满。');
      await checkModelTool(ctx.settings, 'stage_file');
      ctx.signal.throwIfAborted();
      const {name,data} = remote
        ? await resources.importResource(source,requested,current ? input.slice(8) : undefined)
        : { name:requested, data:await importFile(source,requested) };
      if (!data.size || data.size > IMPORT_LIMIT) throw new Error('工作文件为空或超过 256 MB。');
      await checkModelTool(ctx.settings, 'stage_file');
      ctx.signal.throwIfAborted();
      const files = [{ name, data }];
      const downloads = publishFile ? deliver(files) : [];
      work.add(files, false);
      if (!source.startsWith('file:')) ctx.webFiles = true;
      if (downloads.length) published.add(data);
      const detail = data.size >= MB ? `${(data.size / MB).toFixed(1)} MB` : data.size >= 1024 ? `${(data.size / 1024).toFixed(1)} KB` : `${data.size} B`;
      const ui = resources.showSources({kind:'workbench',files:downloads,detail},[source]);
      return { text: JSON.stringify({ imported: name, size: data.size, sizeText: detail, files: work.list(), downloads: downloads.map(f => f.name) }), ui };
    },
  });
  if (allowed('run_script')) specs.push({
    get brief() {
      return '隔离 JavaScript 函数体，可 await、return；无 document/window、网络或系统命令。仅本轮文件可用 read(name)、bytes(name)、write(name,data)。' + scriptTip
        + (primary() || multi ? '仅按用户明确要求修改网页，内容限非敏感信息，提交由用户完成。dom.theme({backgroundColor:"#e7f1e4"}) 调整阅读配色。' : '当前无网页连接。')
        + (canQuery() ? 'const {items}=await dom.query("article p",{limit:5}); dom.apply("双语",items.map((p,i)=>({target:p.ref,content:{text:params.译文[i]}})))。支持 content.html、style、button:{title,info}。元素含 support，dom.queryAll 自动翻页，dom.css(样式表)、dom.style.help()、dom.help("css") 查用法。dom.groups 为分组，await dom.items() 返回已有对象，dom.update(ref,patch) 原位修改。ref 仅在本脚本有效。' : '')
        + (canQuery() && scenes() && !simple ? sceneHelp(false) + 'await dom.figure(图号) 对应提问时的图片。await dom.items(组名) 返回已有演示，dom.update(ref,{scene:属性对象}) 局部更新。' : '')
        + (canInspect() ? 'await dom.fields({config:true}) 返回前台配置。' + (canFill() && !formClosed.has(ctx)?'dom.fill([{id,value}]) 需单独核对。':'') : '')
        + (canSelect() ? 'await dom.selection() 返回用户选文。' : '');
    },
    name: 'run_script', get description() { return `执行自编的 JavaScript 函数体，支持 await、循环、正则、JSON、Uint8Array、return 和 console.log。无原生 document/window、网络、系统命令、import 或 Node API。每次变量重置，本轮文件共享。files 为{name,size}[]；quotes 为本次引用{before?,text,after?,result?}[]；read(name) 以 UTF-8 读取 inputs 指定的文件，bytes(name) 返回 Uint8Array。write('结果.csv',csv(二维数组)) 或 write(name,字符串或Uint8Array)，默认提供下载。${scriptTip}脚本最多 ${SCRIPT_CODE} 字符，计算 ${SCRIPT_COMPUTE/1000} 秒，可查询时含等待共 ${SCRIPT_TIMEOUT/1000} 秒，输入/输出各 4 MB。${primary() || multi ? 'page:true 或非空 selectors 提供目标页快照 page={title,scrollY,height,groups,media,playback?,truncated}。page.media 只列主文档中的播放器元素。page.playback 单独提供只读播放信息（网页声明 state/title/artist，audible 表示标签页曾发声，detached 表示未挂载的播放器）。source 为文件导入标识，page.media 的 index 为播放器控制编号。selectors 的各组结果为 page.groups[i]，元素为{tag,id?,classes?,text,cells?,href?,alt?,source?}。表格示例：selectors:["tr"] 对应 page.groups[0].map(r=>r.cells)。page.media 有 index,playing,rate,time,duration,volume,muted,loop,source?。source 是可供 stage_file 使用的 asset:N。播放器示例 media(index,{rate:1.5,time:10,volume:0.5,playing:true,loop:true,muted:false})，至少一项属性，rate 0.25–4，time 为秒数，volume 0–1。scroll(y) 滚动到纵坐标，highlight(组号,行号) 临时高亮。dom.apply 与 dom.style 支持保留标色，dom.apply 支持批注。编号从 0 起。脚本运行结束后应用操作，actions 记录执行结果。' : '当前脚本未连接网页，page 为 null。'}${domHelp()}`; },
    get parameters() {
      return schema({ code: string(`JS 函数体，支持 return。${canQuery() ? '元素查询接口：await dom.query(selector,options)。' : ''}help:true 时可省略。`), ...scriptFields, inputs: names, publish,
        ...(multi ? { tabIds: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 30, uniqueItems: true,
          description: '默认只操作提问页。其他网页限用户指定的本轮页面索引或 list_tabs 的数字编号，每批最多 30 页，例如 [17,24]。' } } : {}),
        ...(primary() || multi ? { save: { type: 'string', enum: siteRequested ? ['page','temporary','site'] : ['page','temporary'],
          description: '展示改动默认在本地保存到本页，temporary 为临时预览。' + (siteRequested ? 'site 限用户明确要求整个网站时使用，仅适用于整站通用 theme/style 的保存和撤销。' : '') },
          page: { type: 'boolean', description: '获取目标页与播放器快照。默认 false。' }, selectors: { type: 'array', items: string('CSS 选择器，例如 table tr、.item .price 或 article p:not(:empty)，每组最多 1500 项。') } } : {}) }, []);
    },
    async execute(a) {
      ctx.signal.throwIfAborted();
      if (a.pdf!==undefined) throw new Error('本轮 PDF 脚本未就绪。PDF 接口依赖目标文档和「分段阅读」授权。');
      const {code,params,show}=scriptRequest(a);
      if (a.save !== undefined && a.save !== 'page' && a.save !== 'temporary' && !(siteRequested && a.save === 'site' && !a.tabIds)) {
        throw new Error('默认保存到当前页。整站样式需用户明确要求，save:site 与 tabIds 互斥。');
      }
      const selectors = queryGroups(a.selectors ?? []);
      const inputs = code ? work.take(a.inputs ?? [], SCRIPT_LIMIT) : [];
      const files = work.list();
      const ids: unknown = a.tabIds;
      const batch = Array.isArray(ids) && ids.length > 1;
      const needsPage = a.page === true || selectors.length > 0;
      if (ids === undefined) return executePage(ref, ctx.domTarget, primary() ? ctx.domSession : undefined);
      if (!pages || !ctx.targets) throw new Error('网页读取已关闭或没有可操作的页面。');
      if (!Array.isArray(ids) || !ids.length || ids.length > 30 || ids.some(id => !Number.isSafeInteger(id) || id < 0) || new Set(ids).size !== ids.length) {
        throw new Error('tabIds 需要 1–30 个不重复的标签页数字编号。');
      }
      const results: BatchEntry[] = [];
      // 每张网页新建解释器与查询范围。串行提交，稳定分配资源编号，避免并行弹出多个确认框。
      for (const id of ids) {
        ctx.signal.throwIfAborted();
        const explicit = ctx.contextTabs.find(t => t.tabId === id);
        const tab = explicit ?? (!disabled.includes('list_tabs') ? ctx.discoveredTabs.get(id) : undefined);
        const binding = ctx.targets.get(id);
        const title = tab?.title.slice(0, 120) || '未指定的网页';
        if (!tab || !binding?.target) {
          results.push({ tabId: id, title, status: 'skipped', detail: binding?.error || '不在本次提问的页面范围内。' });
          continue;
        }
        let ready = false;
        try {
          const latest = await checkModelTool(ctx.settings, 'run_script');
          if (!explicit && latest.tools.disabled.includes('list_tabs')) throw new Error('已关闭其他标签页访问。');
          await checkTab(tab, ctx.signal);
          const dom = await ctx.targets.session(binding.target);
          if (!connected(tab, binding.target, dom)) throw new Error('目标网页连接不匹配。');
          ready = true;
          const response = await executePage(tab, binding.target, dom);
          if (response.ui?.kind !== 'workbench') return response;
          results.push({ tabId: id, title, status: 'done', detail: '', response });
        } catch (err) {
          ctx.signal.throwIfAborted();
          const recoveryFiles = err instanceof ToolError && err.ui?.kind === 'workbench' ? err.ui.files : undefined;
          results.push({ tabId: id, title, status: ready ? 'error' : 'skipped', detail: errorMessage(err).slice(0, 400), recoveryFiles });
        }
      }
      return batchResult(results);

      async function executePage(tab?: TabRef, target?: DomTarget, dom?: DomSession): Promise<ToolOutput> {
        const latest = await checkModelTool(ctx.settings, 'run_script');
        ctx.signal.throwIfAborted();
        const off = (key: BuiltinToolMeta['name']) => disabled.includes(key) || latest.tools.disabled.includes(key);
        const pdfAvailable=scriptPdfSource(ctx,pages) && !off('read_content');
        const queryable=!!dom?.active && canQuery() && !off('read_content');
        const original=queryable && !batch && dom===ctx.domSession;
        const access={selection:original && canSelect() && !off('get_selection'), figure:original && !!dom?.figures?.images.length && !off('list_images'),
          fields:original && canInspect() && !off('inspect_form'), fill:original && canFill() && !formClosed.has(ctx) && !off('inspect_form') && !off('fill_form')};
        if (!code) {
          const help=scriptHelp({domRules:dom?.active ? dom.rules : undefined,canQuery:queryable,access,pdfAvailable});
          return result(JSON.stringify(help),[],false,[],{detail:'已查看脚本帮助'});
        }
        if (selectors.length && off('read_content')) throw new Error('「分段阅读」已停用。');
        if (needsPage && (!dom || !target)) throw new Error(noDom);
        const snap = needsPage && dom ? await snapshot(dom.tab, dom.documentId, selectors, !off('list_links'), !off('list_images'), assets.size, ctx.signal, !off('read_content')) : null;
        if (snap && dom) for (const url of snap.assets) assets.set(`asset:${assets.size}`, { url, session: dom });
        const refs = new Set<string>();
        const images = new Set<string>();
        const managed = new Map<string, ManagedItem>();
        const rows = new Map<string,{tag:string;queryIndex:number}>();
        let scope: string | undefined;
        let fields: ToolOutput['ui'];
        const query = async (raw: unknown) => {
          ctx.signal.throwIfAborted();
          if (!dom?.active || !canQuery() || off('read_content')) throw new Error('网页连接已断开或分段阅读已关闭。');
          if (raw && typeof raw === 'object' && 'fields' in raw) {
            ctx.formAccessed = true;
            if (Object.keys(raw).length !== 1 || (raw.fields!==true && (!raw.fields || typeof raw.fields!=='object' || Array.isArray(raw.fields)))) throw new Error('字段查询只接受查看选项。');
            if (batch || dom !== ctx.domSession || !canInspect()) throw new Error('识别字段需开启网页输入，并单独查询提问页。');
            const data = await inspectFields(ctx,raw.fields===true ? {} : raw.fields as Record<string,unknown>);
            fields = fieldSummary(data.fields, data.truncated);
            return data;
          }
          let request: PageQuery;
          if (raw && typeof raw === 'object' && 'selection' in raw) {
            if (batch || dom !== ctx.domSession) throw new Error('选区只可在提问时的原网页单独操作。');
            if (off('get_selection') || raw.selection !== true || Object.keys(raw).length !== 1) throw new Error('「读取选中文字」已关闭或选区查询参数无效。');
            if (!target?.selection) throw new Error('本轮没有新的选区。');
            request = { selection: target.selection };
          } else if (raw && typeof raw === 'object' && 'items' in raw) {
            request = itemQuery(raw, !off('get_selection'));
          } else if (raw && typeof raw === 'object' && 'figure' in raw) {
            if (!dom.figures || off('list_images') || batch || dom !== ctx.domSession || typeof raw.figure !== 'number' ||
              !Number.isSafeInteger(raw.figure) || Object.keys(raw).length !== 1) throw new Error('插图不可用或查询参数无效。插图编号仅适用于提问时的原网页。普通元素查询接口：dom.query(selector,options)。');
            request = { figure: raw.figure };
          } else request = checkedQuery(raw, refs);
          const response = await dom.query(scope ??= uid('script'), request, ctx.signal);
          for (const [index,item] of response.items.entries()) {
            rows.set(item.ref,{tag:item.tag,queryIndex:('offset' in request ? request.offset ?? 0 : 0)+index});
            if (off('list_images')) delete item.image;
            if (item.image) images.add(item.ref);
            refs.add(item.ref);
            if (item.owner) refs.add(item.owner);
            if (item.managed) managed.set(item.ref, item.managed);
          }
          return response;
        };
        try {
          const run = await runProgram({ code, params, access, pdfAvailable, files, inputs, page: snap?.page ?? null, tabId: dom?.tab.tabId,
            domRules: dom?.active ? dom.rules : undefined, domGroups: dom?.active ? dom.groups : undefined,
            quotes: (ctx.quotes || []).map(q => ({ before: q.context?.before, text: q.text, after: q.context?.after, result: q.result?.text })) },
            ctx.signal, queryable ? query : undefined).catch(error => {
            const missing = /^cannot read property '([a-zA-Z]{1,32})' of undefined$/.exec(error?.message);
            if (!dom && missing && new RegExp(`\\bdom\\s*\\.\\s*${missing[1]}\\b`).test(code)) return unavailable();
            if (pdfAvailable && missing && /\bpdf\s*\./.test(code)) throw new Error('本次脚本未绑定 PDF。参数 pdf 可选 "current"、"tab:编号" 或 "file:附件ID"，help:true 返回对应文档的接口。');
            if (dom && scenes() && /计算超过|interrupted|本地命令运行超时/.test(error?.message)) {
              throw new Error('脚本执行超时，页面未修改。');
            }
            throw error;
          });
          ctx.signal.throwIfAborted();
          const current = await checkModelTool(ctx.settings, 'run_script');
          if ((scope || selectors.length) && current.tools.disabled.includes('read_content')) throw new Error('分段阅读已关闭，未提交脚本结果。');
          ctx.signal.throwIfAborted();
          if (scope && !dom?.active) throw new Error('网页连接已断开。');
          const {actions:commands,skipped,indices} = scriptActions(run.actions, managed);
          if (dom && (scope || needsPage || commands.length)) {
            ctx.targets?.assertUnchanged(dom.tab.tabId);
            ctx.scriptPage = dom.tab.tabId;
            if (run.files.length) ctx.webFiles = true;
          }
          const fill = run.actions.find(a => a && typeof a === 'object' && 'op' in a && a.op === 'fill') as Record<string, unknown> | undefined;
          if (fill) {
            ctx.formAccessed = true;
            if (batch || !dom || dom !== ctx.domSession || !canFill()) throw new Error('填写字段需开启网页输入和填写权限，并单独操作提问页。');
            if (run.actions.length !== 1 || run.files.length || Object.keys(fill).some(k => k !== 'op' && k !== 'changes')) {
              throw new Error('每次脚本仅支持一次 dom.fill([{id,value}])，与其他操作和文件输出互斥。');
            }
            if (Array.isArray(fill.changes) && !fill.changes.length) {
              return {text:JSON.stringify({applied:[],verified:[],skipped:[],note:'筛选后没有待填项。'}),ui:{kind:'text',preview:'没有待填项'}};
            }
            return fillForm({ changes: fill.changes }, ctx);
          }
          work.check(run.files, true);
          const domCommands = commands.filter(c=>isObject(c) && Object.hasOwn(c,'op'));
          const liveCommands = commands.filter(c=>!isObject(c) || !Object.hasOwn(c,'op'));
          const plan = formatBatch(domCommands, refs, managed, rows, indices);
          const actions = plan.actions;
          if (domCommands.length && !dom?.active) throw new Error(noDom);
          if (plan.problems.some(p=>!p.adjusted) && actions.some(a=>a.op==='remove' || a.op==='restore')) {
            throw new Error(`${plan.problems.find(p=>!p.adjusted)!.reason} 已保留原有改动。`);
          }
          if (liveCommands.length && (!snap || !dom)) throw new Error('播放器控制、滚动和临时高亮需要页面快照（page:true 或非空 selectors）。');
          const live = snap ? checkedActions(liveCommands,snap.page) : [];
          if (live.length) {
            await permit(ctx, 'action', '允许更改这个网页？', `${dom!.tab.title.slice(0, 100)}（${new URL(dom!.tab.url).hostname}）\n\n${live.map(describeAction).join('；')}`);
            await checkModelTool(ctx.settings, 'run_script');
            if (!dom!.active) throw new Error('原网页连接已断开，未执行操作。');
          }
          const perform = async () => {
            if (!live.length || !snap || !dom) return [];
            const applied = await applyActions(dom.tab, snap, live, ctx.signal);
            if (live.some(a=>a.kind==='media')) resources.afterAction(dom);
            return applied;
          };
          if (domCommands.length && dom) {
            await checkTab(dom.tab, ctx.signal);
            if (!connected(tab, target, dom)) throw new Error(noDom);
            if (actions.some(action => 'items' in action && action.items.some(i => i.scene))) {
              // 用户指定原图演示时，两种入口都保留原图；另绘或替换按用户明确要求处理。
              if (!batch && dom === ctx.domSession && dom.figures?.images.length && explainOnImage(request)) {
                for (const action of actions) if (action.op === 'batch') for (const {scene,target} of action.items) {
                  if (!scene) continue;
                  if (!images.has(target)) throw new Error('原图演示的目标须为本轮图片。图号对应 dom.figure(图号) 或 show_scene 的 figure。');
                  scene.placement = 'overlay';
                }
              }
              if (current.tools.disabled.includes('read_content') || (dom.figures && current.tools.disabled.includes('list_images'))) {
                throw new Error('网页阅读设置已变化，未挂载演示。');
              }
            }
            const save = fields || ctx.inspectedFields || ctx.formAccessed || temporary ? 'temporary' : a.save;
            const reply = !actions.length ? {results:[],applied:0,issues:[],skipped:0,contrastFixes:undefined,warning:undefined,readingChanges:undefined}
              : save ? await dom.change(actions, ctx.signal, scope, save)
              : scope ? await dom.change(actions, ctx.signal, scope) : await dom.change(actions, ctx.signal);
            for (const problem of reply.issues ?? []) plan.collect(problem);
            const domChanges = reply.applied ?? actions.reduce((n,a)=>n+('items' in a ? a.items.length : 1),0) - (reply.skipped ?? 0);
            const {failed,summary,data} = layoutReport(plan.problems);
            let recovery: string | undefined, recoveryIssue = '';
            const generated = [...run.files];
            if (plan.drafts.size && !fields && !ctx.inspectedFields && !ctx.formAccessed && !temporary && save!=='temporary') {
              const records=Array.from(plan.drafts,([{group,index,tag,queryIndex,reason},text])=>({group,index,tag,queryIndex,reason,text}));
              const name=`未排入正文-${uid('batch')}.json`;
              const file = {name,data:new Blob([JSON.stringify(records,null,2)],{type:'application/json'})};
              if (work.slots()>generated.length && work.remaining() >= generated.reduce((n,f)=>n+f.data.size,file.data.size)) {
                generated.push(file);recovery=name;ctx.webFiles=true;
              } else recoveryIssue = '本轮工作区已满，未生成剩余原稿文件。';
            }
            if (!domChanges && !reply.skipped && failed.length && !live.length) {
              if (!recovery) throw new Error([summary,recoveryIssue].filter(Boolean).join(' '));
              work.add(generated,true);
              const files=show ? deliver(generated) : [];
              if (show) for (const f of generated) published.add(f.data);
              throw new ToolError(`${summary} 本轮工作文件：${recovery}`,undefined,{kind:'workbench',files});
            }
            const results = [...reply.results];
            let actionError = '';
            try { results.push(...await perform()); }
            catch(err) { ctx.signal.throwIfAborted();actionError=errorMessage(err).slice(0,240);results.push(actionError); }
            const warning = [summary,recoveryIssue,reply.warning,actionError].filter(Boolean).join(' ') || undefined;
            return result(run.output, generated, show, results, {
              domChanges, readingChanges: reply.applied === undefined && domChanges ? readingChanges(actions) : reply.readingChanges,
              contrastFixes: reply.contrastFixes, warning,
              ...(reply.skipped && {detail:`已跳过 ${reply.skipped} 段相同内容。`}),
            },skipped,run.truncated,{...data,recovery,warning});
          }
          const applied = await perform();
          const response = result(run.output, run.files, show, applied, skipped && !applied.length ? {domChanges:0} : undefined, skipped, run.truncated);
          if (fields && !run.files.length && !applied.length && ids === undefined) response.ui = fields;
          return response;
        } finally { if (scope) dom?.release(scope); }
      }
    },
  });
  const script = specs.find(t => t.name === 'run_script');
  if (script && scenes() && !ctx.comparison && canQuery() && primary()) {
    specs.push(sceneTool(script, simple));
  }
  if (allowed('run_ffmpeg')) specs.push({
    name: 'run_ffmpeg', description: '仅指定 inputs:[文件名] 时，ffprobe 返回格式、轨道与时长。转换参数为 inputs、args、output，工具自动插入 -i 与输出名。合并视频和独立音轨例 ["-map","0:v:0","-map","1:a:0","-c","copy"]，文字字幕示例 ["-map","0:s:0"] 对应 .srt 或 .vtt 输出。支持 -ss -t -to、-vn/-an、-c:a/-c:v、-b:a/-b:v、-ar/-ac、-r、-frames:v、-preset、-crf、-af/-vf。输入合计上限 256 MB，输出上限 128 MB，超时 5 分钟。仅处理本机工作区内未受保护的媒体文件。inputs 为 1–8 个工作文件名，不支持网址、路径或播放列表。',
    brief:'inputs 单文件探测轨道与时长；传 args 和 output 可剪辑、转码及合并音画（-map 0:v:0 -map 1:a:0 -c copy）。',
    parameters: schema({ inputs: names, args: { type: 'array', items: string('单个命令行参数或值，例 ["-t","10","-vn","-c:a","libmp3lame"]') }, output: string('新文件名含扩展名，例如 clip.webm'), publish }, ['inputs']),
    async execute(a) {
      const job = mediaJob(work, a);
      await checkModelTool(ctx.settings, 'run_ffmpeg');
      const { output, files } = await runMedia(job, ctx.signal);
      await checkModelTool(ctx.settings, 'run_ffmpeg');
      return result(output, files, a.publish !== false, [], mediaStatus(output));
    },
  });
  for (const spec of specs) spec.label ??= commands.find(t => t.name === spec.name)?.label;
  if (allowed('stage_file')) specs.push(...fileTools(ctx,work,permit,allowed('run_ffmpeg'),published));
  return specs;
}
