import type { Attachment, PageQuote, Settings, TabRef, ToolUiData } from '@/shared/types';
import type { SourceDoc, SourceStore } from '@/core/content/sources';
import type { ReviewForm } from '@/core/forms/protocol';
import type { ReviewDraft } from '@/core/drafts/protocol';
import type { DomSession, DomTarget } from '@/core/workbench/domSession';
import type { PageTargets } from '@/core/workbench/targets';

export interface ToolContext {
  signal: AbortSignal;
  approve: (title: string, detail: string) => Promise<boolean>;
  reviewForm?: ReviewForm;
  reviewDraft?: ReviewDraft;
  /** 本轮已授权文稿限制为文稿操作，不允许通过其他工具转交原稿。 */
  draftOnly?: boolean;
  /** 表单相关调用的参数和回读只在本次交互中使用，不写入工具历史。 */
  formAccessed?: boolean;
  inspectedFields?: boolean;
  /** 配置操作只在原问答内生效；结束、撤权或中止时释放文档里的绑定。 */
  disposeConfig?: () => Promise<void>;
  configProgress?: () => string;
  configStopped?: boolean;
  /** 本次脚本实际读取的网页；不根据脚本文本猜测数据来源。 */
  scriptPage?: number;
  /** 标识临时工作文件是否可能取自网页，关闭网页读取时不把衍生结果当作纯计算。 */
  webFiles?: boolean;
  /** 本轮工作区含 PDF 脚本的输出，后续处理这些文件的工具回显同样不跨轮。 */
  pdfWork?: boolean;
  /** 工具结果复用只在本对话、原主模型和相同服务地址下生效。 */
  toolScope?: string;
  /** 本轮用户原话，不拼入网页或工具文字。 */
  requestText?: string;
  /** 用户只要资源地址时，只查本页已有信息。 */
  resourceLookup?: 'current' | 'list' | 'auto';
  pageAttachment?: boolean;
  domSession?: DomSession;
  domTarget?: DomTarget;
  /** 只在本轮内持有。不随对话保存，也不对模型暴露文档编号。 */
  targets?: PageTargets;
  windowTabs?: TabRef[];
  /** 不启用工作台时也能在本轮内识别同址刷新。 */
  checkNavigation?: (id: number) => void;
  /** 明确要求最新内容时，各页首次读取不复用旧快照。 */
  refreshPages?: Set<number>;
  /** 本轮用户明确指定不另发网络请求时，只读取现有页面。 */
  liveOnly?: boolean;
  comparison?: boolean;
  /** 问答结束（包括模型报错和没有后续工具调用）释放浏览器监听与元素引用。 */
  disposeBrowser?: () => Promise<void>;
  browserProgress?: () => string;
  observing?: (pages:number) => void;
  /** 仅当前工具调用有效，进度仅在本地界面显示。 */
  progress?: (ui: ToolUiData) => void;
  /** 用户输入和搜索结果中的网址，供原有确认模式使用。 */
  urls: Set<string>;
  /** 本轮 list_tabs 列出的其它网页，只有显式指定 ID 才读取，不扩大默认检索范围。 */
  discoveredTabs: Map<number, TabRef>;
  settings: Settings;
  /** 当前模型是否支持图片输入 */
  vision: boolean;
  sources: SourceStore;
  /** 阅读层已提交后，原标签留到这一轮的读写结束再转入阅读器。 */
  openPdfs?: Map<import('@/core/pdf/source').PdfSource, () => Promise<void>>;
  pdfViews?: Map<number, {page:number; paused:boolean}>;
  /** 仅本轮比较阅读层改动，既不保存原件，也不回传个人笔记。 */
  pdfRevision?: Map<string,number>;
  pdfBaseline?: Map<string,import('@/core/pdf/types').PdfLayer>;
  /** 数字是本轮标签编号，字符串是已选普通附件 ID。 */
  pdfSeen?: Map<number | string, Map<number, {key:string; text:string; block?:string}[]>>;
  /** 仅本轮显式指定 work:文件名 时可读，不加入默认搜索范围。 */
  workDocument?: (name: string) => Promise<SourceDoc>;
  /** 网页链接和资源目录共用本轮文件编号；原地址仅用于宿主匹配。 */
  linkedFiles?: (tabId:number, urls:string[]) => Promise<Map<string,{source:string; label?:string; format:string}>>;
  workProgress?: () => string;
  /** 只收录本轮 fetch_url 成功的资料，不含间接缓存的其他标签页。 */
  fetched?: Set<string>;
  /** 侧边栏所在窗口的当前标签页 */
  activeTabId?: number;
  /** 本轮对话中模型可以读取的页面（当前页 + @ 提及） */
  contextTabs: TabRef[];
  /** 本会话的附件（file:ID） */
  attachments: { id: string; name: string; mime?: string }[];
  /** 工作台只接收本次发送的原始附件和引用，不暴露历史消息或扩展设置。 */
  inputs?: Attachment[];
  quotes?: PageQuote[];
}

export type Permit = (ctx: ToolContext, kind: 'read' | 'action', title: string, detail: string) => Promise<void>;

export interface ToolOutput {
  /** 返回给模型的文本 */
  text: string;
  /** 返回给视觉模型的图片（data URL） */
  images?: string[];
  /** 界面展示用的结构化信息 */
  ui?: ToolUiData;
  isError?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** 仅在小窗口放不下完整示例时使用，不改变参数和执行权限。 */
  brief?: string;
  pageAttachment?: boolean;
  /** 与工具预算导致的 stage_file 缺席区分。 */
  addressOnly?: boolean;
  parameters: Record<string, unknown>;
  /** 会切换标签页、滚动页面的工具需要串行执行 */
  exclusive?: boolean;
  /** 显示名称（MCP 工具显示为“服务器 / 工具”） */
  label?: string;
  execute: (args: Record<string, any>, ctx: ToolContext) => Promise<ToolOutput>;
}

export class ToolError extends Error {
  // hint 为本轮错误详情，ui 为本地工具卡。
  constructor(message: string, readonly hint?: string, readonly ui?: ToolUiData) {
    super(message);
    this.name = 'ToolError';
  }
}
