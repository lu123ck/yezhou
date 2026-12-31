import type { InlineButton } from '@/core/workbench/program';
import { readingSurface } from '@/core/workbench/contrast';
import { markDisplayHost } from './domElements';
import { unwrap } from './readingBlock';
import style from './inlineButton.css?inline';

const sheet = new CSSStyleSheet();
sheet.replaceSync(style);

function button(text: string) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = text;
  return el;
}

export function createInlineButton(initial: InlineButton & { label: string }, target: HTMLElement, live: () => boolean) {
  const host = document.createElement('span');
  host.setAttribute('data-yezhou-ignore', '');
  host.setAttribute('data-yezhou-button', '');
  markDisplayHost(host);
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.adoptedStyleSheets = [sheet];

  const trigger = button(initial.label);
  trigger.className = 'trigger';
  trigger.dir = 'auto';
  trigger.setAttribute('aria-haspopup', 'dialog');
  const dialog = document.createElement('dialog');
  dialog.lang = 'zh-CN';
  const brand = document.createElement('h2');
  const heading = document.createElement('h3');
  heading.id = 'title';
  heading.dir = 'auto';
  const message = document.createElement('p');
  message.id = 'message';
  message.dir = 'auto';
  const scope = document.createElement('p');
  scope.id = 'scope';
  scope.textContent = '确认仅在本页生效，不会向网站提交任何内容。';
  const actions = document.createElement('div');
  const cancel = button('取消');
  const accept = button('确认');
  accept.autofocus = true;
  actions.append(cancel, accept);
  dialog.append(brand, heading, message, scope, actions);
  shadow.append(trigger, dialog);

  let current = initial;
  function theme() {
    const surface = readingSurface(target.isConnected ? target : host.parentElement ?? target);
    const dark = surface.uncertain ? matchMedia('(prefers-color-scheme: dark)').matches : surface.theme === 'dark';
    trigger.classList.toggle('dark', dark);
    dialog.classList.toggle('dark', dark);
  }
  function render() {
    const { label, info, title, confirm } = current;
    trigger.textContent = label;
    trigger.setAttribute('aria-label', label);
    trigger.title = info ? '页舟：查看介绍' : '页舟：仅本页生效';
    trigger.classList.toggle('info', !!info);
    dialog.classList.toggle('info', !!info);
    dialog.setAttribute('aria-label', info ? `页舟介绍：${title ?? label}` : '页舟确认');
    dialog.setAttribute('aria-describedby', info ? 'message' : 'message scope');
    brand.textContent = info ? '页舟 · 介绍' : '页舟';
    heading.hidden = !info;
    heading.textContent = info ? title ?? label : '';
    message.textContent = info ?? confirm ?? `确认选择「${label}」吗？`;
    scope.hidden = cancel.hidden = !!info;
    accept.textContent = info ? '关闭' : '确认';
  }
  theme(); render();

  // 更新时复用按钮和原文占位。标签、确认文案或说明变化时清除确认状态。
  function update(next: InlineButton) {
    const label = next.label ?? current.label;
    const value = next.confirm ? { label, confirm: next.confirm }
      : next.info || current.info ? { label, title: next.title ?? current.title ?? (current.info ? current.label : label), info: next.info ?? current.info }
      : { label, confirm: current.confirm ?? message.textContent! };
    if (dialog.open && !(value.info && current.info)) dialog.close();
    if (value.info !== current.info) message.scrollTop = 0;
    if (value.title !== current.title) heading.scrollTop = 0;
    if (value.label !== current.label || value.confirm !== current.confirm || value.info !== current.info) {
      delete host.dataset.confirmed;
      trigger.removeAttribute('aria-description');
    }
    current = value;
    render();
    if (!current.info && trigger.hasAttribute('aria-description')) trigger.textContent = `✓ ${label}`;
    return current;
  }

  const controller = new AbortController();
  const { signal } = controller;
  // 保留原生按钮键盘激活和模态框的 Esc 行为，不让按住 Enter 连续打开并确认。
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend',
    'keydown', 'keypress', 'keyup', 'dblclick', 'auxclick']) {
    shadow.addEventListener(type, e => {
      e.stopPropagation();
      if (type === 'auxclick' || (e instanceof KeyboardEvent && e.key === 'Enter' && e.repeat)) e.preventDefault();
    }, { signal });
  }
  shadow.addEventListener('click', e => {
    e.stopPropagation();
    e.preventDefault();
    if (!e.isTrusted || !host.isConnected) return;
    if (e.target === trigger) {
      if (!dialog.open && live()) {
        theme();
        dialog.showModal();
        dialog.scrollTop = 0;
      }
      return;
    }
    if (!dialog.open || (e.target !== accept && e.target !== cancel)) return;
    if (e.target === accept && !current.info && live()) {
      host.dataset.confirmed = 'true';
      trigger.textContent = `✓ ${current.label}`;
      trigger.setAttribute('aria-description', '已确认，仅本页生效');
    }
    dialog.close();
  }, { signal });

  function dispose() {
    controller.abort();
    if (dialog.open) dialog.close();
    shadow.replaceChildren();
    unwrap(host);
  }
  function details(): InlineButton {
    return current.info ? { ...current, title: heading.textContent! } : { ...current, confirm: message.textContent! };
  }
  return { host, dispose, update, details };
}
