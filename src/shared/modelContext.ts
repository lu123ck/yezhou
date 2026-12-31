import type { ModelInfo } from './types';

export const MIN_CONTEXT_WINDOW = 4096;
export const MAX_CONTEXT_WINDOW = 2_097_152;
export const MIN_COMPRESS_AT = 30;
export const MAX_COMPRESS_AT = 95;

export function validContextWindow(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_CONTEXT_WINDOW && value <= MAX_CONTEXT_WINDOW;
}

export function validCompressAt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_COMPRESS_AT && value <= MAX_COMPRESS_AT;
}

// 输入框用十进制 K；接口返回的精确 Token 数不做取整或单位转换。
export function parseContextWindow(text: string): number | undefined {
  const match = /^(\d+)\s*(k?)$/i.exec(text.trim());
  if (!match) return;
  const tokens = Number(match[1]) * (match[2] ? 1000 : 1);
  return validContextWindow(tokens) ? tokens : undefined;
}

// 只在没有可靠容量时按型号估算。服务别名、部署版本和实际开放的窗口可能不同。
function estimatedWindow(id: string): number {
  const name = id.toLowerCase().split('/').pop()!;
  const size = /(?:^|[-_.: ])(8|16|32|64|128|200|256|512|1000|1024|2000)k\b/.exec(name);
  if (size) return Number(size[1]) * 1000;
  if (/\b2m\b|\bgemini-1\.5-pro\b/.test(name)) return 2_000_000;
  if (/\b1m\b|\bgemini-(?:1\.5|[23])\b|\bgpt-4\.1\b|\bdeepseek-v4\b/.test(name)) return 1_000_000;
  if (/\bgpt-5\b/.test(name) && !name.includes('chat')) return 400_000;
  if (/\bkimi-k2\.5\b|\bqwen3\.5\b/.test(name)) return 256_000;
  if (/\bclaude\b|\bo(?:1(?!-mini|-preview)|3|4)\b|\bglm-(?:4\.[6-9]|5)\b/.test(name)) return 200_000;
  if (/^gpt-4(?:-\d{4})?$/.test(name)) return 8192;
  if (/\bgpt-3\.5-turbo\b/.test(name)) return 16_000;
  return 128_000;
}

export function modelContext(m: ModelInfo): { window: number; percent: number; source: 'manual' | 'provider' | 'estimate' } {
  const percent = validCompressAt(m.compressAt) ? m.compressAt : 80;
  if (validContextWindow(m.contextWindow)) return { window: m.contextWindow, percent, source: 'manual' };
  if (validContextWindow(m.reportedWindow)) return { window: m.reportedWindow, percent, source: 'provider' };
  return { window: estimatedWindow(m.id), percent, source: 'estimate' };
}
