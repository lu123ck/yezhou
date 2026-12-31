import { multiValue, type ConfigDetails, type ConfigStatus } from './config';

// 不暴露网页节点、选择器、选项内部值或原有文本。配置的公开显示值与回读原建议分开。
export type FieldKind = 'text' | 'search' | 'textarea' | 'editor' | 'email' | 'tel' | 'url' | 'number' | 'date' | 'time' | 'select' | 'radio' | 'checkbox';
export interface FormField extends Partial<ConfigDetails> {
  id: string;
  label: string;
  group?: string;
  hint?: string;
  kind: FieldKind;
  required: boolean;
  filled: boolean;
  // 普通填写只回读经用户确认且网页仍保留的原建议；current 是可见配置，不是文本稿件。
  value?: string;
  // 按识别时的视口坐标与状态区分目标。
  rect?: { x: number; y: number; width: number; height: number };
  focused?: boolean;
  inViewport?: boolean;
  multiline?: boolean;
  options?: string[];
  minLength?: number;
  maxLength?: number;
  min?: string;
  max?: string;
  step?: string;
}
export interface FormSnapshot extends ConfigStatus { token: string; fields: FormField[]; truncated: boolean }
export interface FormChange { id: string; value: string }
export interface FormEntry { field: FormField; value: string }
export interface FormProposal { origin: string; entries: FormEntry[]; prices?: string[]; embedded?: string }
export type ReviewForm = (proposal: FormProposal) => Promise<FormChange[] | null>;
// 写入通道只回传编号；对模型的 verified 由侧栏按编号取回原提议，不信任或回显网页的值。
export interface FormWriteResult { applied: string[]; failed: string[]; confirmed: string[]; note?: string }
export interface FormResult extends ConfigStatus {
  attempted?: string[];
  applied: string[];
  failed: string[];
  skipped: string[];
  verified: (FormChange & { label: string })[];
  truncated?: boolean;
  note?: string;
}
export const MAX_CHANGES = 20;
export const MAX_VALUE = 4000;

export function fieldLabel(field: FormField) {
  return field.group ? `${field.group} · ${field.label}` : field.label;
}

export function isMultiline(field: FormField) {
  return field.kind === 'textarea' || (field.kind === 'editor' && field.multiline !== false);
}

export function fieldProblem(field: FormField, value: string): string {
  if (typeof value !== 'string' || !value.trim()) return '内容为空';
  if (field.minLength && value.length < field.minLength) return `至少 ${field.minLength} 个字符`;
  const max = Math.min(MAX_VALUE, field.maxLength ?? MAX_VALUE);
  if (value.length > max) return `最多 ${max} 个字符`;
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value) || (!isMultiline(field) && /[\n\t]/.test(value))) return '格式不正确';
  if (field.disabled) return '这一项不可用';
  if (field.branches?.includes(value)) return '这是上级菜单，非可选项';
  if (field.control === 'multi') {
    const list = multiValue(value);
    if (!list || !field.options?.length || field.partial || field.branches?.length || list.some(v=>!field.options?.includes(v))) return '多选仅支持完整选项列表，值为所选原文组成的 JSON 数组字符串';
    if (!list.length && field.required) return '至少需选一项';
  } else if (field.options && !field.options.includes(value)) return '值不在选项列表中';
  else if (field.control && field.kind!=='number' && !field.options?.length) return '当前没有可用选项';
  if (field.kind === 'email' && !/^[^@\s]+@[^@\s]+$/.test(value)) return '邮箱地址格式无效';
  if (field.kind === 'url') {
    try {
      const url = new URL(value);
      if (url.username || url.password || !/^https?:$/.test(url.protocol)) return '仅支持不含账号信息的 HTTP(S) 网址';
    } catch { return '网址格式无效'; }
  }
  if (field.kind === 'number') {
    if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value))) return '数字格式无效';
    if (field.min && +value < +field.min) return `最小值为 ${field.min}`;
    if (field.max && +value > +field.max) return `最大值为 ${field.max}`;
    if (field.control && field.step && +field.step>0) {
      const count = (+value - Number(field.min || 0)) / +field.step;
      if (Math.abs(count - Math.round(count)) > 1e-7) return `步长为 ${field.step}`;
    }
  }
  if (field.kind === 'date') {
    const date = new Date(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) return '日期格式为 YYYY-MM-DD';
  }
  if (field.kind === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return '时间格式为 HH:MM';
  if (field.kind === 'date' || field.kind === 'time') {
    const min = field.min?.slice(0, value.length);
    const max = field.max?.slice(0, value.length);
    if (min && value < min) return `最早为 ${min}`;
    if (max && value > max) return `最晚为 ${max}`;
  }
  return '';
}

export function checkedEntries(fields: FormField[], changes: unknown): FormEntry[] {
  if (!Array.isArray(changes) || !changes.length || changes.length > MAX_CHANGES) throw new Error(`每次填写 1–${MAX_CHANGES} 项。`);
  const used = new Set<string>();
  return changes.map(change => {
    if (!change || typeof change !== 'object' || Object.keys(change).some(k => k !== 'id' && k !== 'value')) throw new Error('每项仅支持 id 和 value。');
    const field = fields.find(f => f.id === change.id);
    if (!field || used.has(field.id)) throw new Error('字段编号未知或重复。');
    used.add(field.id);
    const value = change.value;
    const error = fieldProblem(field, value);
    if (error) throw new Error(`${field.id}：${error}。`);
    return { field, value };
  });
}
