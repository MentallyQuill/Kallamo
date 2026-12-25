// @ts-nocheck
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { openTestDatabase } from '../sqlite-test-database';

const require = createRequire(import.meta.url);
const { createMessageCommands, currentMessageRevision } = require('../../src/main/features/chat/message-commands.js');
const { createEventBus } = require('../../src/main/companion/event-bus.js');

let db;
let eventBus;
let events;
let invalidateOrigin;
let purgeDeadTurns;
let syncSummarizedIndex;
let cancelGenerationFor;

beforeEach(() => {
  db = openTestDatabase(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT);
    CREATE TABLE messages (id TEXT PRIMARY KEY, chatId TEXT, thread TEXT, role TEXT, content TEXT, aiName TEXT, aiColor TEXT, debugNotice TEXT, attachedFiles TEXT, alternatives TEXT, excluded INTEGER, createdAt INTEGER, last_modified INTEGER);
    CREATE TABLE roleplay_message_frames (workspace_id TEXT, origin_id TEXT, created_at INTEGER);
    CREATE TABLE workspace_threads (workspace_id TEXT NOT NULL, thread TEXT NOT NULL, summarized_index INTEGER NOT NULL DEFAULT 0, auto_summarize INTEGER NOT NULL DEFAULT 0, archive_threshold INTEGER NOT NULL DEFAULT 60000, last_target_id TEXT, PRIMARY KEY (workspace_id, thread));
    INSERT INTO chats VALUES ('w1', 'One');
    ALTER TABLE chats ADD COLUMN memoryBlocks TEXT DEFAULT '[]';
    ALTER TABLE chats ADD COLUMN summarizedIndex INTEGER DEFAULT 0;
    ALTER TABLE chats ADD COLUMN autoSummarize INTEGER DEFAULT 0;
    ALTER TABLE chats ADD COLUMN archiveThreshold INTEGER DEFAULT 60000;
    ALTER TABLE chats ADD COLUMN lastTargetId TEXT;
    ALTER TABLE chats ADD COLUMN knowledgeFiles TEXT DEFAULT '[]';
    INSERT INTO messages (id, chatId, thread, role, content, createdAt) VALUES ('m1', 'w1', 'roleplay', 'ai', 'Reply', 1);
    INSERT INTO roleplay_message_frames VALUES ('w1', 'm1', 1);
  `);
  eventBus = createEventBus();
  events = [];
  eventBus.subscribe(event => events.push(event));
  invalidateOrigin = vi.fn();
  purgeDeadTurns = vi.fn();
  syncSummarizedIndex = vi.fn();
  cancelGenerationFor = vi.fn();
});

afterEach(() => db?.close());

function addMessage({ id, thread = 'roleplay', role = 'ai', content = `Message ${id}`, createdAt = 2, alternatives = '[]', excluded = 0 }) {
  db.prepare(`INSERT INTO messages (id, chatId, thread, role, content, aiName, aiColor, debugNotice, attachedFiles, alternatives, excluded, createdAt, last_modified)
    VALUES (?, 'w1', ?, ?, ?, 'Mara', '#FBCB2D', '{}', '[]', ?, ?, ?, 0)`)
    .run(id, thread, role, content, alternatives, excluded, createdAt);
}

describe('shared Companion message commands', () => {
  test('deleteMessage invalidates the origin, purges dead turns, and emits a revisioned event', () => {
    const commands = createMessageCommands({
      db,
      eventBus,
      getNarrativeEntitySystem: () => ({ invalidateOrigin }),
      purgeDeadTurns,
      syncSummarizedIndex,
      cancelGenerationFor,
    });

    const result = commands.deleteMessage({ workspaceId: 'w1', messageId: 'm1', source: 'desktop' });

    expect(result.success).toBe(true);
    expect(result.revision).toBe(1);
    expect(invalidateOrigin).toHaveBeenCalledWith('w1', 'm1', 'deleted');
    expect(purgeDeadTurns).toHaveBeenCalledWith(db, 'w1');
    expect(syncSummarizedIndex).toHaveBeenCalledWith(db, 'w1');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'messages.changed',
      workspaceId: 'w1',
      data: {
        source: 'desktop',
        operation: 'delete',
        thread: 'roleplay',
        messageIds: ['m1'],
        revision: 1,
      },
    });
    expect(db.prepare('SELECT id FROM messages WHERE id = ?').get('m1')).toBeUndefined();
    expect(db.prepare('SELECT origin_id FROM roleplay_message_frames WHERE origin_id = ?').get('m1')).toBeUndefined();
  });

  test('revertToMessage deletes only later messages in the selected thread', () => {
    addMessage({ id: 'm2', role: 'ai', createdAt: 2 });
    addMessage({ id: 'm3', thread: 'chat', role: 'user', createdAt: 3 });
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor });

    const result = commands.revertToMessage({ workspaceId: 'w1', messageId: 'm1', source: 'companion' });

    expect(result.success).toBe(true);
    expect(db.prepare('SELECT id FROM messages WHERE id = ?').get('m2')).toBeUndefined();
    expect(db.prepare('SELECT id FROM messages WHERE id = ?').get('m1')).toBeDefined();
    expect(db.prepare('SELECT id FROM messages WHERE id = ?').get('m3')).toBeDefined();
    expect(events[0].data).toMatchObject({ operation: 'revert', thread: 'roleplay', messageId: 'm1', messageIds: ['m2'] });
  });

  test('moveMessages expands the story turn and preserves message IDs', () => {
    addMessage({ id: 'm2', role: 'user', createdAt: 2 });
    addMessage({ id: 'm3', thread: 'chat', role: 'ai', createdAt: 3 });
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor });

    const result = commands.moveMessages({ workspaceId: 'w1', messageIds: ['m1'], toThread: 'chat', source: 'desktop' });

    expect(result.success).toBe(true);
    expect(result.takenBack).toBe(1);
    expect(db.prepare('SELECT thread FROM messages WHERE id = ?').get('m1').thread).toBe('chat');
    expect(db.prepare('SELECT thread FROM messages WHERE id = ?').get('m2').thread).toBe('chat');
    expect(db.prepare('SELECT thread FROM messages WHERE id = ?').get('m3').thread).toBe('chat');
    expect(invalidateOrigin).toHaveBeenCalledWith('w1', 'm1', 'deleted');
    expect(events[0].data).toMatchObject({ operation: 'move', fromThread: 'roleplay', toThread: 'chat', takenBack: 1 });
  });

  test('setExcluded updates context visibility and emits the new revision', () => {
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor });

    const result = commands.setExcluded({ workspaceId: 'w1', messageIds: ['m1'], excluded: true, source: 'companion' });

    expect(result.success).toBe(true);
    expect(db.prepare('SELECT excluded FROM messages WHERE id = ?').get('m1').excluded).toBe(1);
    expect(events[0].data).toMatchObject({ operation: 'exclude', messageIds: ['m1'], revision: 1 });
  });

  test('editMessage updates AI content and publishes the change', () => {
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor });

    const result = commands.editMessage({ workspaceId: 'w1', messageId: 'm1', content: 'Edited reply', source: 'desktop' });

    expect(result.success).toBe(true);
    expect(db.prepare('SELECT content FROM messages WHERE id = ?').get('m1').content).toBe('Edited reply');
    expect(events[0].data).toMatchObject({ operation: 'edit', messageId: 'm1', revision: 1 });
  });

  test('switchAlternative saves the selected reply and defers narrative analysis', () => {
    const deferNarrativeStateTurn = vi.fn();
    db.prepare('UPDATE messages SET alternatives = ? WHERE id = ?').run(JSON.stringify({
      activeIndex: 0,
      list: [
        { content: 'First reply', aiName: 'Mara', aiColor: '#FBCB2D', createdAt: 1 },
        { content: 'Second reply', aiName: 'Mara', aiColor: '#FBCB2D', createdAt: 2 },
      ],
    }), 'm1');
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor, deferNarrativeStateTurn });

    const result = commands.switchAlternative({ workspaceId: 'w1', messageId: 'm1', activeIndex: 1, source: 'companion' });

    expect(result.success).toBe(true);
    expect(db.prepare('SELECT id FROM messages WHERE id = ?').get('m1')).toBeUndefined();
    const replacement = db.prepare('SELECT * FROM messages WHERE content = ?').get('Second reply');
    expect(replacement).toBeDefined();
    expect(JSON.parse(replacement.alternatives).activeIndex).toBe(1);
    expect(deferNarrativeStateTurn).toHaveBeenCalledWith('w1', replacement.id);
    expect(events[0].data).toMatchObject({ operation: 'alternative_switched', previousMessageId: 'm1', messageId: replacement.id });
  });

  test('idempotencyKey applies a mutation only once', () => {
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor });
    const input = { workspaceId: 'w1', messageId: 'm1', source: 'companion', idempotencyKey: 'delete-1' };

    const first = commands.deleteMessage(input);
    const second = commands.deleteMessage(input);

    expect(second).toEqual(first);
    expect(events).toHaveLength(1);
    expect(currentMessageRevision(db, 'w1')).toBe(1);
  });

  test('expectedRevision rejects stale commands without deleting the message', () => {
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor });

    expect(() => commands.deleteMessage({ workspaceId: 'w1', messageId: 'm1', expectedRevision: 99 })).toThrowError(expect.objectContaining({ code: 'message_conflict' }));
    expect(db.prepare('SELECT id FROM messages WHERE id = ?').get('m1')).toBeDefined();
    expect(events).toHaveLength(0);
  });

  test('idempotency keys are persistent and reject a different payload', () => {
    const harness = { db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor };
    const first = createMessageCommands(harness);
    const input = { workspaceId: 'w1', messageId: 'm1', source: 'companion', idempotencyKey: 'persistent-delete' };
    const expected = first.deleteMessage(input);

    const second = createMessageCommands(harness);
    expect(second.deleteMessage(input)).toEqual(expected);
    expect(events).toHaveLength(1);
    expect(() => second.deleteMessage({ ...input, messageId: 'm2' })).toThrowError(expect.objectContaining({ code: 'idempotency_conflict' }));
  });

  test('delete can remove attachment memory through the shared cleanup hook', () => {
    db.prepare('UPDATE messages SET attachedFiles = ? WHERE id = ?').run(JSON.stringify([{ name: 'scene.txt' }]), 'm1');
    const deleteAttachedFiles = vi.fn();
    const commands = createMessageCommands({ db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor, deleteAttachedFiles });

    commands.deleteMessage({ workspaceId: 'w1', messageId: 'm1', deleteAttachedFilesFromMemory: true });

    expect(deleteAttachedFiles).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1', chatId: 'w1' }));
  });

  test('move keeps its event and result when a mixed-summary rebuild fails', async () => {
    addMessage({ id: 'm2', role: 'user', createdAt: 2 });
    addMessage({ id: 'm3', thread: 'chat', role: 'ai', createdAt: 3 });
    db.prepare('UPDATE chats SET memoryBlocks = ? WHERE id = ?').run(JSON.stringify([
      { id: 'mixed-1', type: 'summarized', thread: 'roleplay', messages: ['m1', 'm3'] },
    ]), 'w1');
    const commands = createMessageCommands({
      db, eventBus, getNarrativeEntitySystem: () => ({ invalidateOrigin }), purgeDeadTurns, syncSummarizedIndex, cancelGenerationFor,
      splitMixedSummary: vi.fn().mockRejectedValue(new Error('No model')),
    });

    const result = await commands.moveMessages({ workspaceId: 'w1', messageIds: ['m1'], toThread: 'chat', rebuildMixed: true });

    expect(result.success).toBe(true);
    expect(result.rebuildResults[0]).toMatchObject({ success: false, error: 'No model' });
    expect(db.prepare('SELECT thread FROM messages WHERE id = ?').get('m1').thread).toBe('chat');
    expect(events).toHaveLength(1);
    expect(events[0].data.operation).toBe('move');
  });
});
