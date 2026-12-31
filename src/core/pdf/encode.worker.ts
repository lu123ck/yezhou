// 在专用线程编码单张静态页面，不等待阅读器主线程空闲。只接收已绘制的像素。
self.onmessage = async ({ data: image }: MessageEvent<ImageBitmap>) => {
  const canvas = new OffscreenCanvas(image.width,image.height);
  try {
    const ctx = canvas.getContext('bitmaprenderer');
    if (!ctx) throw new Error();
    ctx.transferFromImageBitmap(image);
    self.postMessage(await canvas.convertToBlob({ type:'image/jpeg', quality:.93 }));
  } catch { self.postMessage(null); }
  finally { image.close(); canvas.width = canvas.height = 0; }
};
