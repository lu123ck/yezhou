import { blobToDataUrl } from '@/core/browser/tabs';
import { headingsFromMarkdown } from '@/core/content/markdown';
import type { SourceDoc } from '@/core/content/sources';
import { decodeText, parseDocument } from '@/core/files';
import type { Permit, ToolContext, ToolSpec } from '@/core/tools/types';
import { checkModelTool, resolveModel } from '@/shared/settings';
import { deliver, fileName, type Workspace } from './files';
import { IMPORT_LIMIT, MB, WORKSPACE_LIMIT, type WorkFile } from './protocol';
import { parseCaptions, renderTranscript, type Transcript } from './subtitles';
import { transcribeAudio } from './transcript';
import { runFrames } from './worker';

const string = { type:'string' };
const schema = (properties: Record<string,unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties:false });
const publish = { type:'boolean', description:'默认提供下载，false 仅存入本轮工作区。' };
const textFormats = ['txt','srt','vtt'] as const;
type TextFormat = typeof textFormats[number];
const outputName = (base: string, format: string) => fileName(`${base}.${format}`,true);
const unsupported = '工作区检索支持文字、字幕、表格和文档。media_text 支持提取文字稿。';

async function workText({ name, data }: WorkFile): Promise<SourceDoc> {
  if (!/\.(txt|md|log|csv|tsv|srt|vtt|jsonl?|xml|ya?ml|ics|pdf|docx|xlsx|pptx)$/i.test(name)) throw new Error(unsupported);
  if (data.size > 24 * MB) throw new Error('可检索文档最多 24 MB。');
  const parsed = await parseDocument({ data: await data.arrayBuffer(), name, keepLinks:false });
  if (!parsed.text.trim() || parsed.meta.scanned) throw new Error('工作文件没有可提取文字。');
  return { id:`work:${name}`, kind:'file', title:name, summary:parsed.summary, text:parsed.text,
    headings:headingsFromMarkdown(parsed.text), updatedAt:Date.now(), meta:parsed.meta };
}

