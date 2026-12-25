function iso(value) {
  const number = Number(value);
  if (Number.isFinite(number) && value !== null && value !== '') return new Date(number).toISOString();
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}
function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}
function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}
function safeDetail(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value ?? {};
  if (Array.isArray(value)) return value.slice(0, 100).map(item => safeDetail(item, depth + 1));
  if (typeof value === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)) return '[local path]';
  if (typeof value !== 'object') return value;
  const result = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    if (['path', 'internalPath', 'filePath', 'imagePath', 'absolutePath', 'image_path', 'file_path', 'internal_path'].includes(key)) continue;
    result[key] = safeDetail(item, depth + 1);
  }
  return result;
}
function timeValue(value) {
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
}
function cursorFor(item, key) {
  return JSON.stringify({ key, createdAt: timeValue(item.createdAt) });
}
function pageAfter(items, cursor, keyOf, take) {
  let start = 0;
  if (cursor) {
    try {
      const anchor = typeof cursor === 'object' ? cursor : JSON.parse(cursor);
      const index = items.findIndex(item => keyOf(item) === anchor.key);
      if (index >= 0) start = index + 1;
      else {
        const anchorTime = Number(anchor.createdAt) || 0;
        start = items.findIndex(item => {
          const time = timeValue(item.createdAt);
          return time < anchorTime || (time === anchorTime && keyOf(item) < anchor.key);
        });
        if (start < 0) start = items.length;
      }
    } catch {
      // Numeric cursors were used by the first implementation. Accept them as
      // a compatibility fallback while all new cursors remain anchor-based.
      start = Math.max(0, Number(cursor) || 0);
    }
  }
  const page = items.slice(start, start + take);
  const last = page.at(-1);
  const hasMore = start + take < items.length;
  return {
    items: page,
    nextCursor: hasMore && last ? cursorFor(last, keyOf(last)) : null,
    hasMore,
  };
}
function createTurnAdapter({ db, roleplay, worldChanges = null }) {
  const changesFor = workspaceId => {
    const changes = [];
    const add = (rows, kind) => (rows || []).forEach(row => changes.push({
      id: row.id || row.change_id || row.event_id, kind: row.kind || kind,
      status: (row.kind || kind) === 'narrative' && row.status === 'approved' ? 'applied' : row.status || 'applied',
      source: ['manual', 'you', 'companion', 'desktop', 'roleplay-quick-panel'].includes(row.source) ? 'manual' : row.source === 'time' ? 'time' : 'ai',
      provenanceId: row.provenanceId || row.provenance_id || row.origin_id || row.provenance_interpreter_id || null,
      createdAt: iso(row.createdAt || row.created_at || row.provenance_created_at || row.decided_at),
      summary: row.summary || row.description ? safeDetail(row.summary || row.description) : null,
      detail: safeDetail(row.detail || row.patch || parseJson(row.payload_json || row.operations_json, {})),
    }));
    if (roleplay?.listSceneChanges) add(roleplay.listSceneChanges(workspaceId), 'scene');
    if (roleplay?.listInventoryChanges) add(roleplay.listInventoryChanges(workspaceId), 'inventory');
    if (roleplay?.listChanges) add(roleplay.listChanges(workspaceId), 'resource');
    if (worldChanges?.listWorldChanges) add(worldChanges.listWorldChanges(db, workspaceId, { limit: 50 }), null);
    const collections = [
      ['roleplay_entity_changes', 'entity'], ['roleplay_condition_changes', 'condition'],
      ['roleplay_skill_changes', 'skill'], ['roleplay_progress_changes', 'progress'],
      ['narrative_events', 'narrative'],
    ];
    for (const [table, kind] of collections) {
      if (!hasTable(db, table)) continue;
      add(db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ?`).all(workspaceId), kind || table.replace('roleplay_', '').replace('_changes', ''));
    }
    const unique = new Map();
    for (const change of changes) unique.set(`${change.kind}:${change.id}`, change);
    return [...unique.values()];
  };

  function listTurns({ workspaceId, cursor = null, limit = 12 } = {}) {
    const groups = new Map();
    if (hasTable(db, 'roleplay_message_frames')) {
      let turnNumber = 0;
      for (const row of db.prepare('SELECT origin_id, created_at FROM roleplay_message_frames WHERE workspace_id = ? ORDER BY created_at, origin_id').all(workspaceId)) {
        turnNumber++;
        if (!groups.has(row.origin_id)) groups.set(row.origin_id, {
          key: row.origin_id, originId: row.origin_id, turnNumber,
          manual: false, createdAt: iso(row.created_at), changes: [],
        });
        else groups.get(row.origin_id).turnNumber = turnNumber;
      }
    }
    for (const change of changesFor(workspaceId)) {
      const key = change.provenanceId || `manual:${change.id}`;
      if (!groups.has(key)) groups.set(key, {
        key, originId: change.provenanceId, turnNumber: null,
        manual: !change.provenanceId || change.source === 'manual', createdAt: change.createdAt, changes: [],
      });
      groups.get(key).changes.push(change);
    }
    const turns = [...groups.values()].sort((left, right) => timeValue(right.createdAt) - timeValue(left.createdAt) || String(right.key).localeCompare(String(left.key)));
    const take = Math.max(1, Math.min(50, Number(limit) || 12));
    return pageAfter(turns, cursor, turn => turn.key, take);
  }

  function listChanges({ workspaceId, cursor = null, limit = 50, status = null } = {}) {
    const changes = changesFor(workspaceId)
      .filter(change => !status || change.status === status)
      .sort((left, right) => timeValue(right.createdAt) - timeValue(left.createdAt) || String(left.id).localeCompare(String(right.id)));
    const take = Math.max(1, Math.min(100, Number(limit) || 50));
    return pageAfter(changes, cursor, change => `${change.kind}:${change.id}`, take);
  }

  return { listTurns, listChanges };
}

module.exports = { createTurnAdapter };
