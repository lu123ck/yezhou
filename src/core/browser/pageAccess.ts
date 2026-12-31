import { isRestrictedUrl } from '@/core/util/text';
import { readerId } from '@/core/pdf/address';
import { attachmentPath, fileMetric, publicResource } from './publicUrl';

interface PageAccess {
  kind: 'local' | 'page' | 'url' | 'blocked';
  network: 'auto' | 'confirm' | 'never';
  site: string;
}

// 仅为判断风险而解码；不改写请求地址，也不把解码后的内容交给模型。
function decoded(text: string) {
  for (let i = 0; i < 3 && /%[a-f\d]{2}/i.test(text); i++) text = decodeURIComponent(text);
  return text.normalize('NFKC');
}

function publicParam(name: string, value: string) {
  if (/^(?:p|page|id|page[-_]?(?:size|index)|per[-_]?page|limit|offset|start)$/i.test(name)) return /^\d{1,10}$/.test(value);
  if (/^(?:lang|language|locale|hl|gl|mkt)$/i.test(name)) return /^[a-z]{2,3}(?:[-_][a-z\d]{2,4}){0,2}$/i.test(value);
  if (/^(?:v|ver|version)$/i.test(name)) return /^\d{1,8}(?:\.\d{1,4}){0,3}$/.test(value);
  return /^(?:sort|order)$/i.test(name) && /^(?:asc|desc|date|newest|oldest|title|popular)$/i.test(value);
}

