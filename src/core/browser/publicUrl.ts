// 计数、时长等字段可以含 token/session 字样；只接受完整的统计字段名和有界十进制数。
export function fileMetric(name: string, value: string) {
  return /^(?:session[-_]?(?:count|duration(?:[-_]?ms)?|length)|(?:(?:input|output)[-_]?)?token[-_]?count|(?:max|total|input|output)[-_]?tokens|bit[-_]?rate|sample[-_]?rate)$/i.test(name)
    && /^\d{1,8}$/.test(value);
}

type AddressBlock = 'invalid' | 'protocol' | 'host' | 'login' | 'path' | 'signature' | 'token' | 'session' | 'secret' | 'credential';

function parameterBlock(params: URLSearchParams): AddressBlock | undefined {
  for (const [name, value] of params) {
    if (fileMetric(name,value)) continue;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (/signature|hmac/.test(key) || /^(?:authsig|wssign|signed|downloadsign)$/.test(key)
      || /(?:^|[^a-z0-9])(?:sig|sign)(?:$|[^a-z0-9])|签名/i.test(name)) return 'signature';
    if (/token|csrf|xsrf/.test(key) || /(?:^|[^a-z0-9])(?:jwt|bearer)(?:$|[^a-z0-9])|令牌/i.test(name)) return 'token';
    if (/session|cookie/.test(key) || /(?:^|[^a-z0-9])sid(?:$|[^a-z0-9])/i.test(name)) return 'session';
    if (/secret|password|passwd|apikey|accesskey/.test(key) || /(?:^|[^a-z0-9])(?:pwd|pass|key)(?:$|[^a-z0-9])|密钥|密码/i.test(name)) return 'secret';
    if (/credential|authorization|keypairid/.test(key) || /^(?:xamz|xgoog|xoss|xcos|oauth|authkey|authsig|authcode)/.test(key)
      || /^(?:keyid|ticket|policy|expires|hdnea|hdnts|hdntl|skey|passcode|sso|googleaccessid|phpsessid|authz|username)$/.test(key)
      || /(?:^|[^a-z0-9])auth(?:$|[^a-z0-9])|凭据/i.test(name)
      || /^(?:bearer\s+|eyJ[\w-]+\.[\w-]+\.[\w-]+|https?:\/\/[^/]+@)|[?&;](?:[\w-]*token|sig|sign|signature|auth|key)=/i.test(value)) return 'credential';
  }
}

// 仅用于网页上的静态附件或用户直接提供的文件。
export const attachmentPath = /\.(?:pdf|docx|xlsx|pptx|txt|md|csv|tsv)$/i;

// 判定与说明共用同一次检查。被排除的地址只返回固定类别，不返回原始键名、值或路径。
export function checkPublicResource(raw: string, attachment = false): URL | AddressBlock {
  let url: URL, path: string;
  try { url = new URL(raw); path = decodeURIComponent(url.pathname); } catch { return 'invalid'; }
  const httpFile = attachment && url.protocol==='http:' && !url.port && !url.search && attachmentPath.test(url.pathname);
  if (url.protocol !== 'https:' && !httpFile) return 'protocol';
  if (!/^https?:\/\/[^/\\]/i.test(raw) || /[\u0000-\u001f\\]/.test(raw)) return 'invalid';
  const host = url.hostname.replace(/\.$/, ''); // URL 已规范化 IDN、缩写及非十进制 IPv4。
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || !/[a-z]/.test(labels.at(-1)!)
    || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    || /(?:^|\.)localhost(?:\.|$)|\.(?:local|internal|intranet|lan|home|corp|private|localdomain|arpa|onion)$/.test(host)
    || /(?:^|\.)(?:nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|localhost\.direct)$/.test(host)) return 'host';
  if (url.username || url.password) return 'login';
  if (/(?:^|[\/;?&])(?:jsessionid|sessionid|phpsessid|(?:access[-_]?)?token|auth(?:[-_]?key)?|sig(?:n(?:ature)?)?|(?:api[-_]?)?keys?|secret|license|hdnts|hdnea)(?:[=\/;]|$)|\.(?:key|pem|p12|pfx)$/i.test(path)) return 'path';
  const block = parameterBlock(url.searchParams) ?? parameterBlock(new URLSearchParams(url.hash.slice(1)));
  if (block) return block;
  url.hash = '';
  return url;
}

export function publicResource(raw: string, attachment = false): URL {
  const result = checkPublicResource(raw,attachment);
  if (typeof result === 'string') throw new Error(attachment ? blockReason(result) : '仅可下载不带登录凭据、令牌或签名的公开 HTTPS 资源。');
  return result;
}

export function addressReason(raw: string) {
  const result = checkPublicResource(raw);
  return typeof result === 'string' ? blockReason(result) : '地址未通过本地检查，页舟已跳过下载。';
}

export function blockReason(result: AddressBlock) {
  if (result === 'invalid') return '页舟已跳过格式有误的地址。';
  if (result === 'protocol') return '页舟只导入公开的 HTTPS 文件或不带参数的 HTTP 静态附件。';
  if (result === 'host') return '页舟已跳过本机、内网或无效地址。';
  if (result === 'signature') return '页舟检测到疑似签名参数，未另行下载。';
  const category = { login:'地址内的登录信息', path:'受限路径', token:'令牌类参数', session:'会话类参数', secret:'密钥或密码类参数', credential:'认证类参数' };
  return `页舟检测到疑似凭据（${category[result]}），未另行下载。`;
}
