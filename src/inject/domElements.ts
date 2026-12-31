import { readingSurface } from '@/core/workbench/contrast';
import { cssKey, styleOf } from '@/core/workbench/dom';

// 普通样式只看目标及其祖先；隐藏、挂载和绑定事件还要保护根节点及包含控件的容器。
const widgets = ['textbox', 'searchbox', 'combobox', 'spinbutton', 'button', 'checkbox', 'radio', 'switch', 'slider',
  'listbox', 'option', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'form', 'dialog', 'alertdialog'];
export const controls = `input,textarea,select,option,button,form,fieldset,output,label,summary,dialog,.cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[contenteditable],
  [data-yezhou-toolbar],iframe,object,embed,video,audio,canvas,${widgets.map(role => `[role~=${role} i]`).join(',')}`;
export const protectedRoots = 'html,body,main,[role~=main i],body>div:only-child';
export const nestedControls = `${controls},main,[role~=main i]`;
export const exclude = `${controls},[data-yezhou-ignore],script,style,template,head,noscript,meta,link,base,[hidden],[inert],[aria-hidden=true i]`;
const protectedAreas = `:is(${exclude})`;
export const outside = `:not(${protectedAreas},${protectedAreas} *)`;
export const interactive = 'a,[role~=link i],[draggable=true i]';

export { cssKey };
export function declarations(style: Record<string, string>) {
  if (!Object.keys(style).length) return '';
  return Object.entries(styleOf(style)).map(([key, value]) => `${cssKey(key)}:${value}!important;`).join('');
}
// 标记不携带原文、扩展 ID 或授权编号。不同隔离世界的标记彼此独立。
const owner = crypto.getRandomValues(new Uint32Array(3)).join('-');
export function markDisplayHost(host: HTMLElement) { host.dataset.yezhouOwner = owner; }

export function createNote(text: string, target?: HTMLElement) {
  const note = document.createElement('aside');
  markDisplayHost(note);
  note.setAttribute('data-yezhou-ignore', '');
  const palette = target && readingSurface(target).theme === 'dark'
    ? 'border-left:3px solid #7adeca;color:#d8f9ef!important;background:#193833!important'
    : 'border-left:3px solid #087970;color:#17443d!important;background:#e3f5ef!important';
  note.style.cssText = `display:block;padding:6px 10px;margin:6px 0;${palette};-webkit-text-fill-color:currentColor!important;font:14px/1.6 system-ui;white-space:pre-wrap;overflow-wrap:anywhere`;
  // 不把批注当成原文送回页面查询、跨段选区和阅读快照。
  note.attachShadow({ mode: 'open' }).textContent = `页舟批注：${text}`;
  return note;
}
