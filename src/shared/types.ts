// 全局共享的数据结构定义（设置 / 会话 / 消息 / 工具记录）

export type ThemeMode = 'system' | 'light' | 'dark';

export interface ModelInfo {
  id: string;
  enabled: boolean;
  /** 支持图片输入（截图、看图、上传图片） */
  vision: boolean;
  /** 支持函数调用（读取网页、搜索等工具都依赖它） */
  tools: boolean;
  /** 存在即开启 JavaScript 和网页操作；每次重新开启都换一个本地编号。 */
  scriptId?: string;
  /** 只处理文件的模型不需要网页修改能力。 */
  importFiles?: boolean;
  ffmpeg?: boolean;
  /** 推理模型（会输出思考过程） */
  reasoning: boolean;
  /** 手动添加的模型（拉取列表时不会被移除） */
  custom?: boolean;
  ownedBy?: string;
  /** 同名模型在不同服务上的限额可能不同。手动值优先，刷新目录只更新接口值。 */
  contextWindow?: number;
  reportedWindow?: number;
  compressAt?: number;
}

export interface Provider {
  id: string;
  name: string;
  preset?: string;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  models: ModelInfo[];
  /** 缺省沿用完整目录；仅选时新增模型默认关闭，具体选择仍以 models[].enabled 为准。 */
  modelMode?: 'all' | 'selected';
  /** 额外请求头，JSON 文本 */
  headers: string;
  /** 合并进请求体的额外参数，JSON 文本 */
  extraBody: string;
  /** 仅音频转写使用，走本供应商的 /audio/transcriptions。 */
  transcriptionModel?: string;
  modelsFetchedAt?: number;
}

export interface ModelRef {
  providerId: string;
  modelId: string;
}

export type SearchProviderId =
  | 'bing'
  | 'baidu'
  | 'duckduckgo'
  | 'google'
  | 'tavily'
  | 'bocha'
  | 'zhipu'
  | 'searxng'
  | 'brave'
  | 'exa'
  | 'jina'
  | 'serper';

export interface SearchSettings {
  provider: SearchProviderId;
  maxResults: number;
  keys: Partial<Record<SearchProviderId, string>>;
  searxngUrl: string;
  zhipuEngine: string;
  bingDomain: 'auto' | 'cn' | 'global';
}

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  transport: 'auto' | 'streamable-http' | 'sse';
  /** 额外请求头，JSON 文本，常用于 Authorization */
  headers: string;
  enabled: boolean;
  disabledTools: string[];
  timeoutSec: number;
}

export type ModelToolName = 'run_script' | 'stage_file' | 'run_ffmpeg';

export type BuiltinToolName =
  | 'list_tabs'
  | 'get_outline'
  | 'read_content'
  | 'search_content'
  | 'get_selection'
  | 'screenshot'
  | 'list_images'
  | 'view_image'
  | 'list_links'
  | 'inspect_form'
  | 'fill_form'
  | 'fetch_url'
  | 'web_search'
  | 'open_url'
  | ModelToolName
  | 'calculate';

export type ApprovalMode = 'read' | 'all' | 'ask';

export interface ToolSettings {
  approvalMode: ApprovalMode;
  disabled: BuiltinToolName[];
  maxRounds: number;
  /** 网页内容中图片/链接等是否保留 URL（保留更利于引用，但更耗 token） */
  keepLinks: boolean;
}

export interface QuickPrompt {
  id: string;
  name: string;
  prompt: string;
  autoSend: boolean;
}

export type TranslationTarget = 'auto' | 'zh' | 'en' | 'ja' | 'ko' | 'fr' | 'de' | 'es';

export interface UiSettings {
  resumeChat: boolean;
  selectionToolbar: boolean;
  translationTarget: TranslationTarget;
  theme: ThemeMode;
  fontSize: 'small' | 'medium' | 'large';
  sendKey: 'enter' | 'ctrlEnter';
  trail: 'auto' | 'expanded' | 'collapsed';
  autoTitle: boolean;
}

