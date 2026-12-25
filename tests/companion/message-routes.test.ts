// @ts-nocheck
import { describe, expect, test, vi } from 'vitest';
import { validateRequest } from '../../src/shared/companion/contracts';

const require = (await import('node:module')).createRequire(import.meta.url);
const { registerAdapterRoutes } = require('../../src/main/companion/adapters/index.js');

function routeHarness() {
  const routes = [];
  const router = { register: (method, path, handler) => routes.push({ method, path, handler }) };
  const messages = {
    listMessages: vi.fn(), sendMessage: vi.fn(),
    deleteMessage: vi.fn(async input => ({ success: true, ...input })),
    revertToMessage: vi.fn(async input => ({ success: true, ...input })),
    moveMessages: vi.fn(async input => ({ success: true, ...input })),
    planMove: vi.fn(input => ({ success: true, ...input })),
    setExcluded: vi.fn(async input => ({ success: true, ...input })),
    editMessage: vi.fn(async input => ({ success: true, ...input })),
    switchAlternative: vi.fn(async input => ({ success: true, ...input })),
    getDiagnostics: vi.fn(input => ({ success: true, ...input })),
    archiveMessages: vi.fn(async input => ({ success: true, ...input })),
  };
  const noop = () => {};
  registerAdapterRoutes(router, {
    workspaces: { listWorkspaces: noop, getWorkspace: noop, setExperienceMode: noop, getTargets: noop },
    messages, scene: { getScene: noop, patchScene: noop, listCharacters: noop, listLocations: noop },
    turns: { listTurns: noop, listChanges: noop }, runs: {}, status: {},
  });
  return { routes, messages };
}

describe('Companion per-message routes', () => {
  test('delete and revert POST routes delegate with companion source and retry metadata', async () => {
    const { routes, messages } = routeHarness();
    const remove = routes.find(route => route.method === 'POST' && route.path.endsWith('/messages/:messageId/delete'));
    const revert = routes.find(route => route.method === 'POST' && route.path.endsWith('/messages/:messageId/revert'));
    expect(remove).toBeDefined();
    expect(revert).toBeDefined();
    await remove.handler({ params: { workspaceId: 'ws', messageId: 'ai-1' }, body: { idempotencyKey: 'delete-1' } });
    await revert.handler({ params: { workspaceId: 'ws', messageId: 'ai-1' }, body: { expectedRevision: 4 } });
    expect(messages.deleteMessage).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'ws', messageId: 'ai-1', source: 'companion', idempotencyKey: 'delete-1',
    }));
    expect(messages.revertToMessage).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'ws', messageId: 'ai-1', source: 'companion', expectedRevision: 4,
    }));
  });

  test('move, exclusion, edit, and alternative commands share the mutation service', async () => {
    const { routes, messages } = routeHarness();
    const move = routes.find(route => route.path.endsWith('/messages/move'));
    const plan = routes.find(route => route.path.endsWith('/messages/move/plan'));
    const patch = routes.find(route => route.method === 'PATCH' && route.path.endsWith('/messages/:messageId'));
    expect(move).toBeDefined();
    expect(plan).toBeDefined();
    expect(patch).toBeDefined();
    await move.handler({ params: { workspaceId: 'ws' }, body: { messageIds: ['m1'], toThread: 'chat' } });
    await plan.handler({ params: { workspaceId: 'ws' }, body: { messageIds: ['m1'], toThread: 'chat' } });
    await patch.handler({ params: { workspaceId: 'ws', messageId: 'm1' }, body: { excluded: true } });
    await patch.handler({ params: { workspaceId: 'ws', messageId: 'm1' }, body: { activeIndex: 1 } });
    await patch.handler({ params: { workspaceId: 'ws', messageId: 'm1' }, body: { content: 'Edited' } });
    expect(messages.moveMessages).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', messageIds: ['m1'], toThread: 'chat', source: 'companion' }));
    expect(messages.planMove).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', messageIds: ['m1'], toThread: 'chat' }));
    expect(messages.setExcluded).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', messageIds: ['m1'], excluded: true, source: 'companion' }));
    expect(messages.switchAlternative).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', messageId: 'm1', activeIndex: 1, source: 'companion' }));
    expect(messages.editMessage).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', messageId: 'm1', content: 'Edited', source: 'companion' }));
  });

  test('validates revisioned command bodies without weakening the existing send schema', () => {
    expect(validateRequest('deleteMessage', { expectedRevision: 2, idempotencyKey: 'd1', deleteAttachedFilesFromMemory: true }).success).toBe(true);
    expect(validateRequest('moveMessages', { messageIds: ['m1'], toThread: 'chat', rebuildMixed: true, profileId: 'p1' }).success).toBe(true);
    expect(validateRequest('updateMessage', { content: 'Changed' }).success).toBe(true);
    expect(validateRequest('updateMessage', { activeIndex: 1 }).success).toBe(true);
    expect(validateRequest('moveMessages', { messageIds: 'm1', toThread: 'other' }).success).toBe(false);
    expect(validateRequest('sendMessage', { thread: 'chat', content: 'Hello', targetId: 'p1' }).success).toBe(true);
  });

  test('exposes full diagnostics and archive routes', async () => {
    const { routes, messages } = routeHarness();
    const diagnostics = routes.find(route => route.path.endsWith('/messages/:messageId/diagnostics'));
    const archive = routes.find(route => route.path.endsWith('/archive'));
    expect(diagnostics).toBeDefined();
    expect(archive).toBeDefined();
    await diagnostics.handler({ params: { workspaceId: 'ws', messageId: 'm1' } });
    await archive.handler({ params: { workspaceId: 'ws' }, body: { thread: 'roleplay', messageIds: ['m1'] } });
    expect(messages.getDiagnostics).toHaveBeenCalledWith({ workspaceId: 'ws', messageId: 'm1' });
    expect(messages.archiveMessages).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', thread: 'roleplay', messageIds: ['m1'] }));
  });
});
