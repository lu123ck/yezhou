/** 截断文本并标注被截掉的长度 */
export function truncate(text: string, max: number, note = true): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return note ? `${cut}\n…（已截断，剩余 ${text.length - max} 字）` : cut;
}

export function formatCount(n: number): string {
  return n.toLocaleString('zh-CN');
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** 规范化网址：去掉 hash，便于作为缓存键 */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch {
    return url.trim();
  }
}

export function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** 浏览器不允许扩展读取的页面 */
export function isRestrictedUrl(url?: string): boolean {
  if (!url || !/^(?:https?:\/\/[^/\\]|file:\/\/)/i.test(url) || /[\u0000-\u001f\\]/.test(url)) return true;
  try {
    const { protocol, hostname, pathname } = new URL(url);
    if (protocol === 'file:') return false;
    const host = hostname.replace(/\.$/, '');
    if (host === 'chromewebstore.google.com') return true;
    // 只匹配商店的真实主机和完整路径段，不用原始地址前缀判断。
    if (host !== 'chrome.google.com' && host !== 'microsoftedge.microsoft.com') return false;
    let path = pathname;
    for (let i = 0; i < 3 && /%[a-f\d]{2}/i.test(path); i++) path = decodeURIComponent(path);
    const first = path.toLowerCase().replace(/^[/\\]+/, '').split(/[/\\;?#]/, 1)[0];
    return first === (host === 'chrome.google.com' ? 'webstore' : 'addons');
  } catch { return true; }
}

export function looksLikePdfUrl(url: string): boolean {
  try {
    return /\.pdf$/i.test(new URL(url).pathname);
  } catch {
    return /\.pdf(\?|#|$)/i.test(url);
  }
}

export function safeJsonParse<T = unknown>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

export function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}
