const { createHash, randomUUID } = require('crypto');
const { getMessagePage, getMessageDebugNotice, saveMessage } = require('../../features/chat/message-pages');
const { normalizeThread } = require('../../features/chat/threads');
const { readJsonSetting, writeJsonSetting } = require('../settings');
const {
  createMessageCommands,
  currentMessageRevision,
  normalizeAlternatives,
  nextMessageRevision,
  publishMessageChange,
} = require('../../features/chat/message-commands.js');

function iso(value) {
  const number = Number(value);
  if (Number.isFinite(number) && value !== null && value !== '') return new Date(number).toISOString();
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}
function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}
function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}
function cursor(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
}
function present(message, includeAlternatives = true) {
  const rawAttachments = Array.isArray(message.attachedFiles) ? message.attachedFiles : parseJson(message.attachedFiles, []);
  const rawAlternatives = Array.isArray(message.alternatives) ? message.alternatives : parseJson(message.alternatives, []);
  const attachments = (Array.isArray(rawAttachments) ? rawAttachments : []).map(file => {
    if (typeof file === 'string') return { name: file.split(/[\\/]/).pop() };
    if (!file || typeof file !== 'object') return {};
    const metadata = {};
    for (const key of ['id', 'name', 'size', 'mimeType', 'mediaId']) if (file[key] !== undefined) metadata[key] = file[key];
    if (!metadata.mediaId && (file.media?.id || file.media_id)) metadata.mediaId = file.media?.id || file.media_id;
    if (!metadata.name && (file.path || file.internalPath || file.filePath || file.filename)) metadata.name = String(file.path || file.internalPath || file.filePath || file.filename).split(/[\\/]/).pop();
    return metadata;
  });
  const normalizedAlternatives = normalizeAlternatives(rawAlternatives);
  const alternativeList = normalizedAlternatives.list.map(alternative => present(alternative, false));
  const alternatives = { activeIndex: normalizedAlternatives.activeIndex, list: alternativeList };
  if (includeAlternatives) {
    // Keep numeric, array-like access for older Companion clients while the
    // wire representation remains the normalized { activeIndex, list } object.
    alternativeList.forEach((alternative, index) => Object.defineProperty(alternatives, index, { value: alternative, enumerable: false }));
    Object.defineProperties(alternatives, {
      length: { value: alternativeList.length, enumerable: false },
      at: { value: index => alternativeList.at(index), enumerable: false },
      map: { value: callback => alternativeList.map(callback), enumerable: false },
    });
  }
  return {
    id: message.id, thread: message.thread, role: message.role, content: message.content,
    aiName: message.aiName ? String(message.aiName).slice(0, 200) : null,
    aiColor: typeof message.aiColor === 'string' && /^#[0-9a-f]{6}$/i.test(message.aiColor) ? message.aiColor : null,
    createdAt: iso(message.createdAt), attachments,
    debugNotice: message.debugNotice || '',
    alternatives: includeAlternatives ? alternatives : [],
    excluded: Boolean(message.excluded),
  };
}

function alternativeEntry(message) {
  return {
    content: message.content,
    aiName: message.aiName || '',
    aiColor: message.aiColor || '',
    createdAt: message.createdAt,
  };
}

function finalizeRegeneration({ target, replacement }) {
  const previous = normalizeAlternatives(target?.alternatives);
  const list = [...previous.list];
  const targetEntry = alternativeEntry(target);
  const alreadyPresent = list.some(entry => entry?.id && entry.id === target?.id)
    || list.some(entry => entry?.content === targetEntry.content && entry?.createdAt === targetEntry.createdAt);
  if (!alreadyPresent) list.push(targetEntry);
  list.push(alternativeEntry(replacement));
  return { ...replacement, alternatives: { activeIndex: list.length - 1, list } };
}

