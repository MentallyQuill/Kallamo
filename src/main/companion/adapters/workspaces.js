function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}
function arrayJson(value) {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
}
function iso(value) {
  const number = Number(value);
  return Number.isFinite(number) ? new Date(number).toISOString() : null;
}
function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}
// Prepare each lookup once per page, including on older databases without
// the optional roleplay tables. Only signed-media identifiers leave the host.
function workspacePresenter(db, roleplay) {
  const modes = hasTable(db, 'workspace_experience_modes')
    ? db.prepare('SELECT mode FROM workspace_experience_modes WHERE workspace_id = ?') : null;
  const messages = hasTable(db, 'messages');
  const counts = messages ? db.prepare('SELECT COUNT(*) AS count FROM messages WHERE chatId = ?') : null;
  const replies = messages ? db.prepare(`SELECT substr(content, 1, 240) AS content, createdAt FROM messages
    WHERE chatId = ? AND thread = ? AND role != 'user' ORDER BY createdAt DESC LIMIT 1`) : null;
  const locations = modes && hasTable(db, 'narrative_scenes') && hasTable(db, 'entities')
    ? db.prepare(`SELECT e.id, e.canonicalName FROM narrative_scenes s
        JOIN entities e ON e.workspaceId = s.workspace_id AND e.id = s.location_id
        WHERE s.workspace_id = ? AND s.status = 'active' LIMIT 1`) : null;

  function currentScene(workspaceId) {
    const location = locations?.get(workspaceId);
    if (!location) return null;
    let backgroundMediaId = null;
    try {
      const background = roleplay?.getLocationBackground(workspaceId, location.id);
      if (background?.imagePath && background.sourceLocationId) {
        backgroundMediaId = `background:${workspaceId}:${background.sourceLocationId}`;
      }
    } catch { /* A missing or retired location can still use the workspace cover. */ }
    return { locationName: location.canonicalName, backgroundMediaId };
  }

  const opacity = (value, fallback) => Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : fallback;
  return row => {
    const roleplayMode = modes?.get(row.id)?.mode === 'roleplay';
    const reply = replies?.get(row.id, roleplayMode ? 'roleplay' : 'chat')
      || replies?.get(row.id, roleplayMode ? 'chat' : 'roleplay');
    return {
      id: String(row.id), title: String(row.title || 'Untitled workspace').slice(0, 500),
      cover: row.backgroundImage ? { mediaId: `cover:${row.id}`, focus: null } : null,
      experienceMode: roleplayMode ? 'roleplay' : 'standard',
      isPinned: Boolean(row.isPinned), updatedAt: Number(row.updatedAt) || null,
      messageCount: counts?.get(row.id)?.count ?? 0,
      roleplayScene: roleplayMode ? currentScene(row.id) : null,
      userBubbleOpacity: opacity(row.userBubbleOpacity, 100), aiBubbleOpacity: opacity(row.aiBubbleOpacity, 0),
      lastReply: reply ? { excerpt: String(reply.content || '').slice(0, 240), createdAt: iso(reply.createdAt) } : null,
    };
  };
}

function fileMetadata(file) {
  if (typeof file === 'string') return { name: file.split(/[\\/]/).pop() };
  if (!file || typeof file !== 'object') return {};
  const metadata = {};
  for (const key of ['id', 'name', 'title', 'enabled', 'size', 'mimeType', 'mediaId']) {
    if (file[key] !== undefined) metadata[key] = file[key];
  }
  if (!metadata.name && (file.path || file.internalPath || file.filePath)) {
    metadata.name = String(file.path || file.internalPath || file.filePath).split(/[\\/]/).pop();
  }
  return metadata;
}

