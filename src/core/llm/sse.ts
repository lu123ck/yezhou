// 通用 Server-Sent Events 解析器（模型流式输出和 MCP 的 SSE 传输共用）

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

/**
 * 按 SSE 规范逐个产出事件。容忍常见的不规范写法：
 * `data:` 后无空格、\r\n 换行、末尾缺少空行。
 */
export async function* readSse(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];
  let lastId: string | undefined;

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  function* flushEvent(): Generator<SseEvent> {
    if (dataLines.length) {
      yield { event: eventName || 'message', data: dataLines.join('\n'), id: lastId };
    }
    eventName = '';
    dataLines = [];
  }

  function* processLine(line: string): Generator<SseEvent> {
    if (line === '') {
      yield* flushEvent();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    else if (field === 'id') lastId = value;
  }

  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.search(/\r\n|\r|\n/)) !== -1) {
        // 块边界恰好落在 \r 和 \n 之间时，等下一块数据再判断，避免多出一个空行
        if (buffer[idx] === '\r' && idx === buffer.length - 1) break;
        const line = buffer.slice(0, idx);
        const sepLen = buffer[idx] === '\r' && buffer[idx + 1] === '\n' ? 2 : 1;
        buffer = buffer.slice(idx + sepLen);
        yield* processLine(line);
      }
    }
    signal?.throwIfAborted();
    buffer += decoder.decode();
    if (buffer) yield* processLine(buffer.replace(/\r$/, ''));
    yield* flushEvent();
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    } catch {
      /* 流已关闭 */
    }
  }
}
