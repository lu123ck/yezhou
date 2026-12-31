import { readLimited, serviceUrl } from '@/core/browser/fetch';
import { normalizeBaseUrl } from '@/core/llm/chat';
import { ToolError, type ToolContext } from '@/core/tools/types';
import { abortError, combineSignals } from '@/core/util/async';
import { safeJsonParse } from '@/core/util/text';
import { enabledModel, loadSettings, modelToolEnabled, parseHeaders, providerLabel } from '@/shared/settings';
import type { Settings } from '@/shared/types';
import { extension, fileName } from './files';
import { IMPORT_LIMIT, MB, type MediaProbe, type WorkFile } from './protocol';
import { captionText, parseCaptions, type Cue, type Transcript } from './subtitles';
import { runMedia } from './worker';

export { parseCaptions, renderTranscript, type Cue, type Transcript } from './subtitles';

const SEGMENT = 600, MAX_SEGMENTS = 18;
const changed = '主模型、转写配置已变化或工具已关闭，本轮转写已停止。';
// 只允许本模块构造的固定错误进入工具记录，不透传请求、响应、配置或 FFmpeg 日志。
class SpeechError extends ToolError {}

function requested(request: string, filename: string) {
  // 转写授权仅取自本轮用户原话，排除文件名、页面文字、模型参数和引文。
  const text = request.replaceAll(filename, ' ').replace(/https?:\/\/[^\s，。；！？]+|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`/gi, ' ').replace(/\s+/g, ' ').trim();
  const veto = /(?:不(?!到)|(?<!识)别|禁止|拒绝|无需|避免)[^，。；,;]{0,20}(?:转写|转录|听写|识别|转(?:换)?[成为]?(?:文字|文本)|逐字稿|文字稿|提取.{0,15}文字|上传|外发|外传|发(?:送|给|到|往|出|音频|音轨|视频|[，。；,;]|$)|传给|传到|联网|云端|收费|付费|调用)/;
  const local = /(?:仅|只).{0,10}(?:字幕|本地)|离线|本地(?:处理|识别|转写|转录)|不出(?:本地|设备)|画面.{0,8}(?:文字|文本)|\bOCR\b/i;
  const mention = /如何|怎么|什么是|是什么意思|(?:介绍|解释|推荐|比较|了解|查找).{0,10}(?:语音识别|转写|转录)|(?:转写|语音识别)(?:功能|模型|接口|教程|原理|软件)|(?:翻译|校对|总结|润色).{0,8}(?:已有|这份|原有|现有)(?:的)?(?:文字稿|逐字稿|转写稿)/;
  const exclude = /\b(?:do not|don['’]t|no(?! (?:subtitles?|captions?))|never|without|avoid|how (?:do|to))\b.{0,30}(?:transcri|upload|send|external|cloud|speech|paid)|\b(?:(?:captions?|subtitles?|local|offline) only|only (?:the )?(?:captions?|subtitles?))\b/i;
  if (veto.test(text) || local.test(text) || mention.test(text) || exclude.test(text)) return false;
  return /转写|转录|听写|语音识别|逐字稿|文字稿|转(?:换)?[成为]?\s*(?:文字|文本|文稿)|(?:生成|制作|自动识别).{0,8}字幕/.test(text)
    || /(?:提取|导出|整理|识别|获取|给我).{0,20}(?:视频|音频|录音|语音|音轨|播客|讲话|发言|人声)(?:中|里|的|面|所有|全部|说话|说的|内容|对应|\s)*(?:文字|文本|台词|文稿|文案)/.test(text)
    || /(?:视频|音频|录音|语音|音轨|播客).{0,16}(?:提取|导出|整理|识别|获取)(?:出|成|为|一下|全部|所有|\s)*(?:文字|文本|台词|文稿)/.test(text)
    || /\b(?:transcribe|transcripts?|speech[- ]to[- ]text|(?:convert|extract|turn).{0,30}(?:audio|video|recording|speech).{0,16}text)\b/i.test(text);
}

function service(ctx: ToolContext) {
  // 转写可能收费，绑定用户选定的主供应商，原选项不可用时停止。
  const main = enabledModel(ctx.settings, ctx.settings.defaultModel);
  if (!main) throw new SpeechError(changed);
  const { id, name, baseUrl, apiKey, headers, transcriptionModel } = main.provider;
  const chatId = main.model.id;
  const model = transcriptionModel?.trim() || 'whisper-1';
  const url = serviceUrl(normalizeBaseUrl(baseUrl));
  if (/[?#]/.test(baseUrl) || !/^[\p{L}\p{N}._:@+\/-]{1,128}$/u.test(model)) throw new SpeechError('供应商地址含查询参数或片段，或转写模型 ID 格式无效。');
  url.pathname = url.pathname.replace(/\/+$/, '') + '/audio/transcriptions';
  const auth = new Headers(parseHeaders(headers));
  // multipart 的 boundary 必须由 fetch 按本次 FormData 生成，而不是沿用聊天请求的 JSON 类型。
  for (const field of ['content-type', 'content-length', 'cookie', 'cookie2']) auth.delete(field);
  const key = apiKey.trim();
  if (key && !auth.has('authorization')) auth.set('Authorization', `Bearer ${key}`);
  const secrets = [key];
  for (const [field, value] of auth) if (/auth|token|key|secret/i.test(field)) secrets.push(value.replace(/^(?:Bearer|Basic)\s+/i, ''));
  const containsSecret = (text: string) => secrets.some(s => s && text.includes(s));
  const label = captionText(providerLabel(ctx.settings, main.provider)).replace(/\s+/g, ' ').slice(0, 100) || url.hostname;
  if (containsSecret(decodeURIComponent(url.href)) || containsSecret(`${label}\n${model}`)) {
    throw new SpeechError('供应商地址、名称或转写模型 ID 含敏感信息，转写已停止。');
  }

  function authorized(settings: Settings) {
    const current = enabledModel(settings, settings.defaultModel), p = current?.provider;
    return current?.model.id === chatId && p?.id === id && p.name === name && p.baseUrl === baseUrl && p.apiKey === apiKey
      && p.headers === headers && p.transcriptionModel === transcriptionModel && !settings.tools.disabled.includes('read_content')
      && modelToolEnabled(settings, 'stage_file') && modelToolEnabled(settings, 'run_ffmpeg');
  }
  async function verify() {
    ctx.signal.throwIfAborted();
    const latest = await loadSettings();
    ctx.signal.throwIfAborted();
    if (!authorized(ctx.settings) || !authorized(latest)) throw new SpeechError(changed);
  }
  return { model, url, label, auth, verify, containsSecret };
}

async function probe(input: WorkFile, signal: AbortSignal) {
  const { output } = await runMedia({ inputs: [input], args: [] }, signal);
  const metadata = safeJsonParse<MediaProbe>(output);
  const audio = metadata?.streams?.find(s => s.codec_type === 'audio');
  if (!audio) throw new SpeechError('未找到可转写的音轨，文件未上传。');
  const seconds = Number(audio.duration) > 0 ? Number(audio.duration) : Number(metadata?.format?.duration);
  if (!(seconds > 0 && Number.isFinite(seconds))) throw new SpeechError('未读到有效的音频时长，文件未上传。');
  if (seconds > SEGMENT * MAX_SEGMENTS) throw new SpeechError(`音频超过 ${SEGMENT * MAX_SEGMENTS / 3600} 小时上限，文件未上传。`);
  return seconds;
}

async function extract(input: WorkFile, index: number, length: number, signal: AbortSignal) {
  const output = `audio-${index + 1}.mp3`;
  const args = ['-ss', String(index * SEGMENT), '-t', String(+length.toFixed(6)), '-map', '0:a:0', '-vn', '-sn', '-dn',
    '-map_chapters', '-1', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k'];
  const result = await runMedia({ inputs: [input], args, output }, signal);
  const audio = result.files.find(f => f.name === output)?.data;
  const tracks = safeJsonParse<MediaProbe>(result.output)?.streams;
  const track = tracks?.[0];
  if (!(audio instanceof Blob) || audio === input.data || !audio.size || audio.size > 8 * MB || audio.type.startsWith('video/')
    || tracks?.length !== 1 || track?.codec_type !== 'audio' || track.codec_name !== 'mp3' || Number(track.sample_rate) !== 16000 || track.channels !== 1) {
    throw new SpeechError('本地音轨提取失败，已停止转写。');
  }
  return { name: output, data: audio.slice(0, audio.size, 'audio/mpeg') };
}

async function upload(audio: WorkFile, target: ReturnType<typeof service>, stop: AbortSignal, language?: string) {
  const { model, url, auth, containsSecret } = target;
  const body = new FormData();
  body.append('file', audio.data, audio.name);
  body.append('model', model);
  body.append('response_format', /whisper/i.test(model) ? 'verbose_json' : 'json');
  if (language) body.append('language', language);
  const { signal, dispose } = combineSignals([stop], 180_000);
  try {
    signal.throwIfAborted();
    const response = await fetch(url.href, { method: 'POST', body, headers: auth, signal,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (!response.ok) throw new SpeechError(`语音转写请求失败（HTTP ${response.status}），本轮转写已停止。`);
    const mime = response.headers.get('content-type') || '';
    if (!response.body || /html|xml|^(audio|video|image)\//i.test(mime)) throw new SpeechError('语音服务未返回有效的文字。');
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await readLimited(response.body, 2 * MB)).trim();
    signal.throwIfAborted();
    const part = parseCaptions(raw);
    // 无时间轴的正文仅接受转写端点的纯文字响应，排除错误 JSON、网页和调试信息。
    if (!part.text && !/json/i.test(mime) && !/^(?:\{|\[\s*[\]{]|<!|<html|error[:：])/i.test(raw)) part.text = captionText(raw);
    if (!part.text || containsSecret(part.text) || containsSecret(part.language || '') || part.cues.some(c => containsSecret(c.text))) {
      throw new SpeechError('语音服务未返回有效的文字，转写已停止。');
    }
    return part;
  } catch (err) {
    if (signal.aborted) throw new SpeechError('语音转写超时，本轮转写已停止。');
    throw err;
  } finally { dispose(); }
}

/** 仅由本轮工作区调用；调用方按 Blob 缓存首次 Promise，包括取消和失败，不跨任务复用。 */
export async function transcribeAudio(file: WorkFile, ctx: ToolContext, language?: string): Promise<Transcript> {
  try {
    ctx.signal.throwIfAborted();
    if (!requested(ctx.requestText || '', file.name)) throw new SpeechError('语音转写需要用户明确提出请求并同意发送音轨。');
    if (language !== undefined && (typeof language !== 'string' || !/^[a-z]{2}$/i.test(language))) {
      throw new SpeechError('language 为两位字母语言代码，如 zh、en，省略时自动识别。');
    }
    const name = fileName(file.name);
    if (!(file.data instanceof Blob) || !file.data.size || file.data.size > IMPORT_LIMIT) throw new SpeechError('本地工作文件须为非空文件，大小上限 256 MB。');
    const input = { name: `source.${extension(name)}`, data: file.data };
    const target = service(ctx);
    await target.verify();
    const duration = await probe(input, ctx.signal);
    const count = Math.ceil(duration / SEGMENT);
    await target.verify();
    const approved = await ctx.approve('允许发送音轨进行语音转写？',
      `文件：${name}（约 ${Math.ceil(duration)} 秒）\n主供应商：${target.label} · 模型：${target.model}\n目标：${target.url.origin}\n` +
      `仅发送在本机提取的第一条音轨（MP3），不含视频画面、原文件名、网页或对话。共 ${count} 段，最多 ${count} 次请求，可能另行计费。`);
    ctx.signal.throwIfAborted();
    if (approved !== true) throw new SpeechError('用户已拒绝发送音轨，本轮转写已取消。');
    const texts: string[] = [], cues: Cue[] = [];
    let timed = true, detected: string | undefined;
    await target.verify();
    for (let index = 0; index < count; index++) {
      // 按本地剪辑起点计算时间偏移，保留各段之间的静音间隔。
      const offset = index * SEGMENT, length = Math.min(SEGMENT, duration - offset);
      const audio = await extract(input, index, length, ctx.signal);
      await target.verify();
      const part = await upload(audio, target, ctx.signal, language?.toLowerCase());
      await target.verify();
      texts.push(part.text);
      detected ??= part.language;
      if (!part.cues.length) timed = false;
      for (const cue of part.cues) {
        // MP3 末尾可能有少量编码填充；整段错位则不交付不完整的时间轴。
        if (cue.start >= length || cue.end > length + 0.25) timed = false;
        else cues.push({ start: offset + cue.start, end: offset + Math.min(length, cue.end), text: cue.text });
      }
    }
    return { text: texts.join('\n'), cues: timed ? cues : [], duration, language: detected || language?.toLowerCase(),
      ...(!timed ? { warning: '语音服务返回的时间戳缺失或无效，本次导出纯文本。' } : {}) };
  } catch (err) {
    if (ctx.signal.aborted) throw abortError();
    if (err instanceof SpeechError) throw err;
    throw new SpeechError('本轮语音转写失败，已停止。');
  }
}
