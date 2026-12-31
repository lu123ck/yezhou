import type { BuiltinToolName, QuickPrompt, SearchProviderId } from './types';

export const APP_NAME = 'AI 侧边栏助手';
export const CUSTOM_PROVIDER_NAME = '自定义供应商';

export interface ProviderPreset {
  key: string;
  name: string;
  baseUrl: string;
  keyUrl?: string;
  note?: string;
}

/** 常见 OpenAI 兼容服务的预设地址，选中后自动填好 Base URL */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  { key: 'custom', name: CUSTOM_PROVIDER_NAME, baseUrl: '', note: '任意 OpenAI 兼容接口，地址一般以 /v1 结尾' },
  { key: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  { key: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys' },
  { key: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
  { key: 'dashscope', name: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://bailian.console.aliyun.com/' },
  { key: 'zhipu', name: '智谱 BigModel', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  { key: 'moonshot', name: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  { key: 'ark', name: '火山方舟', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', keyUrl: 'https://console.volcengine.com/ark' },
  { key: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
  { key: 'ollama', name: 'Ollama（本地）', baseUrl: 'http://localhost:11434/v1', note: '本地服务的 API Key 通常可留空' },
];

export interface SearchProviderMeta {
  id: SearchProviderId;
  name: string;
  /** 免费、无需 Key */
  free: boolean;
  needsKey: boolean;
  needsUrl?: boolean;
  keyUrl?: string;
  note: string;
}

export const SEARCH_PROVIDERS: SearchProviderMeta[] = [
  { id: 'bing', name: '必应', free: true, needsKey: false, note: '直接读取必应搜索结果页。' },
  { id: 'baidu', name: '百度', free: true, needsKey: false, note: '遇到百度安全验证时，可改用必应。' },
  { id: 'duckduckgo', name: 'DuckDuckGo', free: true, needsKey: false, note: '需能访问 DuckDuckGo。' },
  { id: 'google', name: 'Google', free: true, needsKey: false, note: '在后台标签页打开 Google 搜索并读取结果。' },
  { id: 'tavily', name: 'Tavily', free: false, needsKey: true, keyUrl: 'https://app.tavily.com/', note: '使用 Tavily 的搜索额度。' },
  { id: 'bocha', name: '博查', free: false, needsKey: true, keyUrl: 'https://open.bochaai.com/', note: '国内搜索 API，结果附带摘要，适合中文内容。' },
  { id: 'zhipu', name: '智谱搜索', free: false, needsKey: true, keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys', note: '智谱开放平台的 Web Search API，与智谱模型共用 API Key。' },
  { id: 'searxng', name: 'SearXNG', free: true, needsKey: false, needsUrl: true, note: '自建的开源元搜索引擎，需要在实例设置里开启 JSON 格式。' },
  { id: 'brave', name: 'Brave Search', free: false, needsKey: true, keyUrl: 'https://api-dashboard.search.brave.com/', note: '独立索引的搜索 API。' },
  { id: 'exa', name: 'Exa', free: false, needsKey: true, keyUrl: 'https://dashboard.exa.ai/', note: '语义搜索 API，可直接返回网页正文。' },
  { id: 'jina', name: 'Jina Search', free: false, needsKey: true, keyUrl: 'https://jina.ai/', note: '通过 Jina 获取搜索结果。' },
  { id: 'serper', name: 'Serper', free: false, needsKey: true, keyUrl: 'https://serper.dev/', note: 'Google 搜索结果 API。' },
];

export interface BuiltinToolMeta {
  name: BuiltinToolName;
  label: string;
  description: string;
  group: 'page' | 'web' | 'media' | 'utility' | 'workbench';
  needsVision?: boolean;
}

export const TOOL_GROUP_LABELS: Record<BuiltinToolMeta['group'], string> = {
  page: '网页与标签页',
  web: '联网',
  media: '图像',
  utility: '实用工具',
  workbench: '当前主模型',
};

export const BUILTIN_TOOLS: BuiltinToolMeta[] = [
  { name: 'list_tabs', label: '查看打开的标签页', description: '按需查找本窗口的其他网页。关闭后，读取和修改仅限当前页和 @ 引用页', group: 'page' },
  { name: 'get_outline', label: '浏览内容结构', description: '查看网页或文件的标题层级和篇幅', group: 'page' },
  { name: 'read_content', label: '分段阅读', description: '按位置读取文字。主模型还可查看网页控件，按要求操作并核对结果', group: 'page' },
  { name: 'search_content', label: '关键词定位', description: '默认检索全页文字、选文上下文、附件和本轮已读取的网址', group: 'page' },
  { name: 'get_selection', label: '读取选中文字', description: '默认读取本次引用，也可读取网页的实时选区', group: 'page' },
  { name: 'list_links', label: '列出链接与文件', description: '查找网页文件。主模型可查看请求状态、耗时和页面异常类型，不读取请求或响应正文', group: 'page' },
  { name: 'inspect_form', label: '识别表单', description: '识别普通输入框，查看选项、配置和报价，原稿除外', group: 'page' },
  { name: 'fill_form', label: '辅助填表', description: '核对后填写或更改网页配置，检查结果。提交、下单由你操作', group: 'page' },
  { name: 'web_search', label: '联网搜索', description: '用设置中的搜索服务查找最新信息', group: 'web' },
  { name: 'fetch_url', label: '读取网址', description: '通过网址读取公开网页和文档', group: 'web' },
  { name: 'open_url', label: '打开链接', description: '在新标签页中打开链接', group: 'web' },
  { name: 'screenshot', label: '页面截图', description: '截取网页或按页渲染 PDF、放大局部给视觉模型查看', group: 'media', needsVision: true },
  { name: 'list_images', label: '列出页面图片', description: '按说明、图注和图中文字查找图片、SVG 或画布', group: 'media' },
  { name: 'view_image', label: '查看图片', description: '把指定图片交给模型识别（需要视觉模型）', group: 'media', needsVision: true },
  { name: 'calculate', label: '计算器', description: '在本机计算四则运算、指数和百分数', group: 'utility' },
  { name: 'run_script', label: '运行 JavaScript', description: '处理数据、调整网页排版、替换内容、加浮窗、在原图上演示，或给 PDF 添加译文和标注。可在后台处理你指定的多个标签页，无需逐次确认。页面改动默认保存在本机。', group: 'workbench' },
  { name: 'stage_file', label: '导入工作文件', description: '查找公开资源和字幕，处理本地原件。开启后，新打开的网页会临时关联本页的脚本播放器，查询时才核对来源。', group: 'workbench' },
  { name: 'run_ffmpeg', label: '运行 FFmpeg', description: '在本机合并音画、剪辑、抽帧或提取音轨。', group: 'workbench' },
];

export const DEFAULT_QUICK_PROMPTS: QuickPrompt[] = [
  { id: 'qp-summary', name: '总结此页', prompt: '总结当前页面的主要内容。', autoSend: true },
  { id: 'qp-points', name: '提炼要点', prompt: '提炼当前页面最重要的 5 个要点，每条不超过 30 字。', autoSend: true },
  { id: 'qp-zh', name: '翻译成中文', prompt: '把当前页面的正文翻译成中文，保留标题层级和列表格式。', autoSend: true },
  { id: 'qp-en', name: '翻译成英文', prompt: 'Translate the main content of the current page into English, keeping headings and lists.', autoSend: true },
  { id: 'qp-explain', name: '解释选中内容', prompt: '解释我在页面上选中的内容，用通俗的语言说明它的意思和相关背景。', autoSend: true },
  { id: 'qp-compare', name: '对比页面', prompt: '对比我提及的这几个页面，用表格列出它们的主要异同。', autoSend: false },
  { id: 'qp-questions', name: '生成思考题', prompt: '根据当前页面内容提出 5 个值得思考的问题，并分别给出简短答案。', autoSend: true },
];

/** 内容读取相关的长度限制（单位：字符） */
export const LIMITS = {
  defaultReadLength: 6000,
  maxReadLength: 20000,
  /** 内容不超过该长度时，get_outline / fetch_url 直接附带全文 */
  inlineFullText: 8000,
  /** 用户主动附加当前页时的字符上限。 */
  inlinePage: 60000,
  /** 单个工具结果发给模型的最大长度 */
  toolResultMax: 24000,
  /** 附件文字直接放进消息的上限，超过则改为按需读取 */
  inlineAttachment: 12000,
};
