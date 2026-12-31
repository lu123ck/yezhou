import type { PageViewport, PDFPageProxy } from 'pdfjs-dist';
import type { PDFOperatorList } from 'pdfjs-dist/types/src/display/api';
import type { PdfBlock, PdfPage } from './document';

// 原段号及文字不因开启对照改变。只为当前阅读/翻译的页建立字形索引。
export interface TextPiece {
  start: number; end: number; font: string; x: number; y: number; advance: number; em: number; horizontal: boolean;
  face?:string; math?:boolean; clipped?:boolean; mathText?:string; color?:string;
}
export interface Glyph {
  start: number; end: number; left: number; right: number; math: boolean;
}
export interface PdfLine {
  text: string; box: number[]; pieces?: TextPiece[];
  glyphs?: Glyph[]; display?: boolean; bold?: boolean; baseline?: number; em?: number;
}
export interface MathChar { x:number; end:number; y:number; em:number; face:string; code:number; value:string }
interface Ink { x: number; end: number; text: string; y: number; clipped: boolean; paint:number; symbol?:string }
// PDF.js 会合并变换和字体设置，但保留文字、路径各自的绘制次序。只在原页对象存活时保留这些关联。
export const textPaint=new WeakMap<TextPiece,number[]>();
export const pathPaint=new WeakMap<number[],number>();
// Office 导出的 Form 白色画板可能延伸到邻图或图题，另记实际笔画的边界。
export const formInk=new WeakMap<number[],number[]>();
interface Drawing { bounds:number[]; shapes:number; strokes:number; start:number; form:boolean; paper?:boolean; ink?:number[] }
function includeInk(d:Drawing,[x,y,r,b]:number[]) {
  const [l,t,right,bottom]=d.bounds;
  if (x>right || y>bottom || r<l || b<t) return;
  const a=d.ink ??= [Infinity,Infinity,-Infinity,-Infinity];
  a[0]=Math.min(a[0],Math.max(x,l));a[1]=Math.min(a[1],Math.max(y,t));
  a[2]=Math.max(a[2],Math.min(r,right));a[3]=Math.max(a[3],Math.min(b,bottom));
}
interface Font { name?: string; fontMatrix?: number[]; vertical?: boolean; isType3Font?: boolean; bold?: boolean; differences?:string[] }
// 不同字体子集可将同一字码映射到不同符号。只修复原字体显式命名且缺失 Unicode 的单个数学字形。
const texNames=new Map(Object.entries({
  lscript:'ℓ',ell:'ℓ',rho1:'ϱ',epsilon1:'ε',phi1:'ϕ',theta1:'ϑ',pi1:'ϖ',star:'⋆',dagger:'†',daggerdbl:'‡',
  defines:'≜',squaresolid:'■',ceilingleft:'⌈',ceilingright:'⌉',floorleft:'⌊',floorright:'⌋',negationslash:'̸',
}));
const identity = [1,0,0,1,0,0];
const mathName = /(?:^|\+)(?:CMMI|CMSY|CMEX|MSBM|MSAM|STIXMath|NewTXMI|tx(?:mi|sy|ex)|LMMath|LMMI\d|LMSY\d|LMEX\d)|math|symbol|euler/i;
const roman = /(?:^|\+)CMR\d+/i;
const units = (s:string) => s.normalize('NFKC').replace(/\s|­/gu,'');

function firstAt(row: Ink[], x: number) {
  let lo=0, hi=row.length;
  while (lo<hi) { const mid=(lo+hi)>>>1; if (row[mid].x<x) lo=mid+1; else hi=mid; }
  return lo;
}