export function fileTools(ctx: ToolContext, work: Workspace, permit: Permit, ffmpeg: boolean, published: WeakSet<Blob>): ToolSpec[] {
  const speech = new WeakMap<Blob, Promise<Transcript>>();
  const docs = new Map<string,Promise<SourceDoc>>();
  const off = ctx.settings.tools.disabled;
  const grant = async (media = false) => {
    ctx.signal.throwIfAborted();
    const latest = await checkModelTool(ctx.settings,'stage_file');
    if (media) await checkModelTool(ctx.settings,'run_ffmpeg');
    ctx.signal.throwIfAborted();
    return latest;
  };
  const file = (name: unknown) => work.take([name],IMPORT_LIMIT)[0];
  async function readable(media = false) {
    const latest = await grant(media);
    if (off.includes('read_content') || latest.tools.disabled.includes('read_content')) throw new Error('分段阅读已关闭。');
  }
  if (!off.includes('read_content')) ctx.workDocument = async name => {
    await readable();
    const source = file(name);
    if (!docs.has(name)) {
      if (docs.size >= 3) docs.delete(docs.keys().next().value!);
      docs.set(name,workText(source));
    }
    const doc = await docs.get(name)!;
    await readable();
    return doc;
  };
  const manage: ToolSpec = {
    name:'workspace',label:'管理工作文件',
    description:'list 返回本轮文件和剩余空间。publish 按 names 发布 1–8 个文件，跳过已发布项；remove 按 names 移除 1–24 个文件，保留历史记录。read_content、search_content 支持 work:文件名 标识的文字稿和文档。',
    parameters:schema({ action:{ type:'string', enum:['list','publish','remove'] }, names:{type:'array',items:string,maxItems:24} },['action']),
    async execute({action,names}) {
      await grant();
      const files: WorkFile[] = [];
      let removed: string[] = [];
      if (action === 'publish') {
        if (!Array.isArray(names) || !names.length || names.length > 8 || new Set(names).size !== names.length) throw new Error('每次可发布 1–8 个不同的工作文件。');
        const inputs = work.take(names,WORKSPACE_LIMIT).filter(f => !published.has(f.data));
        files.push(...deliver(inputs));
        for (const item of inputs) published.add(item.data);
      } else if (action === 'remove') {
        removed = work.remove(names);
        for (const name of removed) docs.delete(name);
      } else if (action !== 'list') throw new Error('action 可选 list、publish 或 remove。');
      return {text:JSON.stringify({files:work.list(),remainingBytes:work.remaining(),removed,downloads:files.map(f => f.name)}),
        ui:{kind:'workbench', files, detail: action === 'list' ? `共 ${work.list().length} 个文件` : action === 'remove' ? `已移除 ${removed.length} 项` : !files.length ? '此前已发布' : undefined} };
    },
  };
  const canTranscribe = ffmpeg && !ctx.liveOnly;
  const text: ToolSpec = {
    name:'media_text',label:'提取文字稿',
    description:'mode=captions 从工作区的 SRT、VTT、JSON 或 TXT 字幕文件提取文字稿和时间轴，上限 8 MB。' + (canTranscribe ? 'mode=speech 仅限用户明确要求语音转写，经用户确认后将本机提取的第一条音轨（MP3）发给当前主供应商，可能另行收费。同一文件本轮仅尝试一次，拒绝或失败即停止。' : '')
      + 'input 是工作文件名，name 是不含扩展名的输出名。formats 可选 txt、srt、vtt，默认 txt、srt；缺少有效时间戳时仅输出 txt。preview 最多 1200 字，sources 含可分段阅读的 work: 编号。',
    brief:'captions 从工作文件提取字幕文字。' + (canTranscribe ? 'speech 仅限用户明确要求语音转写，确认后发送音轨给主供应商，可能收费。' : ''),
    parameters:schema({ input:string, mode:{type:'string',enum:canTranscribe ? ['captions','speech'] : ['captions']}, name:string,
      formats:{type:'array',items:{type:'string',enum:textFormats},minItems:1,maxItems:3,uniqueItems:true},
      ...(canTranscribe ? {language:{type:'string',description:'可选，音频语言如 zh、en'}} : {}), publish },['input','mode','name']),
    async execute(a) {
      const voice = a.mode === 'speech';
      if (voice && ctx.liveOnly) throw new Error('本轮限用已加载的内容，音轨未发送。');
      if (voice && !ffmpeg) throw new Error('当前模型未开启「运行 FFmpeg」，音轨未发送。');
      if (!voice && a.mode !== 'captions') throw new Error('mode 无效，字幕提取为 captions，语音识别为 speech。');
      await readable(voice);
      const input = file(a.input);
      if (typeof a.name !== 'string' || !a.name || a.name.length > 81 || /\.(?:txt|srt|vtt)$/i.test(a.name)) throw new Error('name 是不含扩展名的输出名，限 1–81 个字符。');
      const formats: TextFormat[] = a.formats ?? ['txt','srt'];
      if (!Array.isArray(formats) || !formats.length || formats.length > 3 || new Set(formats).size !== formats.length
        || formats.some(f => !textFormats.includes(f))) throw new Error('formats 为 1–3 项的数组，可选 txt、srt、vtt，各项互异。');
      const taken = new Set(work.list().map(f => f.name));
      for (const f of formats) if (taken.has(outputName(a.name,f))) throw new Error('工作区已有同名输出文件。');
      if (formats.length > work.slots() || !work.remaining()) throw new Error('文字稿超出工作区剩余文件数或容量。');
      let transcript: Transcript;
      if (voice) {
        if (!speech.has(input.data)) speech.set(input.data,transcribeAudio(input,ctx,a.language));
        transcript = await speech.get(input.data)!;
      } else {
        if (!/\.(srt|vtt|json|txt)$/i.test(input.name) || input.data.size > 8 * MB) throw new Error('captions 支持 8 MB 以内的 SRT、VTT、JSON 或 TXT 字幕文件。run_ffmpeg 支持导出容器内的文字字幕轨。');
        transcript = parseCaptions(decodeText(await input.data.arrayBuffer()));
      }
      if (!transcript.text.trim()) throw new Error('未识别到字幕或语音文字。');
      await readable(voice);
      const actual: TextFormat[] = transcript.cues.length ? formats : ['txt'];
      const outputs = actual.map(f => ({ name:outputName(a.name,f), data:new Blob([renderTranscript(transcript,f)],{ type:'text/plain;charset=utf-8' }) }));
      const downloads = a.publish === false ? [] : deliver(outputs);
      work.add(outputs,true);
      if (downloads.length) for (const output of outputs) published.add(output.data);
      const { text, cues, duration, language, warning } = transcript;
      const end = cues.reduce((n,c) => Math.max(n,c.end),0);
      const label = voice ? '语音转写' : '字幕';
      return { text:JSON.stringify({ type:label, characters:text.length, language, duration, cues:cues.length, coverage:cues.length ? [cues[0].start,end] : undefined,
        warning, preview:text.slice(0,1200), partialPreview:text.length>1200, sources:outputs.map(f => `work:${f.name}`), downloads:downloads.map(f => f.name) }),
        ui:{kind:'workbench',files:downloads,detail:`${label} · ${text.length.toLocaleString('zh-CN')} 字`,warning} };
    },
  };
  const frames: ToolSpec = {
    name:'sample_frames',label:'抽取视频画面',
    description:'input 为视频工作文件名。times 为 1–6 个时点（0–86400 秒），每个时点输出一帧 JPEG，近黑帧可能由随后一秒内的画面替代。seconds 为请求时点。width 为 160–1280 的整数，默认 960。name 为工作区文件名前缀，文件名如 frame-1.jpg。' + (ctx.vision && !off.includes('view_image')
      ? 'view:true 按时点顺序将所选画面发给视觉模型。name 和 view:true 至少一项。' : '当前仅支持本地导出，name 必填。'),
    parameters:schema({input:string,times:{type:'array',items:{type:'number',minimum:0,maximum:86400},minItems:1,maxItems:6},
      width:{type:'integer',minimum:160,maximum:1280}, name:string, publish,
      ...(ctx.vision && !off.includes('view_image') ? {view:{type:'boolean'}} : {})},['input','times']),
    async execute(a) {
      const verify = async () => {
        const latest = await grant(true);
        if (a.view === true && (!ctx.vision || !resolveModel(latest)?.model.vision || off.includes('view_image') || latest.tools.disabled.includes('view_image'))) {
          throw new Error('查看视频画面需开启「查看图片」并使用视觉模型。');
        }
      };
      await verify();
      const input = file(a.input);
      if (!Array.isArray(a.times) || a.times.length < 1 || a.times.length > 6 || !a.times.every((n: unknown) => typeof n === 'number' && n >= 0 && n <= 86400)) throw new Error('times 为 1–6 个抽帧时点，范围为 0–86400 秒。');
      if (a.name === undefined && a.view !== true) throw new Error('输出需要文件名前缀 name 或 view:true。');
      const names = a.name === undefined ? [] : a.times.map((_: number,i: number) => outputName(`${a.name}-${i+1}`,'jpg'));
      if (a.name !== undefined && (typeof a.name !== 'string' || !a.name || work.list().some(f => names.includes(f.name)))) throw new Error('name 必须为非空字符串，生成的文件名与已有文件名互异。');
      if (a.view === true) await permit(ctx,'read','把视频画面发给视觉模型？',`${input.name} · ${a.times.length} 张画面\n画面中的文字和个人信息也会随图片发送。`);
      await verify();
      const sampled = await runFrames(input,a.times,a.width ?? 960,ctx.signal);
      const images = a.view === true ? await Promise.all(sampled.map(f => blobToDataUrl(f.data))) : undefined;
      await verify();
      const files = sampled.slice(0,names.length).map(({data},i) => ({ name:names[i],data }));
      const downloads = a.publish === false ? [] : deliver(files);
      work.add(files,true);
      if (downloads.length) for (const f of files) published.add(f.data);
      return {text:JSON.stringify({seconds:a.times,files:names,downloads:downloads.map(f=>f.name),imagesAttached:!!images}),images,
        ui:{kind:'workbench',files:downloads,detail:`${sampled.length} 帧`} };
    },
  };
  return [manage,...(!off.includes('read_content') ? [text] : []),...(ffmpeg ? [frames] : [])];
}
