import createCore from '@ffmpeg/core';
import wasm from '@ffmpeg/core/wasm?url';
import { checkedMediaJob, extension, frameJob } from './files';
import { MB, MEDIA_TIMEOUT, OUTPUT_LIMIT, type FrameJob, type MediaJob, type MediaResult, type WorkFile } from './protocol';

type Core = Awaited<ReturnType<typeof createCore>>;
const FRAME_LIMIT = 4 * MB;
// file 仅指本次 Worker 的虚拟盘。另限制实际探测到的解复用器，拒绝改名后的 HLS、DASH、concat 等清单。
const local = ['-protocol_whitelist', 'file', '-format_whitelist',
  'aac,ac3,aiff,asf,avi,bmp_pipe,flac,flv,gif,gif_pipe,jpeg_pipe,m4v,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,mpeg,mpegts,mpegvideo,ogg,png_pipe,srt,wav,webp_pipe,webvtt',
  '-probesize', '5000000', '-max_streams', '64', '-max_pixels', '16777216'];
const types: Record<string, string> = { mp3: 'audio/mpeg', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

function probe(ff: Core, path: string) {
  // reset 也会清除超时。单线程 core 成功探测也可能返回 -1，结果校验以本次写出的 JSON 为准。
  ff.reset();
  ff.setTimeout(MEDIA_TIMEOUT - 5000);
  const status = ff.ffprobe('-v', 'error', '-max_alloc', String(OUTPUT_LIMIT), ...local, '-show_entries',
    'format=format_name,duration,size:stream=index,codec_type,codec_name,width,height,sample_rate,channels,duration:stream_disposition=attached_pic',
    '-of', 'json', '-o', 'probe.json', path);
  if (status > 0 || ff.FS.stat('probe.json').size > MB) throw new Error('媒体文件识别失败。');
  const info = JSON.parse(new TextDecoder().decode(ff.FS.readFile('probe.json')));
  if (!info.format?.format_name || !Array.isArray(info.streams) || !info.streams.length) throw new Error('没有可读取的媒体轨道。');
  return JSON.stringify({ format: info.format, streams: info.streams });
}

function convert(ff: Core, sources: string[], args: string[], path: string, limit: number) {
  ff.reset();
  ff.setTimeout(MEDIA_TIMEOUT - 5000);
  // 该版 WASM 的 MJPEG 最优 Huffman 编码在部分 VP8 帧上会越界，改用标准表。
  const jpeg = /\.jpe?g$/.test(path) || args.includes('mjpeg');
  const code = ff.exec('-hide_banner', '-loglevel', 'error', '-abort_on', 'empty_output', '-max_alloc', String(OUTPUT_LIMIT),
    '-filter_threads', '1', ...sources, ...args, ...(jpeg ? ['-huffman', 'default'] : []), '-map_metadata', '-1',
    '-max_pixels', '16777216', '-threads', '1', '-fs', String(limit + 1), path);
  if (code !== 0) throw new Error(`FFmpeg 执行失败（${code}）。`);
  const size = ff.FS.stat(path).size;
  if (!size || size > limit) throw new Error(`输出为空或超过 ${limit / MB} MB 上限。`);
  return new Blob([ff.FS.readFile(path)], { type: types[extension(path)] });
}

function media(ff: Core, paths: string[], { args, output }: MediaJob): MediaResult {
  if (!output) return { output: probe(ff, paths[0]), files: [] };
  // 对单输入重编码使用解码前定位；保留多输入、绝对终点及流复制的原剪辑语义。
  const params = args.slice();
  const index = params.indexOf('-ss');
  const seek = index >= 0 && paths.length === 1 && !params.includes('-to') && !params.includes('copy') ? params.splice(index, 2) : [];
  const sources = paths.flatMap(path => [...local, ...seek, '-threads', '1', '-i', path]);
  const ext = extension(output);
  const path = `result.${ext}`;
  if (ext === 'm4s') params.push('-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof');
  const data = convert(ff, sources, params, path, OUTPUT_LIMIT);
  const files = [{ name: output, data }];
  try { return { output: probe(ff, path), files }; }
  catch { return { output: '文件已生成，ffprobe 未读出时长和轨道信息。', files }; }
}

function frames(ff: Core, path: string, { times, width }: FrameJob): WorkFile[] {
  // 每个时点独立解码一秒，限制纵向尺寸，跳过近黑帧。
  const filter = `scale=${width}:2560:force_original_aspect_ratio=decrease,format=yuv420p,`
    + 'blackframe=amount=0:threshold=25,metadata=mode=select:key=lavfi.blackframe.pblack:value=98:function=less';
  return times.map((time, i) => {
    const name = `frame-${i + 1}.jpg`;
    const source = [...local, '-ss', time.toFixed(6), '-t', '1', '-threads', '1', '-i', path];
    try {
      const data = convert(ff, source, ['-map', '0:V:0', '-an', '-vf', filter, '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '3'], name, FRAME_LIMIT);
      ff.FS.unlink(name);
      return { name, data };
    } catch (err) {
      const detail = (err as Error).message || '抽帧窗口为 1 秒，近黑帧已过滤。';
      throw new Error(`第 ${i + 1} 个时点（${time} 秒）未能抽取有效画面。${detail}`);
    }
  });
}

async function execute(job: MediaJob | FrameJob) {
  const task = 'times' in job ? frameJob(job.file, job.times, job.width) : checkedMediaJob(job.inputs, job.args, job.output);
  const inputs = 'times' in task ? [task.file] : task.inputs;
  const response = await fetch(wasm);
  if (!response.ok) throw new Error('扩展内置的 FFmpeg 加载失败。');
  const ff = await createCore({ wasmBinary: await response.arrayBuffer() });
  let log = '';
  ff.setLogger(({ message }) => { if (message !== 'Aborted()') log = (log + message + '\n').slice(-3000); });
  // WORKERFS 通过 Blob.slice 按需只读，不复制整个输入；原名不出现在命令行或挂载点。
  const blobs = inputs.map(({ name, data }, i) => ({ name: `source-${i}.${extension(name)}`, data }));
  const paths = blobs.map(b => `/inputs/${b.name}`);
  ff.FS.mkdir('/inputs');
  ff.FS.mount(ff.FS.filesystems.WORKERFS, { blobs }, '/inputs');
  try {
    return 'times' in task ? frames(ff, paths[0], task) : media(ff, paths, task);
  } catch (err) {
    const message = (err as Error).message || '读取媒体或输出文件失败。';
    throw new Error(log ? `${message}\n${log.trim()}` : message);
  } finally { ff.FS.unmount('/inputs'); }
}

self.onmessage = async ({ data }: MessageEvent<MediaJob | FrameJob>) => {
  try { self.postMessage({ result: await execute(data) }); }
  catch (err) { self.postMessage({ error: (err as Error).message || 'FFmpeg 未完成转换。' }); }
};
