// @ts-nocheck
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { openTestDatabase } from '../sqlite-test-database';

const require = createRequire(import.meta.url);
const { createMessageAdapter, finalizeRegeneration } = require('../../src/main/companion/adapters/messages.js');
const { normalizeAlternatives } = require('../../src/main/features/chat/message-commands.js');
const { saveMessage } = require('../../src/main/features/chat/message-pages.js');
const { createEventBus } = require('../../src/main/companion/event-bus.js');

let db;

beforeEach(() => {
  db = openTestDatabase(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, memoryBlocks TEXT DEFAULT '[]', knowledgeFiles TEXT DEFAULT '[]', summarizedIndex INTEGER DEFAULT 0, autoSummarize INTEGER DEFAULT 0, archiveThreshold INTEGER DEFAULT 60000, lastTargetId TEXT);
    CREATE TABLE messages (id TEXT PRIMARY KEY, chatId TEXT, thread TEXT, role TEXT, content TEXT, aiName TEXT, aiColor TEXT, debugNotice TEXT, attachedFiles TEXT, alternatives TEXT, excluded INTEGER, createdAt INTEGER, last_modified INTEGER);
    CREATE TABLE workspace_threads (workspace_id TEXT, thread TEXT, summarized_index INTEGER DEFAULT 0, auto_summarize INTEGER DEFAULT 0, archive_threshold INTEGER DEFAULT 60000, last_target_id TEXT, PRIMARY KEY (workspace_id, thread));
    INSERT INTO chats (id, title) VALUES ('w1', 'One');
  `);
});

afterEach(() => db?.close());

function addMessage(id, content, alternatives = '[]', excluded = 0) {
  db.prepare(`INSERT INTO messages (id, chatId, thread, role, content, aiName, aiColor, debugNotice, attachedFiles, alternatives, excluded, createdAt, last_modified)
    VALUES (?, 'w1', 'roleplay', 'ai', ?, 'Mara', '#FBCB2D', '{}', '[]', ?, ?, ?, 0)`)
    .run(id, content, alternatives, excluded, 1);
}

describe('Companion message alternatives', () => {
  test('normalizes object and legacy array alternatives for the browser', () => {
    const list = [{ content: 'First', aiName: 'Mara' }, { content: 'Second', aiName: 'Mara' }];
    addMessage('m1', 'Second', JSON.stringify({ activeIndex: 1, list }));
    addMessage('m2', 'Legacy', JSON.stringify(list));
    const adapter = createMessageAdapter({ db });
    const page = adapter.listMessages({ workspaceId: 'w1', thread: 'roleplay' });
    const objectMessage = page.items.find(message => message.id === 'm1');
    const legacyMessage = page.items.find(message => message.id === 'm2');
    expect(objectMessage.alternatives.activeIndex).toBe(1);
    expect(objectMessage.alternatives.list).toHaveLength(2);
    expect(legacyMessage.alternatives.activeIndex).toBe(0);
    expect(legacyMessage.alternatives.list).toHaveLength(2);
    expect(normalizeAlternatives(JSON.stringify(list))).toEqual({ activeIndex: 0, list });
  });

  test('preserves the previous reply when a regeneration is finalized', () => {
    const target = { id: 'old', role: 'ai', content: 'Old reply', aiName: 'Mara', aiColor: '#FBCB2D', createdAt: 1, alternatives: '[]' };
    const replacement = { id: 'new', role: 'ai', content: 'New reply', aiName: 'Mara', aiColor: '#FBCB2D', createdAt: 2, alternatives: '[]' };
    const result = finalizeRegeneration({ target, replacement });
    expect(result.alternatives.activeIndex).toBe(1);
    expect(result.alternatives.list.map(item => item.content)).toEqual(['Old reply', 'New reply']);
  });

  test('saveMessage persists alternatives and excluded without erasing omitted values', () => {
    addMessage('m1', 'Reply', JSON.stringify([{ content: 'Alternative' }]), 1);
    saveMessage(db, { id: 'm1', chatId: 'w1', content: 'Edited' });
    const row = db.prepare('SELECT alternatives, excluded FROM messages WHERE id = ?').get('m1');
    expect(JSON.parse(row.alternatives)).toHaveLength(1);
    expect(row.excluded).toBe(1);
    saveMessage(db, { id: 'm1', chatId: 'w1', alternatives: { activeIndex: 0, list: [] }, excluded: false });
    const updated = db.prepare('SELECT alternatives, excluded FROM messages WHERE id = ?').get('m1');
    expect(JSON.parse(updated.alternatives)).toEqual({ activeIndex: 0, list: [] });
    expect(updated.excluded).toBe(0);
  });

  test('regeneration stores the old reply in the replacement alternatives', async () => {
    db.prepare("INSERT INTO messages (id, chatId, thread, role, content, createdAt) VALUES ('u1', 'w1', 'roleplay', 'user', 'Question', 1)").run();
    addMessage('old', 'Old reply');
    db.prepare("UPDATE messages SET createdAt = 2 WHERE id = 'old'").run();
    const events = [];
    const eventBus = createEventBus();
    eventBus.subscribe(event => events.push(event));
    const adapter = createMessageAdapter({ db, eventBus, runWorkflow: async () => {
      db.prepare("INSERT INTO messages (id, chatId, thread, role, content, aiName, aiColor, createdAt) VALUES ('new', 'w1', 'roleplay', 'ai', 'New reply', 'Mara', '#FBCB2D', 3)").run();
      return { success: true, runId: 'run-1', aiMsgId: 'new' };
    } });

    await adapter.sendMessage({ workspaceId: 'w1', thread: 'roleplay', content: 'Question', targetId: 'p1', regenerateMessageId: 'old' });

    const replacement = db.prepare("SELECT * FROM messages WHERE id = 'new'").get();
    expect(JSON.parse(replacement.alternatives).list.map(item => item.content)).toEqual(['Old reply', 'New reply']);
    expect(db.prepare("SELECT id FROM messages WHERE id = 'old'").get()).toBeUndefined();
    expect(events.some(event => event.type === 'messages.changed' && event.data.operation === 'regenerate')).toBe(true);
  });

  test('message presentation includes saved diagnostics and attachment media metadata', () => {
    addMessage('m1', 'Reply');
    db.prepare("UPDATE messages SET debugNotice = ?, attachedFiles = ? WHERE id = 'm1'").run(
      JSON.stringify({ usage: { total: { input: 1, output: 1, total: 2 } } }),
      JSON.stringify([{ name: 'scene.png', mediaId: 'media-1', size: 42 }]),
    );
    const adapter = createMessageAdapter({ db });
    const item = adapter.listMessages({ workspaceId: 'w1', thread: 'roleplay' }).items[0];
    expect(item.debugNotice).toContain('usage');
    expect(item.attachments[0]).toMatchObject({ name: 'scene.png', mediaId: 'media-1', size: 42 });
    expect(adapter.getDiagnostics({ workspaceId: 'w1', messageId: 'm1' }).debugNotice).toContain('usage');
  });
});
