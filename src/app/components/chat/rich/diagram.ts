export interface Diagram { svg: string; width: number; height: number }

// 长会话只让一个图表占用计算线程；一次卡住不影响后续图，也不阻塞滚动或停止生成。
let queue = Promise.resolve();
let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
function release() {
  worker?.terminate();
  worker = undefined;
}

export function drawDiagram(source: string, dark: boolean, signal: AbortSignal): Promise<Diagram> {
  const job = queue.then(() => new Promise<Diagram>((resolve, reject) => {
    signal.throwIfAborted();
    if (source.length > 24000) throw new Error('图表代码过长。');
    clearTimeout(idle);
    const thread = worker ??= new Worker(new URL('./diagram.worker.ts', import.meta.url), { type: 'module' });
    const cancel = () => fail('已停止绘制。');
    const timer = setTimeout(() => fail('绘制超时，已保留源码。'), 8000);
    function stop() {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      thread.onmessage = thread.onerror = thread.onmessageerror = null;
    }
    function fail(reason: string) {
      stop(); release(); reject(new Error(reason));
    }
    signal.addEventListener('abort', cancel, { once: true });
    thread.onerror = thread.onmessageerror = () => fail('图表引擎加载失败。');
    thread.onmessage = ({ data }) => {
      stop();
      idle = setTimeout(release, 15000);
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    thread.postMessage({ source, dark });
  }));
  queue = job.then(() => {}, () => {});
  return job;
}

// 只从图片解码，不把 SVG 插入扩展 DOM，导出也是不可执行的像素图。
export async function saveDiagram({ width, height }: Pick<Diagram, 'width' | 'height'>, url: string, dark: boolean) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(2, 4096 / Math.max(width, height));
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = dark ? '#1c2929' : '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(png);
  link.download = '页舟图表.png';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
