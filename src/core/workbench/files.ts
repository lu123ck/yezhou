import { IMPORT_LIMIT, MB, OUTPUT_LIMIT, WORKSPACE_LIMIT, type FrameJob, type MediaJob, type WorkFile } from './protocol';

const media = new Set(('mp3 mp2 wav aif aiff opus ogg oga ogv flac m4a m4b aac ac3 wma webm mp4 mov mkv mka m4v m4s '
  + 'mpeg mpg ts mts m2ts flv avi wmv asf 3gp 3g2 gif png jpg jpeg webp bmp srt vtt').split(' '));
const formats = new Set([...media, ...'txt log md csv tsv json jsonl xml yaml yml ics pdf docx xlsx pptx'.split(' ')]);
export const extension = (s: string) => s.slice(s.lastIndexOf('.') + 1).toLowerCase();

export function fileName(name: unknown, output = false) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,80}\.[a-z0-9]{1,9}$/iu.test(name)
    || name.includes('..') || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\s*\.)/i.test(name)) throw new Error('文件名格式如 clip-1.mp4，主名 1–81 个字符，首字符限字母、数字或下划线，扩展名为 1–9 位英文字母或数字。路径、连续句点和设备保留名无效。');
  if (output && /^(?:html?|svg)$/.test(extension(name))) throw new Error('下载格式不支持 HTML、SVG。dom.scene 的 svg 字段支持 SVG 图元片段。');
  if (output && !formats.has(extension(name))) throw new Error('下载格式限文档、文本、数据、字幕、图片或常见音视频。');
  return name;
}

function checkBlob(data: Blob, limit: number) {
  if (!(data instanceof Blob)) throw new Error('文件内容无效。');
  if (data.size > limit) throw new Error(`单个文件超过 ${limit / MB} MB 限制。`);
}

export class Workspace {
  readonly published = new WeakSet<Blob>();
  private files = new Map<string, Blob>();
  private written = 0;
  list() { return Array.from(this.files, ([name, data]) => ({ name, size: data.size })); }
  remaining() { return WORKSPACE_LIMIT - this.written; }
  slots() { return 24 - this.files.size; }
  take(names: unknown, limit: number) {
    if (!Array.isArray(names) || names.length > 8) throw new Error('inputs 为工作文件名数组，最多 8 项。');
    let total = 0;
    return Array.from(names, key => {
      const name = fileName(key);
      const data = this.files.get(name);
      if (!data) throw new Error(`未找到工作文件 ${name}。workspace 的 list 返回本轮文件清单，stage_file 导入文件。`);
      total += data.size;
      if (total > limit) throw new Error(`输入合计超过 ${limit / MB} MB 限制。`);
      return { name, data };
    });
  }
  check(files: WorkFile[], generated: boolean) {
    const names = new Set<string>();
    let total = 0;
    for (const file of files) {
      const name = fileName(file.name, generated);
      if (this.files.has(name) || names.has(name)) throw new Error(`工作区或本批输出中已有文件 ${name}。`);
      checkBlob(file.data, generated ? OUTPUT_LIMIT : IMPORT_LIMIT);
      total += file.data.size; names.add(name);
    }
    if (names.size > this.slots() || total > this.remaining()) throw new Error(`本批文件超出工作区容量（24 项 / ${WORKSPACE_LIMIT / MB} MB）。`);
  }
  add(files: WorkFile[], generated: boolean) {
    this.check(files, generated);
    for (const f of files) { this.files.set(f.name, f.data); this.written += f.data.size; }
  }
  remove(names: unknown): string[] {
    if (!Array.isArray(names) || !names.length || names.length > 24 || new Set(names).size !== names.length) throw new Error('names 为 1–24 个不重复的工作文件名。');
    const removed = Array.from(names, key => {
      const name = fileName(key);
      if (!this.files.has(name)) throw new Error(`未找到工作文件 ${name}。`);
      return name;
    });
    for (const name of removed) { this.written -= this.files.get(name)!.size; this.files.delete(name); }
    return removed;
  }
}

