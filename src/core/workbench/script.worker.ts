import variant from '@jitl/quickjs-wasmfile-release-sync';
import wasm from '@jitl/quickjs-wasmfile-release-sync/wasm?url';
import { newQuickJSWASMModuleFromVariant, newVariant, Scope } from 'quickjs-emscripten-core';
import { scriptHelp } from './script';
import { MB, SCRIPT_COMPUTE, SCRIPT_FILES, SCRIPT_HEAP_MB, SCRIPT_LIMIT, SCRIPT_OUTPUT, SCRIPT_QUERY, type ScriptJob, type ScriptResult } from './protocol';

type Program = ScriptJob & { canQuery: boolean };

// 这段程序只在 QuickJS 内运行。传入的是数据副本，不绑定宿主对象、网络、DOM 或原生回调。
const prelude = `
'use strict';
const {page, quotes, files, tabId, domRules, domGroups, canQuery, pdfPages, currentPage, params, capabilities} = JSON.parse(_context);
function help(topic) {
  if (topic == null || topic === '') return capabilities;
  const parts = String(topic).split('.');
  const name = parts.pop().replace(/\\(\\)$/,'');
  const api = capabilities.dom || capabilities.pdf || {};
  const missing = {available:false,topics:capabilities.topics};
  if (parts.length && (parts.length !== 1 || !['dom','pdf'].includes(parts[0]) || !capabilities[parts[0]])) return missing;
  if (capabilities.pdf && ['page','items'].includes(name)) return api.read;
  if (!parts.length && ['csv','bytes','write','read'].includes(name)) return capabilities.files;
  if (!capabilities.pdf && ['page','scroll','media','highlight'].includes(name)) return api.snapshot || false;
  const aliases = capabilities.pdf ? {apply:'write'} : {query:'read',apply:'write',remove:'restore',on:'rules',off:'rules',native:'rules',allowCopy:'rules'};
  const key = Object.hasOwn(aliases,name) ? aliases[name] : name;
  if (key==='limits') return {...capabilities.limits,...api.limits};
  if (Object.hasOwn(api,key)) return api[key];
  if (!parts.length && Object.hasOwn(capabilities,key)) return capabilities[key];
  return missing;
}
const logs = [], writes = [], actions = [], buffers = [];
let logChars = 0, clipped = false;
const pdf = pdfPages && { pages:pdfPages, currentPage, apply(group,items,layout) {
  if (typeof group === 'object' && group && !Array.isArray(group) && arguments.length === 1) {
    actions.push(group);
  } else actions.push({group,items,layout});
} };
const dom = domRules && {
  rules: domRules,
  groups: domGroups || [],
  theme(style) {
    if (arguments.length !== 1) throw Error('dom.theme(style) 接受一个主题样式对象，dom.theme(null) 只撤销主题。');
    actions.push(style === null ? { op: 'untheme', selector: 'html' } : { op: 'theme', selector: 'html', style });
  },
  fill(changes) {
    if (arguments.length !== 1) throw Error('dom.fill 只接受一组字段。');
    actions.push({ op: 'fill', changes });
  },
  apply(name, items) { actions.push({ op: 'batch', name, items }); },
  scene(name, target, scene) {
    if (arguments.length !== 3) throw Error('演示接口：dom.scene(组名,元素ref,{title,placement,text,svg,steps})。');
    actions.push({op:'batch',name,items:[{target,scene}]});
  },
  update(target, patch) {
    if (Array.isArray(target)) {
      if (arguments.length !== 1) throw Error('批量更新仅接受一个数组：dom.update([{target:ref,style}])。');
      actions.push({ op: 'update', items: target });
    } else {
      if (arguments.length !== 2 || !patch || typeof patch !== 'object' || Array.isArray(patch) || 'target' in patch) throw Error('单项更新格式为 dom.update(ref,patch)，patch 仅含 content、button、scene 或 style。');
      actions.push({ op: 'update', items: [{target, ...patch}] });
    }
  },
  remove(name, item) {
    if (arguments.length > 1 && item == null) return;
    actions.push({ op: 'remove', name, item });
  },
  css(text, style) {
    if (arguments.length===2) actions.push({op:'style', selector:text, style});
    else actions.push({op:'css',text});
  },
  style(selector, style) { actions.push({ op: 'style', selector, style }); },
  hide(selector) { actions.push({ op: 'hide', selector }); },
  note(selector, text) { actions.push({ op: 'note', selector, text }); },
  on(selector, event, style) { actions.push({ op: 'on', selector, event, style }); },
  native(selector, events) { actions.push({ op: 'events', selector, events }); },
  allowCopy(selector = 'body') { actions.push({ op: 'allowCopy', selector }); },
  off(selector) { actions.push({ op: 'off', selector }); },
  restore(selector) {
    if (arguments.length && selector == null) return;
    actions.push({ op: 'restore', selector });
  },
};
function read(name) {
  if (!Object.hasOwn(_strings, name)) throw Error('inputs 中没有文件：' + name);
  return _strings[name];
}
function bytes(name) {
  if (!Object.hasOwn(_binary, name)) throw Error('inputs 中没有文件：' + name);
  return new Uint8Array(_binary[name]);
}
function write(name, value) {
  if (writes.length >= ${SCRIPT_FILES}) throw Error('单次最多生成 ${SCRIPT_FILES} 个文件');
  if (typeof value === 'string') writes.push({name, text: value});
  else if (value instanceof Uint8Array) {
    writes.push({name, buffer: buffers.length}); buffers.push(value.slice().buffer);
  } else throw Error('write(name,data) 只接受字符串或 Uint8Array，例如 write("data.json",JSON.stringify(data))。');
}
function csv(rows) {
  return rows.map(row => row.map(value => {
    let s = String(value ?? '');
    if (/^\\s*[=+@-]/.test(s) && !Number.isFinite(Number(s))) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }).join(',')).join('\\r\\n');
}
function log(...values) {
  if (logChars >= ${SCRIPT_OUTPUT}) { clipped=true; return; }
  const line=values.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' ');
  const available=${SCRIPT_OUTPUT}-logChars-(logs.length ? 1 : 0);
  if (line.length>available) clipped=true;
  logs.push(line.slice(0,available));
  logChars+=line.length+(logs.length>1 ? 1 : 0);
}
const console = { log, info: log, warn: log, error: log };
function media(index, patch) { actions.push({kind:'media', index, patch}); }
function scroll(y) { actions.push({kind:'scroll', y}); }
function highlight(group, index) { actions.push({kind:'highlight', group, index}); }

// 选区和元素查询共享一条队列，应答入口只留在闭包内。
(() => {
  const pending = Object.create(null), P = Promise, {parse, stringify} = JSON;
  let first = 0, last = 0;
  async function query(input) {
    if (!canQuery) throw Error('查询需要连接到目标页面并开启「分段阅读」。');
    const request = stringify(input);
    if (!request || request.length > ${SCRIPT_QUERY}) throw Error('单次查询参数最多 ${SCRIPT_QUERY} 字符。');
    const reply = await new P(resolve => { pending[last++] = {request, resolve}; });
    const {result, error} = parse(reply);
    if (error) throw Error(error);
    return result;
  }
  if (pdf) {
    const number = (n=params.page ?? currentPage) => typeof n === 'string' && /^[1-9][0-9]*$/.test(n) ? Number(n) : n;
    pdf.page = n => query({page:number(n)});
    pdf.elements = n => query({elements:number(n)});
    pdf.items = n => query({items:number(n)});
    pdf.state = () => query({state:true});
    pdf.help = help;
  }
  if (dom) {
    dom.help = help;
    dom.query = (selector, options = {}) => query({selector, ...options});
    dom.queryAll = async (selector, options = {}) => {
      const rows = [];
      let offset = options.offset ?? 0;
      const limit = options.limit ?? capabilities.dom?.limits?.refs ?? 16000;
      if (!Number.isInteger(limit) || limit<1) throw Error('queryAll 的 limit 需要正整数。');
      do {
        const page = await dom.query(selector, {...options,offset,limit:Math.min(1000,limit-rows.length)});
        for (const row of page.items) rows.push(row);
        offset = page.next;
      } while (offset != null && rows.length<limit);
      rows.next = offset;
      return rows;
    };
    dom.figure = async (index = -1) => (await query({figure:index})).items[0];
    dom.fields = async (...args) => {
      if (args.length > 1 || (args.length && (!args[0] || typeof args[0] !== 'object' || Array.isArray(args[0])))) throw Error('dom.fields 只接受一个查看选项对象。');
      const {fields, truncated, prices, warnings, pending, issue} = await query({fields:args[0] || true});
      Object.assign(fields,{truncated, prices, warnings, pending, issue});
      return fields;
    };
    const inline = ({ref, text, truncated, context, owner, surface, managed, rect, style}) => ({
      ref, text, truncated, context, owner, surface, ...managed,
      rect: managed ? rect : undefined, computed: managed && managed.kind !== 'button' ? style : undefined,
    });
    dom.selection = async () => inline((await query({selection:true})).items[0]);
    dom.items = async (group, options = {}) => {
      if (group && typeof group === 'object' && !Array.isArray(group)) { options=group; group=undefined; }
      const {items,next} = await query({items:true, group, ...options});
      const page = items.map(inline);
      page.next = next;
      return page;
    };
  }
  for (const fn of [read,bytes,write,csv]) fn.help = () => capabilities.files;
  log.help = () => capabilities.result;
  for (const fn of [scroll,media,highlight]) fn.help = () => capabilities.dom?.snapshot || false;
  for (const api of [dom,pdf]) if (api) {
    for (const [name,method] of Object.entries(api)) if (name!=='help' && typeof method==='function') {
      method.help = () => help(name);
    }
  }
  return {
    next() { return pending[first]?.request; },
    reply(json) { pending[first].resolve(json); delete pending[first++]; },
    finish(value) {
      if (value !== undefined) log(value);
      const json = stringify({output: logs.join('\\n').slice(0,${SCRIPT_OUTPUT}), truncated:clipped, writes, actions});
      if (first !== last) throw Error(pdf ? '脚本结束时仍有未完成的 PDF 查询。pdf.page、pdf.elements、pdf.items 和 pdf.state 均返回 Promise，支持 await 和 Promise.all。' : '脚本结束时仍有未完成的网页查询。dom.query 等查询接口返回 Promise，支持 await 和 Promise.all。');
      return json;
    },
    buffers,
  };
})()
`;