function createMessageAdapter({ db, runWorkflow, webContents = null, runRegistry = null, eventBus = null, commands = null, getNarrativeEntitySystem = null, purgeDeadTurns = null }) {
  let commandService = commands;
  const getCommands = () => {
    if (!commandService) commandService = createMessageCommands({ db, eventBus });
    return commandService;
  };
  const command = (name, input = {}) => getCommands()[name]({ ...input, source: 'companion' });
  const idempotencySetting = 'companion.messageIdempotency';
  const savedIdempotency = hasTable(db, 'settings') ? readJsonSetting(db, idempotencySetting, {}) : {};
  const idempotency = new Map(savedIdempotency && typeof savedIdempotency === 'object'
    ? Object.entries(savedIdempotency).filter(([, value]) => value && typeof value.payload === 'string' && value.response)
    : []);
  while (idempotency.size > 50) idempotency.delete(idempotency.keys().next().value);
  const persistIdempotency = () => {
    if (!hasTable(db, 'settings')) return;
    while (idempotency.size > 50) idempotency.delete(idempotency.keys().next().value);
    writeJsonSetting(db, idempotencySetting, Object.fromEntries(idempotency));
  };
  const sink = webContents || { send() {}, isDestroyed: () => false };

  function persistUserTurn({ workspaceId, thread, content, attachedFiles, idempotencyKey }) {
    if (!hasTable(db, 'messages')) return null;
    const key = idempotencyKey ? `${workspaceId}:${idempotencyKey}` : null;
    const id = key
      ? `msg_companion_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
      : `msg_${randomUUID()}`;
    const existing = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    saveMessage(db, {
      ...existing,
      id, chatId: workspaceId, thread: normalizeThread(thread), role: 'user', content,
      aiName: existing?.aiName || '', aiColor: existing?.aiColor || '',
      debugNotice: existing?.debugNotice || '', attachedFiles,
      createdAt: existing?.createdAt || Date.now(),
    });
    return { id, inserted: !existing };
  }

  function rollbackUserTurn(turn) {
    if (!turn?.inserted) return;
    db.prepare("DELETE FROM messages WHERE id = ? AND chatId = ? AND thread = ? AND role = 'user'")
      .run(turn.id, turn.workspaceId, turn.thread);
  }

  function captureHistoryOperation({ workspaceId, thread, historyEdit, regenerateMessageId }) {
    if (!historyEdit && !regenerateMessageId) return null;
    if (!hasTable(db, 'messages')) return null;
    const targetId = historyEdit?.messageId || regenerateMessageId;
    const messages = db.prepare('SELECT * FROM messages WHERE chatId = ? AND thread = ? ORDER BY createdAt ASC, id ASC')
      .all(workspaceId, normalizeThread(thread));
    const index = messages.findIndex(message => message.id === targetId);
    if (index < 0) return null;
    return {
      target: messages[index], after: messages.slice(index + 1),
      historyEdit, regenerateMessageId, workspaceId, thread: normalizeThread(thread),
    };
  }

  function deleteMessageRow(message) {
    if (message.role === 'ai') {
      try { getNarrativeEntitySystem?.()?.invalidateOrigin?.(message.chatId, message.id, 'deleted'); } catch { /* optional narrative state */ }
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'roleplay_message_frames'").get()) {
        db.prepare('DELETE FROM roleplay_message_frames WHERE workspace_id = ? AND origin_id = ?').run(message.chatId, message.id);
      }
    }
    db.prepare('DELETE FROM messages WHERE id = ?').run(message.id);
    try { purgeDeadTurns?.(db, message.chatId); } catch { /* optional narrative state */ }
    try { require('../../features/chat/archive-store').syncSummarizedIndex(db, message.chatId); } catch { /* optional archive index */ }
  }

  function replacementFor(operation, result) {
    const id = result?.aiMsgId || result?.aiMessage?.id || result?.message?.id;
    if (id) {
      const row = db.prepare('SELECT * FROM messages WHERE id = ? AND chatId = ?').get(id, operation.workspaceId);
      if (row) return row;
    }
    const excluded = new Set([operation.target.id, ...operation.after.map(message => message.id)]);
    return db.prepare("SELECT * FROM messages WHERE chatId = ? AND thread = ? AND role = 'ai' ORDER BY createdAt DESC, id DESC")
      .all(operation.workspaceId, operation.thread)
      .find(message => !excluded.has(message.id)) || null;
  }

  function publishHistoryChange(operation, replacement) {
    if (!eventBus || !replacement) return;
    const revision = nextMessageRevision(db, operation.workspaceId);
    publishMessageChange(eventBus, {
      workspaceId: operation.workspaceId,
      source: 'companion',
      operation: operation.historyEdit ? 'edit' : 'regenerate',
      thread: operation.thread,
      messageId: replacement.id,
      messageIds: [replacement.id],
      alternatives: normalizeAlternatives(replacement.alternatives),
      revision,
    });
  }

  function finalizeHistoryOperation(operation, attachedFiles, result = null) {
    if (!operation) return;
    const replacement = replacementFor(operation, result);
    const previousAi = operation.regenerateMessageId
      ? operation.target
      : [...operation.after].reverse().find(message => message.role === 'ai');
    if (operation.historyEdit) {
      saveMessage(db, {
        ...operation.target, content: operation.historyEdit.content, attachedFiles,
      });
      if (replacement && previousAi) saveMessage(db, finalizeRegeneration({ target: previousAi, replacement }));
      for (const message of operation.after) deleteMessageRow(message);
    } else if (operation.regenerateMessageId) {
      if (replacement && previousAi) saveMessage(db, finalizeRegeneration({ target: previousAi, replacement }));
      deleteMessageRow(operation.target);
    }
    if (replacement) publishHistoryChange(operation, replacement);
  }

  function listMessages({ workspaceId, thread = 'chat', before = null, limit = 50 }) {
    const take = Math.max(1, Math.min(100, Number(limit) || 50));
    const page = getMessagePage(db, { chatId: workspaceId, thread, before: cursor(before), limit: take });
    const selected = page.messages.slice(-take);
    const items = selected.map(message => present(message));
    const last = selected[0];
    return {
      items,
      nextCursor: page.hasMore && last ? { createdAt: last.createdAt, id: last.id } : page.oldestCursor,
      hasMore: page.hasMore,
      messageRevision: currentMessageRevision(db, workspaceId),
    };
  }

  async function sendMessage({ workspaceId, thread, content, targetId, historyEdit = null, regenerateMessageId = null, attachedFiles = [], idempotencyKey = null }) {
    thread = normalizeThread(thread);
    const key = idempotencyKey ? `${workspaceId}:${idempotencyKey}` : null;
    const payload = JSON.stringify({ workspaceId, thread, content, targetId, historyEdit, regenerateMessageId, attachedFiles });
    if (key && idempotency.has(key)) {
      const existing = idempotency.get(key);
      if (existing.payload !== payload) {
        const error = new Error('Idempotency key was already used with a different message payload.');
        error.code = 'idempotency_conflict';
        throw error;
      }
      const runId = existing.response?.runId;
      let runExists = false;
      if (runRegistry?.getRun && runId) {
        try { runExists = Boolean(runRegistry.getRun(runId)); } catch { runExists = false; }
      } else if (!runRegistry) {
        runExists = true;
      }
      if (runExists) return existing.response;
      idempotency.delete(key);
      persistIdempotency();
    }
    if (regenerateMessageId && hasTable(db, 'messages')) {
      const latestMessage = db.prepare("SELECT id, role FROM messages WHERE chatId = ? AND thread = ? ORDER BY createdAt DESC, id DESC LIMIT 1")
        .get(workspaceId, thread);
      if (latestMessage && (latestMessage.id !== regenerateMessageId || latestMessage.role !== 'ai')) {
        const error = new Error('Only the latest AI reply can be regenerated.');
        error.code = 'invalid_regenerate_target';
        throw error;
      }
    }
    const userTurn = !historyEdit && !regenerateMessageId
      ? persistUserTurn({ workspaceId, thread, content, attachedFiles, idempotencyKey })
      : null;
    if (userTurn) Object.assign(userTurn, { workspaceId, thread });
    const historyOperation = captureHistoryOperation({ workspaceId, thread, historyEdit, regenerateMessageId });
    const onComplete = historyOperation ? result => finalizeHistoryOperation(historyOperation, attachedFiles, result) : null;
    if (runRegistry) {
      let accepted;
      try {
        accepted = await runRegistry.startRun({
          workspaceId, thread, messageContent: content, targetId,
          historyEdit, regenerateMessageId, attachedFiles, idempotencyKey, onComplete,
        });
      } catch (error) {
        rollbackUserTurn(userTurn);
        throw error;
      }
      if (accepted.error) {
        rollbackUserTurn(userTurn);
        const error = new Error(accepted.error.message || accepted.error.code);
        error.code = accepted.error.code;
        throw error;
      }
      const response = {
        runId: accepted.runId,
        workspaceId, thread, statusUrl: accepted.statusUrl,
      };
      if (key) idempotency.set(key, { payload, response });
      persistIdempotency();
      return response;
    }
    let result;
    try {
      result = await runWorkflow({
        chatId: workspaceId, thread, messageContent: content, targetId,
        attachedFiles, historyEdit, regenerateMessageId, webContents: sink,
      });
    } catch (error) {
      if (error.code === 'generation_in_progress') rollbackUserTurn(userTurn);
      throw error;
    }
    if (result?.success === false) {
      if (result.errorCode === 'generation_in_progress') rollbackUserTurn(userTurn);
      const error = new Error(result.error || 'Generation failed.');
      error.code = result.errorCode || 'generation_failed';
      throw error;
    }
    onComplete?.(result);
    const runId = result?.runId || result?.id || randomUUID();
    const response = { runId, workspaceId, thread, statusUrl: `/api/v1/runs/${runId}` };
    if (key) idempotency.set(key, { payload, response });
    persistIdempotency();
    return response;
  }

  function getDiagnostics({ workspaceId, messageId }) {
    const row = db.prepare('SELECT debugNotice FROM messages WHERE id = ? AND chatId = ?').get(messageId, workspaceId);
    if (!row) {
      const error = new Error('Message not found.');
      error.code = 'not_found';
      error.status = 404;
      throw error;
    }
    return { success: true, messageId, debugNotice: getMessageDebugNotice(db, messageId) || row.debugNotice || '' };
  }

  async function archiveMessages({ workspaceId, thread = 'chat', messageIds = [], excludedMessageIds = [], customTitle = '', profileId = null }) {
    const workflow = require('../../workflow-runner.js');
    const result = await workflow.executeSummarizationInternal({
      chatId: workspaceId, thread: normalizeThread(thread), messageIds, excludedMessageIds,
      customTitle, profileId,
    });
    if (result?.blockId) await workflow.finalizeSummaryBlock({ chatId: workspaceId, blockId: result.blockId });
    return result;
  }

  return {
    listMessages,
    sendMessage,
    getDiagnostics,
    archiveMessages,
    deleteMessage: input => command('deleteMessage', input),
    revertToMessage: input => command('revertToMessage', input),
    moveMessages: input => command('moveMessages', input),
    planMove: input => command('planMove', input),
    setExcluded: input => command('setExcluded', input),
    editMessage: input => command('editMessage', input),
    switchAlternative: input => command('switchAlternative', input),
  };
}

module.exports = { createMessageAdapter, finalizeRegeneration, normalizeAlternatives, present };
