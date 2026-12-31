import type { ContentBlock } from '@/core/workbench/content';
import type { Style } from '@/core/workbench/dom';
import type { MountedScene, Scene } from '@/core/workbench/scene';

export const PDF_LIMITS = { maxItems:12000, maxText:6_000_000, pageItems:1200, pageText:400_000, note:12000 };
export type PdfLayout = 'beside' | 'paragraph' | 'replace';
export type PdfTheme = 'paper' | 'sage' | 'dark';
export interface PdfMark {
  id: string;
  group: string;
  page: number;
  block?: string;
  /** 原段内的稳定句号；不存原文或文字层偏移。 */
  sentence?: string;
  box?: number[];
  /** 整页百分比。原图区域是目标标识，移动/缩放时只更新 destination。 */
  figure?: { source: number[]; destination: number[] };
  translation?: string;
  /** 数学密排页：仅将可核对的正文片段按版面顺序保存，制表符分隔，不复用普通整段译文。 */
  prose?: true;
  /** 分栏后段落的本机内容与位置指纹。block 仍是原 PDF 的锚点。 */
  paragraph?: string;
  note?: string;
  /** 笔记或讲解按钮的分类。 */
  tag?: string;
  /** 重排阅读视图的展示效果，不改原件或原版式译文。 */
  style?: Style;
  content?: Pick<ContentBlock,'text'|'placement'|'style'>;
  highlight?: string;
  button?: { label: string; info: string };
  scene?: MountedScene;
}
export interface PdfLayer { items: PdfMark[]; layout: PdfLayout; theme: PdfTheme; revision: number }
export type PdfInput = Omit<PdfMark, 'id' | 'group' | 'scene'> & { id?: string; scene?: Scene };
export interface PdfPatch {
  layout?: PdfLayout;
  theme?: PdfTheme;
  remove?: { group: string; id?: string };
  clear?: boolean;
  group?: string;
  items?: PdfInput[];
}
export interface PdfFocus { page: number; block?: string; sentence?: string; box?: number[]; query?: string; translated?: boolean; reflow?: boolean; nonce: number }