export interface Settings {
  schema: number;
  providers: Provider[];
  defaultModel: ModelRef | null;
  selectionModel: ModelRef | null;
  favoriteModels: ModelRef[];
  temperature: number | null;
  maxTokens: number | null;
  useHistory: boolean;
  /** 仅使用用户明确保存、可编辑删除的跨会话偏好。 */
  preferences: string[];
  includeUsage: boolean;
  customInstructions: string;
  webSearchDefault: boolean;
  search: SearchSettings;
  tools: ToolSettings;
  mcp: { servers: McpServerConfig[] };
  ui: UiSettings;
  quickPrompts: QuickPrompt[];
}

// ---------------- 会话与消息 ----------------

export interface TabRef {
  tabId: number;
  windowId?: number;
  title: string;
  url: string;
  favIconUrl?: string;
  /** 提问或侧栏切页时核对过的浏览器文档类型；不写入历史。 */
  pdf?: boolean;
  /** 仅历史中使用：不落盘私人地址，重试时须由原标签和地址指纹共同确认。 */
  urlKey?: string;
  site?: string;
}

export interface PageText {
  viaUrl?: boolean;
  title: string;
  text: string;
  total: number;
  truncated: boolean;
}

export interface QuoteContent {
  text: string;
  context?: { before: string; after: string };
  originalLength?: number;
  result?: { action: 'explain' | 'translate' | 'summarize'; text: string; partial?: boolean };
}

/** 引用是选文时的快照，不授予对原标签页的读取权限。 */
export interface PageQuote extends QuoteContent {
  id: string;
  title: string;
  site: string;
}

export interface Attachment {
  id: string;
  kind: 'image' | 'file' | 'workfile';
  /** 本地工作台附件，模型请求不直接嵌入原件；处理结果可随工具回显返回。 */
  workfile?: Blob;
  name: string;
  mime: string;
  size: number;
  /** 图片：压缩后的 data URL */
  dataUrl?: string;
  /** 文件：提取出的文字长度（正文本身存放在 IndexedDB） */
  textLength?: number;
  /** 文件类型描述，例如 "PDF · 12 页" */
  summary?: string;
  error?: string;
}

export interface GeneratedFile {
  name: string;
  data: Blob;
}

export interface PageOutcome {
  tabId: number;
  title: string;
  status: 'done' | 'skipped' | 'error';
  detail: string;
}

export type ToolUiData =
  | { kind: 'workbench'; files: GeneratedFile[]; detail?: string; domChanges?: number; readingChanges?: string; contrastFixes?: number; warning?: string; pages?: PageOutcome[] }
  | { kind: 'draft'; summary: string; applied?: boolean }
  | { kind: 'form'; summary: string; fields: { label: string; status: string; warning?: boolean }[]; note?: string }
  | { kind: 'search'; query: string; provider: string; results: { title: string; url: string; snippet?: string }[] }
  | { kind: 'page'; title?: string; url?: string; source?: string; scope?: string; range?: [number, number]; total?: number; matches?: number; references?: { title: string; url: string }[];
      /** 实际返回内容中各页的起止位置，不从 PDF 正文中的标题猜测页码。 */
      pdfRanges?: {page:number; start:number; end:number}[] }
  | { kind: 'images'; images: string[]; caption?: string }
  | { kind: 'code'; code: string; output: string; ok: boolean }
  | { kind: 'network'; count: number; failed: number; note: string; waitMs?: number; media?: boolean; started?: boolean }
  | { kind: 'browser'; summary: string; note: string; action?: boolean }
  | { kind: 'list'; count: number; noun: string; note?: string; temporaryAddresses?: boolean; addressOnly?: boolean }
  | { kind: 'text'; preview: string };