// 只接收输出选项。禁止文件、协议、设备、脚本及额外的输入输出；滤镜不接收任意文本或路径。
const flags = new Set(['-an', '-vn', '-sn', '-dn', '-shortest']);
const audio = new Set('copy libmp3lame aac libopus libvorbis pcm_s16le pcm_s24le flac alac mp2 ac3'.split(' '));
const video = new Set('copy libx264 libvpx libvpx-vp9 mpeg4 mpeg2video mpeg1video mjpeg png libwebp gif bmp'.split(' '));
const subtitles = new Set('copy subrip srt webvtt mov_text'.split(' '));
const videoFilters = new Set('scale crop fps hflip vflip transpose pad setsar setpts format eq hue rotate trim fade'.split(' '));
const audioFilters = new Set('volume atempo atrim asetpts aresample afade highpass lowpass silenceremove'.split(' '));
const symbols = new Set(('iw ih ow oh in_w in_h out_w out_h a sar dar PI PTS STARTPTS TB N T yuv420p rgb24 rgba gray '
  + 'increase decrease disable bilinear bicubic lanczos neighbor clock cclock clock_flip cclock_flip in out black white').split(' '));
function validFilter(value: string, filters: Set<string>) {
  const parts = value.split(',');
  return parts.length <= 12 && parts.every(part => {
    const [name, ...rest] = part.split('=');
    if (!filters.has(name)) return false;
    if (!rest.length) return name === 'hflip' || name === 'vflip';
    return rest.join('=').split(':').every(option => {
      const match = /^(?:[a-z_]+=)?(-?[\w.+*/()-]+)$/.exec(option);
      if (!match) return false;
      // 允许 (iw-ow)/2、PTS-STARTPTS 等算式，但 / 两边都必须是已知变量或数字。
      let depth = 0;
      for (const char of match[1]) {
        if (char === '(') depth++;
        if (char === ')' && --depth < 0) return false;
      }
      const expression = match[1].replace(/[()]/g, '').replace(/^-/, '');
      return !depth && expression.split(/[+*/-]/).every(s => symbols.has(s) || /^(?:\d{1,5}(?:\.\d{1,6})?|\.\d{1,6})(?:dB)?$/.test(s));
    });
  });
}

function seconds(value: string) {
  if (!/^(?:\d{1,5}|(?:\d{1,2}:)?[0-5]?\d:[0-5]?\d)(?:\.\d{1,6})?$/.test(value)) return NaN;
  return value.split(':').reduce((n, part) => n * 60 + Number(part), 0);
}

