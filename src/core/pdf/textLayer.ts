// 译文副本的检索层只包含实际画出的行。
export type PrintLine = { text:string; left:number; top:number; width:number; height:number };
const hex=(n:number)=>n.toString(16).padStart(4,'0');
function utf16(char:string) {
  let result='';
  for (let i=0;i<char.length;i++) result+=hex(char.charCodeAt(i));
  return result;
}

/** PDF 文本模式 3 不绘制字体，只保留对齐到可见文字位置的 Unicode 映射。 */
export class SearchText {
  private codes=new Map<string,number>();
  commands(lines:PrintLine[],height:number,scale:number,vertical=scale) {
    const spans:string[]=[];
    for (const row of lines) {
      if (!row.text.trim() || row.width<=0 || row.height<=0 || ![row.left,row.top,row.width,row.height].every(Number.isFinite)) continue;
      let codes='';
      for (const char of row.text) {
        if (/[\p{Cc}\p{Bidi_Control}]/u.test(char)) continue;
        if (!this.codes.has(char)) {
          if (this.codes.size>=65534) continue;
          this.codes.set(char,this.codes.size+1);
        }
        codes+=hex(this.codes.get(char)!);
      }
      if (!codes) continue;
      const sx=row.width*scale/(codes.length/4),sy=row.height*vertical;
      const x=row.left*scale,y=(height-row.top-row.height*.8)*vertical;
      spans.push(`${sx.toFixed(4)} 0 0 ${sy.toFixed(4)} ${x.toFixed(3)} ${y.toFixed(3)} Tm <${codes}> Tj`);
    }
    return spans.length?`BT /Search 1 Tf 3 Tr\n${spans.join('\n')}\nET\n`:'';
  }
  objects(first:number) {
    const mappings=Array.from(this.codes,([char,code])=>`<${hex(code)}> <${utf16(char)}>`);
    const sections=[];
    for (let i=0;i<mappings.length;i+=100) {
      const batch=mappings.slice(i,i+100);
      sections.push(`${batch.length} beginbfchar\n${batch.join('\n')}\nendbfchar`);
    }
    const map=`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Yezhou-UCS def\n/CMapType 2 def
1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange
${sections.join('\n')}
endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
    return [
      `<< /Type /Font /Subtype /Type0 /BaseFont /YezhouText /Encoding /Identity-H /DescendantFonts [${first+1} 0 R] /ToUnicode ${first+2} 0 R >>`,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /YezhouText /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${first+3} 0 R /DW 1000 /CIDToGIDMap /Identity >>`,
      `<< /Length ${map.length} >>\nstream\n${map}endstream`,
      '<< /Type /FontDescriptor /FontName /YezhouText /Flags 4 /FontBBox [0 -200 1000 800] /Ascent 800 /Descent -200 /CapHeight 700 /ItalicAngle 0 /StemV 80 >>',
    ];
  }
}