// 一个脚本独占一个 Worker；同一时刻最多有一条查询在途。
function ask(query: string) {
  return new Promise<string>(resolve => {
    self.addEventListener('message', ({ data }: MessageEvent<string>) => resolve(data), { once: true });
    self.postMessage({ query });
  });
}

async function execute(job: Program): Promise<ScriptResult> {
  const runtime = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmLocation: wasm }));
  return Scope.withScopeAsync(async ({ manage }) => {
    const vm = manage(runtime.newContext());
    vm.runtime.setMemoryLimit(SCRIPT_HEAP_MB * MB);
    vm.runtime.setMaxStackSize(512 * 1024);
    const info = JSON.stringify({ page: job.page, quotes: job.quotes, files: job.files, tabId: job.tabId, domRules: job.domRules,
      domGroups: job.domGroups, canQuery: job.canQuery, pdfPages:job.pdfPages, currentPage:job.currentPage, params:job.params ?? {}, capabilities:scriptHelp(job) });
    vm.newString(info).consume(h => vm.setProp(vm.global, '_context', h));
    const strings = manage(vm.newObject()), binary = manage(vm.newObject());
    for (const { name, data } of job.inputs) {
      const buf = await data.arrayBuffer();
      vm.newArrayBuffer(buf).consume(h => vm.setProp(binary, name, h));
      vm.newString(new TextDecoder().decode(buf)).consume(h => vm.setProp(strings, name, h));
    }
    vm.setProp(vm.global, '_strings', strings); vm.setProp(vm.global, '_binary', binary);
    let deadline = performance.now() + SCRIPT_COMPUTE;
    const expired = () => performance.now() >= deadline;
    const checkTime = () => { if (expired()) throw new Error(`脚本计算超过 ${SCRIPT_COMPUTE/1000} 秒。`); };
    vm.runtime.setInterruptHandler(expired);
    const evaluate = (source: string) => manage(vm.unwrapResult(vm.evalCode(source, 'workbench.js', { type: 'global' })));
    const bridge = evaluate(prelude);
    // 离线计算同样支持 await，此时 dom 为 undefined。
    const program = evaluate(`'use strict'; (async function(){\n${job.code}\n})();`);
    let value;
    for (;;) {
      checkTime();
      const state = vm.getPromiseState(program);
      if (state.type !== 'pending') {
        value = manage(vm.unwrapResult(state));
        if (vm.runtime.hasPendingJob()) throw new Error('脚本结束时仍有未完成的异步任务。');
        break;
      }
      if (vm.runtime.hasPendingJob()) {
        vm.unwrapResult(vm.runtime.executePendingJobs(1));
        continue;
      }
      const request = vm.unwrapResult(vm.callMethod(bridge, 'next')).consume(h => vm.typeof(h) === 'string' ? vm.getString(h) : null);
      if (request === null) throw new Error('脚本的 Promise 仍在等待，当前没有待处理的异步任务或查询。');
      const start = performance.now();
      const reply = await ask(request);
      deadline += performance.now() - start; // 等待宿主的时间只计入 Worker 总超时。
      vm.unwrapResult(vm.newString(reply).consume(h => vm.callMethod(bridge, 'reply', [h]))).dispose();
    }
    const raw = vm.unwrapResult(vm.callMethod(bridge, 'finish', [value])).consume(h => vm.getString(h));
    checkTime();
    if (raw.length > SCRIPT_LIMIT + 65536) throw new Error('脚本输出序列化后超过字符上限。');
    const { output, writes, actions, truncated } = JSON.parse(raw);
    if (typeof output !== 'string' || !Array.isArray(writes) || writes.length > SCRIPT_FILES || !Array.isArray(actions)) throw new Error('脚本输出格式无效。');
    const files = [];
    const buffers = manage(vm.getProp(bridge, 'buffers'));
    let size = 0;
    for (const item of writes) {
      let data: Blob;
      if (typeof item.text === 'string') data = new Blob([item.text]);
      else {
        if (!Number.isInteger(item.buffer) || item.buffer < 0 || item.buffer >= SCRIPT_FILES) throw new Error('输出缓冲区无效。');
        data = Scope.withScope(({ manage }) => {
          const buffer = manage(vm.getProp(buffers, item.buffer));
          const view = manage(vm.getArrayBuffer(buffer));
          if (view.value.byteLength > SCRIPT_LIMIT) throw new Error('输出文件超过 4 MB。');
          return new Blob([view.value.slice()]);
        });
      }
      size += data.size;
      if (size > SCRIPT_LIMIT) throw new Error('脚本输出总计超过 4 MB。');
      files.push({ name: item.name, data });
    }
    return { output: output.slice(0, SCRIPT_OUTPUT), files, actions, ...(truncated && {truncated:true}) };
  });
}

self.addEventListener('message', async ({ data }: MessageEvent<Program>) => {
  try { self.postMessage({ result: await execute(data) }); }
  catch (err) { self.postMessage({ error: String((err as Error)?.message || err || '脚本执行失败').slice(0, 1200) }); }
}, { once: true });
