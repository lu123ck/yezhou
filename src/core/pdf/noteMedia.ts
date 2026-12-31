// 图片只引用当前原件或本条个人笔记附图。不把 Markdown 中的 URL 当成网络请求。
export type NoteMedia={kind:'pdf';page:number;box:number[]}|{kind:'image';url:string};
export type NotePart=string|{media:NoteMedia;caption:string;raw:string};

export function localNoteImage(url:unknown):url is string {
  if (typeof url!=='string' || url.length>12*1024*1024) return false;
  const prefix=/^data:image\/(png|jpeg|webp);base64,/.exec(url);
  if (!prefix) return false;
  const bytes=url.slice(prefix[0].length);
  if (bytes.length<16 || bytes.length%4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(bytes)) return false;
  if (prefix[1]==='png') return bytes.startsWith('iVBORw0KGgo');
  if (prefix[1]==='jpeg') return bytes.startsWith('/9j/');
  return bytes.startsWith('UklGR') && atob(bytes.slice(0,16)).slice(8,12)==='WEBP';
}

export function noteMedia(href:string,images:readonly string[]|undefined,pages:number):NoteMedia|undefined {
  if (href.length>128) return;
  const image=/^image:([1-9]\d*)$/.exec(href);
  if (image) {
    const url=images?.[Number(image[1])-1];
    if (localNoteImage(url)) return {kind:'image',url};
    return;
  }
  const ref=/^pdf:([1-9]\d*)(?:,((?:[\d.]+,){3}[\d.]+))?$/.exec(href);
  if (!ref) return;
  const page=Number(ref[1]);
  if (!Number.isSafeInteger(page) || page>pages) return;
  const box=ref[2]?.split(',').map(Number) ?? [0,0,100,100];
  const [x,y,w,h]=box;
  if (box.every(Number.isFinite) && x>=0 && y>=0 && w>0 && h>0 && x+w<=100 && y+h<=100) return {kind:'pdf',page,box};
}

// 显示和导出时，转义、行内代码和代码围栏中的图片语法按示例文字处理。
const pictures=/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))|(`+)[^`\n]*\2|\\[^\n]|!\[([^\]\n]*)\]\(((?:image|pdf):[^\s()]{1,128})\)/gm;
export function splitNote(text:string,images:readonly string[]|undefined,pages:number):NotePart[] {
  const parts:NotePart[]=[];
  let pos=0;
  for (const match of text.matchAll(pictures)) {
    const [raw,,,caption,href]=match;
    if (!href) continue;
    const media=noteMedia(href,images,pages);
    if (!media) continue;
    if (match.index>pos) parts.push(text.slice(pos,match.index));
    parts.push({media,caption,raw});
    pos=match.index+match[0].length;
  }
  if (pos<text.length) parts.push(text.slice(pos));
  return parts;
}

// 删除图片标记后连带清理相应像素；重排时只改指向同一条笔记的附图编号。
export function compactImages(text:string,images:readonly string[]) {
  const kept:string[]=[],numbers=new Map<number,number>();
  if (!images.length) return {text,images:kept};
  const body=text.replace(pictures,(raw,_fence,_code,label:string,href:string)=>{
    if (!href || !/^image:[1-9]\d*$/.test(href)) return raw;
    const index=Number(href.slice(6))-1;
    if (!Number.isSafeInteger(index) || index<0 || !images[index]) return raw;
    if (!numbers.has(index)) numbers.set(index,kept.push(images[index]));
    return `![${label}](image:${numbers.get(index)})`;
  });
  return {text:body,images:kept};
}
