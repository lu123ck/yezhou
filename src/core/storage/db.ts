// 按对话保存消息与附件；历史列表走轻量摘要，不加载所有截图和工具结果。
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Conversation, ConversationDigest, ConversationMeta } from '@/shared/types';

export interface StoredDocument {
  id: string;
  conversationId: string;
  name: string;
  title: string;
  /** 仅限用户作为普通附件主动添加的 PDF，随对话删除；标签页原件不写入这里。 */
  pdf?: Blob;
  text: string;
  summary: string;
  meta: Record<string, unknown>;
  createdAt: number;
}

interface AispDB extends DBSchema {
  conversations: { key: string; value: Conversation };
  summaries: { key: string; value: ConversationMeta };
  documents: { key: string; value: StoredDocument; indexes: { conversationId: string } };
}

function toMeta(c: Conversation): ConversationMeta {
  const firstUser = c.messages.find(m => m.role === 'user');
  return {
    id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, pinned: c.pinned,
    preview: (firstUser?.text || '').slice(0, 80), messageCount: c.messages.length,
  };
}

let dbPromise: Promise<IDBPDatabase<AispDB>> | null = null;
function db() {
  return dbPromise ??= openDB<AispDB>('ai-sidepanel', 2, {
    async upgrade(database, old, _version, transaction) {
      if (old < 1) {
        database.createObjectStore('conversations', { keyPath: 'id' });
        const docs = database.createObjectStore('documents', { keyPath: 'id' });
        docs.createIndex('conversationId', 'conversationId');
      }
      if (old < 2) {
        const summaries = database.createObjectStore('summaries', { keyPath: 'id' });
        let cursor = await transaction.objectStore('conversations').openCursor();
        while (cursor) {
          await summaries.put(toMeta(cursor.value));
          cursor = await cursor.continue();
        }
      }
    },
  });
}

export async function listConversations() {
  return (await db()).getAll('summaries');
}

export async function getConversation(id: string) {
  return (await db()).get('conversations', id);
}

export async function putConversation(c: Conversation, docs: StoredDocument[] = []) {
  const tx = (await db()).transaction(['conversations', 'summaries', 'documents'], 'readwrite');
  await Promise.all([
    tx.objectStore('conversations').put(c),
    tx.objectStore('summaries').put(toMeta(c)),
    ...docs.map(doc => tx.objectStore('documents').put(doc)),
    tx.done,
  ]);
}

// 手动整理仅更新分支末条回答的摘要，提交前匹配现有版本。
export async function updateDigest(chat: Conversation, digest: ConversationDigest | null) {
  const tx = (await db()).transaction('conversations', 'readwrite');
  const current = await tx.store.get(chat.id);
  const last = current?.messages.at(-1);
  const expected = chat.messages.at(-1);
  if (!current || current.updatedAt !== chat.updatedAt || !last || last.role !== 'assistant' || (digest && last.status !== 'done')
    || last.id !== expected?.id || current.messages.length !== chat.messages.length
    || JSON.stringify(last.digest) !== JSON.stringify(expected.digest)) throw new Error('会话已变化，摘要未保存。');
  last.digest = digest;
  await Promise.all([tx.store.put(current), tx.done]);
  return current;
}

export async function deleteConversation(id: string) {
  const tx = (await db()).transaction(['conversations', 'summaries', 'documents'], 'readwrite');
  await tx.objectStore('conversations').delete(id);
  await tx.objectStore('summaries').delete(id);
  const docs = tx.objectStore('documents');
  for (const key of await docs.index('conversationId').getAllKeys(id)) await docs.delete(key);
  await tx.done;
}

export async function getDocument(id: string) {
  return (await db()).get('documents', id);
}