function createWorkspaceAdapter(db, eventBus = null, roleplay = null) {
  function parseCursor(value) {
    if (!value) return null;
    if (typeof value === 'object') return value;
    try { return JSON.parse(value); } catch { return null; }
  }

  function listWorkspaces({ cursor = null, limit = 50 } = {}) {
    const take = Math.max(1, Math.min(100, Number(limit) || 50));
    const anchor = parseCursor(cursor);
    let rows;
    if (anchor && Number.isFinite(Number(anchor.updatedAt)) && anchor.id) {
      const updatedAt = Number(anchor.updatedAt);
      rows = db.prepare(`SELECT * FROM chats
        WHERE COALESCE(updatedAt, 0) < ? OR (COALESCE(updatedAt, 0) = ? AND id < ?)
        ORDER BY COALESCE(updatedAt, 0) DESC, id DESC LIMIT ?`).all(updatedAt, updatedAt, anchor.id, take + 1);
    } else if (!cursor) {
      rows = db.prepare('SELECT * FROM chats ORDER BY COALESCE(updatedAt, 0) DESC, id DESC LIMIT ?').all(take + 1);
    } else {
      rows = db.prepare('SELECT * FROM chats ORDER BY COALESCE(updatedAt, 0) DESC, id DESC').all();
      const index = rows.findIndex(row => row.id === cursor);
      rows = index >= 0 ? rows.slice(index + 1, index + take + 2) : [];
    }
    const hasMore = rows.length > take;
    const items = rows.slice(0, take).map(workspacePresenter(db, roleplay));
    const last = rows[take - 1];
    return {
      items,
      nextCursor: hasMore && last ? JSON.stringify({ updatedAt: Number(last.updatedAt) || 0, id: last.id }) : null,
      hasMore,
    };
  }

  function getWorkspace(workspaceId) {
    const row = db.prepare('SELECT * FROM chats WHERE id = ?').get(workspaceId);
    if (!row) return null;
    return {
      ...workspacePresenter(db, roleplay)(row),
      activeProfiles: arrayJson(row.activeProfiles),
      activeWorkflows: arrayJson(row.activeWorkflows),
      memoryBlocks: arrayJson(row.memoryBlocks).map(fileMetadata),
      knowledgeFiles: arrayJson(row.knowledgeFiles).map(fileMetadata),
    };
  }

  function getTargets(workspaceId) {
    const chat = db.prepare('SELECT activeProfiles, activeWorkflows FROM chats WHERE id = ?').get(workspaceId);
    if (!chat) return [];
    const profileIds = new Set(arrayJson(chat.activeProfiles));
    const workflowIds = new Set(arrayJson(chat.activeWorkflows));
    const hasWritingProfiles = hasTable(db, 'writing_profiles');
    const hasApiProfiles = hasTable(db, 'api_profiles');
    let profileRows = [];
    if (hasWritingProfiles && hasApiProfiles) {
      profileRows = db.prepare(`SELECT wp.id, wp.name, wp.model, wp.color, ap.provider, ap.models
        FROM writing_profiles wp LEFT JOIN api_profiles ap ON ap.id = wp.apiProfileId`).all();
    } else if (hasWritingProfiles) {
      profileRows = db.prepare('SELECT id, name, model, color, NULL AS provider, NULL AS models FROM writing_profiles').all();
    } else if (hasApiProfiles) {
      // API-only fixtures/older databases have no writing-profile namespace.
      profileRows = db.prepare('SELECT id, name, provider, models, NULL AS model, NULL AS color FROM api_profiles').all();
    }
    const profiles = profileRows
      .filter(row => profileIds.has(row.id))
      .map(row => ({
        id: row.id, name: row.name, type: 'profile', provider: row.provider || null,
        models: parseJson(row.models, []), model: row.model || null, color: row.color || null,
      }));
    const workflows = hasTable(db, 'workflows')
      ? db.prepare('SELECT id, name, steps FROM workflows').all()
          .filter(row => workflowIds.has(row.id))
          .map(row => ({ id: row.id, name: row.name, type: 'workflow', steps: parseJson(row.steps, []) }))
      : [];
    return [...profiles, ...workflows];
  }

  function setExperienceMode(workspaceId, mode) {
    const { setWorkspaceExperienceMode } = require('../../../../dist-main/main/features/narrative/mode-orchestration');
    const next = setWorkspaceExperienceMode(db, workspaceId, mode);
    eventBus?.publish({ type: 'workspace.changed', workspaceId, revision: Date.now(), data: { workspaceId, experienceMode: next, source: 'companion' } });
    return next;
  }

  return { listWorkspaces, getWorkspace, getTargets, setExperienceMode };
}

module.exports = { createWorkspaceAdapter };
