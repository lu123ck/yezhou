import { isRestrictedUrl } from '@/core/util/text';
import { pageAccess } from '@/core/browser/pageAccess';
import type { TabRef } from '@/shared/types';

// 只为占据主要视野的直接嵌入页提供配置入口。探测只取归属和可见性，不提取子页正文或输入。
interface Panel { position:number; origin:string; width:number; height:number }
export interface ConfigFrame extends Panel { documentId:string; main:string }
function panel(expected:string):Panel | null {
  if (window!==top || location.href!==expected || document.visibilityState!=='visible') return null;
  const candidates:Panel[]=[];
  for (const el of Array.from(document.querySelectorAll('iframe')).slice(0,32)) {
    if (!el.src || el.hasAttribute('srcdoc') || el.hasAttribute('sandbox') || el.closest('form,[hidden],[inert],[aria-hidden="true" i],[contenteditable],[data-yezhou-ignore],[data-yezhou-toolbar]') || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
    let source:URL;
    try { source=new URL(el.src); } catch { continue; }
    if (source.protocol!=='https:' || source.username || source.password || /(?:login|payment|captcha|checkout|oauth|signin|authenticat|authorize|verify|identity|wallet|account|验证码|密码|支付|登录)/i.test([source.origin,source.pathname,el.title,el.id,el.name].join(' '))) continue;
    const r=el.getBoundingClientRect();
    const x=Math.max(0,r.x),y=Math.max(0,r.y),w=Math.min(innerWidth,r.right)-x,h=Math.min(innerHeight,r.bottom)-y;
    if (w<280 || h<180 || w*h<.34*innerWidth*innerHeight || w*h<.96*r.width*r.height || Math.abs(r.width-el.offsetWidth)>1 || Math.abs(r.height-el.offsetHeight)>1) continue;
    let visible=true;
    for (let n:Element|null=el;n;n=n.parentElement) {
      const style=getComputedStyle(n);
      if (Number(style.opacity)<.7 || style.pointerEvents==='none' || style.clipPath!=='none' || style.transform!=='none') visible=false;
    }
    if (!visible || ![[.5,.5],[.1,.1],[.1,.9],[.9,.1],[.9,.9]].every(([dx,dy])=>document.elementFromPoint(x+w*dx,y+h*dy)===el)) continue;
    for (let i=0;i<Math.min(window.length,32);i++) if (window[i]===el.contentWindow) {
      candidates.push({position:i,origin:source.origin,width:el.clientWidth,height:el.clientHeight});
    }
  }
  return candidates.length===1 ? candidates[0] : null;
}
// 在子页自己的隔离世界中确认 window 身份。只返回布尔值，不取子页路径、标题和任何表单信息。
function isPanel(owner:Panel) {
  try {
    return parent===top && window!==top && parent[owner.position]===window && window.origin===owner.origin && location.origin===owner.origin &&
      Math.abs(innerWidth-owner.width)<=1 && Math.abs(innerHeight-owner.height)<=1 && document.contentType==='text/html' && document.visibilityState==='visible' &&
      !/(?:login|payment|captcha|checkout|oauth|signin|authenticat|authorize|verify|identity|wallet|account)/i.test(location.pathname);
  } catch { return false; }
}
export async function configFrame(tab:TabRef, main:string, known?:ConfigFrame) {
  if (!globalThis.chrome?.scripting?.executeScript || !main || !tab.url.startsWith('https:')) return;
  const tabId=tab.tabId;
  const [top]=await chrome.scripting.executeScript({target:{tabId,documentIds:[main]},func:panel,args:[tab.url]});
  const host=top?.result;
  if (!host || top.frameId!==0 || top.documentId!==main || isRestrictedUrl(host.origin) || pageAccess(host.origin).network!=='auto' ||
      known && (known.main!==main || known.origin!==host.origin || known.position!==host.position)) return;
  const target=known?{tabId,documentIds:[known.documentId]}:{tabId,allFrames:true};
  const entries=await chrome.scripting.executeScript({target,func:isPanel,args:[host]});
  const found=entries.filter(r=>r.result===true && r.frameId>0 && !!r.documentId);
  if (found.length!==1 || (known && found[0].documentId!==known.documentId)) return;
  return {...host,main,documentId:found[0].documentId};
}
export async function verifyFrame(tab:TabRef, frame:ConfigFrame) {
  const live=await configFrame(tab,frame.main,frame).catch(()=>undefined);
  if (!live) throw new Error('配置面板已变化或被遮挡。');
}
