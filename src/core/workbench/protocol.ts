import type { Playback } from '@/shared/playback';
import type { DomRule } from './dom';
import type { DomGroup } from './program';

// 在模型、解释器和宿主之间只传递数据，不传函数、扩展句柄或页面对象。
export interface PageRow {
  tag: string;
  id?: string;
  classes?: string[];
  text: string;
  cells?: string[];
  href?: string;
  alt?: string;
  source?: string;
}
export interface Player {
  index: number;
  kind: string;
  playing: boolean;
  rate: number;
  time: number;
  duration: number | null;
  volume: number;
  muted: boolean;
  loop: boolean;
  width: number;
  height: number;
  source?: string;
}
export interface PageData {
  title: string;
  scrollY: number;
  height: number;
  groups: PageRow[][];
  media: Player[];
  playback?: Playback;
  truncated: boolean;
}
export interface PlaybackChange {
  rate?: number;
  time?: number;
  volume?: number;
  muted?: boolean;
  playing?: boolean;
  loop?: boolean;
}
export type PageAction =
  | { kind: 'media'; index: number; patch: PlaybackChange }
  | { kind: 'scroll'; y: number }
  | { kind: 'highlight'; group: number; index: number };
export interface WorkFile { name: string; data: Blob }
export interface ScriptJob {
  code: string;
  page: PageData | null;
  tabId?: number;
  pdfPages?: number;
  pdfAvailable?: boolean;
  currentPage?: number;
  params?: Record<string,unknown>;
  access?: {selection:boolean; figure:boolean; fields:boolean; fill:boolean};
  domRules?: DomRule[];
  domGroups?: DomGroup[];
  quotes: { before?: string; text: string; after?: string; result?: string }[];
  files: { name: string; size: number }[];
  inputs: WorkFile[];
}
export interface ScriptResult {
  output: string;
  truncated?: boolean;
  files: WorkFile[];
  actions: unknown[];
}
export interface MediaJob { inputs: WorkFile[]; args: string[]; output?: string }
export interface FrameJob { file: WorkFile; times: number[]; width: number }
export interface MediaProbe {
  format?: { duration?: string };
  streams?: { codec_type: string; codec_name: string; sample_rate?: string; channels?: number; duration?: string; disposition?: { attached_pic?: number } }[];
}
export interface MediaResult { output: string; files: WorkFile[] }
export const MB = 1024 * 1024;
export const IMPORT_LIMIT = 256 * MB;
export const OUTPUT_LIMIT = 128 * MB;
export const WORKSPACE_LIMIT = 512 * MB;
export const SCRIPT_LIMIT = 4 * MB;
export const SCRIPT_CODE = 512_000;
export const SCRIPT_QUERY = 8192;
export const SCRIPT_COMPUTE = 16_000;
export const SCRIPT_TIMEOUT = 120_000;
export const SCRIPT_LOCAL_TIMEOUT = 24_000;
export const SCRIPT_HEAP_MB = 128;
export const SCRIPT_OUTPUT = 16_000;
export const SCRIPT_FILES = 6;
export const MEDIA_TIMEOUT = 300_000;