/** 只有文字、坐标、宽度均能核实才绑定。一个连字可覆盖多个 UTF-16 位置。 */
function match(row: Ink[], piece: TextPiece, text: string, math: boolean, scale: number) {
  const found: Glyph[] = [];
  let at = piece.start, clipped=true;
  const paints:number[]=[];
  let mathText:string|undefined;
  const tolerance = Math.max(.32, Math.min(1.2, piece.em*.1));
  for (let i=firstAt(row,piece.x-tolerance); i<row.length && at<piece.end; i++) {
    const c = row[i];
    if (c.x >= piece.x+piece.advance+tolerance || Math.abs(c.y-piece.y)>.45) break;
    while (at<piece.end && /[\s­]/.test(text[at])) at++;
    if (at>=piece.end) break;
    let to=at+(text.codePointAt(at)!>0xffff?2:1);
    while (to<piece.end && to-at<8 && units(text.slice(at,to)).length<c.text.length) to++;
    if (units(text.slice(at,to))!==c.text) return;
    if (c.end>piece.x+piece.advance+tolerance || c.x<0 || c.end*scale>100.02) return;
    if (math && c.symbol && to===at+1) {
      mathText ??= text.slice(piece.start,piece.end);
      mathText=mathText.slice(0,at-piece.start)+c.symbol+mathText.slice(to-piece.start);
    }
    found.push({start:at,end:to,left:c.x*scale,right:c.end*scale,math});
    if (paints.at(-1)!==c.paint) paints.push(c.paint);
    if (!c.clipped) clipped=false;
    at=to;
  }
  if (!found.length || units(text.slice(at,piece.end))) return;
  return {glyphs:found,clipped,paints,mathText};
}

