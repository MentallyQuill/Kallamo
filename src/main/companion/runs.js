const { randomUUID } = require('crypto');
const { normalizeThread } = require('../features/chat/threads');
const { normalizeAlternatives } = require('../features/chat/message-commands');

const CONTENT_LIMIT = 64 * 1024;
const REASONING_LIMIT = 16 * 1024;
const RETENTION_LIMIT = 50;

function hasTable(db, name) {
  return Boolean(db && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function resultForStorage(result) {
  if (!result || typeof result !== 'object') return result || null;
  return {
    success: result.success, error: result.error, errorCode: result.errorCode,
    runId: result.runId || result.id || null, aiMsgId: result.aiMsgId || null,
    cancelled: Boolean(result.cancelled),
  };
}

function boundedAppend(current, delta, limit) {
  const next = `${current || ''}${delta || ''}`;
  if (next.length * 3 <= limit || Buffer.byteLength(next, 'utf8') <= limit) return { value: next, truncated: false };
  const bytes = Buffer.from(next, 'utf8');
  let start = bytes.length - limit;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return { value: bytes.toString('utf8', start), truncated: true };
}

function progressOf(payload = {}) {
  const counter = value => typeof value === 'number' && Number.isFinite(value)
    ? value
    : typeof value === 'string' ? value.slice(0, 100) : undefined;
  return {
    ...(counter(payload.step) !== undefined ? { step: counter(payload.step) } : {}),
    ...(counter(payload.totalSteps) !== undefined ? { totalSteps: counter(payload.totalSteps) } : {}),
    ...(payload.profileName ? { profileName: String(payload.profileName).slice(0, 200) } : {}),
    ...(payload.status ? { status: String(payload.status).slice(0, 500) } : {}),
  };
}

function errorOf(payload = {}) {
  return {
    message: String(payload.message || payload.errorMessage || payload.error || 'Generation failed.').slice(0, 2000),
    ...(payload.code ? { code: String(payload.code).slice(0, 200) } : {}),
    ...(typeof payload.step === 'number' && Number.isFinite(payload.step) ? { step: payload.step }
      : typeof payload.step === 'string' ? { step: payload.step.slice(0, 100) } : {}),
    ...(payload.profileName ? { profileName: String(payload.profileName).slice(0, 200) } : {}),
  };
}

function messageOf(message) {
  if (!message || typeof message !== 'object') return null;
  const content = typeof message.content === 'string' ? boundedAppend('', message.content, CONTENT_LIMIT) : null;
  return {
    id: message.id || null, thread: message.thread || null, role: message.role || null,
    content: content?.value || '', snapshotTruncated: Boolean(content?.truncated),
    aiName: message.aiName || null, aiColor: message.aiColor || null,
    alternatives: normalizeAlternatives(message.alternatives),
    debugNotice: message.debugNotice || '',
  };
}

function createRunRegistry({ eventBus, runWorkflow, cancelGeneration, cancelGenerationFor, getActiveGeneration, db = null } = {}) {
  const runs = new Map();
  const idempotencySetting = 'companion.runIdempotency';
  const runsSetting = 'companion.runs';
  const hasSettings = () => {
    try { return hasTable(db, 'settings'); } catch { return false; }
  };
  const savedIdempotency = hasSettings() ? require('./settings').readJsonSetting(db, idempotencySetting, {}) : {};
  const idempotency = new Map(savedIdempotency && typeof savedIdempotency === 'object'
    ? Object.entries(savedIdempotency).filter(([, value]) => value && typeof value.payload === 'string' && value.response)
    : []);
  const savedRuns = hasSettings() ? require('./settings').readJsonSetting(db, runsSetting, []) : [];
  for (const record of Array.isArray(savedRuns) ? savedRuns : []) {
    if (!record?.snapshot?.runId) continue;
    const run = { ...record.snapshot, result: record.result || null };
    if (run.state === 'generating') {
      run.state = 'failed';
      run.error = { message: 'Generation was interrupted by an application restart.', code: 'generation_interrupted' };
      run.result = { success: false, error: run.error.message, errorCode: run.error.code };
    }
    run.completion = Promise.resolve(run.result || { success: run.state === 'complete' });
    runs.set(run.runId, run);
  }
  let activeRunId = null;
  let persistTimer = null;
  evictRuns();
  evictIdempotency();
  if (savedRuns.length) persistRuns();
  function persistRuns() {
    if (!hasSettings()) return;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    evictRuns();
    evictIdempotency();
    writePersistence();
  }
  function evictRuns() {
    while (runs.size > RETENTION_LIMIT) {
      const entry = [...runs.entries()].find(([, run]) => run.state !== 'generating') || runs.entries().next().value;
      if (!entry) break;
      const [runId] = entry;
      runs.delete(runId);
      for (const [key, value] of idempotency) if (value.response?.runId === runId) idempotency.delete(key);
    }
  }
  function evictIdempotency() {
    while (idempotency.size > RETENTION_LIMIT) {
      const [key, value] = idempotency.entries().next().value;
      idempotency.delete(key);
      const runId = value.response?.runId;
      if (runId) runs.delete(runId);
    }
  }
  function writePersistence() {
    if (!hasSettings()) return;
    try {
      const write = () => {
        require('./settings').writeJsonSetting(db, idempotencySetting, Object.fromEntries(idempotency));
        const records = [...runs.values()].map(run => ({
          snapshot: snapshot(run), result: resultForStorage(run.result),
        }));
        require('./settings').writeJsonSetting(db, runsSetting, records);
      };
      if (typeof db.transaction === 'function') db.transaction(write)();
      else write();
    } catch (error) {
      // Persistence is best-effort during streaming. A settings failure must
      // not reject an already accepted run or trigger user-turn rollback.
      console.warn('[Companion] Could not persist run state:', error.message);
    }
  }
  function schedulePersistRuns() {
    // Checkpoint a continuous stream at most once per second. Terminal
    // events and shutdown still flush immediately.
    if (persistTimer || !hasSettings()) return;
    persistTimer = setTimeout(() => { persistTimer = null; persistRuns(); }, 1000);
    persistTimer.unref?.();
  }
  function flushPersists() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    persistRuns();
  }
  function publish(type, run, data = {}) {
    eventBus.publish({
      type, workspaceId: run.workspaceId, runId: run.runId,
      data: { ...data, thread: run.thread, source: run.source },
    });
    if (['generation.started', 'generation.completed', 'generation.failed', 'generation.cancelled', 'run.error'].includes(type)) persistRuns();
    else schedulePersistRuns();
  }

  function snapshot(run) {
    return {
      runId: run.runId, workspaceId: run.workspaceId, thread: run.thread,
      state: run.state, content: run.content, reasoning: run.reasoning,
      progress: run.progress, error: run.error,
      snapshotTruncated: run.snapshotTruncated,
      workflowRunId: run.workflowRunId || null,
      originId: run.originId || null,
      messageId: run.messageId || null,
      source: run.source || 'companion',
    };
  }

  function getRun(runId) {
    const run = runs.get(runId);
    if (!run) return null;
    const current = snapshot(run);
    return { ...current, snapshot: current };
  }

  function getActiveRun(workspaceId, thread = null) {
    const run = activeRunId ? runs.get(activeRunId) : null;
    return run && run.workspaceId === workspaceId && run.state === 'generating' && (!thread || run.thread === thread) ? run : null;
  }

  function getLatestRun(workspaceId, thread = null) {
    let latest = null;
    for (const run of runs.values()) {
      if (run.workspaceId === workspaceId && (!thread || run.thread === thread)) latest = run;
    }
    return latest;
  }

  function appendToken(runId, payload = {}) {
    const run = runs.get(runId);
    if (!run || run.state === 'cancelled' || run.state === 'failed') return null;
    const content = boundedAppend(run.content, payload.contentDelta, CONTENT_LIMIT);
    const reasoning = boundedAppend(run.reasoning, payload.reasoningDelta, REASONING_LIMIT);
    run.content = content.value;
    run.reasoning = reasoning.value;
    run.snapshotTruncated ||= content.truncated || reasoning.truncated;
    const nextProgress = progressOf(payload);
    if (Object.keys(nextProgress).length) run.progress = { ...(run.progress || {}), ...nextProgress };
    publish('generation.token', run, {
      ...nextProgress,
      contentDelta: boundedAppend('', payload.contentDelta, CONTENT_LIMIT).value,
      reasoningDelta: boundedAppend('', payload.reasoningDelta, REASONING_LIMIT).value,
    });
    return snapshot(run);
  }

  function handleWorkflowEvent(run, channel, payload = {}) {
    if (payload.runId) run.workflowRunId = payload.runId;
    if (channel === 'workflow-progress') {
      if (run.state !== 'generating') return;
      run.progress = progressOf(payload);
      publish('generation.progress', run, run.progress);
    } else if (channel === 'stream:token') {
      appendToken(run.runId, payload);
    } else if (channel === 'workflow-error') {
      if (run.state === 'cancelled' || run.state === 'complete') return;
      run.state = 'failed';
      run.error = errorOf(payload);
      publish('generation.failed', run, run.error);
      publish('run.error', run, run.error);
    } else if (channel === 'workflow-context-overflow') {
      publish('run.overflow', run, { ...progressOf(payload), outputTruncated: true });
    } else if (channel === 'narrative-state-status') {
      publish('narrative.status', run, { workspaceId: run.workspaceId, processing: Boolean(payload.processing) });
    } else if (channel === 'roleplay-resource-changes') {
      publish('changes.changed', run, {
        changes: (Array.isArray(payload.changes) ? payload.changes : []).map(change => ({
          id: change?.id || change?.change_id, kind: change?.kind, status: change?.status,
          source: change?.source, provenanceId: change?.provenanceId || change?.provenance_id,
        })),
      });
    } else if (channel === 'message-debug-notice' || channel === 'trigger-auto-summarize') {
      publish('messages.changed', run, { workspaceId: run.workspaceId, messageId: payload.messageId || null });
    }
  }

  async function startRun(input) {
    const thread = normalizeThread(input.thread);
    const key = input.idempotencyKey ? `${input.workspaceId}:${input.idempotencyKey}` : null;
    const payload = JSON.stringify({
      workspaceId: input.workspaceId, thread, messageContent: input.messageContent || input.content,
      targetId: input.targetId, historyEdit: input.historyEdit, regenerateMessageId: input.regenerateMessageId,
      attachedFiles: input.attachedFiles || [],
    });
    if (key && idempotency.has(key)) {
      const existing = idempotency.get(key);
      if (existing.payload !== payload) return { error: { code: 'idempotency_conflict', message: 'Idempotency key was already used with a different payload.', retryable: false } };
      const runId = existing.response?.runId;
      if (!runId || !runs.has(runId)) {
        idempotency.delete(key);
        persistRuns();
      } else {
        return existing.response;
      }
    }
    if (activeRunId && runs.get(activeRunId)?.state === 'generating') {
      return { error: { code: 'generation_in_progress', message: 'A generation is already running.', retryable: false } };
    }
    if (typeof getActiveGeneration === 'function' && getActiveGeneration()) {
      return { error: { code: 'generation_in_progress', message: 'A desktop generation is already running.', retryable: false } };
    }
    const runId = input.runId || randomUUID();
    const run = {
      runId, workspaceId: input.workspaceId, thread,
      state: 'generating', content: '', reasoning: '', progress: null,
      error: null, snapshotTruncated: false, workflowRunId: null, originId: input.originId || null,
      messageId: null, source: input.webContents ? 'desktop' : 'companion',
    };
    runs.set(runId, run);
    activeRunId = runId;
    const sink = {
      send: (channel, payload) => {
        handleWorkflowEvent(run, channel, payload);
        if (input.webContents && !input.webContents.isDestroyed?.()) input.webContents.send(channel, payload);
      },
      isDestroyed: () => run.state === 'cancelled' || Boolean(input.webContents?.isDestroyed?.()),
    };
    publish('generation.started', run, { thread: run.thread });
    const completion = (async () => {
      try {
        if (typeof runWorkflow !== 'function') throw new Error('Workflow runner is unavailable.');
        const result = await runWorkflow({
          chatId: run.workspaceId, thread: run.thread,
          messageContent: input.messageContent || input.content,
          targetId: input.targetId, attachedFiles: input.attachedFiles || [],
          historyEdit: input.historyEdit || null,
          regenerateMessageId: input.regenerateMessageId || null,
          webContents: sink,
        });
        if (run.state === 'cancelled' && (result?.success !== true || result?.cancelled)) {
          run.result = { success: false, error: 'Generation cancelled.', errorCode: 'cancelled', cancelled: true };
          persistRuns();
          return run.result;
        }
        if (run.state === 'cancelled') run.state = 'complete';
        run.result = result;
        run.workflowRunId = result?.runId || result?.id || run.workflowRunId || null;
        run.originId = result?.originId || result?.turnId || result?.frame?.originId || result?.aiMessage?.originId || result?.aiMsgId || run.originId || null;
        run.messageId = result?.aiMsgId || result?.aiMessage?.id || result?.message?.id || run.messageId || null;
        if (run.state !== 'cancelled') {
          if (result?.cancelled) {
            run.state = 'cancelled';
            publish('generation.cancelled', run, {});
          } else if (result?.success === false) {
            run.state = 'failed';
            run.error = errorOf({ message: result.error, code: result.errorCode });
            publish('generation.failed', run, run.error);
          } else {
            run.state = 'complete';
            const finalContent = result?.aiMessage?.content || result?.message?.content || result?.content;
            if (typeof finalContent === 'string') {
              const bounded = boundedAppend('', finalContent, CONTENT_LIMIT);
              run.content = bounded.value;
              run.snapshotTruncated ||= bounded.truncated;
            }
            await input.onComplete?.(result, run);
            const storedFinalMessage = run.messageId && hasTable(db, 'messages')
              ? db.prepare('SELECT * FROM messages WHERE id = ? AND chatId = ?').get(run.messageId, run.workspaceId)
              : null;
            const finalMessage = storedFinalMessage || result?.aiMessage || result?.message || (run.messageId ? {
              id: run.messageId, thread: run.thread, role: 'ai', content: finalContent || '',
            } : null);
            publish('generation.completed', run, { message: messageOf(finalMessage), messageId: run.messageId });
          }
        }
        return result;
      } catch (error) {
        if (run.state === 'cancelled') {
          run.result = { success: false, error: 'Generation cancelled.', errorCode: 'cancelled', cancelled: true };
          persistRuns();
          return run.result;
        }
        run.result = { success: false, error: error.message, errorCode: error.code || 'generation_failed' };
        if (run.state !== 'cancelled') {
          run.state = 'failed';
          run.error = errorOf({ message: error.message, code: error.code || 'generation_failed' });
          publish('generation.failed', run, run.error);
          publish('run.error', run, run.error);
        }
        return { success: false, error: error.message };
      } finally {
        if (activeRunId === runId) activeRunId = null;
      }
    })();
    run.completion = completion;
    const response = { runId, workspaceId: run.workspaceId, thread: run.thread, statusUrl: `/api/v1/runs/${runId}` };
    if (key) idempotency.set(key, { payload, response });
    persistRuns();
    return response;
  }

  function rollbackDesktopUserTurn(input) {
    if (!input.userMessageId || !hasTable(db, 'messages')) return;
    db.prepare("DELETE FROM messages WHERE id = ? AND chatId = ? AND thread = ? AND role = 'user'")
      .run(input.userMessageId, input.workspaceId, normalizeThread(input.thread));
  }

  async function startDesktopRun(input) {
    let accepted;
    try {
      accepted = await startRun({ ...input, webContents: input.webContents });
    } catch (error) {
      rollbackDesktopUserTurn(input);
      throw error;
    }
    if (accepted.error) {
      rollbackDesktopUserTurn(input);
      return { success: false, error: accepted.error.message || accepted.error.code, errorCode: accepted.error.code };
    }
    return await waitForRun(accepted.runId);
  }

  async function waitForRun(runId) {
    const run = runs.get(runId);
    const result = run?.completion ? await run.completion : null;
    flushPersists();
    return result;
  }

  async function cancelRun(runId) {
    const run = runs.get(runId);
    if (!run) return null;
    if (run.state !== 'generating') return snapshot(run);
    if (typeof cancelGenerationFor === 'function') cancelGenerationFor(run.workspaceId, run.thread);
    else if (typeof cancelGeneration === 'function') cancelGeneration();
    run.state = 'cancelled';
    run.result = { success: false, error: 'Generation cancelled.', errorCode: 'cancelled', cancelled: true };
    publish('generation.cancelled', run, {});
    return snapshot(run);
  }

  function setEventBus(nextEventBus) {
    if (nextEventBus) eventBus = nextEventBus;
    flushPersists();
  }

  return { startRun, startDesktopRun, appendToken, cancelRun, getRun, getActiveRun, getLatestRun, waitForRun, setEventBus, flush: flushPersists };
}

module.exports = { createRunRegistry };
