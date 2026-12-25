const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');

const { readJsonSetting, writeJsonSetting } = require('../../companion/settings.js');
const {
  moveMessagesToThread,
  planThreadMove,
  setMessagesExcluded,
  syncSummarizedIndex: syncArchiveIndex,
} = require('./archive-store.js');
const { saveMessage } = require('./message-pages.js');
const { normalizeThread } = require('./threads.js');
const { expandStoryMove } = require('./thread-move.js');

const IDEMPOTENCY_SETTING = 'companion.messageCommandIdempotency';
const IDEMPOTENCY_LIMIT = 50;

function revisionKey(workspaceId) {
  return `companion.messageRevision:${workspaceId}`;
}

function hasTable(db, table) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  } catch {
    return false;
  }
}

function currentMessageRevision(db, workspaceId) {
  if (!hasTable(db, 'settings')) return 0;
  return Number(readJsonSetting(db, revisionKey(workspaceId), 0)) || 0;
}

function nextMessageRevision(db, workspaceId) {
  const revision = currentMessageRevision(db, workspaceId) + 1;
  if (hasTable(db, 'settings')) writeJsonSetting(db, revisionKey(workspaceId), revision);
  return revision;
}

function publishMessageChange(eventBus, {
  workspaceId,
  source,
  operation,
  thread = null,
  messageId = null,
  messageIds = [],
  previousThread = null,
  fromThread = null,
  toThread = null,
  takenBack = 0,
  previousMessageId = null,
  alternatives = null,
  revision,
  ...metadata
}) {
  eventBus?.publish?.({
    type: 'messages.changed',
    workspaceId,
    data: {
      source,
      operation,
      thread,
      messageId,
      messageIds: [...messageIds],
      previousThread,
      fromThread,
      toThread,
      takenBack,
      previousMessageId,
      ...(alternatives ? { alternatives } : {}),
      revision,
      ...metadata,
    },
  });
}