export function measurePage(data: PdfPage, page: PDFPageProxy, view: PageViewport, list: PDFOperatorList,
  { OPS, Util }: Pick<typeof import('pdfjs-dist'),'OPS'|'Util'>): PdfPage {
  const { width, height } = data;
  const images:number[][]=[], displayMath:number[][]=[], drawings:Drawing[]=[], paths:number[][]=[];
  if (list.fnArray.length>300_000) return data;
  const fonts = new Map<string,Font>(), rows = new Map<string,Ink[]>();
  const colors=new Map<number,string>();
  const key = (name:string,y:number) => `${name}:${Math.round(y*2)}`;
  // LaTeX 的 \ne 可能是零宽否定斜线叠印在等号上；文字流会丢掉前者。
  const negations = new Set<string>(),namedNegations=new Set<string>();
  const mathChars:MathChar[]=[];
  let tex=false;
  const point = (x:number,y:number)=>`${Math.round(x*10)}:${Math.round(y*10)}`;
  let state = { ctm:view.transform as number[], text:identity, x:0, line:0, y:0, spacing:0, word:0, scale:1,
    leading:0, rise:0, size:0, name:'', mode:0, color:undefined as string|undefined, drawing:undefined as Drawing | undefined };
  const stack: (typeof state)[] = [];
  let count=0,textIndex=0,pathIndex=0;
  for (let i=0;i<list.fnArray.length;i++) {
    const op = list.fnArray[i], a = list.argsArray[i];
    switch (op) {
      case OPS.save: case OPS.beginGroup: case OPS.paintFormXObjectBegin:
        if (stack.length>256) return data;
        stack.push({...state});
        if (op===OPS.paintFormXObjectBegin && a[0]) state.ctm=Util.transform(state.ctm,a[0]);
        if (op!==OPS.save && !state.drawing && drawings.length<64) {
          // 透明 Form 的边界在外层 beginGroup 上；matrix 只在求边界时使用，内部还有实际的 cm。
          const group=op===OPS.beginGroup?a[0]:undefined;
          const rect=group?group.bbox:a[1];
          if (!rect || group?.smask) break;
          const bounds=[Infinity,Infinity,-Infinity,-Infinity];
          Util.axialAlignedBoundingBox(rect,group?.matrix?Util.transform(state.ctm,group.matrix):state.ctm,bounds);
          const [x,y,r,b]=bounds;
          if (x>=0 && y>=0 && r<=width && b<=height && r-x>=width*.08 && b-y>=height*.035 && b-y<height*.84) {
            state.drawing={bounds,shapes:0,strokes:0,start:paths.length,form:!group};
          }
        }
        break;
      case OPS.constructPath:
        pathIndex++;
        if (a[0]===OPS.endPath || !a[2]) break;
        if (state.drawing) {
          if (a[2][2]>a[2][0] && a[2][3]>a[2][1]) state.drawing.shapes++;
          if (a[2][2]>a[2][0] || a[2][3]>a[2][1]) state.drawing.strokes++;
        }
        if (paths.length<4096 || state.drawing) {
          const bounds=[Infinity,Infinity,-Infinity,-Infinity];
          Util.axialAlignedBoundingBox(a[2],state.ctm,bounds);
          const drawing=state.drawing;
          if (drawing) {
            if ((a[0]===OPS.fill || a[0]===OPS.eoFill) && state.color==='#ffffff' &&
                bounds.every((v,i)=>Math.abs(v-drawing.bounds[i])<.6)) drawing.paper=true;
            else includeInk(drawing,bounds);
          }
          const [x,y,r,b]=bounds;
          if (paths.length<4096 && x>=0 && y>=0 && r<=width && b<=height && r>=x && b>=y && (r-x>=3 || b-y>=3)) {
            const rect=[x*100/width,y*100/height,(r-x)*100/width,(b-y)*100/height];
            if (a[0]===OPS.stroke || a[0]===OPS.fill) pathPaint.set(rect,pathIndex);
            paths.push(rect);
          }
        }
        break;
      case OPS.restore: case OPS.endGroup: case OPS.paintFormXObjectEnd: {
        const {drawing}=state;
        state=stack.pop() ?? state;
        // 只在确认整组后折叠其子路径。线段也算绘制，证据不足则仍交给页面图表识别。
        if (drawing && state.drawing!==drawing && (drawing.shapes>=4 || drawing.strokes>=8)) {
          drawings.push(drawing);
          paths.length=drawing.start;
        }
        break;
      }
      case OPS.transform: state.ctm=Util.transform(state.ctm,a); break;
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: {
        const r=[Infinity,Infinity,-Infinity,-Infinity];
        Util.axialAlignedBoundingBox([0,0,1,1],state.ctm,r);
        if (state.drawing) includeInk(state.drawing,r);
        const x=Math.max(0,r[0]), y=Math.max(0,r[1]), w=Math.min(width,r[2])-x, h=Math.min(height,r[3])-y;
        if (w>=8 && h>=8 && images.length<500) images.push([x*100/width,y*100/height,w*100/width,h*100/height]);
        break;
      }
      case OPS.beginText: case OPS.setTextMatrix:
        state.text=op===OPS.beginText?identity:a[0]; state.x=state.line=state.y=0; break;
      case OPS.setFont:
        state.name=a[0]; state.size=a[1];
        if (!fonts.has(state.name) && page.commonObjs.has(state.name)) fonts.set(state.name,page.commonObjs.get(state.name));
        break;
      case OPS.setFillRGBColor:
        state.color=typeof a[0]==='string' && /^#[\da-f]{6}$/i.test(a[0]) && a[0]!=='#000000'?a[0]:undefined;
        break;
      case OPS.setFillColorN: case OPS.setFillTransparent: case OPS.setFillGray: case OPS.setFillColor:
      case OPS.setFillColorSpace: case OPS.setFillCMYKColor: state.color=undefined;break;
      case OPS.setTextRenderingMode: state.mode=a[0]; break;
      case OPS.setTextRise: state.rise=a[0]; break;
      case OPS.setCharSpacing: state.spacing=a[0]; break;
      case OPS.setWordSpacing: state.word=a[0]; break;
      case OPS.setHScale: state.scale=a[0]/100; break;
      case OPS.setLeading: state.leading=-a[0]; break;
      case OPS.nextLine: state.y+=state.leading; state.x=state.line; break;
      case OPS.moveText: case OPS.setLeadingMoveText:
        if (op===OPS.setLeadingMoveText) state.leading=a[1];
        state.x=state.line+=a[0]; state.y+=a[1]; break;
      case OPS.showText: {
        textIndex++;
        if (state.color && !state.mode) colors.set(textIndex,state.color);
        const font=fonts.get(state.name);
        if (!font || font.vertical || font.isType3Font || state.size<=0) break;
        const [sx,b,c,d,e,f]=Util.transform(state.ctm,state.text);
        if (sx<=0 || Math.abs(b)+Math.abs(c)>.001) break;
        const y=f+d*(state.y+state.rise), k=key(state.name,y);
        const clip=state.drawing?.bounds,em=Math.abs(d*state.size);
        const face=font.name?.split('+').at(-1) ?? '';
        const known=/^(?:CM(?:MI|SY|EX|BX|R)|MS[AB]M)\d+$/.test(face);
        if (known && /^(?:CMMI|CMSY|CMEX)/.test(face)) tex=true;
        let row=rows.get(k);
        if (!row) rows.set(k,row=[]);
        for (const glyph of a[0]) {
          if (++count>300_000) return data;
          if (typeof glyph==='number') { state.x-=glyph*state.scale*state.size/1000; continue; }
          const advance=glyph.width*(font.fontMatrix?.[0] ?? .001)*state.size;
          const x=e+state.x*sx, end=x+advance*state.scale*sx;
          state.x+=(advance+state.spacing+(glyph.isSpace?state.word:0))*state.scale;
          const text=units(glyph.unicode ?? '');
          const symbol=known && /^[\x00-\x1f\ufffd]$/.test(text) && font.differences
            ? texNames.get(font.differences[glyph.originalCharCode]) : undefined;
          if ((symbol ?? text)==='\u0338' && end===x && state.mode<3) (symbol?namedNegations:negations).add(point(x,y));
          // PDF.js 的文字层也会给出 Form 裁切区外的标签。只标记整字都在框外的情形。
          const clipped=!!clip && (end<clip[0] || x>clip[2] || y+em*.5<clip[1] || y-em*1.2>clip[3]);
          if (text && end>x && state.mode<3) {
            row.push({x,end,text,y,clipped,paint:textIndex,symbol});
            if (!clipped && state.drawing?.paper) includeInk(state.drawing,[x,y-em,end,y+em*.3]);
          }
          // mathChars 保持 PDF 原始编码；本地字体缺字时保留原式或按命名字形核对转写。
          // 留下独立于文字层的绘制证据。字形 32 可能是大左括号，宽度为零的笔画可能是否定号。
          if (!clipped && state.mode===0 && mathChars.length<=12_000 && (known || text && !state.drawing) &&
              Math.abs(sx*state.scale+d)<.001 && glyph.isInFont && !glyph.accent) {
            mathChars.push({x,end,y,em,face,code:glyph.originalCharCode,value:glyph.unicode ?? ''});
          }
        }
        break;
      }
    }
  }
  for (const row of rows.values()) row.sort((a,b)=>a.x-b.x);
  function measure(block:PdfBlock):PdfBlock {
    let offset=0;
    const math: NonNullable<PdfBlock['math']>=[];
    const lines=block.lines.map(line=>{
      const start=offset; offset+=line.text.length+1;
      const pieces=line.pieces;
      if (!pieces?.length || pieces.some(p=>!p.horizontal)) return line;
      const names=pieces.map(p=>fonts.get(p.font)?.name ?? '');
      const weighted=pieces.reduce((a,b)=>b.advance>a.advance?b:a);
      const bold=!!fonts.get(weighted.font)?.bold || /bold|[-+]bd\b|SFBX/i.test(fonts.get(weighted.font)?.name ?? '');
      const isMath=names.map(n=>mathName.test(n));
      if (isMath.some(Boolean)) {
        // 公式内的直立数字、括号及上下标随式保留，其余罗马体文字按正文处理。
        for (let i=0;i<pieces.length;i++) if (roman.test(names[i]) &&
          !/[A-Za-z]{3,}/.test(line.text.slice(pieces[i].start,pieces[i].end))) isMath[i]=true;
      }
      const glyphs: Glyph[]=[],measured:TextPiece[]=[];
      let exact=true, formulaStart=-1, mathChars=0, text=line.text;
      for (const [i,p] of pieces.entries()) {
        const row=rows.get(key(p.font,p.y));
        const matched=row && match(row,p,line.text,isMath[i],100/width);
        // 不改原段文字、偏移或原始字码。排版与转写证据共用核准后的数学文字。
        const piece={...p,face:names[i],math:isMath[i],...(matched?.clipped && {clipped:true}),
          ...(matched?.mathText && {mathText:matched.mathText})};
        if (matched) {
          textPaint.set(piece,matched.paints);
          const color=colors.get(matched.paints[0]);
          if (color && matched.paints.every(index=>colors.get(index)===color)) piece.color=color;
        }
        measured.push(piece);
        if (!matched) exact=false;
        else for (const g of matched.glyphs) {
          if (g.math && line.text[g.start]==='=' && g.end===g.start+1) {
            const at=point(g.left*width/100,p.y);
            if (negations.has(at)) text=text.slice(0,g.start)+'≠'+text.slice(g.end);
            // 新恢复的叠印斜线只修正数学文字，不改动已保存段落的定位依据。
            if (namedNegations.has(at) || piece.mathText && negations.has(at)) {
              const s=piece.mathText ?? line.text.slice(p.start,p.end);
              piece.mathText=s.slice(0,g.start-p.start)+'≠'+s.slice(g.end-p.start);
            }
          }
          glyphs.push(g);
        }
        if (isMath[i]) {
          if (formulaStart<0) formulaStart=p.start;
          mathChars+=p.end-p.start;
          if (!isMath[i+1]) { math.push({start:start+formulaStart,end:start+p.end}); formulaStart=-1; }
        }
      }
      const prose=pieces.filter((_,i)=>!isMath[i]).map(p=>line.text.slice(p.start,p.end)).join(' ');
      const display=mathChars>0 && !/\p{L}{3,}\s+\p{L}{2,}|\p{Script=Han}{3,}/u.test(prose) &&
        (mathChars>=line.text.length*.55 || (line.box[2]<43 && /[=≤≥∑∏∫]/.test(line.text)));
      return {...line, text, bold, display, pieces:measured,
        baseline:weighted.y*100/height,em:weighted.em*100/height,
        ...(exact && glyphs.length && {glyphs})};
    });
    const text=lines.some((l,i)=>l.text!==block.lines[i].text) ? lines.map(l=>l.text).join(block.text.includes('\t')?'\t':'\n') : block.text;
    return {...block,text,lines,...(math.length && {math})};
  }
  const blocks=data.blocks.map(measure);
  for (const b of blocks) for (const line of b.lines) if (line.display) displayMath.push(line.box);
  const result:PdfPage={...data,blocks,images,displayMath,...(paths.length && {paths})};
  if (tex && mathChars.length<=12_000 && paths.length<4096) result.mathChars=mathChars.sort((a,b)=>a.y-b.y || a.x-b.x);
  for (const {bounds:[x,y,r,b],shapes,form,paper,ink} of drawings) {
    const box=[x*100/width,y*100/height,(r-x)*100/width,(b-y)*100/height];
    if (paper && ink && ink[2]>ink[0] && ink[3]>ink[1]) {
      formInk.set(box,[ink[0]*100/width,ink[1]*100/height,(ink[2]-ink[0])*100/width,(ink[3]-ink[1])*100/height]);
    }
    (result.forms ??=[]).push(box);
    // 旧对照模式仍仅接收原先的大型无字 Form。
    if (!form || shapes<8 || box[2]<18 || box[3]<8 || box[3]>=65) continue;
    const overlaps=([l,t,w,h]:number[])=>l<box[0]+box[2] && t<box[1]+box[3] && l+w>box[0] && t+h>box[1];
    if (images.some(overlaps) || blocks.some(block=>block.lines.some(line=>overlaps(line.box) &&
      (line.text.length>24 || block.text.includes('\t') || line.display)))) continue;
    (result.vectorImages ??=[]).push(box);
  }
  if (data.legacyBlocks) {
    const measured=new Map(blocks.map(b=>[b.id,b]));
    result.legacyBlocks=data.legacyBlocks.map(b=>measured.get(b.id) ?? measure(b));
  }
  return result;
}
