const { validateRequest } = require('../../shared/companion/contracts');
const { readJsonSetting, writeJsonSetting } = require('./settings');

const SESSION_KEY = 'companion.activeSession';
const SESSION_IDEMPOTENCY_KEY = 'companion.sessionIdempotency';

function workspaceExists(db, workspaceId) {
  return Boolean(db.prepare('SELECT id FROM chats WHERE id = ?').get(workspaceId));
}

function createSessionStore(db, eventBus) {
  let current = readJsonSetting(db, SESSION_KEY, null);
  const savedIdempotency = readJsonSetting(db, SESSION_IDEMPOTENCY_KEY, {});
  const idempotency = new Map(savedIdempotency && typeof savedIdempotency === 'object'
    ? Object.entries(savedIdempotency).filter(([, value]) => value && typeof value.payload === 'string' && value.response)
    : []);
  const persistIdempotency = () => {
    const entries = [...idempotency.entries()].slice(-100);
    writeJsonSetting(db, SESSION_IDEMPOTENCY_KEY, Object.fromEntries(entries));
  };
  if (current && !workspaceExists(db, current.workspaceId)) {
    const missing = current;
    const revision = (missing.revision || 0) + 1;
    current = null;
    writeJsonSetting(db, SESSION_KEY, null);
    eventBus.publish({
      type: 'session.changed', workspaceId: missing.workspaceId, revision,
      data: { workspaceId: null, area: 'dashboard', thread: 'chat', revision, source: 'system' },
    });
  }

  function getSession() {
    return current ? { ...current } : null;
  }

  function setSession(input, source = 'unknown') {
    const validation = validateRequest('session', input);
    if (!validation.success) {
      return { error: { code: 'invalid_request', details: validation.errors } };
    }
    if (!workspaceExists(db, input.workspaceId)) {
      return { error: { code: 'invalid_workspace' } };
    }
    const key = input.idempotencyKey ? `${source}:${input.workspaceId}:${input.idempotencyKey}` : null;
    const payload = JSON.stringify({ workspaceId: input.workspaceId, area: input.area, thread: input.thread, expectedRevision: input.expectedRevision });
    if (key && idempotency.has(key)) {
      const existing = idempotency.get(key);
      if (existing.payload !== payload) return { error: { code: 'idempotency_conflict', message: 'Idempotency key was already used with a different session selection.', current } };
      return existing.response;
    }
    const currentRevision = current?.revision || 0;
    if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
      return { error: { code: 'session_conflict', current } };
    }
    const next = {
      workspaceId: input.workspaceId,
      area: input.area,
      thread: input.thread,
      revision: currentRevision + 1,
      updatedAt: new Date().toISOString(),
      source,
    };
    current = next;
    writeJsonSetting(db, SESSION_KEY, next);
    eventBus.publish({
      type: 'session.changed',
      workspaceId: next.workspaceId,
      revision: next.revision,
      data: next,
    });
    if (key) {
      idempotency.set(key, { payload, response: next });
      persistIdempotency();
    }
    return next;
  }

  return { getSession, setSession };
}

module.exports = { createSessionStore };