export function validArgs(args: unknown, inputCount = 8): string[] {
  if (!Array.isArray(args) || args.length > 64 || !Array.from(args).every(a => typeof a === 'string' && a.length <= 400 && !/[^\x20-\x7e]/.test(a))) throw new Error('args 仅含输出参数和取值，最多 64 个字符串，每项最多 400 个可打印 ASCII 字符。FFmpeg 命令和输入输出文件名由工具补全。');
  let start: number | undefined, end: number | undefined, duration: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flags.has(flag)) continue;
    const v = args[++i];
    if (!v) throw new Error(`参数 ${flag.slice(0, 48)} 缺少有效值。`);
    if (['-ss', '-to', '-t'].includes(flag)) {
      const time = seconds(v);
      if (time <= 86400 && time >= 0 && flag === '-ss' && start === undefined) { start = time; continue; }
      if (time <= 86400 && time > 0 && end === undefined && duration === undefined) {
        if (flag === '-to') { end = time; continue; }
        if (flag === '-t') { duration = time; continue; }
      }
      throw new Error('剪辑时间无效或重复：起点 -ss ≥ 0，时长 -t 或终点 -to > 0，各项上限 24 小时，-t 与 -to 互斥。');
    }
    const ok = ['-c:a', '-acodec'].includes(flag) ? audio.has(v)
      : ['-c:v', '-vcodec'].includes(flag) ? video.has(v)
      : flag === '-c:s' ? subtitles.has(v)
      : flag === '-c' ? audio.has(v) || video.has(v) || subtitles.has(v)
      : flag === '-af' ? validFilter(v, audioFilters)
      : flag === '-vf' ? validFilter(v, videoFilters)
      : ['-b:a', '-b:v', '-maxrate', '-bufsize'].includes(flag) ? /^[1-9]\d{0,8}[kKM]?$/.test(v) && parseInt(v, 10) * (v.endsWith('M') ? 1e6 : /[kK]$/.test(v) ? 1e3 : 1) <= 200e6
      : flag === '-map' ? /^[0-7](?::[avVs])?(?::\d{1,2})?\??$/.test(v) && Number(v[0]) < inputCount
      : flag === '-map_chapters' ? v === '-1'
      : flag === '-ar' ? /^(8000|11025|16000|22050|24000|32000|44100|48000|96000)$/.test(v)
      : flag === '-ac' ? /^[12]$/.test(v)
      : flag === '-preset' ? /^(ultrafast|superfast|veryfast|faster|fast|medium|slow)$/.test(v)
      : flag === '-pix_fmt' ? /^(yuv420p|rgb24|rgba|gray)$/.test(v)
      : flag === '-r' ? /^\d{1,3}(?:\.\d{1,4})?$/.test(v) && +v > 0 && +v <= 240
      : ['-frames:v', '-vframes'].includes(flag) ? /^[1-9]\d{0,4}$/.test(v)
      : ['-crf', '-q:v', '-q:a', '-qscale:a'].includes(flag) && /^\d{1,2}$/.test(v) && +v <= 63;
    if (!ok) throw new Error(`FFmpeg 参数或取值无效：${flag.slice(0, 48)}。支持编码、剪辑、映射及常用滤镜的输出参数。`);
  }
  if (end !== undefined && end <= (start ?? 0)) throw new Error('终点 -to 必须晚于起点 -ss。');
  return args;
}

function checkInputs(inputs: WorkFile[]) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 8) throw new Error('inputs 限 1–8 个本地媒体文件。');
  let total = 0;
  for (const file of inputs) {
    if (!media.has(extension(fileName(file?.name)))) throw new Error('输入格式限音视频、图片或文字字幕文件。');
    checkBlob(file.data, IMPORT_LIMIT);
    if (/mpegurl|dash\+xml|x-scpls|xspf\+xml|text\/html/i.test(file.data.type)) throw new Error('输入类型为网页或播放列表，非媒体文件。');
    total += file.data.size;
    if (total > IMPORT_LIMIT) throw new Error(`输入合计超过 ${IMPORT_LIMIT / MB} MB 限制。`);
  }
}

export function checkedMediaJob(inputs: WorkFile[], options: unknown, target?: unknown): MediaJob {
  checkInputs(inputs);
  const args = validArgs(options, inputs.length);
  if (target == null) {
    if (inputs.length !== 1 || args.length) throw new Error('探测模式仅支持单个输入文件，args 为空，output 省略。');
    return { inputs, args };
  }
  const output = fileName(target, true);
  if (!media.has(extension(output))) throw new Error('输出扩展名限常用音视频、图片或文字字幕格式。');
  return { inputs, args, output };
}

export function mediaJob(work: Workspace, input: Record<string, unknown>): MediaJob {
  const job = checkedMediaJob(work.take(input.inputs, IMPORT_LIMIT), input.args ?? [], input.output);
  if (job.output && work.list().some(f => f.name === job.output)) throw new Error('工作区已有同名输出文件。');
  return job;
}

export function frameJob(file: WorkFile, times: number[], width: number): FrameJob {
  checkInputs([file]);
  if (!Array.isArray(times) || !times.length || times.length > 6 || Array.from(times).some(t => !Number.isFinite(t) || t < 0 || t > 86400)) throw new Error('times 为 1–6 个抽帧时点，范围为 0–86400 秒。');
  if (!Number.isInteger(width) || width < 160 || width > 1280) throw new Error('抽帧宽度应为 160–1280 的整数。');
  return { file, times, width };
}

export function deliver(files: WorkFile[]) {
  return files.map(({ name, data }) => {
    checkBlob(data, IMPORT_LIMIT);
    return { name: fileName(name, true), data: data.slice(0, data.size, 'application/octet-stream') };
  });
}
