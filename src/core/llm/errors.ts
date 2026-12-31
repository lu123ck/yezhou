// 模型接口错误：统一成可读的中文提示，并识别几类可以自动降级重试的情况

export class LlmError extends Error {
  status: number;
  raw: string;
  code?: string;

  constructor(message: string, status = 0, raw = '', code?: string) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.raw = raw;
    this.code = code;
  }

  private get haystack(): string {
    return `${this.message} ${this.raw}`.toLowerCase();
  }

  /** 模型不支持函数调用 */
  get toolsUnsupported(): boolean {
    if (this.status !== 400 && this.status !== 422 && this.status !== 404 && this.status !== 500) return false;
    const h = this.haystack;
    return /(does not support|not support|unsupported|not supported|不支持|not available|invalid|unknown|unrecognized).{0,40}(tool|function)|(tool|function)[s_ ]*(call(ing)?|choice)?.{0,30}(not support|unsupported|不支持|not enabled|is not available)/.test(h);
  }

  /** 模型不支持图片输入 */
  get visionUnsupported(): boolean {
    if (this.status !== 400 && this.status !== 422 && this.status !== 500) return false;
    const h = this.haystack;
    return /(image|vision|multimodal|image_url|多模态|图片|图像).{0,50}(not support|unsupported|不支持|invalid|not allowed|only text)|(not support|unsupported|不支持|does not accept).{0,40}(image|vision|image_url|图片|多模态)|content.{0,20}must be a string|expected.{0,20}string.{0,20}content/.test(h);
  }

  /** 请求里某个参数不被接受，返回参数名 */
  get unsupportedParam(): string | null {
    if (this.status !== 400 && this.status !== 422) return null;
    const h = this.haystack;
    for (const p of ['stream_options', 'max_tokens', 'temperature', 'tool_choice', 'parallel_tool_calls']) {
      const re = new RegExp(`${p}.{0,80}(not support|unsupported|unrecognized|unknown|invalid|not allowed|extra|不支持)|(unsupported|unrecognized|unknown|invalid|extra)[^.]{0,40}${p}`);
      if (re.test(h)) return p;
    }
    return null;
  }

  get contextTooLong(): boolean {
    if (![200, 400, 413, 422].includes(this.status)) return false;
    const text = `${this.code || ''} ${this.haystack}`.toLowerCase();
    if (/context[_ -](?:length|window|limit).{0,24}(?:exceed|overflow|too (?:long|large))|maximum context (?:length|window)|上下文.{0,18}(?:超|过长|不足)|超.{0,12}上下文/.test(text)) return true;
    if (/max_(?:completion_)?tokens|output tokens?|输出.{0,8}(?:长度|上限)/.test(text)) return false;
    return /(?:prompt|input|request).{0,30}(?:too long|too many tokens|token limit|exceeds? (?:the )?(?:maximum|context))|(?:exceed|over).{0,20}(?:token limit|context window)|输入.{0,10}(?:过长|超限)/.test(text);
  }
}

export function describeHttpError(status: number, detail: string): string {
  const d = detail ? `：${detail}` : '';
  switch (status) {
    case 400:
      return `请求被拒绝（400）${d}`;
    case 401:
      return `API Key 无效或已过期（401）${d}`;
    case 402:
      return `账户余额不足（402）${d}`;
    case 403:
      return `没有权限访问该模型或接口（403）${d}`;
    case 404:
      return `接口地址或模型不存在（404）${d}`;
    case 408:
    case 504:
      return `服务商响应超时（${status}）${d}`;
    case 413:
      return `请求内容过大（413）${d}`;
    case 429:
      return `请求太频繁或额度用尽（429）${d}`;
    default:
      if (status >= 500) return `服务商内部错误（${status}）${d}`;
      return `请求失败（HTTP ${status}）${d}`;
  }
}

/** 从各种错误响应体里取出最有用的那句话 */
export function extractErrorDetail(raw: string): { message: string; code?: string } {
  const text = raw.trim();
  if (!text) return { message: '' };
  try {
    const json = JSON.parse(text);
    const err = json.error ?? json;
    if (typeof err === 'string') return { message: err };
    const message = err.message ?? err.msg ?? err.error_msg ?? err.detail ?? json.message ?? json.msg;
    const code = err.code ?? err.type ?? json.code;
    if (message) return { message: String(message).slice(0, 400), code: code != null ? String(code) : undefined };
  } catch {
    /* 不是 JSON */
  }
  if (/<html/i.test(text)) return { message: '接口返回了网页' };
  return { message: text.slice(0, 300) };
}