function stableStringify(value) {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function normalizeAlternatives(raw) {
  const parsed = parseJson(raw, {});
  if (Array.isArray(parsed)) return { activeIndex: 0, list: parsed };
  if (parsed && Array.isArray(parsed.list)) {
    const activeIndex = Number.isInteger(parsed.activeIndex) && parsed.activeIndex >= 0 && parsed.activeIndex < parsed.list.length
      ? parsed.activeIndex
      : 0;
    return { activeIndex, list: parsed.list };
  }
  return { activeIndex: 0, list: [] };
}

function messageIds(value) {
  return [...new Set((Array.isArray(value) ? value : [value]).filter(id => typeof id === 'string' && id.length > 0))];
}

function notFound(messageId) {
  const error = new Error(`Message not found: ${messageId}.`);
  error.code = 'not_found';
  error.status = 404;
  return error;
}

function invalid(message, code = 'invalid_request') {
  const error = new Error(message);
  error.code = code;
  error.status = 400;
  return error;
}

function createMessageCommands({
  db,
  eventBus,
  getNarrativeEntitySystem = () => {
    const { NarrativeEntitySystem } = require('../../../../dist-main/main/features/narrative/narrative-entities');
    return new NarrativeEntitySystem(db);
  },
  purgeDeadTurns = (...args) => require('../narrative/turn-ownership.js').purgeDeadTurns(...args),
  syncSummarizedIndex = syncArchiveIndex,
  splitMixedSummary = input => require('../../workflow-runner.js').splitMixedSummary(input),
  cancelGenerationFor = (...args) => require('../../workflow-runner.js').cancelGenerationFor(...args),
  deferNarrativeStateTurn = (...args) => require('../../workflow-runner.js').deferNarrativeStateTurn(...args),
  deleteChunksFromDb = null,
  deleteAttachedFiles = null,
  chatsDir = null,
}) {
  const idempotency = new Map();
  const inFlight = new Map();
  if (hasTable(db, 'settings')) {
    const saved = readJsonSetting(db, IDEMPOTENCY_SETTING, {});
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [key, value] of Object.entries(saved)) {
        if (value && typeof value.payload === 'string' && value.response) idempotency.set(key, value);
      }
    }
  }
  while (idempotency.size > IDEMPOTENCY_LIMIT) idempotency.delete(idempotency.keys().next().value);

  function persistIdempotency() {
    if (!hasTable(db, 'settings')) return;
    while (idempotency.size > IDEMPOTENCY_LIMIT) idempotency.delete(idempotency.keys().next().value);
    writeJsonSetting(db, IDEMPOTENCY_SETTING, Object.fromEntries(idempotency));
  }

  function idempotencyKeyFor(workspaceId, key) {
    return `${workspaceId}:${key}`;
  }

  function idempotencyConflict() {
    const error = new Error('Idempotency key was already used with a different message command.');
    error.code = 'idempotency_conflict';
    error.status = 409;
    return error;
  }

  // The retry lookup deliberately happens before loading the target row. The
  // original target may already have been deleted by the first attempt.
  function withIdempotency({ workspaceId, idempotencyKey, operation, payload, execute }) {
    if (!idempotencyKey) return execute();
    const key = idempotencyKeyFor(workspaceId, idempotencyKey);
    const fingerprint = stableStringify({ operation, ...payload });
    const pendingEntry = inFlight.get(key);
    if (pendingEntry) {
      if (pendingEntry.payload !== fingerprint) throw idempotencyConflict();
      return pendingEntry.promise;
    }
    const previous = idempotency.get(key);
    if (previous) {
      if (previous.payload !== fingerprint) throw idempotencyConflict();
      return previous.response;
    }
    const remember = response => {
      idempotency.set(key, { payload: fingerprint, response });
      persistIdempotency();
      return response;
    };
    try {
      const response = execute();
      if (response && typeof response.then === 'function') {
        const pending = Promise.resolve(response).then(result => {
          inFlight.delete(key);
          return remember(result);
        }, error => {
          inFlight.delete(key);
          throw error;
        });
        inFlight.set(key, { payload: fingerprint, promise: pending });
        return pending;
      }
      return remember(response);
    } catch (error) {
      inFlight.delete(key);
      throw error;
    }
  }

  function assertRevision(workspaceId, expectedRevision, affectedIds = []) {
    if (expectedRevision === undefined || expectedRevision === null) return;
    const current = currentMessageRevision(db, workspaceId);
    if (current !== expectedRevision) {
      const error = new Error('The message history changed while this command was being prepared.');
      error.code = 'message_conflict';
      error.status = 409;
      error.current = { revision: current, messageIds: affectedIds };
      error.messageIds = affectedIds;
      error.details = { current: error.current };
      throw error;
    }
  }

  function getMessage(workspaceId, messageId) {
    const message = db.prepare('SELECT * FROM messages WHERE id = ? AND chatId = ?').get(messageId, workspaceId);
    if (!message) throw notFound(messageId);
    return message;
  }

  function getMessages(workspaceId, ids) {
    const unique = messageIds(ids);
    if (!unique.length) throw invalid('At least one message id is required.');
    const placeholders = unique.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM messages WHERE chatId = ? AND id IN (${placeholders})`).all(workspaceId, ...unique);
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const id of unique) if (!byId.has(id)) throw notFound(id);
    return unique.map(id => byId.get(id));
  }

  function invalidateOrigin(workspaceId, messageId) {
    getNarrativeEntitySystem?.()?.invalidateOrigin?.(workspaceId, messageId, 'deleted');
  }

  function removeFrame(workspaceId, messageId) {
    if (!hasTable(db, 'roleplay_message_frames')) return;
    db.prepare('DELETE FROM roleplay_message_frames WHERE workspace_id = ? AND origin_id = ?').run(workspaceId, messageId);
  }

  function removeAiMessage(workspaceId, message) {
    if (message.role !== 'ai') return;
    invalidateOrigin(workspaceId, message.id);
    removeFrame(workspaceId, message.id);
  }

  function cancelLatestUserGeneration(workspaceId, thread, ids) {
    const latestUser = db.prepare("SELECT id FROM messages WHERE chatId = ? AND thread = ? AND role = 'user' ORDER BY createdAt DESC, id DESC LIMIT 1")
      .get(workspaceId, thread);
    if (latestUser && (!ids || ids.includes(latestUser.id))) cancelGenerationFor(workspaceId, thread);
  }

  function attachmentName(file) {
    if (typeof file === 'string') return file.split(/[\\/]/).pop();
    return file?.name || file?.path || file?.internalPath || file?.filePath
      ? String(file.name || file.path || file.internalPath || file.filePath).split(/[\\/]/).pop()
      : null;
  }

  function deleteAttachedFilesFromMemory(message) {
    if (deleteAttachedFiles) return deleteAttachedFiles(message);
    const files = parseJson(message.attachedFiles, []);
    if (!Array.isArray(files) || !files.length) return;
    const deleteChunks = deleteChunksFromDb || (() => {
      try { return require('../../rag-service.js').deleteChunksFromDb; } catch { return null; }
    })();
    const base = chatsDir || path.join(require('../../database/data-dir.js').dataDirectory(), 'ChatHistory');
    const chat = hasTable(db, 'chats')
      ? db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(message.chatId)
      : null;
    let knowledgeFiles = parseJson(chat?.knowledgeFiles, []);
    if (!Array.isArray(knowledgeFiles)) knowledgeFiles = [];
    for (const file of files) {
      const name = attachmentName(file);
      if (!name) continue;
      try { deleteChunks?.(message.chatId, 'chat_kb', name); } catch { /* attachment cleanup is best effort */ }
      for (const folder of ['KnowledgeBase', 'Files', 'Media']) {
        const filePath = path.join(base, message.chatId, folder, path.basename(name));
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* keep going for other folders */ }
      }
      knowledgeFiles = knowledgeFiles.filter(entry => (typeof entry === 'string' ? entry : entry?.name) !== name);
    }
    if (chat && hasTable(db, 'chats')) {
      try { db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(knowledgeFiles), message.chatId); } catch { /* legacy schema */ }
    }
  }

  function syncIndex(workspaceId) {
    syncSummarizedIndex?.(db, workspaceId);
  }

  function deleteMessage(input) {
    const { workspaceId, messageId, deleteAttachedFilesFromMemory: removeFiles = false, source = 'companion', expectedRevision, idempotencyKey } = input;
    return withIdempotency({
      workspaceId,
      idempotencyKey,
      operation: 'delete',
      payload: { messageId, deleteAttachedFilesFromMemory: Boolean(removeFiles) },
      execute: () => {
        const message = getMessage(workspaceId, messageId);
        assertRevision(workspaceId, expectedRevision, [messageId]);
        let revision;
        db.transaction(() => {
          if (message.role === 'user') cancelLatestUserGeneration(workspaceId, message.thread, [messageId]);
          if (removeFiles) deleteAttachedFilesFromMemory(message);
          removeAiMessage(workspaceId, message);
          db.prepare('DELETE FROM messages WHERE id = ? AND chatId = ?').run(messageId, workspaceId);
          purgeDeadTurns(db, workspaceId);
          syncIndex(workspaceId);
          revision = nextMessageRevision(db, workspaceId);
        })();
        publishMessageChange(eventBus, {
          workspaceId, source, operation: 'delete', thread: message.thread,
          messageId, messageIds: [messageId], revision,
        });
        return { success: true, revision, messageIds: [messageId], messageId };
      },
    });
  }

  function revertToMessage(input) {
    const { workspaceId, messageId, source = 'companion', expectedRevision, idempotencyKey } = input;
    return withIdempotency({
      workspaceId,
      idempotencyKey,
      operation: 'revert',
      payload: { messageId },
      execute: () => {
        const target = getMessage(workspaceId, messageId);
        assertRevision(workspaceId, expectedRevision, [messageId]);
        const thread = normalizeThread(target.thread);
        const ordered = db.prepare('SELECT * FROM messages WHERE chatId = ? AND thread = ? ORDER BY createdAt ASC, id ASC')
          .all(workspaceId, thread);
        const index = ordered.findIndex(message => message.id === messageId);
        if (index < 0) throw notFound(messageId);
        const removed = ordered.slice(index + 1);
        const removedIds = removed.map(message => message.id);
        assertRevision(workspaceId, expectedRevision, removedIds);
        let revision = currentMessageRevision(db, workspaceId);
        if (removed.length) {
          db.transaction(() => {
            cancelLatestUserGeneration(workspaceId, thread, removedIds);
            const newestFirst = [...removed].sort((a, b) => (b.createdAt - a.createdAt) || String(b.id).localeCompare(String(a.id)));
            for (const message of newestFirst) removeAiMessage(workspaceId, message);
            const remove = db.prepare('DELETE FROM messages WHERE id = ? AND chatId = ?');
            for (const message of newestFirst) remove.run(message.id, workspaceId);
            purgeDeadTurns(db, workspaceId);
            syncIndex(workspaceId);
            revision = nextMessageRevision(db, workspaceId);
          })();
        }
        publishMessageChange(eventBus, {
          workspaceId, source, operation: 'revert', thread,
          messageId, messageIds: removedIds, revision,
        });
        return { success: true, revision, messageIds: removedIds, messageId };
      },
    });
  }

  function moveScope(workspaceId, ids, toThread) {
    const target = normalizeThread(toThread);
    const scope = expandStoryMove(db, workspaceId, messageIds(ids), target);
    const plan = planThreadMove(db, workspaceId, scope.ids, target);
    return { target, scope, plan };
  }

  function planMove({ workspaceId, messageIds: ids, toThread }) {
    const { target, scope, plan } = moveScope(workspaceId, ids, toThread);
    const selected = getMessages(workspaceId, ids);
    return {
      success: true,
      ...plan,
      target,
      toThread: target,
      fromThread: selected[0]?.thread || null,
      messageIds: scope.ids,
      takesBack: scope.takeBack.length,
      takenBack: scope.takeBack.length,
      addedForStory: scope.added,
    };
  }

  function moveMessages(input) {
    const {
      workspaceId, messageIds: ids, toThread, rebuildMixed = false, profileId = null,
      source = 'companion', expectedRevision, idempotencyKey,
    } = input;
    const normalizedIds = messageIds(ids);
    return withIdempotency({
      workspaceId,
      idempotencyKey,
      operation: 'move',
      payload: { messageIds: normalizedIds, toThread: normalizeThread(toThread), rebuildMixed: Boolean(rebuildMixed), profileId },
      execute: () => {
        const selected = getMessages(workspaceId, normalizedIds);
        assertRevision(workspaceId, expectedRevision, normalizedIds);
        const { target, scope, plan } = moveScope(workspaceId, normalizedIds, toThread);
        const fromThread = selected[0]?.thread || null;
        let revision;
        let result;
        db.transaction(() => {
          // Newest first, matching revert: each narrative turn is withdrawn
          // over the state left by the turn before it.
          for (const originId of scope.takeBack) {
            invalidateOrigin(workspaceId, originId);
            removeFrame(workspaceId, originId);
          }
          if (scope.takeBack.length) purgeDeadTurns(db, workspaceId);
          result = moveMessagesToThread(db, workspaceId, scope.ids, target);
          syncIndex(workspaceId);
          revision = nextMessageRevision(db, workspaceId);
        })();
        const response = {
          success: true,
          revision,
          messageIds: scope.ids,
          fromThread,
          previousThread: fromThread,
          toThread: target,
          takenBack: scope.takeBack.length,
          addedForStory: scope.added,
          movedSummaries: result?.movedSummaries || plan.movedSummaries,
          mixedSummaries: result?.mixedSummaries || plan.mixedSummaries,
        };
        const publish = () => {
          publishMessageChange(eventBus, {
            workspaceId, source, operation: 'move', thread: fromThread || target,
            messageIds: scope.ids, previousThread: fromThread, fromThread, toThread: target,
            takenBack: scope.takeBack.length, revision,
            movedSummaries: response.movedSummaries, mixedSummaries: response.mixedSummaries,
          });
          return response;
        };
        if (!rebuildMixed || !response.mixedSummaries.length) return publish();
        return (async () => {
          const results = [];
          for (const summary of response.mixedSummaries) {
            try {
              results.push(await splitMixedSummary({ chatId: workspaceId, blockId: summary.id, profileId }));
            } catch (error) {
              results.push({ success: false, error: error.message || String(error) });
            }
          }
          response.rebuildResults = results;
          return publish();
        })();
      },
    });
  }

  function setExcluded(input) {
    const { workspaceId, messageIds: ids, excluded, source = 'companion', expectedRevision, idempotencyKey } = input;
    const normalizedIds = messageIds(ids);
    return withIdempotency({
      workspaceId,
      idempotencyKey,
      operation: 'exclude',
      payload: { messageIds: normalizedIds, excluded: Boolean(excluded) },
      execute: () => {
        const rows = getMessages(workspaceId, normalizedIds);
        assertRevision(workspaceId, expectedRevision, normalizedIds);
        let revision;
        db.transaction(() => {
          setMessagesExcluded(db, workspaceId, normalizedIds, Boolean(excluded));
          syncIndex(workspaceId);
          revision = nextMessageRevision(db, workspaceId);
        })();
        const threads = [...new Set(rows.map(row => row.thread))];
        publishMessageChange(eventBus, {
          workspaceId, source, operation: 'exclude', thread: threads.length === 1 ? threads[0] : null,
          messageIds: normalizedIds, revision, excluded: Boolean(excluded),
        });
        return { success: true, revision, messageIds: normalizedIds, excluded: Boolean(excluded) };
      },
    });
  }

  function editMessage(input) {
    const { workspaceId, messageId, content, source = 'companion', expectedRevision, idempotencyKey } = input;
    return withIdempotency({
      workspaceId,
      idempotencyKey,
      operation: 'edit',
      payload: { messageId, content },
      execute: () => {
        const message = getMessage(workspaceId, messageId);
        if (typeof content !== 'string') throw invalid('Message content must be a string.');
        assertRevision(workspaceId, expectedRevision, [messageId]);
        let revision;
        db.transaction(() => {
          saveMessage(db, { ...message, content });
          syncIndex(workspaceId);
          revision = nextMessageRevision(db, workspaceId);
        })();
        publishMessageChange(eventBus, {
          workspaceId, source, operation: 'edit', thread: message.thread,
          messageId, messageIds: [messageId], revision,
        });
        return { success: true, revision, messageIds: [messageId], messageId };
      },
    });
  }

  function switchAlternative(input) {
    const { workspaceId, messageId, activeIndex, source = 'companion', expectedRevision, idempotencyKey } = input;
    return withIdempotency({
      workspaceId,
      idempotencyKey,
      operation: 'alternative_switched',
      payload: { messageId, activeIndex },
      execute: () => {
        const message = getMessage(workspaceId, messageId);
        assertRevision(workspaceId, expectedRevision, [messageId]);
        const alternatives = normalizeAlternatives(message.alternatives);
        if (!Number.isInteger(activeIndex) || activeIndex < 0 || activeIndex >= alternatives.list.length) {
          throw invalid('The requested reply alternative does not exist.', 'invalid_alternative');
        }
        const selected = alternatives.list[activeIndex];
        if (!selected || typeof selected.content !== 'string') throw invalid('The selected reply alternative is invalid.', 'invalid_alternative');
        const replacementId = `msg_${randomUUID()}`;
        const normalized = { activeIndex, list: alternatives.list };
        const replacement = {
          ...message,
          id: replacementId,
          debugNoticeFrom: message.id,
          content: selected.content,
          aiName: selected.aiName ?? message.aiName,
          aiColor: selected.aiColor ?? message.aiColor,
          createdAt: selected.createdAt ?? message.createdAt,
          alternatives: normalized,
        };
        let revision;
        db.transaction(() => {
          // Save the replacement first. If deleting the shown reply fails,
          // the transaction removes the new row as well.
          saveMessage(db, replacement);
          removeAiMessage(workspaceId, message);
          db.prepare('DELETE FROM messages WHERE id = ? AND chatId = ?').run(messageId, workspaceId);
          purgeDeadTurns(db, workspaceId);
          syncIndex(workspaceId);
          revision = nextMessageRevision(db, workspaceId);
        })();
        deferNarrativeStateTurn?.(workspaceId, replacementId);
        publishMessageChange(eventBus, {
          workspaceId, source, operation: 'alternative_switched', thread: message.thread,
          messageId: replacementId, previousMessageId: messageId, messageIds: [replacementId],
          alternatives: normalized, revision,
        });
        return {
          success: true, revision, messageIds: [replacementId], messageId: replacementId,
          previousMessageId: messageId, alternatives: normalized,
        };
      },
    });
  }

  return {
    deleteMessage,
    revertToMessage,
    moveMessages,
    planMove,
    setExcluded,
    editMessage,
    switchAlternative,
    deleteAttachedFilesFromMemory,
  };
}

module.exports = {
  createMessageCommands,
  currentMessageRevision,
  nextMessageRevision,
  publishMessageChange,
  normalizeAlternatives,
};
