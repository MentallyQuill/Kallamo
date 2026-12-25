const { createHash, randomUUID } = require('crypto');
const { validateRequest } = require('../../../shared/companion/contracts');
const { readJsonSetting, writeJsonSetting } = require('../settings');

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}
function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function createSceneAdapter({ db, roleplay = null, eventBus = null }) {
  const revisions = new Map();
  const patchQueues = new Map();
  const idempotencySetting = 'companion.sceneIdempotency';
  const savedIdempotency = readJsonSetting(db, idempotencySetting, {});
  const idempotency = new Map(savedIdempotency && typeof savedIdempotency === 'object'
    ? Object.entries(savedIdempotency).filter(([, value]) => value && typeof value.payload === 'string' && value.response)
    : []);
  const persistIdempotency = () => {
    writeJsonSetting(db, idempotencySetting, Object.fromEntries([...idempotency.entries()].slice(-100)));
  };
  const roleplaySystem = roleplay || new (require('../../../../dist-main/main/features/narrative/roleplay-system').RoleplaySystem)(db);
  const revisionKey = workspaceId => `companion.sceneRevision:${workspaceId}`;
  const revisionOf = workspaceId => {
    const stored = Math.max(
      Number(revisions.get(workspaceId) || 0),
      Number(readJsonSetting(db, revisionKey(workspaceId), 1)) || 1,
    );
    return Number.isFinite(stored) && stored >= 0 ? stored : 1;
  };

  async function getScene(workspaceId) {
    const scene = await roleplaySystem.getScene(workspaceId);
    const settings = await roleplaySystem.getSettings(workspaceId);
    let backgroundMediaId = null;
    if (scene?.locationId && hasTable(db, 'roleplay_location_backgrounds')) {
      const background = db.prepare('SELECT image_path FROM roleplay_location_backgrounds WHERE workspace_id = ? AND location_id = ?')
        .get(workspaceId, scene.locationId);
      if (background?.image_path) backgroundMediaId = `background:${workspaceId}:${scene.locationId}`;
    }
    const revision = Math.max(Number(scene?.revision) || 0, revisionOf(workspaceId));
    return {
      revision,
      playerEntityId: settings?.playerEntityId || null,
      backgroundMediaId,
      locationId: scene?.locationId || null,
      participantIds: scene?.participantIds || [],
      possibleObserverIds: scene?.possibleObserverIds || [],
      nearbyIds: scene?.nearbyIds || [],
      objectIds: scene?.objectIds || [],
    };
  }

  async function patchSceneUnchecked({ workspaceId, expectedRevision = null, patch, idempotencyKey = null }) {
    const validationBody = { patch };
    if (expectedRevision !== null) validationBody.expectedRevision = expectedRevision;
    if (idempotencyKey) validationBody.idempotencyKey = idempotencyKey;
    const validation = validateRequest('patchScene', validationBody);
    if (!validation.success) return { error: { code: 'invalid_scene_patch', details: validation.errors } };
    const key = idempotencyKey ? `${workspaceId}:${idempotencyKey}` : null;
    const payload = JSON.stringify({ workspaceId, expectedRevision, patch });
    if (key && idempotency.has(key)) {
      const existing = idempotency.get(key);
      if (existing.payload !== payload) return { error: { code: 'idempotency_conflict', message: 'Idempotency key was already used with a different scene patch.' } };
      return existing.response;
    }
    const changeId = key ? `companion-${createHash('sha256').update(key).digest('hex')}` : randomUUID();
    if (key && typeof roleplaySystem.getSceneChange === 'function') {
      const existing = await roleplaySystem.getSceneChange(workspaceId, changeId);
      if (existing) {
        const scene = await getScene(workspaceId);
        const response = { change: existing, scene, revision: scene.revision };
        if (key) {
          idempotency.set(key, { payload, response });
          persistIdempotency();
        }
        return response;
      }
    }
    const current = await getScene(workspaceId);
    if (expectedRevision !== null && expectedRevision !== current.revision) {
      return { error: { code: 'scene_conflict', current } };
    }
    const settings = await roleplaySystem.getSettings(workspaceId);
    if (settings?.playerEntityId && patch.participantIds && !patch.participantIds.includes(settings.playerEntityId)) {
      return { error: { code: 'player_required', message: 'The configured player must remain in the scene.', retryable: false } };
    }
    const change = await roleplaySystem.proposeSceneChange({
      id: changeId, workspaceId, patch, source: 'manual', provenanceId: 'companion',
    });
    const applied = !change || change.status === 'applied' || change.status === 'approved';
    const revision = applied ? current.revision + 1 : current.revision;
    if (applied) {
      revisions.set(workspaceId, revision);
      writeJsonSetting(db, revisionKey(workspaceId), revision);
    }
    const nextScene = await getScene(workspaceId);
    if (applied) nextScene.revision = revision;
    const result = { change, scene: nextScene, revision };
    eventBus?.publish({ type: 'scene.changed', workspaceId, revision, data: { ...result, source: 'companion' } });
    if (key) {
      idempotency.set(key, { payload, response: result });
      persistIdempotency();
    }
    return result;
  }

  function patchScene(input) {
    const workspaceId = input.workspaceId;
    const previous = patchQueues.get(workspaceId) || Promise.resolve();
    const current = previous.catch(() => {}).then(() => patchSceneUnchecked(input));
    patchQueues.set(workspaceId, current);
    const cleanup = () => {
      if (patchQueues.get(workspaceId) === current) patchQueues.delete(workspaceId);
    };
    current.then(cleanup, cleanup);
    return current;
  }

  function entityPage(workspaceId, q, cursor, limit, types, includeProposed = false) {
    if (!hasTable(db, 'entities')) return { items: [], nextCursor: null, hasMore: false };
    const needle = String(q || '').trim().toLowerCase();
    const placeholders = types.map(() => '?').join(',');
    const statusClause = includeProposed ? "status IN ('confirmed', 'proposed')" : "status = 'confirmed'";
    const items = db.prepare(`SELECT id, canonicalName, type, aliases, status FROM entities WHERE workspaceId = ? AND type IN (${placeholders}) AND ${statusClause} ORDER BY canonicalName COLLATE NOCASE, id`)
      .all(workspaceId, ...types)
      .map(row => {
        const aliases = parseJson(row.aliases, []);
        return { id: row.id, canonicalName: String(row.canonicalName || row.id), type: row.type, aliases: Array.isArray(aliases) ? aliases : [], status: row.status };
      })
      .filter(entity => !needle || entity.canonicalName.toLowerCase().includes(needle) || entity.aliases.some(alias => String(alias).toLowerCase().includes(needle)));
    const take = Math.max(1, Math.min(100, Number(limit) || 50));
    let start = 0;
    if (cursor) {
      try {
        const anchor = typeof cursor === 'object' ? cursor : JSON.parse(cursor);
        const index = items.findIndex(item => item.id === anchor.id && item.canonicalName === anchor.canonicalName);
        start = index >= 0 ? index + 1 : Math.max(0, Number(cursor) || 0);
      } catch {
        start = Math.max(0, Number(cursor) || 0);
      }
    }
    const page = items.slice(start, start + take);
    const last = page.at(-1);
    return {
      items: page,
      nextCursor: start + take < items.length && last ? JSON.stringify({ id: last.id, canonicalName: last.canonicalName }) : null,
      hasMore: start + take < items.length,
    };
  }

  function listCharacters(workspaceId, q = '', cursor = null, limit = 50) {
    if (q && typeof q === 'object') ({ q = '', cursor = null, limit = 50 } = q);
    return entityPage(workspaceId, q, cursor, limit, ['Characters', 'Creatures'], true);
  }

  function listLocations(workspaceId, q = '', cursor = null, limit = 50) {
    if (q && typeof q === 'object') ({ q = '', cursor = null, limit = 50 } = q);
    return entityPage(workspaceId, q, cursor, limit, ['Locations']);
  }

  eventBus?.subscribe(event => {
    if (event.type !== 'changes.changed' || !event.data?.changes?.some(change => change.kind === 'scene')) return;
    const workspaceId = event.workspaceId;
    const revision = revisionOf(workspaceId) + 1;
    revisions.set(workspaceId, revision);
    writeJsonSetting(db, revisionKey(workspaceId), revision);
    Promise.resolve(getScene(workspaceId)).then(scene => {
      scene.revision = revision;
      eventBus.publish({ type: 'scene.changed', workspaceId, revision, data: { scene, source: 'narrative' } });
    }).catch(() => {});
  });

  return { getScene, patchScene, listCharacters, listLocations };
}

module.exports = { createSceneAdapter };
