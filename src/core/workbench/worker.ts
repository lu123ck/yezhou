import { checkedMediaJob, frameJob } from './files';
import { MEDIA_TIMEOUT, SCRIPT_QUERY, SCRIPT_LOCAL_TIMEOUT, SCRIPT_TIMEOUT, type MediaJob, type MediaResult, type ScriptJob, type ScriptResult, type WorkFile } from './protocol';

type Query = (raw: unknown) => Promise<unknown>;

async function answer(request: string, query?: Query) {
  try {
    if (!query) throw new Error('查询需要连接到目标页面并开启「分段阅读」。');
    if (request.length > SCRIPT_QUERY) throw new Error(`单次查询参数最多 ${SCRIPT_QUERY} 字符。`);
    return JSON.stringify({ result: await query(JSON.parse(request)) });
  } catch (err) {
    return JSON.stringify({ error: String((err as Error)?.message || err || '网页查询失败。').slice(0, 1200) });
  }
}

// 每次命令单独创建 Worker，结束、超时或用户停止后立即释放解释器和虚拟文件系统。
async function run<T>(worker: Worker, job: unknown, signal: AbortSignal, timeout: number, query?: Query): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  let closed = false;
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => reject(new Error('本地命令运行超时。')), timeout);
      worker.onerror = event => reject(new Error(event.message || '本地运行环境加载失败。'));
      worker.onmessageerror = () => reject(new Error('读取本地命令返回的数据失败。'));
      let pending = Promise.resolve();
      worker.onmessage = ({ data }) => {
        if (typeof data.query !== 'string') {
          if (data.error) reject(new Error(data.error)); else resolve(data.result);
          return;
        }
        // 同一页面 Port 只允许一个未完成的请求。回调和返回对象都不跨 Worker 边界。
        pending = pending.then(async () => {
          if (closed) return;
          const reply = await answer(data.query, query);
          if (!closed) worker.postMessage(reply);
        }).catch(reject);
      };
      signal.throwIfAborted();
      worker.postMessage(job);
    });
  } finally {
    closed = true;
    clearTimeout(timer);
    if (abort) signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}

export function runProgram(job: ScriptJob, signal: AbortSignal, query?: Query) {
  signal.throwIfAborted();
  const canQuery = !!(job.domRules || job.pdfPages) && !!query;
  return run<ScriptResult>(new Worker(new URL('./script.worker.ts', import.meta.url), { type: 'module' }),
    { ...job, canQuery }, signal, canQuery ? SCRIPT_TIMEOUT : SCRIPT_LOCAL_TIMEOUT, canQuery ? query : undefined);
}

function mediaWorker() {
  return new Worker(new URL('./media.worker.ts', import.meta.url), { type: 'module' });
}

export async function runMedia(job: MediaJob, signal: AbortSignal): Promise<MediaResult> {
  signal.throwIfAborted();
  const checked = checkedMediaJob(job.inputs, job.args, job.output);
  return run<MediaResult>(mediaWorker(), checked, signal, MEDIA_TIMEOUT);
}

export async function runFrames(file: WorkFile, times: number[], width: number, signal: AbortSignal): Promise<WorkFile[]> {
  signal.throwIfAborted();
  const job = frameJob(file, times, width);
  return run<WorkFile[]>(mediaWorker(), job, signal, MEDIA_TIMEOUT);
}