const privatePage = /(?:^|[./_\-#?& ])(?:me|my|accounts?|orders?|users?|profile|members?|admin|dashboard|settings|billing|invoices?|checkout|payments?|wallet|cart|mail|inbox|messages?|private|personal|secure|login|signin|auth|sso|shares?|shared|invite|edit|账户|账号|订单|个人|分享)(?:$|[./_\-#?& ])|\/s\//i;
function opaqueId(target: string) {
  return /\w{22,}|[a-f\d]{16,}|\d{12,}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i.test(target)
    || target.split(/[./#]/).some(part => /^[\w-]{16,}$/.test(part) && /\d/.test(part) && (/[A-Z]/.test(part) || !part.includes('-')));
}
const action = /(?:^|[/;?#&=])(?:auth(?:enticate|orize)?|oauth2?|sso|log[-_]?(?:in|out)|sign[-_]?(?:in|out)|magic[-_]?link|(?:password[-_]?)?reset(?:password|pwd)?|(?:forgot|change|update)[-_]?(?:password|pwd)|recover(?:y)?|verify(?:email)?|activate|actions?|confirm|unsubscribe|delete|remove|cancel|revoke|accept|重置|激活|退订|删除)(?:$|[./;?#&=_-])/i;
const credential = /(?:^|[/;?#&=])(?:[\w.-]*(?:token|session(?:[-_]?id)?|signature|secret|password|credential)|api[-_]?key|auth[-_]?(?:key|code)|sig(?:n|ned(?:[-_]?(?:url|link))?)?|key|sid|jwt|otp|nonce|ticket|passcode|密码|令牌|密钥|签名)(?:$|[/;?#&=])|(?:^|[/;?#&])(?:code|state|oobcode|samlresponse)=/i;
const secretValue = /\b(?:bearer[+\s]+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:sk-|gh[pousr]_)[\w-]{8,})/i;

function networkFor(raw: string, url: URL, store: boolean, file = false, attachment = false): PageAccess['network'] {
  // 文件与网页共用主机、凭据及签名检查。另查页面路由和片段（可能包含登录回调）。
  try {
    if (raw.length > 8192) return 'never';
    publicResource(raw,attachment);
    const path = decoded(url.pathname), hash = decoded(url.hash);
    const route = path + decoded(url.search) + hash;
    if (/%[a-f\d]{2}|[\p{Cc}\p{Bidi_Control}\\]/iu.test(route) || action.test(route) || credential.test(route) || secretValue.test(route)) return 'never';
    for (const [name, value] of url.searchParams) {
      if (!publicParam(name,value) && !(file && fileMetric(name,value))) return 'confirm';
    }
    // 商店详情最后一段是公开的扩展 ID，不将任意长标识符或商店的查询参数一并豁免。
    const detail = store && /^\/(?:addons\/|webstore\/)?detail\/(?:[^/]+\/)?[a-p]{32}\/?$/i.test(path);
    // 静态附件常用字母和发布时间戳作文件名，只排除末段纯编号的影响，仍检查目录和主机。
    const attachmentId = attachment && attachmentPath.test(path) && /\/[a-z]{0,5}\d{12,24}\.[a-z]+$/i.test(path);
    const target = url.hostname + (detail ? '' : attachmentId ? path.slice(0,path.lastIndexOf('/')+1) : path) + hash;
    if (url.port || /^#!?\//.test(hash) || privatePage.test(target) || opaqueId(target)
      || /[?&=;@]/.test(path) || (/[?&=;@]/.test(hash) && !/^#page=\d{1,6}$/i.test(hash))) return 'confirm';
    return 'auto';
  } catch { return 'never'; }
}

// 文件的数值型媒体参数不改变标签页、正文链接和引用的自动公开范围。
export function fileAccess(url: URL, attachment = false) {
  if (isRestrictedUrl(url.href)) return 'never';
  const access = networkFor(url.href,url,false,true,attachment);
  return url.protocol==='http:' && access!=='auto' ? 'never' : access;
}

/** 脚本权限与从标签页推断的独立网络请求分开判断；这里不授予访问权，也不解析 DNS。 */
export function pageAccess(raw?: string): PageAccess {
  const blocked: PageAccess = { kind: 'blocked', network: 'never', site: '受保护页面' };
  if (readerId(raw)) return { kind: 'local', network: 'never', site: 'PDF 阅读' };
  if (!raw || !/^(?:https?:\/\/[^/\\]|file:\/\/)/i.test(raw) || /[\u0000-\u001f\\]/.test(raw)) return blocked;
  let url: URL;
  try { url = new URL(raw); } catch { return blocked; }
  if (url.protocol === 'file:') return { kind: 'local', network: 'never', site: '本地文件' };
  const kind = isRestrictedUrl(raw) ? 'url' : 'page';
  const network = networkFor(raw, url, kind === 'url');
  let site = url.hostname.replace(/\.$/, '');
  if (network === 'never') {
    // 不安全的路径或协议不妨碍显示公开域名；用同一个纯地址检查单独判断主机。
    try { publicResource(`https://${url.hostname}/`); } catch { site = '本机或内网'; }
  }
  return { kind, network, site };
}

/** 浏览器可能用完整地址或文件路径代替空标题。只保留可读的标题文字。 */
export function pageTitle(title: string, raw: string): string {
  const fallback = /^file:/i.test(raw) ? '本地文件' : '未命名页面';
  if (!title || title.trim() === raw) return fallback;
  const text = title.slice(0, 1024).replace(/(\.pdf)[?#].*$/i,'$1').replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ')
    .replace(/(?:file:\/+|\b[a-z]:[/\\]|\\\\|(?:^|[\s(（「【:：=])~?\/(?=[^/\s])).*?(?=$|\s-\s|[|—）】])/gi, ' ')
    .replace(/(?:[a-z][\w+.-]*:\/\/|\/\/|\b(?:data|about|javascript):|www\.|\b[\w.-]+\.[a-z]{2,}[/#?]|\b[\w.-]+:\d+[/#?]|\b(?:\d{1,3}\.){3}\d{1,3})[^\s<>"'），。】]*/gi, ' ')
    .replace(/\S*%[a-f\d]{2}\S*/gi, ' ')
    .replace(new RegExp(secretValue, 'gi'), ' ')
    .replace(/(?:[\w.-]*(?:token|secret|session(?:[_-]?id)?|password|cookie|signature)|(?:api|access)[ _-]?key|auth(?:orization)?|pwd|sig|sid|key|otp|csrf|xsrf|code(?=\s*=)|密码|密钥|令牌|验证码)\s*[:=：]\s*(?:basic\s+)?(?:"[^"]*"|'[^']*'|\S+)/gi, ' ')
    .replace(/[a-z\d_-]{28,}/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s|·:：—–-]+|[\s|·:：—–-]+$/g, '');
  return text.slice(0, 180) || fallback;
}
