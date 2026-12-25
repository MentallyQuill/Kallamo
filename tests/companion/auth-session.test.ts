// @ts-nocheck
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { openTestDatabase } from '../sqlite-test-database';

const require = createRequire(import.meta.url);
const { createAuthStore } = require('../../src/main/companion/auth.js');
const { createEventBus } = require('../../src/main/companion/event-bus.js');
const { createSessionStore } = require('../../src/main/companion/session-store.js');
const { createCompanionHub, rendererNotifications } = require('../../src/main/companion/hub.js');

let db;

beforeEach(() => {
  db = openTestDatabase(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT);
    INSERT INTO chats (id, title) VALUES ('w1', 'One'), ('w2', 'Two');
  `);
});

afterEach(() => db?.close());

describe('Companion pairing and devices', () => {
  test('throttles last-used writes per device while checking revocations immediately', () => {
    const auth = createAuthStore(db);
    const phone = auth.pair(auth.createPairingCode(), 'Phone');
    const tablet = auth.pair(auth.createPairingCode(), 'Tablet');
    const changes = () => db.prepare('SELECT total_changes() AS count').get().count;
    const before = changes();
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 25; i++) expect(auth.authorize(phone.token)?.deviceId).toBe(phone.deviceId);
      expect(changes() - before).toBe(1);
      auth.authorize(tablet.token);
      expect(changes() - before).toBe(2);
      vi.advanceTimersByTime(60_000);
      auth.authorize(phone.token);
      expect(changes() - before).toBe(3);
      createAuthStore(db).revokeDeviceById(phone.deviceId);
      expect(auth.authorize(phone.token)).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  test('pairs once, rotates, and revokes device tokens', () => {
    const auth = createAuthStore(db);
    auth.createPairingCode('old-code');
    auth.createPairingCode('123456');
    expect(auth.pair('old-code', 'Phone')).toBeNull();
    const first = auth.pair('123456', 'Phone');
    expect(auth.authorize(first.token).deviceId).toBe(first.deviceId);
    expect(auth.pair('123456', 'Duplicate')).toBeNull();

    const rotated = auth.rotateDevice(first.deviceId, first.token);
    expect(auth.authorize(first.token)).toBeNull();
    expect(auth.authorize(rotated.token).deviceId).toBe(first.deviceId);
    expect(auth.revokeDevice(first.deviceId, rotated.token)).toBe(true);
    expect(auth.authorize(rotated.token)).toBeNull();
  });

  test('persists only token hashes and restores devices after restart', () => {
    const auth = createAuthStore(db);
    auth.createPairingCode('123456');
    const paired = auth.pair('123456', 'Phone');
    const stored = db.prepare("SELECT value FROM settings WHERE key = 'companion.devices'").get();
    expect(stored.value).not.toContain(paired.token);
    expect(stored.value).toContain('tokenHash');
    expect(auth.listDevices()[0]).not.toHaveProperty('tokenHash');

    const restarted = createAuthStore(db);
    expect(restarted.authorize(paired.token).deviceId).toBe(paired.deviceId);
  });
});

describe('Companion shared session', () => {
  test('forwards companion domain events without duplicating desktop events', () => {
    const notifications = rendererNotifications({
      type: 'generation.completed', workspaceId: 'w1', runId: 'r1',
      data: { thread: 'roleplay', source: 'companion', messageId: 'm1' },
    });
    expect(notifications).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'companion:generation:changed', payload: expect.objectContaining({ state: 'complete', runId: 'r1' }) }),
      expect.objectContaining({ channel: 'roleplay-resource-changes', payload: { workspaceId: 'w1', changes: [] } }),
    ]));
    expect(rendererNotifications({
      type: 'generation.token', workspaceId: 'w1', runId: 'r1', data: { thread: 'chat', source: 'desktop' },
    })).toEqual([]);
    expect(rendererNotifications({
      type: 'scene.changed', workspaceId: 'w1', data: { source: 'companion', change: { id: 'c1' } },
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'roleplay-resource-changes', payload: { workspaceId: 'w1', changes: [{ id: 'c1' }] } }),
    ]));
    expect(rendererNotifications({
      type: 'generation.started', workspaceId: 'w1', runId: 'r1', data: { thread: 'chat', source: 'companion' },
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'companion:messages:changed', payload: expect.objectContaining({ workspaceId: 'w1', thread: 'chat' }) }),
    ]));
    expect(rendererNotifications({
      type: 'generation.progress', workspaceId: 'w1', runId: 'r1',
      data: { thread: 'roleplay', source: 'companion', step: 3, totalSteps: 7, profileName: 'Mara' },
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'companion:generation:changed', payload: expect.objectContaining({
        progress: { step: 3, totalSteps: 7, profileName: 'Mara' },
      }) }),
    ]));
    expect(rendererNotifications({
      type: 'workspace.changed', workspaceId: 'w1', data: { source: 'desktop', experienceMode: 'roleplay' },
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'companion:messages:changed', payload: expect.objectContaining({ enabled: true }) }),
      expect.objectContaining({ channel: 'roleplay-resource-changes' }),
    ]));
  });

  test('forwards desktop message mutations without forwarding desktop generation tokens', () => {
    const notifications = rendererNotifications({
      type: 'messages.changed', workspaceId: 'w1',
      data: { source: 'desktop', operation: 'delete', thread: 'roleplay', messageId: 'm1', revision: 4 },
    });
    expect(notifications).toEqual(expect.arrayContaining([
      expect.objectContaining({
        channel: 'companion:messages:changed',
        payload: expect.objectContaining({ workspaceId: 'w1', operation: 'delete', revision: 4 }),
      }),
    ]));
    expect(rendererNotifications({
      type: 'generation.token', workspaceId: 'w1', data: { source: 'desktop', thread: 'chat' },
    })).toEqual([]);
  });

  test('rejects stale session revisions with the current snapshot', () => {
    const bus = createEventBus();
    const sessions = createSessionStore(db, bus);
    const first = sessions.setSession({ workspaceId: 'w1', area: 'chat', thread: 'chat' }, 'desktop');
    expect(first.revision).toBe(1);

    const conflict = sessions.setSession({
      workspaceId: 'w2', area: 'chat', thread: 'chat', expectedRevision: 0,
    }, 'phone');
    expect(conflict).toMatchObject({ error: { code: 'session_conflict' } });
    expect(sessions.getSession().workspaceId).toBe('w1');

    const next = sessions.setSession({ workspaceId: 'w2', area: 'roleplay', thread: 'roleplay' }, 'phone');
    expect(next).toMatchObject({ workspaceId: 'w2', revision: 2, source: 'phone' });
  });

  test('publishes session changes and restores the saved session', () => {
    const bus = createEventBus();
    const events = [];
    bus.subscribe(event => events.push(event));
    const sessions = createSessionStore(db, bus);
    sessions.setSession({ workspaceId: 'w1', area: 'roleplay', thread: 'roleplay' }, 'desktop');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'session.changed', workspaceId: 'w1' });

    const restarted = createSessionStore(db, createEventBus());
    expect(restarted.getSession()).toMatchObject({ workspaceId: 'w1', area: 'roleplay' });
  });

  test('rejects unknown workspaces and invalid areas', () => {
    const sessions = createSessionStore(db, createEventBus());
    expect(sessions.setSession({ workspaceId: 'missing', area: 'chat', thread: 'chat' }, 'phone'))
      .toMatchObject({ error: { code: 'invalid_workspace' } });
    expect(sessions.setSession({ workspaceId: 'w1', area: 'unknown', thread: 'chat' }, 'phone'))
      .toMatchObject({ error: { code: 'invalid_request' } });
  });

  test('rolls the event epoch on disable and rebinds active runs', async () => {
    const hub = createCompanionHub(db);
    const previousEpoch = hub.eventBus.epoch;
    let rebound = null;
    const runs = { setEventBus: bus => { rebound = bus; } };
    hub.bridge = { close: async () => {}, runs, status: {} };
    await hub.setEnabled(false);
    expect(hub.eventBus.epoch).not.toBe(previousEpoch);
    expect(rebound).toBe(hub.eventBus);
    expect(hub.bridge).toBeNull();
  });

  test('deduplicates session commands and detects payload conflicts', () => {
    const sessions = createSessionStore(db, createEventBus());
    const input = { workspaceId: 'w1', area: 'chat', thread: 'chat', idempotencyKey: 'select-1' };
    const first = sessions.setSession(input, 'phone');
    expect(sessions.setSession(input, 'phone')).toEqual(first);
    expect(sessions.setSession({ ...input, area: 'roleplay', thread: 'roleplay' }, 'phone'))
      .toMatchObject({ error: { code: 'idempotency_conflict' } });
  });

  test('restores session idempotency after a bridge restart', () => {
    const input = { workspaceId: 'w1', area: 'chat', thread: 'chat', idempotencyKey: 'persistent-select' };
    const first = createSessionStore(db, createEventBus()).setSession(input, 'phone');
    const restarted = createSessionStore(db, createEventBus());
    expect(restarted.setSession(input, 'phone')).toEqual(first);
  });
});
