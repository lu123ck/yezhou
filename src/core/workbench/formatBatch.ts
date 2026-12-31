import { MAX_COMMANDS, mergeStyle, styleOf, type Style } from './dom';
import { cssDeclarations, cssRules } from './stylesheet';
import { checkedCommands, type Batch, type DomCommand, type Effect, type LayoutIssue, type ManagedItem, type Update } from './program';

export interface ItemLocation { group?: string; index: number; tag?: string; queryIndex?: number; text?: string }
export type ItemProblem = LayoutIssue & Omit<ItemLocation, 'text'>;
export const issueText = (error: unknown) => (error instanceof Error ? error.message : '项目格式无效。').slice(0, 160);
export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// 无效的单个声明不影响同一段的文字，也不影响其他样式。
function declarations(raw: Record<string,unknown>, failures: string[]) {
  if (typeof raw.style==='string') {
    try { raw={...raw,style:cssDeclarations(raw.style)}; }
    catch(err) { failures.push(issueText(err));const copy={...raw};delete copy.style;return copy; }
  }
  if (!isObject(raw.style)) return raw;
  const style: Style = Object.create(null);
  for (const [key,value] of Object.entries(raw.style)) {
    try {
      const one=styleOf({[key]:value});
      delete style[Object.keys(one)[0]]; Object.assign(style,one);
    }
    catch (err) { if (failures.length < 4) failures.push(issueText(err)); }
  }
  const out = { ...raw };
  if (Object.keys(style).length) out.style = style;
  else delete out.style;
  return out;
}

function mergePatch(first: Effect, next: Effect): Effect {
  if (first.content && next.content) {
    const content = { ...first.content, ...next.content };
    if (next.content.text && !next.content.html) delete content.html;
    if (next.content.style) content.style = mergeStyle(first.content.style,next.content.style);
    return {target:first.target,content};
  }
  if (first.button && next.button) {
    const button = { ...first.button, ...next.button };
    if (next.button.info) delete button.confirm;
    if (next.button.confirm) { delete button.info; delete button.title; }
    return {target:first.target,button};
  }
  if (first.scene && next.scene) return {target:first.target,scene:{...first.scene,...next.scene}};
  return {target:first.target,style:mergeStyle(first.style,next.style!)};
}

// 先逐项转换，再整体验证容量和跨组撤销。页面端还会按实际节点重新核查。
export function formatBatch(raw: unknown[], refs: ReadonlySet<string>, managed: ReadonlyMap<string, ManagedItem>,
  rows = new Map<string,{tag:string;queryIndex:number}>(), indices?: WeakMap<Record<string,unknown>,number>) {
  if (raw.length > MAX_COMMANDS) throw new Error(`每次最多 ${MAX_COMMANDS} 个网页操作或组。`);
  const commands: DomCommand[] = [], positions: ItemLocation[] = [], problems: ItemProblem[] = [];
  const updates: Update = {op:'update',items:[]};
  const sources = new Map<DomCommand | Effect,ItemLocation>();
  const updated = new Map<string,number>();
  const drafts = new Map<ItemProblem,string>();
  function report(where: ItemLocation,reason: string, adjusted = false) {
    const {text,...summary} = where;
    const issue = {...summary,at:problems.length,reason,...(adjusted && {adjusted:true as const})};
    problems.push(issue);
    if (text && !adjusted) drafts.set(issue,text);
  }
  for (const [commandIndex,entry] of raw.entries()) {
    if (!isObject(entry)) throw new Error('网页操作格式错误。');
    if (entry.op==='css') {
      try {
        if (Object.keys(entry).some(k=>k!=='op' && k!=='text')) throw new Error('dom.css 接受一份样式表。');
        const parsed=cssRules(entry.text);
        for (const reason of parsed.errors) report({index:commandIndex},reason,true);
        for (const [index,rule] of parsed.rules.entries()) {
          const errors:string[]=[];
          try {
            const [action]=checkedCommands([declarations(rule,errors)],refs,managed);
            commands.push(action); sources.set(action,{index});
            if (errors.length) report({index},errors.join(' '),true);
          } catch(err) { report({index},errors.join(' ') || issueText(err)); }
        }
      } catch(err) { report({index:commandIndex},issueText(err)); }
      continue;
    }
    if (entry.op !== 'update' && entry.op !== 'batch') {
      const where = { index:commandIndex };
      const errors: string[] = [];
      try {
        const [action] = checkedCommands([declarations(entry,errors)],refs,managed);
        commands.push(action);sources.set(action,where);
        if (errors.length) report(where,errors.join(' '),true);
      } catch (err) {
        if (!['on','style','theme','note','hide'].includes(String(entry.op))) throw err;
        report(where,errors.join(' ') || issueText(err));
      }
      continue;
    }
    if (!Array.isArray(entry.items)) throw new Error('排版项目需要数组。');
    let group: Batch | undefined;
    const slots = new Map<string,Set<string>>();
    for (const [index,value] of entry.items.entries()) {
      const input = isObject(value) ? value : {};
      const target = typeof input.target === 'string' ? input.target : '';
      const prior = managed.get(target);
      const content = isObject(input.content) ? input.content : undefined;
      const where: ItemLocation = { group:prior?.group ?? (typeof entry.name==='string' ? entry.name.slice(0,128) : undefined),
        index:indices?.get(input) ?? index, ...rows.get(target) };
      if (typeof content?.html === 'string' && content.html.trim()) where.text = content.html;
      else if (typeof content?.text === 'string') where.text = content.text;
      const errors: string[] = [];
      try {
        const data = declarations(input,errors);
        if (content) data.content = declarations(content,errors);
        const [single] = checkedCommands([{...entry,items:[data]}],refs,managed) as (Batch | Update)[];
        const item = single.items[0];
        if (single.op === 'update') {
          const i = updated.get(target);
          if (i !== undefined) {
            const old = updates.items[i];
            const merged = mergePatch(old,item);
            const location = sources.get(old)!;
            updates.items[i] = merged;
            sources.set(merged,{...where,text:where.text ?? location.text});
          } else {
            updated.set(target,updates.items.length);
            updates.items.push(item);sources.set(item,where);
          }
        } else {
          if (item.content) {
            let keys = slots.get(target);
            if (!keys) slots.set(target,keys=new Set());
            let key = item.content.key ?? '';
            if (!key && keys.has(key)) {
              let slot = keys.size + 1;
              while (keys.has(`block-${slot}`)) slot++;
              key = item.content.key = `block-${slot}`;
            }
            if (keys.has(key)) throw new Error('同一位置的正文 key 重复。');
            keys.add(key);
          }
          if (!group) { group = {op:'batch', name:single.name, items:[]};commands.push(group); }
          group.items.push(item);sources.set(item,where);
        }
        if (errors.length) report(where,errors.join(' '),true);
      } catch (err) { report(where,errors.join(' ') || issueText(err)); }
    }
  }
  if (updates.items.length) commands.unshift(updates);
  for (const command of commands) {
    if ('items' in command) positions.push(...command.items.map(i=>sources.get(i)!));
    else positions.push(sources.get(command)!);
  }
  function collect(issue: LayoutIssue) {
    const location = positions[issue.at];
    if (!location) return;
    report({...location,tag:issue.tag ?? location.tag},issue.reason,issue.adjusted);
  }
  return { actions: commands.length ? checkedCommands(commands,refs,managed) : [], problems, positions, drafts, collect };
}
