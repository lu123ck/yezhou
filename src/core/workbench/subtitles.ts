export type Cue = { start: number; end: number; text: string };
export interface Transcript { text: string; cues: Cue[]; duration?: number; language?: string; warning?: string }

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// 字幕和服务返回的文字均按字符串解析，标签内的外部资源不会加载。
export function captionText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, key: string) => {
    if (key[0] !== '#') return entities[key.toLowerCase()];
    const n = Number(key.slice(1).replace(/^x/i, '0x'));
    return n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  }).replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, '\n')
    .replace(/(?![\n\t\p{Join_Control}])[\p{Cc}\p{Cf}]/gu, '')
    .replace(/<!--[^]*?(?:-->|$)|<(script|style)\b[^<>]*>[^]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<br\b[^<>]*>/gi, '\n').replace(/<\/?(?:[a-z!][^<>]*|[\d:.,]+)>/gi, '')
    .split('\n').map(line => line.trim()).filter(Boolean).join('\n');
}

const clock = String.raw`(?:\d{1,4}:)?\d{1,3}:\d{2}(?:[.,]\d{1,6})?`;
const range = new RegExp(String.raw`^\[?(${clock})\]?(?:\s*(?:-->|->|[-–—~至,])\s*|\s+)\[?(${clock})\]?\s*(.*)$`);
const numericRange = /^\[(\d{1,7}(?:\.\d{1,6})?)\s*[-–—~]\s*(\d{1,7}(?:\.\d{1,6})?)\]\s*(.*)$/;
const single = new RegExp(String.raw`^(?:\[(${clock})\]\s*|(${clock})(?:\s+|$))(.*)$`);
const timecode = new RegExp(`^${clock}$`);

function seconds(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return NaN;
  const token = value.trim().replace(',', '.');
  if (/^\d+(?:\.\d+)?$/.test(token)) return Number(token);
  if (!timecode.test(token)) return NaN;
  const [s, m, h] = token.split(':').reverse().map(Number);
  if (s >= 60 || (h !== undefined && m >= 60)) return NaN;
  return (h || 0) * 3600 + m * 60 + s;
}

type Row = { start?: unknown; end?: unknown; text?: unknown };
const noTimes = '起止时间戳缺失或无效，仅支持纯文本导出。';

function normalize(rows: Row[], fallback?: unknown): Transcript {
  const seen = new Set<string>(), cues: Cue[] = [], lines: string[] = [];
  let incomplete = false;
  for (const row of rows) {
    const text = captionText(row.text);
    if (!text) continue;
    const start = seconds(row.start), end = seconds(row.end);
    if (row.start != null && !(start >= 0 && Number.isFinite(start))) continue;
    if (row.end != null && !(end > start && Number.isSafeInteger(Math.round(end * 1000)))) continue;
    const key = `${start}/${end}/${text}`;
    if (seen.has(key)) continue;
    if (row.start != null) seen.add(key);
    // 只有起点的时间轴（例如 LRC）按缺少终点处理。
    if (row.end == null || Math.round(start * 1000) === Math.round(end * 1000)) incomplete = true;
    else cues.push({ start, end, text });
    lines.push(text);
  }
  if (incomplete || !cues.length) {
    const text = captionText(fallback) || lines.join('\n');
    return text ? { text, cues: [], warning: noTimes } : { text: '', cues: [] };
  }
  cues.sort((a, b) => a.start - b.start);
  // 滚动字幕常在相邻两屏重复上一屏的末行。只对连续正文去重，保留原始显示区间。
  const text = cues.map(({ start, text }, i) => {
    const prev = cues[i - 1];
    if (!prev || prev.end < start) return text;
    if (prev.text === text) return '';
    const last = prev.text.slice(prev.text.lastIndexOf('\n') + 1);
    return text === last ? '' : text.startsWith(last + '\n') ? text.slice(last.length + 1) : text;
  }).filter(Boolean).join('\n');
  return { text, cues };
}

function jsonCaptions(value: unknown): Transcript {
  if (!value || typeof value !== 'object' || ('error' in value && value.error)) return { text: '', cues: [] };
  const data = value as Record<string, unknown>;
  const items = Array.isArray(value) ? value : data.body ?? data.segments;
  if (!items && data.data && typeof data.data === 'object') return jsonCaptions(data.data);
  const rows: Row[] = [];
  if (Array.isArray(items)) for (const item of items) {
    if (item && typeof item === 'object') rows.push({ start: item.start ?? item.from, end: item.end ?? item.to, text: item.text ?? item.content });
  }
  const result = normalize(rows, data.text);
  const duration = seconds(data.duration);
  if (result.text && Number.isFinite(duration) && duration > 0) result.duration = duration;
  if (result.text && typeof data.language === 'string' && /^[\p{L}][\p{L} _-]{0,39}$/u.test(data.language)) result.language = data.language;
  return result;
}

/** 未识别出字幕时返回空结果。时间单位为秒。 */
export function parseCaptions(input: string): Transcript {
  const raw = input.trim().replace(/\r\n?/g, '\n');
  if (/^(?:\{|\[\s*[\]{])/.test(raw)) {
    try { return jsonCaptions(JSON.parse(raw)); } catch { return { text: '', cues: [] }; }
  }
  const rows: Row[] = [];
  const structured = /^WEBVTT\b/i.test(raw) || raw.includes('-->');
  for (const block of raw.split(/\n[ \t]*\n/)) {
    if (/^\s*(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block)) continue;
    const lines = block.split('\n').map(line => line.trim());
    let current: { start: string; end?: string; lines: string[] } | undefined;
    const flush = () => {
      if (current) rows.push({ start: current.start, end: current.end, text: current.lines.join('\n') });
    };
    for (const [i, line] of lines.entries()) {
      const timing = !structured || !current || line.includes('-->');
      const span = timing && (range.exec(line) || numericRange.exec(line));
      const point = !structured && !span && single.exec(line);
      if (span) {
        flush();
        const inline = span[3].replace(/^(?:(?:align|line|position|size|vertical|region|[XY][12]):\S+\s*)+/i, '');
        current = { start: span[1], end: span[2], lines: [inline] };
      } else if (point) {
        flush();
        current = { start: point[1] || point[2], lines: [point[3]] };
      } else if (/^\[?\d[\d:.,]*\]?\s*-->/.test(line)) {
        flush(); current = undefined;
      } else if (current && !(/^\d+$/.test(line) && range.test(lines[i + 1]))) {
        current.lines.push(line);
      }
    }
    flush();
  }
  return normalize(rows);
}

function timestamp(ms: number, separator: string) {
  const parts = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
  return parts.map(n => String(n).padStart(2, '0')).join(':') + separator + String(ms % 1000).padStart(3, '0');
}

export function renderTranscript(data: Transcript, format: 'txt' | 'srt' | 'vtt'): string {
  if (format === 'txt') return data.text;
  if (!data.cues.length) throw new Error(noTimes);
  const srt = format === 'srt', sep = srt ? ',' : '.';
  const blocks = data.cues.map((cue, i) => {
    const start = Math.round(cue.start * 1000), end = Math.round(cue.end * 1000);
    if (!(cue.start >= 0 && end > start && Number.isSafeInteger(end)) || !cue.text.trim()) throw new Error(noTimes);
    const text = cue.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `${srt ? `${i + 1}\n` : ''}${timestamp(start, sep)} --> ${timestamp(end, sep)}\n${text}`;
  });
  return (srt ? '' : 'WEBVTT\n\n') + blocks.join('\n\n') + '\n';
}
