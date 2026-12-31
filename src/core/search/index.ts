// 联网搜索：免费搜索引擎（直接读取结果页）+ 各家搜索 API，统一成相同的结果格式
import type { SearchProviderId, SearchSettings } from '@/shared/types';
import { SEARCH_PROVIDERS } from '@/shared/constants';
import { combineSignals } from '@/core/util/async';
import { withBackgroundTab } from '@/core/browser/tabs';
import { stripTags } from '@/core/util/text';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  date?: string;
  site?: string;
}

export type Freshness = 'day' | 'week' | 'month' | 'year' | 'any';

export interface SearchOptions {
  count: number;
  freshness?: Freshness;
  signal?: AbortSignal;
}

export class SearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchError';
  }
}

const UA_HEADERS = { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' };

async function getText(url: string, signal: AbortSignal, init: RequestInit = {}): Promise<{ html: string; finalUrl: string }> {
  let resp: Response;
  try {
    resp = await fetch(url, { credentials: 'omit', ...init, headers: { ...UA_HEADERS, ...(init.headers || {}) }, signal });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || (err as Error)?.name === 'TimeoutError') throw err;
    throw new SearchError(`连接搜索服务失败：${(err as Error)?.message || err}`);
  }
  if (!resp.ok) throw new SearchError(`搜索服务返回错误（HTTP ${resp.status}）`);
  return { html: await resp.text(), finalUrl: resp.url };
}

