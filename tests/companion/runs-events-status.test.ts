// @ts-nocheck
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openTestDatabase } from '../sqlite-test-database';

const require = createRequire(import.meta.url);
const { createEventBus } = require('../../src/main/companion/event-bus.js');
const { createRunRegistry } = require('../../src/main/companion/runs.js');
const { aggregateTurnStatus, createStatusService } = require('../../src/main/companion/status.js');
const { createMessageAdapter } = require('../../src/main/companion/adapters/messages.js');

let db;

beforeEach(() => {
  db = openTestDatabase(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT);
    INSERT INTO chats VALUES ('w1', 'One');
  `);
});

afterEach(() => db?.close());

describe('Companion run registry and events', () => {
  test('restores bounded in-flight run snapshots', async () => {
    const bus = createEventBus();
    const runs = createRunRegistry({ eventBus: bus, runWorkflow: async () => ({ success: true }) });
    await runs.startRun({ runId: 'r1', workspaceId: 'w1', thread: 'roleplay' });
    runs.appendToken('r1', { contentDelta: 'x'.repeat(70 * 1024), reasoningDelta: 'y'.repeat(20 * 1024) });
    expect(runs.getRun('r1').snapshot).toMatchObject({ snapshotTruncated: true });
    expect(runs.getRun('r1').snapshot.content).toHaveLength(64 * 1024);
    expect(runs.getRun('r1').snapshot.reasoning).toHaveLength(16 * 1024);
    await runs.waitForRun('r1');
  });

  test('publishes generation events and replays them after reconnect', async () => {
    const bus = createEventBus();
    const runs = createRunRegistry({ eventBus: bus, runWorkflow: async () => ({ success: true }) });
    const events = [];
    bus.subscribe(event => events.push(event));
    await runs.startRun({ runId: 'r1', workspaceId: 'w1', thread: 'roleplay' });
    runs.appendToken('r1', { contentDelta: 'Hello' });
    await runs.waitForRun('r1');
    expect(events.map(event => event.type)).toEqual(expect.arrayContaining([
      'generation.started', 'generation.token', 'generation.completed',
    ]));
    const replay = bus.snapshotSince(bus.epoch, events[0].id);
    expect(replay.reset).toBe(false);
    expect(replay.events.length).toBeGreaterThan(0);
  });

  test('rejects concurrent sends and cancels an active run', async () => {
    const bus = createEventBus();
    let finish;
    const runs = createRunRegistry({
      eventBus: bus,
      runWorkflow: () => new Promise(resolve => { finish = resolve; }),
      cancelGeneration: () => {},
    });
    await runs.startRun({ runId: 'r1', workspaceId: 'w1', thread: 'roleplay' });
    const second = await runs.startRun({ runId: 'r2', workspaceId: 'w1', thread: 'chat' });
    expect(second).toMatchObject({ error: { code: 'generation_in_progress' } });
    await runs.cancelRun('r1');
    expect(runs.getRun('r1').state).toBe('cancelled');
    finish({ success: true });
    await runs.waitForRun('r1');
  });

  test('sends messages through the run registry', async () => {
    const bus = createEventBus();
    const runs = createRunRegistry({ eventBus: bus, runWorkflow: async () => ({ success: true, runId: 'run-1' }) });
    const messages = createMessageAdapter({ db, runRegistry: runs });
    const sent = await messages.sendMessage({ workspaceId: 'w1', thread: 'roleplay', content: 'Hello', targetId: 'p1' });
    expect(sent.runId).toBeTruthy();
    expect(sent.statusUrl).toBe(`/api/v1/runs/${sent.runId}`);
    await runs.waitForRun(sent.runId);
  });

  test('transitions late workflow success to a consistent completed run', async () => {
    const bus = createEventBus();
    const events = [];
    bus.subscribe(event => events.push(event));
    let finish;
    const runs = createRunRegistry({ db, eventBus: bus, runWorkflow: () => new Promise(resolve => { finish = resolve; }) });
    await runs.startRun({ runId: 'run-late', workspaceId: 'w1', thread: 'chat' });
    await runs.cancelRun('run-late');
    finish({ success: true, aiMsgId: 'ai-late' });
    const result = await runs.waitForRun('run-late');
    expect(result).toMatchObject({ success: true, aiMsgId: 'ai-late' });
    expect(runs.getRun('run-late')).toMatchObject({ state: 'complete', messageId: 'ai-late' });
    expect(events.map(event => event.type)).toContain('generation.completed');
    const restarted = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow: async () => ({}) });
    expect(restarted.getRun('run-late').snapshot.state).toBe('complete');
  });

  test('preserves cancellation when a late workflow failure arrives', async () => {
    let finish;
    const runs = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow: () => new Promise(resolve => { finish = resolve; }) });
    await runs.startRun({ runId: 'run-late-failure', workspaceId: 'w1', thread: 'chat' });
    await runs.cancelRun('run-late-failure');
    finish({ success: false, error: 'late failure' });
    const result = await runs.waitForRun('run-late-failure');
    expect(result).toMatchObject({ success: false, cancelled: true, errorCode: 'cancelled' });
    expect(runs.getRun('run-late-failure').state).toBe('cancelled');
  });

  test('preserves cancellation when a workflow rejects late', async () => {
    let reject;
    const runs = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow: () => new Promise((resolve, rejectPromise) => { reject = rejectPromise; }) });
    await runs.startRun({ runId: 'run-rejected', workspaceId: 'w1', thread: 'chat' });
    await runs.cancelRun('run-rejected');
    reject(new Error('late rejection'));
    const result = await runs.waitForRun('run-rejected');
    expect(result).toMatchObject({ success: false, cancelled: true, errorCode: 'cancelled' });
    expect(runs.getRun('run-rejected').state).toBe('cancelled');
    const restarted = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow: async () => ({}) });
    expect(await restarted.waitForRun('run-rejected')).toMatchObject({ cancelled: true, errorCode: 'cancelled' });
  });

  test('rolls back a desktop user turn when run acceptance fails', async () => {
    db.exec("CREATE TABLE messages (id TEXT PRIMARY KEY, chatId TEXT, thread TEXT, role TEXT); INSERT INTO messages VALUES ('desktop-user', 'w1', 'chat', 'user');");
    const runs = createRunRegistry({
      db, eventBus: createEventBus(), runWorkflow: async () => ({}), getActiveGeneration: () => ({ id: 'active' }),
    });
    const result = await runs.startDesktopRun({ workspaceId: 'w1', thread: 'chat', userMessageId: 'desktop-user' });
    expect(result).toMatchObject({ success: false, errorCode: 'generation_in_progress' });
    expect(db.prepare("SELECT id FROM messages WHERE id = 'desktop-user'").get()).toBeUndefined();
  });

  test('rolls back a desktop user turn when startRun throws', async () => {
    db.exec("CREATE TABLE messages (id TEXT PRIMARY KEY, chatId TEXT, thread TEXT, role TEXT); INSERT INTO messages VALUES ('desktop-user', 'w1', 'chat', 'user');");
    const runs = createRunRegistry({
      db, eventBus: createEventBus(), runWorkflow: async () => ({}),
      getActiveGeneration: () => { throw Object.assign(new Error('busy'), { code: 'generation_in_progress' }); },
    });
    await expect(runs.startDesktopRun({ workspaceId: 'w1', thread: 'chat', userMessageId: 'desktop-user' }))
      .rejects.toMatchObject({ code: 'generation_in_progress' });
    expect(db.prepare("SELECT id FROM messages WHERE id = 'desktop-user'").get()).toBeUndefined();
  });

  test('returns an accepted send before workflow completion', async () => {
    const bus = createEventBus();
    let finish;
    const runs = createRunRegistry({ eventBus: bus, runWorkflow: () => new Promise(resolve => { finish = resolve; }) });
    const messages = createMessageAdapter({ db, runRegistry: runs });
    const sent = await messages.sendMessage({ workspaceId: 'w1', thread: 'roleplay', content: 'Hello', targetId: 'p1' });
    expect(sent.runId).toBeTruthy();
    expect(runs.getRun(sent.runId).state).toBe('generating');
    finish({ success: true });
    await runs.waitForRun(sent.runId);
  });

  test('rejects a companion send while a desktop run is active', async () => {
    const runs = createRunRegistry({ eventBus: createEventBus(), runWorkflow: async () => ({}), getActiveGeneration: () => ({ id: 'desktop-run' }) });
    const result = await runs.startRun({ workspaceId: 'w1', thread: 'chat' });
    expect(result).toMatchObject({ error: { code: 'generation_in_progress' } });
  });

  test('returns the original idempotent response during an active run', async () => {
    const runs = createRunRegistry({ eventBus: createEventBus(), runWorkflow: () => new Promise(() => {}) });
    const first = await runs.startRun({ workspaceId: 'w1', thread: 'chat', idempotencyKey: 'same-key' });
    const second = await runs.startRun({ workspaceId: 'w1', thread: 'chat', idempotencyKey: 'same-key' });
    expect(second).toEqual(first);
  });

  test('keeps event revisions monotonic when domain revisions are supplied', () => {
    const bus = createEventBus();
    const first = bus.publish({ type: 'session.changed', workspaceId: 'w1', revision: 99, data: { revision: 99 } });
    const second = bus.publish({ type: 'session.changed', workspaceId: 'w1', revision: 1, data: { revision: 1 } });
    expect(second.revision).toBe(first.revision + 1);
    expect(bus.snapshotSince('another-epoch', first.id)).toMatchObject({ reset: true, events: [] });
  });

  test('bounds run snapshots in UTF-8 bytes without splitting the final snapshot', async () => {
    const runs = createRunRegistry({ eventBus: createEventBus(), runWorkflow: () => new Promise(() => {}) });
    await runs.startRun({ runId: 'r-unicode', workspaceId: 'w1', thread: 'chat' });
    runs.appendToken('r-unicode', { contentDelta: '😀'.repeat(40 * 1024) + '!' });
    const snapshot = runs.getRun('r-unicode').snapshot;
    expect(snapshot.snapshotTruncated).toBe(true);
    expect(Buffer.byteLength(snapshot.content, 'utf8')).toBeLessThanOrEqual(64 * 1024);
    expect(snapshot.content.length).toBeGreaterThan(0);
    expect(snapshot.content).not.toContain('�');
  });

  test('tracks desktop runs, forwards renderer events, and correlates aiMsgId', async () => {
    const bus = createEventBus();
    const events = [];
    const rendererEvents = [];
    bus.subscribe(event => events.push(event));
    let finish;
    const runs = createRunRegistry({
      eventBus: bus,
      runWorkflow: input => {
        input.webContents.send('stream:token', { contentDelta: 'Hello' });
        return new Promise(resolve => { finish = resolve; });
      },
    });
    const webContents = {
      send: (channel, payload) => rendererEvents.push({ channel, payload }),
      isDestroyed: () => false,
    };
    const completion = runs.startDesktopRun({ workspaceId: 'w1', thread: 'chat', webContents });
    finish({ success: true, aiMsgId: 'msg-desktop' });
    const result = await completion;
    expect(result).toMatchObject({ success: true, aiMsgId: 'msg-desktop' });
    expect(rendererEvents).toEqual([{ channel: 'stream:token', payload: { contentDelta: 'Hello' } }]);
    expect(events.map(event => event.type)).toEqual(expect.arrayContaining([
      'generation.started', 'generation.token', 'generation.completed',
    ]));
    const run = runs.getLatestRun('w1', 'chat');
    expect(run).toMatchObject({ originId: 'msg-desktop', messageId: 'msg-desktop', thread: 'chat' });
    expect(events.every(event => event.data.thread === 'chat')).toBe(true);
  });

  test('persists idempotency and run correlation across registry restarts', async () => {
    let calls = 0;
    const first = createRunRegistry({
      db, eventBus: createEventBus(),
      runWorkflow: async () => { calls += 1; return { success: true, runId: 'workflow-1', aiMsgId: 'ai-1' }; },
    });
    const accepted = await first.startRun({ runId: 'run-1', workspaceId: 'w1', thread: 'chat', idempotencyKey: 'restart-run' });
    await first.waitForRun('run-1');
    const restarted = createRunRegistry({
      db, eventBus: createEventBus(),
      runWorkflow: async () => { calls += 1; return { success: true, runId: 'workflow-2', aiMsgId: 'ai-2' }; },
    });
    expect(await restarted.startRun({ runId: 'run-2', workspaceId: 'w1', thread: 'chat', idempotencyKey: 'restart-run' })).toEqual(accepted);
    expect(calls).toBe(1);
    expect(restarted.getRun('run-1').snapshot).toMatchObject({ messageId: 'ai-1', state: 'complete' });
  });

  test('captures the workflow run ID from events and preserves it after restart', async () => {
    const runs = createRunRegistry({
      db, eventBus: createEventBus(),
      runWorkflow: async input => {
        input.webContents.send('workflow-progress', { runId: 'workflow-actual', step: 2 });
        return { success: true, aiMsgId: 'ai-actual' };
      },
    });
    await runs.startRun({ runId: 'run-1', workspaceId: 'w1', thread: 'chat' });
    await runs.waitForRun('run-1');
    expect(runs.getRun('run-1').workflowRunId).toBe('workflow-actual');
    const restarted = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow: async () => ({}) });
    expect(restarted.getRun('run-1').snapshot.workflowRunId).toBe('workflow-actual');
  });

  test('flushes debounced token snapshots for shutdown recovery', async () => {
    let finish;
    const runs = createRunRegistry({
      db, eventBus: createEventBus(), runWorkflow: () => new Promise(resolve => { finish = resolve; }),
    });
    await runs.startRun({ runId: 'run-flush', workspaceId: 'w1', thread: 'chat' });
    runs.appendToken('run-flush', { contentDelta: 'latest-token' });
    const changes = () => db.prepare('SELECT total_changes() AS count').get().count;
    const before = changes();
    expect(runs.getRun('run-flush').snapshot.content).toBe('latest-token');
    expect(runs.getRun('missing')).toBeNull();
    expect(changes()).toBe(before);
    runs.flush();
    const restarted = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow: async () => ({}) });
    expect(restarted.getRun('run-flush').snapshot.content).toBe('latest-token');
    finish({ success: true });
    await runs.waitForRun('run-flush');
  });

  test('keeps idempotency and run snapshot retention aligned', async () => {
    const runs = createRunRegistry({
      db, eventBus: createEventBus(),
      runWorkflow: async input => ({ success: true, runId: `workflow-${input.runId || 'run'}`, aiMsgId: `ai-${input.runId || 'run'}` }),
    });
    for (let index = 0; index <= 50; index += 1) {
      const runId = `run-${index}`;
      await runs.startRun({ runId, workspaceId: 'w1', thread: 'chat', idempotencyKey: `key-${index}` });
      await runs.waitForRun(runId);
    }
    const savedRuns = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'companion.runs'").get().value);
    const savedIdempotency = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'companion.runIdempotency'").get().value);
    expect(savedRuns.length).toBeLessThanOrEqual(50);
    expect(Object.keys(savedIdempotency).length).toBeLessThanOrEqual(50);
    for (const record of Object.values(savedIdempotency)) {
      expect(savedRuns.some(row => row.snapshot.runId === record.response.runId)).toBe(true);
    }
    const restarted = createRunRegistry({ db, eventBus: createEventBus(), runWorkflow: async () => ({}) });
    expect(restarted.getRun('run-50')).toBeTruthy();
  });
});

describe('Narrative State status aggregation', () => {
  test('aggregates applicable, not-applicable, queued, and stalled passes', () => {
    expect(aggregateTurnStatus({ experienceMode: 'standard', generation: 'complete', scenePass: 'not_applicable', storyPass: 'not_applicable' }).allModelCallsComplete).toBe(true);
    expect(aggregateTurnStatus({ experienceMode: 'roleplay', generation: 'complete', scenePass: 'complete', storyPass: 'queued' }).allModelCallsComplete).toBe(false);
    expect(aggregateTurnStatus({ experienceMode: 'roleplay', generation: 'complete', scenePass: 'complete', storyPass: 'stalled' }).attentionRequired).toBe(true);
    expect(aggregateTurnStatus({ experienceMode: 'roleplay', generation: 'complete', scenePass: 'complete', storyPass: 'complete', pendingReviewCount: 2 }).reviewRequired).toBe(true);
    expect(aggregateTurnStatus({ generation: 'complete', scenePass: 'completed', storyPass: 'skipped' }).allModelCallsComplete).toBe(true);
    expect(aggregateTurnStatus({ generation: 'cancelled', scenePass: 'complete', storyPass: 'complete' }).allModelCallsComplete).toBe(true);
  });

  test('keeps missing Roleplay jobs pending instead of not applicable', () => {
    db.exec("CREATE TABLE workspace_experience_modes (workspace_id TEXT PRIMARY KEY, mode TEXT); INSERT INTO workspace_experience_modes VALUES ('w1', 'roleplay');");
    const runs = createRunRegistry({ eventBus: createEventBus(), runWorkflow: async () => ({}) });
    const status = createStatusService({ db, runRegistry: runs });
    const current = status.getWorkspaceStatus('w1');
    expect(current.scenePass).toBe('pending');
    expect(current.storyPass).toBe('pending');
    expect(current.allModelCallsComplete).toBe(false);
  });

  test('reports active runs and review state through the status service', async () => {
    const bus = createEventBus();
    let finish;
    const runs = createRunRegistry({ eventBus: bus, runWorkflow: () => new Promise(resolve => { finish = resolve; }) });
    const status = createStatusService({ db, runRegistry: runs });
    await runs.startRun({ runId: 'r1', workspaceId: 'w1', thread: 'roleplay' });
    const current = status.getWorkspaceStatus('w1');
    expect(current).toMatchObject({ workspaceId: 'w1', runId: 'r1', generation: 'generating' });
    finish({ success: true });
    await runs.waitForRun('r1');
  });

  test('does not reuse an older turn job when a run has a new origin', async () => {
    db.exec(`
      CREATE TABLE workspace_experience_modes (workspace_id TEXT PRIMARY KEY, mode TEXT);
      INSERT INTO workspace_experience_modes VALUES ('w1', 'roleplay');
      CREATE TABLE roleplay_message_frames (workspace_id TEXT, origin_id TEXT, created_at INTEGER);
      INSERT INTO roleplay_message_frames VALUES ('w1', 'old-origin', 1);
      CREATE TABLE narrative_state_jobs (workspace_id TEXT, origin_id TEXT, status TEXT, attempts INTEGER);
      INSERT INTO narrative_state_jobs VALUES ('w1', 'old-origin', 'complete', 1);
      CREATE TABLE narrative_story_jobs (workspace_id TEXT, origin_id TEXT, status TEXT, attempts INTEGER);
      INSERT INTO narrative_story_jobs VALUES ('w1', 'old-origin', 'complete', 1);
    `);
    const runs = createRunRegistry({ eventBus: createEventBus(), runWorkflow: async () => ({ success: true, originId: 'new-origin' }) });
    const status = createStatusService({ db, runRegistry: runs });
    const accepted = await runs.startRun({ runId: 'r-new', workspaceId: 'w1', thread: 'roleplay' });
    await runs.waitForRun(accepted.runId);
    const current = status.getWorkspaceStatus('w1');
    expect(current.originId).toBe('new-origin');
    expect(current.scenePass).toBe('pending');
    expect(current.storyPass).toBe('pending');
    expect(current.allModelCallsComplete).toBe(false);
  });

  test('selects the latest run and origin for the requested thread', async () => {
    const runs = createRunRegistry({
      eventBus: createEventBus(),
      runWorkflow: async input => ({ success: true, aiMsgId: `msg-${input.thread}` }),
    });
    const status = createStatusService({ db, runRegistry: runs });
    await runs.startRun({ runId: 'chat-run', workspaceId: 'w1', thread: 'chat' });
    await runs.waitForRun('chat-run');
    await runs.startRun({ runId: 'roleplay-run', workspaceId: 'w1', thread: 'roleplay' });
    await runs.waitForRun('roleplay-run');
    expect(status.getWorkspaceStatus('w1', 'chat')).toMatchObject({
      runId: 'chat-run', thread: 'chat', originId: 'msg-chat',
    });
    expect(status.getWorkspaceStatus('w1', 'roleplay')).toMatchObject({
      runId: 'roleplay-run', thread: 'roleplay', originId: 'msg-roleplay',
    });
  });

  test('marks chat-beside-Roleplay narrative passes not applicable', async () => {
    db.exec(`
      CREATE TABLE workspace_experience_modes (workspace_id TEXT PRIMARY KEY, mode TEXT);
      INSERT INTO workspace_experience_modes VALUES ('w1', 'roleplay');
      CREATE TABLE narrative_state_jobs (workspace_id TEXT, origin_id TEXT, status TEXT, attempts INTEGER);
      INSERT INTO narrative_state_jobs VALUES ('w1', 'roleplay-origin', 'queued', 1);
      CREATE TABLE narrative_story_jobs (workspace_id TEXT, origin_id TEXT, status TEXT, attempts INTEGER);
      INSERT INTO narrative_story_jobs VALUES ('w1', 'roleplay-origin', 'queued', 1);
    `);
    const runs = createRunRegistry({
      eventBus: createEventBus(), runWorkflow: async () => ({ success: true, aiMsgId: 'chat-origin' }),
    });
    const status = createStatusService({ db, runRegistry: runs });
    await runs.startRun({ runId: 'chat-run', workspaceId: 'w1', thread: 'chat' });
    await runs.waitForRun('chat-run');
    expect(status.getWorkspaceStatus('w1', 'chat')).toMatchObject({
      scenePass: 'not_applicable', storyPass: 'not_applicable', allModelCallsComplete: true,
    });
  });

  test('marks narrative passes not applicable in standard workspaces', async () => {
    db.exec(`
      CREATE TABLE workspace_experience_modes (workspace_id TEXT PRIMARY KEY, mode TEXT);
      INSERT INTO workspace_experience_modes VALUES ('w1', 'standard');
      CREATE TABLE narrative_state_jobs (workspace_id TEXT, origin_id TEXT, status TEXT, attempts INTEGER);
      INSERT INTO narrative_state_jobs VALUES ('w1', 'roleplay-origin', 'queued', 1);
      CREATE TABLE narrative_story_jobs (workspace_id TEXT, origin_id TEXT, status TEXT, attempts INTEGER);
      INSERT INTO narrative_story_jobs VALUES ('w1', 'roleplay-origin', 'queued', 1);
    `);
    const runs = createRunRegistry({
      eventBus: createEventBus(), runWorkflow: async () => ({ success: true, aiMsgId: 'roleplay-origin' }),
    });
    const status = createStatusService({ db, runRegistry: runs });
    await runs.startRun({ runId: 'roleplay-run', workspaceId: 'w1', thread: 'roleplay' });
    await runs.waitForRun('roleplay-run');
    expect(status.getWorkspaceStatus('w1', 'roleplay')).toMatchObject({
      scenePass: 'not_applicable', storyPass: 'not_applicable', allModelCallsComplete: true,
    });
  });

  test('defaults missing mode storage to standard', async () => {
    const runs = createRunRegistry({
      eventBus: createEventBus(), runWorkflow: async () => ({ success: true, aiMsgId: 'origin' }),
    });
    const status = createStatusService({ db, runRegistry: runs });
    await runs.startRun({ runId: 'roleplay-run', workspaceId: 'w1', thread: 'roleplay' });
    await runs.waitForRun('roleplay-run');
    expect(status.getWorkspaceStatus('w1', 'roleplay')).toMatchObject({
      experienceMode: 'standard', scenePass: 'not_applicable', storyPass: 'not_applicable', allModelCallsComplete: true,
    });
  });
});
