const COMPLETE_PASSES = new Set(['complete', 'completed', 'skipped', 'not_applicable']);
const COMPLETE_GENERATIONS = new Set(['complete', 'completed', 'skipped', 'not_applicable', 'cancelled']);

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function aggregateTurnStatus(input) {
  const generation = input.generation || 'complete';
  const scenePass = input.scenePass || 'pending';
  const storyPass = input.storyPass || 'pending';
  const pendingReviewCount = Number(input.pendingReviewCount || 0);
  const attentionRequired = Boolean(input.attentionRequired)
    || generation === 'failed' || scenePass === 'failed' || scenePass === 'stalled'
    || storyPass === 'failed' || storyPass === 'stalled';
  const generationComplete = COMPLETE_GENERATIONS.has(generation);
  return {
    generation, scenePass, storyPass, pendingReviewCount,
    reviewRequired: pendingReviewCount > 0,
    allModelCallsComplete: generationComplete && COMPLETE_PASSES.has(scenePass) && COMPLETE_PASSES.has(storyPass) && !attentionRequired,
    attentionRequired,
  };
}

function experienceMode(db, workspaceId) {
  if (!hasTable(db, 'workspace_experience_modes')) return 'standard';
  return db.prepare('SELECT mode FROM workspace_experience_modes WHERE workspace_id = ?').get(workspaceId)?.mode || 'standard';
}

function latestOrigin(db, workspaceId, thread = null) {
  if (thread && hasTable(db, 'messages')) {
    const message = db.prepare("SELECT id FROM messages WHERE chatId = ? AND thread = ? AND role = 'ai' ORDER BY rowid DESC LIMIT 1").get(workspaceId, thread);
    if (message?.id) return message.id;
  }
  if (hasTable(db, 'roleplay_message_frames')) {
    const frame = db.prepare('SELECT origin_id FROM roleplay_message_frames WHERE workspace_id = ? ORDER BY created_at DESC, origin_id DESC LIMIT 1').get(workspaceId);
    if (frame?.origin_id) return frame.origin_id;
  }
  if (hasTable(db, 'narrative_state_jobs')) {
    return db.prepare('SELECT origin_id FROM narrative_state_jobs WHERE workspace_id = ? ORDER BY rowid DESC LIMIT 1').get(workspaceId)?.origin_id || null;
  }
  return null;
}

function latestJob(db, table, workspaceId, originId) {
  if (!hasTable(db, table)) return null;
  const row = originId
    ? db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ? AND origin_id = ? ORDER BY rowid DESC LIMIT 1`).get(workspaceId, originId)
    : db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ? ORDER BY rowid DESC LIMIT 1`).get(workspaceId);
  if (!row) return null;
  if (Number(row.attempts || 0) >= 3 && ['pending', 'queued', 'processing', 'running'].includes(row.status)) {
    return { ...row, status: 'stalled' };
  }
  return row;
}

function pendingReviewCount(db, workspaceId) {
  const tables = [
    'roleplay_scene_changes', 'roleplay_inventory_changes', 'roleplay_resource_changes',
    'roleplay_entity_changes', 'roleplay_condition_changes', 'roleplay_skill_changes',
    'roleplay_progress_changes', 'narrative_events',
  ];
  let count = 0;
  for (const table of tables) {
    if (!hasTable(db, table)) continue;
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE workspace_id = ? AND status IN ('pending', 'proposed', 'conflicting')`).get(workspaceId);
    count += Number(row?.count || 0);
  }
  return count;
}

function createStatusService({ db, runRegistry }) {
  function getWorkspaceStatus(workspaceId, thread = null) {
    const active = runRegistry?.getActiveRun?.(workspaceId, thread) || runRegistry?.getLatestRun?.(workspaceId, thread) || null;
    const statusThread = active?.thread || thread || null;
    const mode = experienceMode(db, workspaceId, statusThread === 'roleplay' ? 'roleplay' : 'standard');
    const roleplayPasses = statusThread ? mode === 'roleplay' && statusThread === 'roleplay' : mode === 'roleplay';
    const originId = active?.originId || latestOrigin(db, workspaceId, statusThread);
    const sceneJob = roleplayPasses ? latestJob(db, 'narrative_state_jobs', workspaceId, originId) : null;
    const storyJob = roleplayPasses ? latestJob(db, 'narrative_story_jobs', workspaceId, originId) : null;
    const scenePass = !roleplayPasses ? 'not_applicable' : sceneJob?.status || 'pending';
    const storyPass = !roleplayPasses ? 'not_applicable' : storyJob?.status || 'pending';
    return {
      workspaceId, runId: active?.runId || null, thread: statusThread, experienceMode: mode, originId,
      ...aggregateTurnStatus({
        generation: active?.state || 'complete', scenePass, storyPass,
        pendingReviewCount: pendingReviewCount(db, workspaceId),
      }),
    };
  }

  return { getWorkspaceStatus };
}

module.exports = { aggregateTurnStatus, createStatusService };