async function postJson(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal): Promise<any> {
  let resp: Response;
  try {
    resp = await fetch(url, { method: 'POST', credentials: 'omit', redirect: 'error', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || (err as Error)?.name === 'TimeoutError') throw err;
    throw new SearchError(`搜索 API 请求失败：${(err as Error)?.message || err}`);
  }
  return readApiResponse(resp);
}

async function getJson(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<any> {
  let resp: Response;
  try {
    resp = await fetch(url, { credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json', ...headers }, signal });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || (err as Error)?.name === 'TimeoutError') throw err;
    throw new SearchError(`搜索 API 请求失败：${(err as Error)?.message || err}`);
  }
  return readApiResponse(resp);
}

async function readApiResponse(resp: Response): Promise<any> {
  const text = await resp.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  if (!resp.ok) {
    const msg = json?.message || json?.msg || json?.error?.message || json?.error || json?.detail || text.slice(0, 200);
    if (resp.status === 401 || resp.status === 403) throw new SearchError(`搜索 API Key 无效或没有权限（${resp.status}）：${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    if (resp.status === 429) throw new SearchError('搜索 API 调用太频繁或额度用尽（429）');
    throw new SearchError(`搜索 API 返回错误（HTTP ${resp.status}）：${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  if (json === null) throw new SearchError('搜索 API 未返回有效的 JSON 数据');
  return json;
}

function requireKey(settings: SearchSettings, id: SearchProviderId): string {
  const key = settings.keys[id]?.trim();
  const name = SEARCH_PROVIDERS.find((p) => p.id === id)?.name || id;
  if (!key) throw new SearchError(`${name} 未配置 API Key。`);
  return key;
}

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function clean(s: string | null | undefined): string {
  return (s || '').replace(/\s+/g, ' ').trim();
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// ---------------- 必应 ----------------

/** 必应结果链接常被包装成 bing.com/ck/a?...&u=a1<base64url>，解出真实地址 */
export function decodeBingUrl(href: string): string {
  try {
    const u = new URL(href, 'https://www.bing.com');
    if (/bing\.com$/.test(u.hostname) && u.pathname.startsWith('/ck/a')) {
      const raw = u.searchParams.get('u');
      if (raw && raw.startsWith('a1')) {
        const b64 = raw.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
        const decoded = new TextDecoder().decode(bytes);
        if (/^https?:\/\//.test(decoded)) return decoded;
      }
    }
    return u.toString();
  } catch {
    return href;
  }
}

export function parseBing(html: string): SearchResult[] {
  const doc = parseHtml(html);
  const out: SearchResult[] = [];
  for (const li of Array.from(doc.querySelectorAll('#b_results > li.b_algo, li.b_algo'))) {
    const a = li.querySelector('h2 a') as HTMLAnchorElement | null;
    if (!a) continue;
    const url = decodeBingUrl(a.getAttribute('href') || '');
    if (!/^https?:/.test(url)) continue;
    const snippetEl = li.querySelector('.b_caption p, p.b_lineclamp1, p.b_lineclamp2, p.b_lineclamp3, p.b_lineclamp4, .b_algoSlug, .b_snippet, .b_caption');
    let snippet = clean(snippetEl?.textContent);
    const dateMatch = /^(\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?|\d+\s*(天|小时|分钟)前)\s*[·・]?\s*/.exec(snippet);
    let date: string | undefined;
    if (dateMatch) {
      date = dateMatch[1];
      snippet = snippet.slice(dateMatch[0].length);
    }
    const site = clean(li.querySelector('.tptt, .b_tpcn .tptt')?.textContent) || hostOf(url);
    out.push({ title: clean(a.textContent), url, snippet, date, site });
  }
  return out;
}

async function searchBing(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const host = settings.bingDomain === 'cn' ? 'cn.bing.com' : 'www.bing.com';
  const params = new URLSearchParams({ q: query, count: String(Math.min(opts.count, 30)) });
  if (settings.bingDomain === 'global') params.set('ensearch', '1');
  const f = { day: 'ez1', week: 'ez2', month: 'ez3' }[opts.freshness as 'day' | 'week' | 'month'];
  if (f) params.set('filters', `ex1:"${f}"`);
  const { html } = await getText(`https://${host}/search?${params}`, signal);
  const results = parseBing(html);
  if (!results.length && /captcha|验证|unusual traffic/i.test(html)) throw new SearchError('必应要求人机验证。');
  return results;
}

// ---------------- 百度 ----------------

export function parseBaidu(html: string): SearchResult[] {
  const doc = parseHtml(html);
  const out: SearchResult[] = [];
  const containers = Array.from(doc.querySelectorAll('#content_left > div.result, #content_left > div.c-container, #content_left .result-op, #content_left .result'));
  const seen = new Set<Element>();
  for (const el of containers) {
    if (seen.has(el)) continue;
    seen.add(el);
    const a = el.querySelector('h3 a') as HTMLAnchorElement | null;
    if (!a) continue;
    const mu = el.getAttribute('mu') || '';
    const href = a.getAttribute('href') || '';
    const url = /^https?:/.test(mu) && !/baidu\.com\/(s|link)\?/.test(mu) ? mu : href;
    if (!/^https?:/.test(url)) continue;
    const title = clean(a.textContent);
    const snippetEl = el.querySelector('[data-module="abstract"], .c-abstract, .content-right_8Zs40, .c-span-last .c-color-text, .c-font-normal.c-color-text, [class*="content-right"], [class*="abstract"]');
    let snippet = clean(snippetEl?.textContent);
    if (!snippet) snippet = clean(el.textContent).replace(title, '').slice(0, 200);
    const site = clean(el.querySelector('.c-showurl, [class*="site-name"], .c-color-gray')?.textContent) || hostOf(mu || url);
    out.push({ title, url, snippet, site });
  }
  return out;
}

async function searchBaidu(query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const params = new URLSearchParams({ wd: query, rn: String(Math.min(opts.count, 50)), ie: 'utf-8' });
  const secs = { day: 86400, week: 604800, month: 2592000, year: 31536000 }[opts.freshness as 'day' | 'week' | 'month' | 'year'];
  if (secs) {
    const now = Math.floor(Date.now() / 1000);
    params.set('gpc', `stf=${now - secs},${now}|stftype=1`);
  }
  const { html, finalUrl } = await getText(`https://www.baidu.com/s?${params}`, signal);
  if (/wappass\.baidu\.com|captcha/.test(finalUrl) || /百度安全验证|安全验证/.test(html.slice(0, 5000))) {
    throw new SearchError('百度要求安全验证。');
  }
  return parseBaidu(html);
}

// ---------------- DuckDuckGo ----------------

export function parseDuckDuckGo(html: string): SearchResult[] {
  const doc = parseHtml(html);
  const out: SearchResult[] = [];
  for (const el of Array.from(doc.querySelectorAll('.result, .web-result'))) {
    if (el.classList.contains('result--ad')) continue;
    const a = el.querySelector('a.result__a') as HTMLAnchorElement | null;
    if (!a) continue;
    let url = a.getAttribute('href') || '';
    try {
      const u = new URL(url, 'https://duckduckgo.com');
      const real = u.searchParams.get('uddg');
      url = real || u.toString();
    } catch {
      /* 保持原样 */
    }
    if (!/^https?:/.test(url)) continue;
    out.push({
      title: clean(a.textContent),
      url,
      snippet: clean(el.querySelector('.result__snippet')?.textContent),
      site: clean(el.querySelector('.result__url')?.textContent) || hostOf(url),
    });
  }
  return out;
}

async function searchDuckDuckGo(query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q: query });
  const df = { day: 'd', week: 'w', month: 'm', year: 'y' }[opts.freshness as 'day' | 'week' | 'month' | 'year'];
  if (df) params.set('df', df);
  const { html } = await getText(`https://html.duckduckgo.com/html/?${params}`, signal);
  return parseDuckDuckGo(html);
}

// ---------------- Google（后台标签页渲染） ----------------

async function searchGoogle(query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q: query, num: String(Math.min(opts.count, 20)), hl: 'zh-CN' });
  const tbs = { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' }[opts.freshness as 'day' | 'week' | 'month' | 'year'];
  if (tbs) params.set('tbs', tbs);
  return withBackgroundTab(
    `https://www.google.com/search?${params}`,
    async (tabId) => {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          if (/\/sorry\//.test(location.pathname) || document.querySelector('form#captcha-form')) return { captcha: true, items: [] as any[] };
          const items: { title: string; url: string; snippet: string; site: string }[] = [];
          const seen = new Set<string>();
          document.querySelectorAll('#search a h3, #rso a h3').forEach((h3) => {
            const a = h3.closest('a') as HTMLAnchorElement | null;
            if (!a || !/^https?:/.test(a.href) || /google\.[a-z.]+\/(search|url)/.test(a.href) || seen.has(a.href)) return;
            seen.add(a.href);
            const box = a.closest('div.g, div[data-hveid], div.MjjYud') || a.parentElement;
            const snip = box?.querySelector('.VwiC3b, [data-sncf], div[style*="-webkit-line-clamp"]');
            items.push({
              title: (h3.textContent || '').trim(),
              url: a.href,
              snippet: (snip?.textContent || '').replace(/\s+/g, ' ').trim(),
              site: (box?.querySelector('cite')?.textContent || '').trim(),
            });
          });
          return { captcha: false, items };
        },
      });
      const data = res?.result as { captcha: boolean; items: SearchResult[] } | undefined;
      if (data?.captcha) throw new SearchError('Google 要求人机验证。');
      return data?.items ?? [];
    },
    { signal, settleMs: 800 },
  );
}

// ---------------- 搜索 API ----------------

async function searchTavily(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const key = requireKey(settings, 'tavily');
  const body: Record<string, unknown> = { query, max_results: Math.min(opts.count, 20), search_depth: 'basic', include_answer: false };
  if (opts.freshness && opts.freshness !== 'any') body.time_range = opts.freshness;
  const json = await postJson('https://api.tavily.com/search', body, { Authorization: `Bearer ${key}` }, signal);
  return (json.results ?? []).map((r: any) => ({ title: r.title || r.url, url: r.url, snippet: clean(r.content), date: r.published_date, site: hostOf(r.url) }));
}

async function searchBocha(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const key = requireKey(settings, 'bocha');
  const freshness = { day: 'oneDay', week: 'oneWeek', month: 'oneMonth', year: 'oneYear', any: 'noLimit' }[opts.freshness || 'any'];
  const json = await postJson('https://api.bochaai.com/v1/web-search', { query, freshness, summary: true, count: Math.min(opts.count, 50) }, { Authorization: `Bearer ${key}` }, signal);
  if (json.code && json.code !== 200) throw new SearchError(`博查返回错误：${json.msg || json.message || json.code}`);
  const list = json.data?.webPages?.value ?? json.webPages?.value ?? [];
  return list.map((r: any) => ({ title: r.name, url: r.url, snippet: clean(r.summary || r.snippet), date: r.datePublished || r.dateLastCrawled, site: r.siteName || hostOf(r.url) }));
}

async function searchZhipu(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const key = requireKey(settings, 'zhipu');
  const body: Record<string, unknown> = { search_query: query, search_engine: settings.zhipuEngine || 'search_std', count: Math.min(opts.count, 50) };
  const recency = { day: 'oneDay', week: 'oneWeek', month: 'oneMonth', year: 'oneYear' }[opts.freshness as 'day' | 'week' | 'month' | 'year'];
  if (recency) body.search_recency_filter = recency;
  const json = await postJson('https://open.bigmodel.cn/api/paas/v4/web_search', body, { Authorization: `Bearer ${key}` }, signal);
  if (json.error) throw new SearchError(`智谱返回错误：${json.error.message || JSON.stringify(json.error)}`);
  return (json.search_result ?? []).map((r: any) => ({ title: r.title, url: r.link, snippet: clean(r.content), date: r.publish_date, site: r.media || hostOf(r.link) }));
}

async function searchSearxng(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const base = settings.searxngUrl.trim().replace(/\/+$/, '').replace(/\/search$/, '');
  if (!base) throw new SearchError('SearXNG 实例地址未配置。');
  const params = new URLSearchParams({ q: query, format: 'json' });
  if (opts.freshness && opts.freshness !== 'any') params.set('time_range', opts.freshness);
  let json: any;
  try {
    json = await getJson(`${base}/search?${params}`, {}, signal);
  } catch (err) {
    if (err instanceof SearchError && /403/.test(err.message)) throw new SearchError('SearXNG 的 JSON 请求返回 HTTP 403。');
    throw err;
  }
  return (json.results ?? []).slice(0, opts.count).map((r: any) => ({ title: r.title, url: r.url, snippet: clean(r.content), date: r.publishedDate || undefined, site: hostOf(r.url) }));
}

async function searchBrave(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const key = requireKey(settings, 'brave');
  const params = new URLSearchParams({ q: query, count: String(Math.min(opts.count, 20)) });
  const f = { day: 'pd', week: 'pw', month: 'pm', year: 'py' }[opts.freshness as 'day' | 'week' | 'month' | 'year'];
  if (f) params.set('freshness', f);
  const json = await getJson(`https://api.search.brave.com/res/v1/web/search?${params}`, { 'X-Subscription-Token': key }, signal);
  return (json.web?.results ?? []).map((r: any) => ({ title: stripTags(r.title || ''), url: r.url, snippet: stripTags(r.description || ''), date: r.age || r.page_age, site: r.profile?.name || hostOf(r.url) }));
}

async function searchExa(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const key = requireKey(settings, 'exa');
  const body: Record<string, unknown> = { query, numResults: Math.min(opts.count, 25), type: 'auto', contents: { text: { maxCharacters: 1200 } } };
  const days = { day: 1, week: 7, month: 30, year: 365 }[opts.freshness as 'day' | 'week' | 'month' | 'year'];
  if (days) body.startPublishedDate = new Date(Date.now() - days * 86400000).toISOString();
  const json = await postJson('https://api.exa.ai/search', body, { 'x-api-key': key }, signal);
  return (json.results ?? []).map((r: any) => ({ title: r.title || r.url, url: r.url, snippet: clean(r.summary || r.text).slice(0, 600), date: r.publishedDate, site: hostOf(r.url) }));
}

async function searchJina(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const key = requireKey(settings, 'jina');
  const json = await getJson(`https://s.jina.ai/?q=${encodeURIComponent(query)}`, { Authorization: `Bearer ${key}`, 'X-Respond-With': 'no-content' }, signal);
  return (json.data ?? []).slice(0, opts.count).map((r: any) => ({ title: r.title || r.url, url: r.url, snippet: clean(r.description || r.content).slice(0, 600), date: r.date, site: hostOf(r.url) }));
}

async function searchSerper(settings: SearchSettings, query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchResult[]> {
  const key = requireKey(settings, 'serper');
  const body: Record<string, unknown> = { q: query, num: Math.min(opts.count, 20), hl: 'zh-cn' };
  const tbs = { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' }[opts.freshness as 'day' | 'week' | 'month' | 'year'];
  if (tbs) body.tbs = tbs;
  const json = await postJson('https://google.serper.dev/search', body, { 'X-API-KEY': key }, signal);
  return (json.organic ?? []).map((r: any) => ({ title: r.title, url: r.link, snippet: clean(r.snippet), date: r.date, site: hostOf(r.link) }));
}

// ---------------- 入口 ----------------

export async function webSearch(settings: SearchSettings, query: string, opts: SearchOptions): Promise<{ provider: SearchProviderId; results: SearchResult[] }> {
  const provider = settings.provider;
  const { signal, dispose } = combineSignals([opts.signal], provider === 'google' ? 45000 : 25000);
  try {
    let results: SearchResult[];
    switch (provider) {
      case 'bing':
        results = await searchBing(settings, query, opts, signal);
        break;
      case 'baidu':
        results = await searchBaidu(query, opts, signal);
        break;
      case 'duckduckgo':
        results = await searchDuckDuckGo(query, opts, signal);
        break;
      case 'google':
        results = await searchGoogle(query, opts, signal);
        break;
      case 'tavily':
        results = await searchTavily(settings, query, opts, signal);
        break;
      case 'bocha':
        results = await searchBocha(settings, query, opts, signal);
        break;
      case 'zhipu':
        results = await searchZhipu(settings, query, opts, signal);
        break;
      case 'searxng':
        results = await searchSearxng(settings, query, opts, signal);
        break;
      case 'brave':
        results = await searchBrave(settings, query, opts, signal);
        break;
      case 'exa':
        results = await searchExa(settings, query, opts, signal);
        break;
      case 'jina':
        results = await searchJina(settings, query, opts, signal);
        break;
      case 'serper':
        results = await searchSerper(settings, query, opts, signal);
        break;
      default:
        throw new SearchError(`未知的搜索服务：${provider}`);
    }
    const seen = new Set<string>();
    const deduped = results.filter((r) => /^https?:\/\//i.test(r.url) && r.title && !seen.has(r.url) && seen.add(r.url));
    return { provider, results: deduped.slice(0, opts.count).map(r => ({ ...r, title: String(r.title).slice(0, 250), snippet: String(r.snippet || '').slice(0, 950) })) };
  } finally {
    dispose();
  }
}