export interface ToolCallRecord {
  id: string;
  name: string;
  argsText: string;
  label?: string;
  args?: Record<string, unknown>;
  status: 'pending' | 'running' | 'done' | 'error';
  startedAt?: number;
  endedAt?: number;
  /** 发给模型的结果文本 */
  resultText?: string;
  /** 只关联本次实际读到的普通页；不保存文档 ID、页面地址或第二份正文。 */
  readPages?: { tabId: number; stamp?: string; title: string; viaUrl?: true; pdfKey?: string }[];
  /** 资源目录只保留可读的附件名称和格式，不保留可执行的来源。 */
  listedFiles?: string[];
  /** 脚本确实未访问页面时才允许作为独立计算结果回忆。 */
  localScript?: true;
  /** 执行时的文件或输出可能来自网页。 */
  webFiles?: true;
  /** 工作区已经接触表单等临时资料时不复用本次工具输出。 */
  transient?: true;
  /** 工具返回的图片（截图、看图），发给视觉模型 */
  resultImages?: string[];
  ui?: ToolUiData;
  error?: string;
}

export interface PdfLocation { page: number; block?: string; key: string }
export type TextLocation = { query: string } & (
  // 仅用于点击时核对原标签，和用户提问一样只保存地址指纹。
  | { tab: TabRef; pdf?: PdfLocation; file?: never }
  | { file: {id:string; name:string}; pdf: PdfLocation; tab?: never }
);

export interface Round {
  reasoning: string;
  reasoningMs?: number;
  text: string;
  locations?: TextLocation[];
  toolCalls: ToolCallRecord[];
  /** 服务商以 reasoning_content 字段返回思考过程时，本轮工具调用需要原样回传 */
  reasoningField?: 'reasoning_content' | 'reasoning';
}

export interface Usage {
  prompt: number;
  completion: number;
  total: number;
}

/** 最后一次模型请求的上下文。与整轮问答的累计 usage 分开。 */
export interface ContextUsage {
  window: number;
  percent: number;
  reserve: number;
  system: number;
  tools: number;
  history: number;
  /** history 中历史工具资料的占用，不再重复计入总数。 */
  priorTools?: number;
  input: number;
  materials: number;
  steps: number;
  used: number;
  reported?: number;
  compacted: number;
  summarized: number;
}

/** 只覆盖当前分支的一个完整前缀，原始消息始终保留。 */
export interface ConversationDigest {
  count: number;
  through: string;
  text: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  createdAt: number;
  // 用户消息
  text?: string;
  quotes?: PageQuote[];
  /** 用户主动附加的文字快照，仅用于本轮及其重新生成。 */
  pageText?: PageText;
  attachments?: Attachment[];
  /** 发送时模型可以读取的页面：当前页 + @ 提及的页面 */
  contextTabs?: TabRef[];
  activeTabId?: number;
  /** 手动 @ 当前页时，与默认附带的当前页区分。 */
  mentionedCurrent?: boolean;
  // 助手消息。对比结果随主回答保存，不把其它服务的回复自动拼入后续上下文。
  alternatives?: ChatMessage[];
  rounds?: Round[];
  model?: ModelRef & { label?: string };
  /** 本机匹配可复用工具资料的会话和模型指纹。 */
  toolScope?: string;
  usage?: Usage;
  context?: ContextUsage;
  digest?: ConversationDigest | null;
  status?: 'streaming' | 'done' | 'error' | 'aborted';
  /** 仅用于展示仍在观察的网页数，回答结束前移除。 */
  observing?: number;
  error?: string;
  durationMs?: number;
  notes?: string[];
}

/** 当前版本只存在 messages 中；每个其他版本从被修改的问题开始保存，不复制共同前缀。 */
export interface QuestionVersions {
  index: number;
  others: ChatMessage[][];
}

export interface Conversation {
  id: string;
  title: string;
  renamed?: boolean;
  versions?: Record<string, QuestionVersions>;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  messages: ChatMessage[];
}

export interface ConversationMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  preview: string;
  messageCount: number;
}

/** 后台（右键菜单 / 快捷键）交给侧边栏执行的动作 */
export interface PendingAction {
  id: string;
  type: 'explain' | 'translate' | 'summarize' | 'ask';
  quote?: PageQuote;
  tabId?: number;
  createdAt: number;
}
