import type { PdfMark } from './types';

/** 重排只是一份视图。每条文本仍指向原 PDF 的页、段和句，切换视图不创建另一份译文。 */
export interface InlineExpression {
  text:string; box:number[]; originalAt:number; translatedAt?:number; aspect:number;
  heightEm?:number; descentEm?:number;
  typeset?:TypesetMath;
  /** 仅由本机受限数学解析器生成，不从模型或缓存读取标记。 */
  mathml?:string;
}
/** 以正文 em 为单位的原位数学字形；不把 PDF 文字流冒充 LaTeX。 */
export interface TypesetMath {
  width:number; height:number; descent:number;
  letters:{x:number;y:number;size:number;font:number;text:string;stretch?:number}[];
  bars:{x:number;y:number;width:number}[];
}
/** 一条旧逻辑行可能跨栏；格内单独保留原件位置，不把表格行号作为持久化锚点。 */
export interface TableCell {
  block:string; box:number[]; original:string;
  bold?:boolean; color?:string;
  script?:{before:string;sub:string;sup:string;after:string};
  /** 长文本格内的原段仍可独立定位、选取和承接已有的段句译文。 */
  paragraphs?:CellParagraph[];
  mark?:PdfMark; highlight?:string;
}
export interface CellParagraph {
  block:string; box:number[]; original:string;
  spans?:{text:string;bold:boolean;italic:boolean}[];
  paired?:FlowRun[];
}
export interface FlowRun {
  cells?:TableCell[];
  /** 表线独立隔开的通栏表头仍只保留一份文字。 */
  colSpan?:number;
  expressions?:InlineExpression[];
  block: string;
  page?: number;
  sentence?: string;
  join?: boolean;
  box?: number[];
  original: string;
  translation?: string;
  mark?: PdfMark;
  paired?: boolean;
  highlight?: string;
}
export type FlowKind = 'title' | 'heading' | 'body' | 'caption' | 'reference' | 'table' | 'image' | 'formula' | 'scan' | 'extra';
export interface FlowBlock {
  kind: FlowKind;
  role?: 'abstract' | 'keywords' | 'footnote' | 'algorithm' | 'subheading' | 'minorheading' | 'translatedTitle' | 'metadata';
  byline?: boolean;
  /** 逐行的原文显示计划可跨页接续；旧句对则按句拼接。 */
  article?: boolean;
  page: number;
  box: number[];
  runs: FlowRun[];
  /** 原件裁片。已分格的表仍用它定位原图、约束翻译区域和回放精排行号。 */
  crop?: number[];
  /** 已核实的图带或闭合表，重排时作为整体保留。 */
  structure?:'panel'|'grid';
  /** 闭合长文本格的原始列宽比例。 */
  columns?:number[];
  /** 独立公式按原页正文的字号换算，而非强制撑满固定百分比。 */
  widthEm?: number;
  typeset?: TypesetMath;
  mathml?: string;
}
