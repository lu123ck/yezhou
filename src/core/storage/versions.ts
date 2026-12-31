import type { ChatMessage, Conversation } from '@/shared/types';
import { uid } from '@/core/util/id';

export function messageTitle(text?: string) {
  return text?.replace(/\s+/g, ' ').trim().slice(0, 36);
}

/** 编辑和切换都只替换一段后缀。其他问题的版本以各自的 ID 索引，随旧后缀一起保留。 */
function replaceSuffix(chat: Conversation, id: string, target: string | number, autoTitle: boolean): Conversation {
  const at = chat.messages.findIndex(m => m.id === id && m.role === 'user');
  if (at < 0) throw new Error('原问题已不在当前对话中。');
  const original = chat.messages[at];
  const versions = { ...chat.versions };
  const previous = versions[id];
  const others = [...(previous?.others || [])];
  others.splice(previous?.index ?? 0, 0, chat.messages.slice(at));
  const updatedAt = Date.now();
  let suffix: ChatMessage[];
  let index: number;
  if (typeof target === 'string') {
    const text = target.trim();
    if (!text || text === original.text?.trim()) throw new Error('请修改问题后再发送。');
    suffix = [{ ...original, id: uid('user'), text, createdAt: updatedAt }];
    index = others.length;
  } else {
    if (!Number.isInteger(target) || target < 0 || target >= others.length || !previous || previous.index === target) {
      throw new Error('没有可切换的版本。');
    }
    index = target;
    [suffix] = others.splice(index, 1);
  }
  delete versions[id];
  versions[suffix[0].id] = { index, others };
  const messages = [...chat.messages.slice(0, at), ...suffix];
  const rename = at === 0 && autoTitle && !chat.renamed && chat.title === messageTitle(original.text);
  const title = rename ? messageTitle(messages[0].text) || chat.title : chat.title;
  return { ...chat, messages, versions, title, updatedAt };
}

export function editQuestion(chat: Conversation, id: string, text: string, autoTitle: boolean) {
  return replaceSuffix(chat, id, text, autoTitle);
}

export function switchVersion(chat: Conversation, id: string, index: number, autoTitle: boolean) {
  return replaceSuffix(chat, id, index, autoTitle);
}
