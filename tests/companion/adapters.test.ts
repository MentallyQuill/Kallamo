// @ts-nocheck
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openTestDatabase } from '../sqlite-test-database';

const require = createRequire(import.meta.url);
const { createWorkspaceAdapter } = require('../../src/main/companion/adapters/workspaces.js');
const { createMessageAdapter } = require('../../src/main/companion/adapters/messages.js');
const { createSceneAdapter } = require('../../src/main/companion/adapters/scene.js');
const { createTurnAdapter } = require('../../src/main/companion/adapters/turns.js');
const { registerAdapterRoutes } = require('../../src/main/companion/adapters/index.js');
const { resolveWorkspaceGenerationTarget } = require('../../src/main/features/chat/generation-target.js');
const { createRunRegistry } = require('../../src/main/companion/runs.js');
const { createEventBus } = require('../../src/main/companion/event-bus.js');

let db;

beforeEach(() => {
  db = openTestDatabase(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, backgroundImage TEXT, activeProfiles TEXT, activeWorkflows TEXT, updatedAt INTEGER);
    CREATE TABLE messages (id TEXT PRIMARY KEY, chatId TEXT, thread TEXT, role TEXT, content TEXT, aiName TEXT, aiColor TEXT, debugNotice TEXT, attachedFiles TEXT, alternatives TEXT, excluded INTEGER, createdAt INTEGER, last_modified INTEGER);
    CREATE TABLE api_profiles (id TEXT PRIMARY KEY, name TEXT, provider TEXT, models TEXT);
    CREATE TABLE writing_profiles (id TEXT PRIMARY KEY, name TEXT, apiProfileId TEXT, model TEXT, color TEXT);
    CREATE TABLE workflows (id TEXT PRIMARY KEY, name TEXT, steps TEXT);
    CREATE TABLE entities (id TEXT PRIMARY KEY, workspaceId TEXT, type TEXT, canonicalName TEXT, aliases TEXT, status TEXT);
    CREATE TABLE roleplay_message_frames (workspace_id TEXT, origin_id TEXT, created_at INTEGER);
    INSERT INTO chats VALUES ('w1', 'The Lighthouse', 'cover.png', '["wp1"]', '["wf1"]', 2);
    INSERT INTO api_profiles VALUES ('p1', 'Mara', 'openai', '[]');
    INSERT INTO writing_profiles VALUES ('wp1', 'Mara Writing', 'p1', 'gpt-4', '#FBCB2D');
    INSERT INTO workflows VALUES ('wf1', 'Scene review', '[]');
    INSERT INTO entities VALUES ('e1', 'w1', 'Characters', 'Eli', '[]', 'confirmed');
    INSERT INTO roleplay_message_frames VALUES ('w1', 'turn1', 1);
  `);
  for (let index = 1; index <= 3; index += 1) {
    db.prepare(`INSERT INTO messages (id, chatId, thread, role, content, aiName, aiColor, debugNotice, attachedFiles, alternatives, excluded, createdAt, last_modified)
      VALUES (?, 'w1', 'roleplay', ?, ?, 'Mara', '#FBCB2D', '{}', '[]', '[]', 0, ?, 0)`)
      .run(`m${index}`, index === 2 ? 'user' : 'ai', `Message ${index}`, index + 10);
  }
});

afterEach(() => db?.close());

describe('workspace and message adapters', () => {
  test('lists desktop activity, pins and scene artwork without exposing local paths', () => {
    db.exec(`
      ALTER TABLE chats ADD COLUMN isPinned INTEGER DEFAULT 1;
      CREATE TABLE workspace_experience_modes (workspace_id TEXT PRIMARY KEY, mode TEXT);
      INSERT INTO workspace_experience_modes VALUES ('w1', 'roleplay');
      CREATE TABLE narrative_scenes (workspace_id TEXT, status TEXT, location_id TEXT);
      INSERT INTO narrative_scenes VALUES ('w1', 'active', 'harbor');
      INSERT INTO entities VALUES ('harbor', 'w1', 'Locations', 'The harbor', '[]', 'confirmed');
    `);
    const roleplay = { getLocationBackground: () => ({ sourceLocationId: 'coast', imagePath: 'private/coast.jpg' }) };
    const adapter = createWorkspaceAdapter(db, null, roleplay);
    const summary = adapter.listWorkspaces().items[0];
    expect(summary).toMatchObject({
      isPinned: true, updatedAt: 2, messageCount: 3, experienceMode: 'roleplay',
      roleplayScene: { locationName: 'The harbor', backgroundMediaId: 'background:w1:coast' },
      cover: { mediaId: 'cover:w1' },
    });
    expect(JSON.stringify(summary)).not.toContain('private/');
    expect(adapter.getWorkspace('w1')).toMatchObject(summary);
    db.exec("UPDATE workspace_experience_modes SET mode = 'standard'");
    expect(adapter.listWorkspaces().items[0].roleplayScene).toBeNull();
  });

  test('returns alternatives even for the first message on the page', () => {
    db.prepare("UPDATE messages SET alternatives = ? WHERE id = 'm1'")
      .run(JSON.stringify([{ id: 'alt-1', role: 'ai', content: 'Another answer' }]));
    const messages = createMessageAdapter({ db });
    const page = messages.listMessages({ workspaceId: 'w1', thread: 'roleplay' });
    expect(page.items[0].alternatives[0]).toMatchObject({ id: 'alt-1', content: 'Another answer' });
  });

  test('shares bounded workspace message opacity with fallback for older databases', () => {
    const adapter = createWorkspaceAdapter(db);
    expect(adapter.getWorkspace('w1')).toMatchObject({ userBubbleOpacity: 100, aiBubbleOpacity: 0 });
    db.exec('ALTER TABLE chats ADD COLUMN userBubbleOpacity INTEGER; ALTER TABLE chats ADD COLUMN aiBubbleOpacity INTEGER; UPDATE chats SET userBubbleOpacity=45, aiBubbleOpacity=110');
    expect(adapter.listWorkspaces({}).items[0]).toMatchObject({ userBubbleOpacity: 45, aiBubbleOpacity: 100 });
  });

  test('projects workspaces, covers, replies, and active targets', () => {
    const workspaces = createWorkspaceAdapter(db);
    const page = workspaces.listWorkspaces({});
    expect(page.items[0]).toMatchObject({ id: 'w1', title: 'The Lighthouse', cover: { mediaId: 'cover:w1' } });
    expect(page.items[0].lastReply.excerpt).toContain('Message');
    expect(workspaces.getTargets('w1')).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'wp1', type: 'profile', provider: 'openai', model: 'gpt-4' }),
      expect.objectContaining({ id: 'wf1', type: 'workflow' }),
    ]));
    expect(resolveWorkspaceGenerationTarget(db, 'w1', 'wp1').target).toMatchObject({ id: 'wp1', apiProfileId: 'p1' });
  });

  test('persists normal user turns once with idempotent IDs', async () => {
    let observedHistory = [];
    const messages = createMessageAdapter({ db, runWorkflow: async () => {
      observedHistory = db.prepare("SELECT * FROM messages WHERE chatId = 'w1' AND thread = 'chat' ORDER BY createdAt ASC").all();
      return { success: true, runId: 'run-1' };
    } });
    const input = { workspaceId: 'w1', thread: 'chat', content: 'Hello', targetId: 'wp1', idempotencyKey: 'normal-send' };
    await messages.sendMessage(input);
    await messages.sendMessage(input);
    const rows = db.prepare("SELECT * FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").all();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toBe('Hello');
    expect(observedHistory).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: 'Hello' }),
    ]));
  });

  test('rolls back a Companion user turn when run acceptance fails', async () => {
    const runs = createRunRegistry({
      eventBus: createEventBus(), runWorkflow: async () => ({}), getActiveGeneration: () => ({ id: 'active' }),
    });
    const messages = createMessageAdapter({ db, runRegistry: runs });
    await expect(messages.sendMessage({
      workspaceId: 'w1', thread: 'chat', content: 'Rejected', targetId: 'wp1', idempotencyKey: 'rejected-send',
    })).rejects.toMatchObject({ code: 'generation_in_progress' });
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(0);
  });

  test('rolls back a Companion user turn when startRun throws', async () => {
    const messages = createMessageAdapter({
      db,
      runRegistry: { startRun: async () => { throw Object.assign(new Error('busy'), { code: 'generation_in_progress' }); } },
    });
    await expect(messages.sendMessage({
      workspaceId: 'w1', thread: 'chat', content: 'Rejected throw', targetId: 'wp1', idempotencyKey: 'rejected-throw',
    })).rejects.toMatchObject({ code: 'generation_in_progress' });
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(0);
  });

  test('preserves the user turn when post-start persistence fails', async () => {
    const runs = createRunRegistry({
      db, eventBus: createEventBus(),
      runWorkflow: async () => {
        expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(1);
        return { success: true, runId: 'run-post-start' };
      },
    });
    const originalPrepare = db.prepare.bind(db);
    db.prepare = sql => {
      const statement = originalPrepare(sql);
      if (sql.includes('INSERT OR REPLACE INTO settings')) {
        return {
          run: (key, value) => {
            if (key === 'companion.runs') throw new Error('disk full');
            return statement.run(key, value);
          },
        };
      }
      return statement;
    };
    try {
      const messages = createMessageAdapter({ db, runRegistry: runs });
      const sent = await messages.sendMessage({
        workspaceId: 'w1', thread: 'chat', content: 'Persist me', targetId: 'wp1', idempotencyKey: 'post-start',
      });
      await runs.waitForRun(sent.runId);
      expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(1);
    } finally {
      db.prepare = originalPrepare;
    }
  });

  test('recovers an orphaned response after a partial run persistence write', async () => {
    let failRunsWrite = true;
    const originalPrepare = db.prepare.bind(db);
    db.prepare = sql => {
      const statement = originalPrepare(sql);
      if (sql.includes('INSERT OR REPLACE INTO settings')) {
        return {
          run: (key, value) => {
            if (key === 'companion.runs' && failRunsWrite) throw new Error('partial write');
            return statement.run(key, value);
          },
        };
      }
      return statement;
    };
    try {
      let calls = 0;
      const runWorkflow = async () => {
        calls += 1;
        return { success: true, runId: `workflow-${calls}`, aiMsgId: `ai-${calls}` };
      };
      const runs = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow });
      const messages = createMessageAdapter({ db, runRegistry: runs });
      const input = { workspaceId: 'w1', thread: 'chat', content: 'Partial write', targetId: 'wp1', idempotencyKey: 'partial-write' };
      const first = await messages.sendMessage(input);
      await runs.waitForRun(first.runId);
      failRunsWrite = false;

      const restartedRuns = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow });
      const restartedMessages = createMessageAdapter({ db, runRegistry: restartedRuns });
      const second = await restartedMessages.sendMessage(input);
      expect(second.runId).not.toBe(first.runId);
      expect(restartedRuns.getRun(second.runId)).toBeTruthy();
      expect(calls).toBe(2);
      expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(1);
    } finally {
      db.prepare = originalPrepare;
    }
  });

  test('returns the original response after an adapter restart', async () => {
    let calls = 0;
    const input = { workspaceId: 'w1', thread: 'chat', content: 'Restart safe', targetId: 'wp1', idempotencyKey: 'restart-send' };
    const first = createMessageAdapter({ db, runWorkflow: async () => {
      calls += 1;
      return { success: true, runId: 'run-1', aiMsgId: 'ai-1' };
    } });
    const accepted = await first.sendMessage(input);
    const restarted = createMessageAdapter({ db, runWorkflow: async () => {
      calls += 1;
      return { success: true, runId: 'run-2', aiMsgId: 'ai-2' };
    } });
    expect(await restarted.sendMessage(input)).toEqual(accepted);
    expect(calls).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(1);
  });

  test('returns the original regeneration response after replacement and restart', async () => {
    const insert = db.prepare(`INSERT INTO messages (id, chatId, thread, role, content, aiName, aiColor, debugNotice, attachedFiles, alternatives, excluded, createdAt, last_modified)
      VALUES (?, 'w1', 'chat', ?, ?, '', '', '{}', '[]', '[]', 0, ?, 0)`);
    insert.run('regen-user', 'user', 'Question', 1);
    insert.run('regen-old', 'ai', 'Old answer', 2);
    let calls = 0;
    const runWorkflow = async () => {
      calls += 1;
      insert.run(`regen-new-${calls}`, 'ai', `New answer ${calls}`, calls + 2);
      return { success: true, runId: `run-${calls}`, aiMsgId: `regen-new-${calls}` };
    };
    const input = { workspaceId: 'w1', thread: 'chat', content: 'Question', targetId: 'wp1', regenerateMessageId: 'regen-old', idempotencyKey: 'regen-retry' };
    const first = createMessageAdapter({ db, runWorkflow });
    const accepted = await first.sendMessage(input);
    const restarted = createMessageAdapter({ db, runWorkflow });
    expect(await restarted.sendMessage(input)).toEqual(accepted);
    expect(calls).toBe(1);
  });

  test('rejects regeneration of a non-latest AI reply', async () => {
    const insert = db.prepare(`INSERT INTO messages (id, chatId, thread, role, content, aiName, aiColor, debugNotice, attachedFiles, alternatives, excluded, createdAt, last_modified)
      VALUES (?, 'w1', 'chat', ?, ?, '', '', '{}', '[]', '[]', 0, ?, 0)`);
    insert.run('u1', 'user', 'One', 1);
    insert.run('a1', 'ai', 'First', 2);
    insert.run('u2', 'user', 'Two', 3);
    insert.run('a2', 'ai', 'Second', 4);
    let calls = 0;
    const messages = createMessageAdapter({ db, runWorkflow: async () => { calls += 1; return { success: true }; } });
    await expect(messages.sendMessage({
      workspaceId: 'w1', thread: 'chat', content: 'One', targetId: 'wp1', regenerateMessageId: 'a1',
    })).rejects.toMatchObject({ code: 'invalid_regenerate_target' });
    expect(calls).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE id IN ('a1', 'a2')").get().count).toBe(2);
    insert.run('u3', 'user', 'Later question', 5);
    await expect(messages.sendMessage({
      workspaceId: 'w1', thread: 'chat', content: 'Two', targetId: 'wp1', regenerateMessageId: 'a2',
    })).rejects.toMatchObject({ code: 'invalid_regenerate_target' });
    expect(calls).toBe(0);
  });

  test('finalizes edits and regenerations without duplicate user rows', async () => {
    const insert = db.prepare(`INSERT INTO messages (id, chatId, thread, role, content, aiName, aiColor, debugNotice, attachedFiles, alternatives, excluded, createdAt, last_modified)
      VALUES (?, 'w1', 'chat', ?, ?, '', '', '{}', '[]', '[]', 0, ?, 0)`);
    insert.run('edit-user', 'user', 'Old text', 1);
    insert.run('edit-ai', 'ai', 'Old reply', 2);
    const messages = createMessageAdapter({ db, runWorkflow: async () => ({ success: true, runId: 'run-edit' }) });
    await messages.sendMessage({
      workspaceId: 'w1', thread: 'chat', content: 'Edited text', targetId: 'wp1',
      historyEdit: { messageId: 'edit-user', content: 'Edited text' },
    });
    expect(db.prepare("SELECT content FROM messages WHERE id = 'edit-user'").get().content).toBe('Edited text');
    expect(db.prepare("SELECT id FROM messages WHERE id = 'edit-ai'").get()).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(1);

    insert.run('regen-user', 'user', 'Question', 3);
    insert.run('regen-ai', 'ai', 'Answer', 4);
    await messages.sendMessage({
      workspaceId: 'w1', thread: 'chat', content: 'Question', targetId: 'wp1', regenerateMessageId: 'regen-ai',
    });
    expect(db.prepare("SELECT id FROM messages WHERE id = 'regen-ai'").get()).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = 'w1' AND thread = 'chat' AND role = 'user'").get().count).toBe(2);
  });

  test('keeps workspace cursors stable when a newer workspace is inserted', () => {
    db.prepare("INSERT INTO chats (id, title, backgroundImage, activeProfiles, activeWorkflows, updatedAt) VALUES ('w2', 'Older', NULL, '[]', '[]', 1)").run();
    db.prepare("INSERT INTO chats (id, title, backgroundImage, activeProfiles, activeWorkflows, updatedAt) VALUES ('w3', 'Newest', NULL, '[]', '[]', 3)").run();
    const workspaces = createWorkspaceAdapter(db);
    const first = workspaces.listWorkspaces({ limit: 1 });
    expect(first.items[0].id).toBe('w3');
    db.prepare("INSERT INTO chats (id, title, backgroundImage, activeProfiles, activeWorkflows, updatedAt) VALUES ('w4', 'Newer insert', NULL, '[]', '[]', 4)").run();
    const next = workspaces.listWorkspaces({ cursor: first.nextCursor, limit: 1 });
    expect(next.items[0].id).toBe('w1');
  });

  test('paginates messages and sends idempotently through the workflow', async () => {
    const calls = [];
    const runWorkflow = async input => {
      calls.push(input);
      return { success: true, runId: 'run-1' };
    };
    const messages = createMessageAdapter({ db, runWorkflow, webContents: { send() {}, isDestroyed: () => false } });
    const page = messages.listMessages({ workspaceId: 'w1', thread: 'roleplay' });
    expect(page.items).toHaveLength(3);
    expect(page.items[0].id).toBe('m1');
    const sent = await messages.sendMessage({ workspaceId: 'w1', thread: 'roleplay', content: 'Hello', targetId: 'p1', idempotencyKey: 'send-1' });
    expect(sent).toMatchObject({ runId: 'run-1', statusUrl: '/api/v1/runs/run-1' });
    expect(calls[0]).toMatchObject({ chatId: 'w1', thread: 'roleplay', messageContent: 'Hello', targetId: 'p1' });
    const repeated = await messages.sendMessage({ workspaceId: 'w1', thread: 'roleplay', content: 'Hello', targetId: 'p1', idempotencyKey: 'send-1' });
    expect(repeated).toEqual(sent);
    expect(calls).toHaveLength(1);
  });

  test('keeps numeric cursors when a message page is truncated', () => {
    const messages = createMessageAdapter({ db, runWorkflow: async () => ({}) });
    const first = messages.listMessages({ workspaceId: 'w1', thread: 'roleplay', limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor.createdAt).toBeTypeOf('number');
    const older = messages.listMessages({ workspaceId: 'w1', thread: 'roleplay', before: first.nextCursor, limit: 1 });
    expect(older.items[0].id).not.toBe(first.items[0].id);
  });

  test('rejects an idempotency key reused with a different message payload', async () => {
    const calls = [];
    const messages = createMessageAdapter({ db, runWorkflow: async () => {
      calls.push(true);
      return { success: true, runId: 'run-1' };
    } });
    await messages.sendMessage({ workspaceId: 'w1', thread: 'chat', content: 'Hello', targetId: 'p1', idempotencyKey: 'same' });
    await expect(messages.sendMessage({ workspaceId: 'w1', thread: 'chat', content: 'Changed', targetId: 'p1', idempotencyKey: 'same' }))
      .rejects.toMatchObject({ code: 'idempotency_conflict' });
    expect(calls).toHaveLength(1);
  });
});

describe('scene and turn adapters', () => {
  test('applies scene patches through the existing proposal service', async () => {
    const calls = [];
    const roleplay = {
      getSettings: () => ({ playerEntityId: 'player-1' }),
      getScene: () => ({ revision: 7, locationId: 'loc1', participantIds: ['player-1'], possibleObserverIds: [], nearbyIds: [], objectIds: [] }),
      proposeSceneChange: input => {
        calls.push(input);
        return { id: input.id, status: 'applied', patch: input.patch };
      },
    };
    const scenes = createSceneAdapter({ db, roleplay });
    const result = await scenes.patchScene({ workspaceId: 'w1', expectedRevision: 7, patch: { participantIds: ['player-1', 'e1'] } });
    expect(calls[0]).toMatchObject({ workspaceId: 'w1', source: 'manual', patch: { participantIds: ['player-1', 'e1'] } });
    expect(result.revision).toBe(8);
    expect(result.change.status).toBe('applied');
    const next = await scenes.patchScene({ workspaceId: 'w1', expectedRevision: result.revision, patch: { nearbyIds: ['e1'] } });
    expect(next.revision).toBe(9);
    expect(next.scene.revision).toBe(9);
  });

  test('groups turn changes and filters review states', () => {
    const roleplay = {
      listSceneChanges: () => [
        { id: 's1', provenanceId: 'turn1', status: 'pending', source: 'ai', createdAt: 2, patch: {} },
        { id: 's2', provenanceId: 'turn1', status: 'applied', source: 'ai', createdAt: 3, patch: {} },
      ],
      listInventoryChanges: () => [
        { id: 'i1', provenanceId: 'turn1', status: 'pending', source: 'ai', createdAt: 4, patch: {} },
      ],
      listChanges: () => [
        { id: 'r1', provenanceId: 'turn1', status: 'conflicting', source: 'ai', createdAt: 5 },
      ],
    };
    const turns = createTurnAdapter({ db, roleplay });
    const page = turns.listTurns({ workspaceId: 'w1' });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ originId: 'turn1', turnNumber: 1 });
    expect(page.items[0].changes.map(change => change.kind)).toEqual(expect.arrayContaining(['scene', 'inventory', 'resource']));
    expect(turns.listChanges({ workspaceId: 'w1', status: 'pending' }).items.every(change => change.status === 'pending')).toBe(true);
  });

  test('registers workspace resource routes', () => {
    const routes = [];
    const router = { register: (method, path) => routes.push({ method, path }) };
    const noop = () => {};
    registerAdapterRoutes(router, {
      workspaces: { listWorkspaces: noop, getWorkspace: noop, setExperienceMode: noop, getTargets: noop },
      messages: { listMessages: noop, sendMessage: noop },
      scene: { getScene: noop, patchScene: noop, listCharacters: noop },
      turns: { listTurns: noop, listChanges: noop },
    });
    expect(routes).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: 'GET', path: '/api/v1/workspaces' }),
      expect.objectContaining({ method: 'POST', path: '/api/v1/workspaces/:workspaceId/messages' }),
      expect.objectContaining({ method: 'PATCH', path: '/api/v1/workspaces/:workspaceId/scene' }),
      expect.objectContaining({ method: 'GET', path: '/api/v1/workspaces/:workspaceId/turns' }),
    ]));
  });

  test('uses stable turn cursors when a newer turn is inserted', () => {
    const roleplay = {
      listSceneChanges: () => [
        { id: 's1', provenanceId: 'turn1', status: 'applied', source: 'ai', createdAt: 2 },
        { id: 's2', provenanceId: 'turn2', status: 'applied', source: 'ai', createdAt: 3 },
      ],
      listInventoryChanges: () => [], listChanges: () => [],
    };
    const turns = createTurnAdapter({ db, roleplay });
    const first = turns.listTurns({ workspaceId: 'w1', limit: 1 });
    expect(first.items[0].key).toBe('turn2');
    roleplay.listSceneChanges = () => [
      { id: 's1', provenanceId: 'turn1', status: 'applied', source: 'ai', createdAt: 2 },
      { id: 's2', provenanceId: 'turn2', status: 'applied', source: 'ai', createdAt: 3 },
      { id: 's3', provenanceId: 'turn3', status: 'applied', source: 'ai', createdAt: 4 },
    ];
    const next = turns.listTurns({ workspaceId: 'w1', cursor: first.nextCursor, limit: 1 });
    expect(next.items[0].key).toBe('turn1');
  });

  test('persists scene idempotency across adapter restarts', async () => {
    const roleplay = {
      getSettings: () => ({ playerEntityId: 'player-1' }),
      getScene: () => ({ revision: 7, participantIds: ['player-1'], possibleObserverIds: [], nearbyIds: [], objectIds: [] }),
      proposeSceneChange: input => ({ id: input.id, status: 'applied', patch: input.patch }),
    };
    const input = { workspaceId: 'w1', expectedRevision: 7, patch: { participantIds: ['player-1', 'e1'] }, idempotencyKey: 'scene-retry' };
    const first = await createSceneAdapter({ db, roleplay }).patchScene(input);
    const restarted = createSceneAdapter({ db, roleplay });
    expect(await restarted.patchScene(input)).toEqual(first);
    await expect(restarted.patchScene({ ...input, patch: { nearbyIds: ['e1'] } })).resolves.toMatchObject({ error: { code: 'idempotency_conflict' } });
  });

  test('serializes scene revision checks per workspace', async () => {
    let release;
    let calls = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const roleplay = {
      getSettings: () => ({ playerEntityId: 'player-1' }),
      getScene: () => ({ revision: 7, participantIds: ['player-1'], possibleObserverIds: [], nearbyIds: [], objectIds: [] }),
      proposeSceneChange: async input => {
        calls += 1;
        if (calls === 1) await gate;
        return { id: input.id, status: 'applied', patch: input.patch };
      },
    };
    const scenes = createSceneAdapter({ db, roleplay });
    const input = { workspaceId: 'w1', expectedRevision: 7, patch: { participantIds: ['player-1', 'e1'] } };
    const first = scenes.patchScene(input);
    const second = scenes.patchScene(input);
    await Promise.resolve();
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.revision).toBe(8);
    expect(secondResult).toMatchObject({ error: { code: 'scene_conflict' } });
    expect(calls).toBe(1);
  });
});
