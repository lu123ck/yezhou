import { fileAccess } from '@/core/browser/pageAccess';
import { normalizeUrl } from '@/core/util/text';
import type { ToolUiData } from '@/shared/types';
import type { Resource, ResourceIssue } from './discover';

interface AddressView {
  title: string;
  site: string;
  href?: string;
}

// 工具卡对象只作索引。URL 不放在模型回执、可序列化的界面数据或会话历史中。
let views = new WeakMap<ToolUiData, AddressView[]>();
export function resourceAddresses(ui?: ToolUiData) {
  return ui && views.get(ui);
}

export function clearAddresses(ui?: ToolUiData) {
  if (ui) views.delete(ui);
  else views = new WeakMap();
}

export function addressSummary(ui: ToolUiData) {
  const rows = views.get(ui);
  if (!rows) return;
  const copyable = rows.filter(row=>row.href).length;
  return { copyable, masked:rows.length-copyable };
}

export function withAddresses<T extends ToolUiData>(ui: T, rows: Array<AddressView | undefined>): T {
  const items = rows.filter((row): row is AddressView => !!row);
  if (items.length) {
    views.set(ui,items);
    if (ui.kind === 'list' && ui.addressOnly && items.some(row=>row.href)) ui.temporaryAddresses = true;
  }
  return ui;
}

export function resourceAddress(resource: Resource): AddressView | undefined {
  const { info, urls, page } = resource;
  const [url] = urls;
  if (!page || urls.length !== 1 || info.from === 'playlist' || !info.site || normalizeUrl(page.tab.url) === url.href) return;
  if (info.kind==='manifest' || info.methodUnknown || info.site !== url.hostname || fileAccess(url,info.from==='link') !== 'auto') return maskedAddress(info);
  const title = info.current ? '当前播放地址' : info.from === 'network' ? '请求中的资源地址'
    : url.protocol==='http:' ? '附件地址 · HTTP 未加密' : '候选资源地址';
  return {title, site:info.site, href:url.href};
}

export function maskedAddress(issue: Pick<ResourceIssue,'site'|'format'|'current'>): AddressView | undefined {
  if (!issue.site) return;
  const format = issue.format && issue.format !== 'auto' ? ` · ${issue.format.toUpperCase()} 线索` : '';
  return {title:issue.current ? '当前播放来源' : '资源来源', site:issue.site + format};
}

const noTransfer = /(?:不[要用必]|无需|禁止|(?<![分识区])别|不)\s*(?:再|另行|帮我|自动)?\s*(?:下载|导入)|\b(?:do not|don['’]t|no|without) (?:download(?:s|ing)?|import(?:ing)?)\b/i;
export function noFileRequest(text = '') {
  return noTransfer.test(text);
}

// 只用用户原话缩小纯地址查询。脚本、编辑、导出等复合目标仍沿用普通工具集。
export function addressLookup(text = ''): 'current' | 'list' | 'auto' | undefined {
  const media = /音频|视频|歌曲|音乐|播放|这首歌|播客|媒体|\b(?:audio|video|media|music|song|track|playing)s?\b/i.test(text);
  if (!(media || /资源|文件|附件|\b(?:file|resource|attachment)s?\b/i.test(text)) || !/地址|链接|直链|\b(?:links?|urls?)\b/i.test(text)) return;
  const rest = text.replace(noTransfer,'').replace(/(?:不[要用必]|无需|别)保存|下载\s*(?=地址|链接|直链)|\bdownload (?=link|url)/gi,'');
  if (/(?:原件|原文件)(?!的?(?:地址|链接|直链))|抽帧|提取.{0,12}(?:音乐|视频|音频|歌曲)(?:给我|并|，同时|，再)/.test(rest) && !noFileRequest(text)) return;
  if (/下载|导入|保存|导出|写入|生成|转码|转成|转换|合并|剪辑|转写|脚本|代码|编程|修改|改成|改为|设置|按钮|背景|填表|点击|点开|打开|暂停|排查|调试|搜索|截图|文件(?:里|内|中的?)|\b(?:download|save|export|convert|write|code|script|javascript|edit|click|open|debug|search)\b/i.test(rest)) return;
  if (/所有|全部|每个|每条|多个|批量|附件|字幕|封面|\b(?:all|every|multiple|urls|links|subtitles?)\b/i.test(rest)) return 'list';
  if (media && /当前|正在|现在|播放|这首|这段|这个|\b(?:current(?:ly)?|playing|this)\b/i.test(rest)) return 'current';
  if (/图片|图像|文档|表格|\b(?:pdf|csv|image|document)s?\b/i.test(rest)) return 'list';
  return media || /资源|\bresource\b/i.test(rest) ? 'auto' : 'list';
}
