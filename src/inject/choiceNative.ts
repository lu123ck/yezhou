import { multiValue } from '@/core/forms/config';
import { clean, disabled, eligible, hover, labelFor, reach, safeText, text, type ConfigControl, type ConfigField } from './configControl';

const numeric = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const measurement = /容量|大小|磁盘|系统盘|数量|带宽|内存|时长|尺寸|宽度|高度|\b(?:size|qty|quantity|capacity|width|height|bandwidth)\b/i;
const nativeTypes = '[type="number" i],[type="range" i],[type="radio" i],[type="checkbox" i]';
const pickerInput = `.next-number-picker input,.next-number-picker-inline input,.next-number-picker-normal input,input[aria-label="number picker" i]:not(${nativeTypes})`;
const pickerBound = /^(?:0|[1-9]\d{0,5})(?:\.\d{1,3})?$/;
const available = (o: HTMLOptionElement) => !o.matches(':disabled,[hidden]') && !o.closest('optgroup[hidden]') && !!o.value;
function notify(el: HTMLSelectElement | HTMLInputElement) {
  el.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
  if (eligible(el) && !disabled(el)) el.dispatchEvent(new Event('change',{bubbles:true}));
}
function selectControl(el: HTMLSelectElement, label: string): ConfigControl | undefined {
  if (el.options.length>500) return;
  const items=Array.from(el.options).filter(o=>!o.hidden && !o.closest('optgroup[hidden]') && !!o.value);
  const labels=items.map(o=>clean(o.label));
  if (!labels.every(safeText) || new Set(labels).size!==labels.length) return;
  const enabled=items.filter(available);
  const options=enabled.map(o=>clean(o.label));
  const unavailable=items.filter(o=>!available(o)).map(o=>clean(o.label));
  const chosen=items.filter(o=>o.selected).map(o=>clean(o.label));
  const locked=el.multiple && Array.from(el.selectedOptions).some(o=>!available(o));
  const field: ConfigField={kind:'select',control:el.multiple?'multi':'native',label,
    options, unavailable:unavailable.length?unavailable:undefined, disabled:disabled(el)||!options.length||locked||undefined,
    current:el.multiple ? JSON.stringify(chosen) : chosen[0]};
  return {el,field,signature:JSON.stringify(items.map(o=>[o.index,o.value])),act(op) {
    if (op.action==='hover' && !op.option) return hover(el);
    if (op.action!=='set' || !reach(el)) throw new Error('原生菜单的值须与可选项文字一致。');
    if (el.multiple) {
      const list=multiValue(op.value!);
      if (!list || list.some(v=>!options.includes(v)) || locked) throw new Error('多选列表格式有误，或有选项不可用。');
      for (const [i,option] of enabled.entries()) option.selected=list.includes(options[i]);
    } else {
      const chosen=enabled[options.indexOf(op.value!)];
      if (!chosen || !available(chosen)) throw new Error('目标选项已不可用。');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'selectedIndex')!.set!.call(el,chosen.index);
    }
    notify(el);
  }};
}
function unitHint(el: HTMLElement, standalone: boolean) {
  const next=el.nextElementSibling;
  const direct=clean(el.nextSibling?.nodeType===Node.TEXT_NODE ? el.nextSibling.nodeValue : null);
  if (standalone && !direct && (next?.matches('button,a,label,[role]') || next?.querySelector('button,a,input,select,textarea,[contenteditable]'))) return;
  const adjacent=direct || text(next);
  const unit=standalone ? adjacent : adjacent.replace(/^[-+\d.]+\s*/, '');
  return /^(?:[kmgtp]i?b(?:ps|\/s)?|[kmgt]?bps|[kmgt]?hz|核|台|个|块|份|人|年|月|天|小时|分钟|次|米|寸|厘米|毫米|英寸|千克|公斤|px|%|cm|mm|kg)$/i.test(unit) ? unit : undefined;
}
// Next 的加减按钮只用于核实组件，边界处单侧 disabled 正常；实际写入目标始终是内部输入框。
function pickerShell(el: HTMLInputElement) {
  const shell=el.closest<HTMLElement>('.next-number-picker');
  if (!shell || el.type!=='text' || !el.matches('[aria-label="number picker" i]') || el.autocomplete && el.autocomplete!=='off' ||
      disabled(el) || el.closest('.next-disabled') || !eligible(shell) || shell.querySelectorAll('input').length!==1 ||
      shell.querySelector('.next-number-picker,a,select,textarea,[contenteditable],[formaction]')) return;
  const inline=shell.classList.contains('next-number-picker-inline');
  if (inline===shell.classList.contains('next-number-picker-normal')) return;
  const buttons=Array.from(shell.querySelectorAll('button'));
  const icons=inline ? ['minus','add'] : ['down','up'];
  if (buttons.length!==2 || buttons.every(disabled) || !icons.every(icon=>buttons.some(b=>b.matches(`button[type="button" i][aria-label="icon-${icon}"]`)))) return;
  const context=[text(shell),labelFor(el),el.form?.id,el.form?.name,el.form?.getAttribute('aria-label'),text(el.closest('fieldset')?.querySelector(':scope > legend'))];
  if (context.some(s=>s && !safeText(s))) return;
  return shell;
}
// type=text 不会由浏览器校验范围和步长。拒绝长串、前导零、指数等会被组件改写或疑似私密的输入。
function pickerValue(value: string, min: string, max: string, step: string) {
  if (!pickerBound.test(value) || value.replace('.','').length>5 || +value<+min || +value>+max) return false;
  const count=(+value - +min) / +step;
  return Math.abs(count-Math.round(count))<=1e-7;
}
function numericControl(el: HTMLInputElement, label: string, picker?: HTMLElement): ConfigControl | undefined {
  const range=el.type==='range';
  // 数字框只处理可核实的配置参数。没有范围、计量含义或数值脱敏条件的不回传输入。
  if (el.validity.badInput || el.autocomplete && el.autocomplete!=='off' && el.autocomplete!=='on') return;
  if (!range && !el.min && !el.max && !measurement.test(label)) return;
  const min=el.min || (range?'0':undefined), max=el.max || (range?'100':undefined), step=el.step || '1';
  const hint=unitHint(picker || el,!!picker);
  if (picker && (!measurement.test(label) && !hint || !min || !max || ![min,max,step].every(n=>pickerBound.test(n)) ||
      +min>=+max || +step<=0 || +step>+max - +min)) return;
  const current=el.value;
  if (picker && !pickerValue(current,min!,max!,step)) return;
  if ([min,max,step==='any'?undefined:step,current].some(n=>n && (!numeric.test(n) || n.length>14 || !Number.isFinite(+n) || Math.abs(+n)>99999999))) return;
  if (!range && current && /^\d{4,8}$/.test(current) && (!max || +max>=1000000)) return;
  const field: ConfigField={kind:'number',control:range?'slider':picker?'stepper':'native',label,min,max,step,hint,current:current || undefined,disabled:disabled(el)||undefined};
  return {el,field,act(op,alive) {
    if (op.action==='hover') return hover(el);
    if (op.action!=='set' || !reach(el)) throw new Error('数字框暂不可操作。');
    if (picker && (!alive() || pickerShell(el)!==picker || labelFor(picker)!==label || unitHint(picker,true)!==hint ||
        el.min!==min || el.max!==max || (el.step || '1')!==step || el.value!==current)) throw new Error('数字框已变化。');
    const test=el.cloneNode(false) as HTMLInputElement;
    test.value=op.value!;
    if (picker && !pickerValue(op.value!,min!,max!,step) || !test.validity.valid || !test.value || Number(test.value)!==Number(op.value)) throw new Error('数值不符合当前范围或步长。');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,test.value);
    notify(el);
  }};
}
function choice(nodes: HTMLInputElement[], label: string): ConfigControl | undefined {
  const el=nodes[0], radio=el.type==='radio';
  if (nodes.length>100 || nodes.some(n=>!eligible(n) || n.indeterminate) || (!radio && (el.required || el.getAttribute('aria-required')==='true'))) return;
  const labels=radio ? nodes.map(n=>labelFor(n)) : ['勾选','不勾选'];
  if (!labels.every(safeText) || new Set(labels).size!==labels.length) return;
  const options=labels.filter((_,i)=>!radio || !disabled(nodes[i]));
  const unavailable=radio ? labels.filter((_,i)=>disabled(nodes[i])) : [];
  const field: ConfigField={kind:radio?'radio':'checkbox',control:'native',label,options,unavailable:unavailable.length?unavailable:undefined,
    current:radio ? labels[nodes.findIndex(n=>n.checked)] : labels[el.checked?0:1],disabled:radio?!options.length||undefined:disabled(el)||undefined};
  return {el,field,signature:JSON.stringify(nodes.map(n=>[n.id,n.name,n.value])),act(op) {
    const target=radio ? nodes[labels.indexOf(op.option || op.value || '')] || (op.action==='hover'&&!op.option?el:undefined) : el;
    if (!target || !reach(target)) throw new Error('选项不可操作。');
    if (op.action==='hover') return hover(target);
    if (op.action!=='set') throw new Error('选项值须与选项名称一致。');
    if (target.checked!==(radio || op.value==='勾选')) HTMLElement.prototype.click.call(target);
  }};
}
export function nativeControls(skip: Set<HTMLElement>) {
  const all=Array.from(document.querySelectorAll<HTMLInputElement|HTMLSelectElement>(`select,input:is(${nativeTypes}),${pickerInput}`));
  const controls:ConfigControl[]=[];
  const seen=new Set<HTMLInputElement>();
  for (const [index,el] of all.entries()) {
    if (skip.has(el)) continue;
    // 在检查结构、可写性和扫描上限前，先将步进器从普通填表候选中排除。
    const picker=el instanceof HTMLInputElement && el.matches(pickerInput);
    if (picker) skip.add(el);
    if (index>=600 || !eligible(el)) continue;
    let control: ConfigControl | undefined;
    if (picker) {
      const shell=pickerShell(el);
      if (!shell) continue;
      const label=labelFor(shell);
      if (safeText(label)) control=numericControl(el,label,shell);
    } else if (el instanceof HTMLInputElement && el.type==='radio') {
      if (!el.name || seen.has(el)) continue;
      const nodes=all.filter((r):r is HTMLInputElement=>r instanceof HTMLInputElement && r.type==='radio' && r.form===el.form && r.name===el.name);
      nodes.forEach(n=>seen.add(n));
      const group=el.closest<HTMLElement>('fieldset,[role="radiogroup" i],[role="group" i]');
      const label=text(group?.querySelector(':scope > legend')) || (group && labelFor(group)) || clean(el.name);
      if (safeText(label) && !nodes.some(n=>skip.has(n))) control=choice(nodes,label);
      if (control) nodes.forEach(n=>skip.add(n));
    } else {
      const label=labelFor(el);
      if (!safeText(label)) continue;
      control=el instanceof HTMLSelectElement ? selectControl(el,label) : el.type==='checkbox' ? choice([el],label) : numericControl(el,label);
    }
    if (control) { skip.add(el); controls.push(control); }
  }
  return {controls,truncated:all.length>600};
}
