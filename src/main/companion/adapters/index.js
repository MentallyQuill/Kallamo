function registerAdapterRoutes(router, adapters) {
  const { workspaces, messages, scene, turns, status, runs } = adapters;
  router.register('GET', '/api/v1/workspaces', async ({ query }) => workspaces.listWorkspaces(query));
  router.register('GET', '/api/v1/workspaces/:workspaceId', async ({ params }) => {
    const workspace = await workspaces.getWorkspace(params.workspaceId);
    return workspace || { status: 404, body: { error: { code: 'not_found', message: 'Workspace not found.', retryable: false } } };
  });
  router.register('POST', '/api/v1/workspaces/:workspaceId/experience-mode', async ({ params, body }) => ({
    success: true, mode: workspaces.setExperienceMode(params.workspaceId, body.mode),
  }));
  router.register('GET', '/api/v1/workspaces/:workspaceId/targets', async ({ params }) => workspaces.getTargets(params.workspaceId));
  router.register('GET', '/api/v1/workspaces/:workspaceId/messages', async ({ params, query }) => messages.listMessages({ workspaceId: params.workspaceId, ...query }));
  router.register('POST', '/api/v1/workspaces/:workspaceId/messages', async ({ params, body }) => ({
    status: 202, body: await messages.sendMessage({ workspaceId: params.workspaceId, ...body }),
  }));
  if (messages.deleteMessage) router.register('POST', '/api/v1/workspaces/:workspaceId/messages/:messageId/delete', async ({ params, body }) => ({
    success: true, ...await messages.deleteMessage({ workspaceId: params.workspaceId, messageId: params.messageId, ...body, source: 'companion' }),
  }));
  if (messages.revertToMessage) router.register('POST', '/api/v1/workspaces/:workspaceId/messages/:messageId/revert', async ({ params, body }) => ({
    success: true, ...await messages.revertToMessage({ workspaceId: params.workspaceId, messageId: params.messageId, ...body, source: 'companion' }),
  }));
  if (messages.moveMessages) router.register('POST', '/api/v1/workspaces/:workspaceId/messages/move', async ({ params, body }) => ({
    success: true, ...await messages.moveMessages({ workspaceId: params.workspaceId, ...body, source: 'companion' }),
  }));
  if (messages.planMove) router.register('POST', '/api/v1/workspaces/:workspaceId/messages/move/plan', async ({ params, body }) => ({
    ...await messages.planMove({ workspaceId: params.workspaceId, ...body }),
  }));
  if (messages.setExcluded || messages.editMessage || messages.switchAlternative) router.register('PATCH', '/api/v1/workspaces/:workspaceId/messages/:messageId', async ({ params, body }) => {
    const retry = { expectedRevision: body.expectedRevision, idempotencyKey: body.idempotencyKey };
    if (body.activeIndex !== undefined && messages.switchAlternative) {
      return { success: true, ...await messages.switchAlternative({ workspaceId: params.workspaceId, messageId: params.messageId, activeIndex: body.activeIndex, ...retry, source: 'companion' }) };
    }
    if (body.excluded !== undefined && messages.setExcluded) {
      return { success: true, ...await messages.setExcluded({ workspaceId: params.workspaceId, messageIds: body.messageIds || [params.messageId], excluded: body.excluded, ...retry, source: 'companion' }) };
    }
    if (body.content !== undefined && messages.editMessage) {
      return { success: true, ...await messages.editMessage({ workspaceId: params.workspaceId, messageId: params.messageId, content: body.content, ...retry, source: 'companion' }) };
    }
    return { status: 400, body: { error: { code: 'invalid_request', message: 'Provide content, excluded, or activeIndex.', retryable: false } } };
  });
  if (messages.getDiagnostics) router.register('GET', '/api/v1/workspaces/:workspaceId/messages/:messageId/diagnostics', async ({ params }) => (
    messages.getDiagnostics({ workspaceId: params.workspaceId, messageId: params.messageId })
  ));
  if (messages.archiveMessages) router.register('POST', '/api/v1/workspaces/:workspaceId/archive', async ({ params, body }) => ({
    success: true, ...await messages.archiveMessages({ workspaceId: params.workspaceId, ...body }),
  }));
  router.register('GET', '/api/v1/workspaces/:workspaceId/scene', async ({ params }) => scene.getScene(params.workspaceId));
  router.register('PATCH', '/api/v1/workspaces/:workspaceId/scene', async ({ params, body }) => {
    const result = await scene.patchScene({ workspaceId: params.workspaceId, ...body });
    if (result.error) return {
      status: ['scene_conflict', 'idempotency_conflict'].includes(result.error.code) ? 409 : 400,
      body: { error: { code: result.error.code, message: result.error.message || 'Scene patch failed.', retryable: false, details: { current: result.error.current || null } } },
    };
    return result;
  });
  router.register('GET', '/api/v1/workspaces/:workspaceId/characters', async ({ params, query }) => scene.listCharacters(params.workspaceId, query));
  router.register('GET', '/api/v1/workspaces/:workspaceId/locations', async ({ params, query }) => scene.listLocations(params.workspaceId, query));
  router.register('GET', '/api/v1/workspaces/:workspaceId/turns', async ({ params, query }) => turns.listTurns({ workspaceId: params.workspaceId, ...query }));
  router.register('GET', '/api/v1/workspaces/:workspaceId/changes', async ({ params, query }) => turns.listChanges({ workspaceId: params.workspaceId, ...query }));
  if (status?.getWorkspaceStatus) {
    router.register('GET', '/api/v1/workspaces/:workspaceId/status', async ({ params, query }) => status.getWorkspaceStatus(params.workspaceId, query.thread || null));
  }
  if (runs?.getRun) router.register('GET', '/api/v1/runs/:runId', async ({ params }) => {
    const run = runs.getRun(params.runId);
    return run || { status: 404, body: { error: { code: 'not_found', message: 'Run not found or expired.', retryable: false } } };
  });
  if (runs?.cancelRun) router.register('POST', '/api/v1/runs/:runId/cancel', async ({ params }) => {
    const run = await runs.cancelRun(params.runId);
    return run || { status: 404, body: { error: { code: 'not_found', message: 'Run not found or expired.', retryable: false } } };
  });
}

module.exports = { registerAdapterRoutes };
