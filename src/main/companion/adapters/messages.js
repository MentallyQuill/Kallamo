const { createHash, randomUUID } = require('crypto');
const { getMessagePage, saveMessage } = require('../../features/chat/message-pages');
const { normalizeThread } = require('../../features/chat/threads');
const { readJsonSetting, writeJsonSetting } = require('../settings');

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
    if (!metadata.name && (file.path || file.internalPath || file.filePath)) metadata.name = String(file.path || file.internalPath || file.filePath).split(/[\\/]/).pop();
    return metadata;
  });
  return {
    id: message.id, thread: message.thread, role: message.role, content: message.content,
    aiName: message.aiName ? String(message.aiName).slice(0, 200) : null,
    aiColor: typeof message.aiColor === 'string' && /^#[0-9a-f]{6}$/i.test(message.aiColor) ? message.aiColor : null,
    createdAt: iso(message.createdAt), attachments,
    alternatives: includeAlternatives ? (Array.isArray(rawAlternatives) ? rawAlternatives : []).map(alternative => present(alternative, false)) : [],
    excluded: Boolean(message.excluded),
  };
}

function createMessageAdapter({ db, runWorkflow, webContents = null, runRegistry = null }) {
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
      historyEdit, regenerateMessageId,
    };
  }

  function deleteMessageRow(message) {
    db.prepare('DELETE FROM messages WHERE id = ?').run(message.id);
    if (message.role === 'ai' && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'roleplay_message_frames'").get()) {
      db.prepare('DELETE FROM roleplay_message_frames WHERE workspace_id = ? AND origin_id = ?').run(message.chatId, message.id);
    }
    try { require('../../features/chat/archive-store').syncSummarizedIndex(db, message.chatId); } catch { /* optional archive index */ }
  }

  function finalizeHistoryOperation(operation, attachedFiles) {
    if (!operation) return;
    if (operation.historyEdit) {
      saveMessage(db, {
        ...operation.target, content: operation.historyEdit.content, attachedFiles,
      });
      for (const message of operation.after) deleteMessageRow(message);
    } else if (operation.regenerateMessageId) {
      deleteMessageRow(operation.target);
    }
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
    const onComplete = historyOperation ? () => finalizeHistoryOperation(historyOperation, attachedFiles) : null;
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

  return { listMessages, sendMessage };
}

module.exports = { createMessageAdapter };
