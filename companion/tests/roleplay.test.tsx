// @ts-nocheck
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { SceneStore } from '../src/features/roleplay/scene-store';
import { activateArea, areaCapability } from '../src/features/workspace/area';
import { SceneSheet } from '../src/features/roleplay/SceneSheet';

describe('Companion Roleplay scene', () => {
  test('stops pagination when the panel closes during a request', async () => {
    const client = {
      getScene: async () => ({}), getWorkspaceStatus: async () => ({}),
      listTurns: vi.fn().mockResolvedValue({ items: [], hasMore: true, nextCursor: 'next' }),
    };
    const store = new SceneStore({ client, workspaceId: 'w1' });
    const loading = store.load();
    store.cancelLoad();
    expect(await loading).toBeNull();
    expect(client.listTurns).toHaveBeenCalledOnce();
  });

  test('uses the newest scene revision even when earlier reads finish late', async () => {
    let resolveFirst;
    const client = {
      getScene: vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
        .mockResolvedValue({ revision: 7 }),
      getWorkspaceStatus: async () => ({}), listTurns: async () => [],
    };
    const store = new SceneStore({ client, workspaceId: 'w1' });
    const first = store.load();
    await store.load();
    resolveFirst({ revision: 6 });
    await first;
    expect(store.scene.revision).toBe(7);
  });

  test('adds and removes characters through scene patches', async () => {
    const scene = { revision: 7, playerEntityId: 'player', locationId: 'loc1', participantIds: ['player'], possibleObserverIds: [], nearbyIds: [], objectIds: [] };
    const client = {
      patchScene: vi.fn().mockImplementation(async (workspaceId, body) => ({
        revision: body.expectedRevision + 1,
        scene: { ...scene, ...body.patch, revision: body.expectedRevision + 1 },
        change: { status: 'applied' },
      })),
    };
    const store = new SceneStore({ client, workspaceId: 'w1' });
    store.scene = scene;
    await store.addCharacter('e1');
    expect(client.patchScene).toHaveBeenCalledWith('w1', expect.objectContaining({
      patch: expect.objectContaining({ participantIds: expect.arrayContaining(['e1']) }),
    }));
    await store.removeCharacter('e1');
    expect(client.patchScene).toHaveBeenLastCalledWith('w1', expect.objectContaining({
      patch: expect.objectContaining({ participantIds: ['player'], nearbyIds: [], possibleObserverIds: [] }),
    }));
  });

  test('preserves cast on a location-only patch', async () => {
    const client = { patchScene: vi.fn().mockResolvedValue({ revision: 8, scene: {}, change: {} }) };
    const store = new SceneStore({ client, workspaceId: 'w1' });
    store.scene = { revision: 7, participantIds: ['player'], nearbyIds: [], possibleObserverIds: [] };
    await store.patch({ locationId: 'loc2' });
    expect(client.patchScene).toHaveBeenCalledWith('w1', expect.objectContaining({ patch: { locationId: 'loc2' } }));
  });

  test('keeps area and experience mode synchronized independently', async () => {
    const client = { activateSession: vi.fn().mockResolvedValue({}), setExperienceMode: vi.fn() };
    await activateArea(client, 'w1', 'writing');
    expect(client.activateSession).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', area: 'writing' }));
    expect(client.setExperienceMode).not.toHaveBeenCalled();
    expect(areaCapability('writing')).toBe('shell');
    expect(areaCapability('chat')).toBe('full');
  });

  test('renders cast, turns, and aggregate completion', () => {
    const html = renderToStaticMarkup(React.createElement(SceneSheet, {
      scene: { playerEntityId: 'player', participantIds: ['player', 'eli'], nearbyIds: [], possibleObserverIds: [] },
      characters: [{ id: 'eli', canonicalName: 'Eli', type: 'Characters' }],
      turns: [{ key: 'turn12', turnNumber: 12, changes: [{ id: 'c1', kind: 'scene', status: 'pending' }, { id: 'c2', kind: 'inventory', status: 'applied' }] }],
      status: { allModelCallsComplete: true, pendingReviewCount: 1 },
      onAdd: () => {}, onRemove: () => {}, onPresence: () => {}, onPatch: () => {},
    }));
    expect(html).toContain('Eli');
    expect(html).toContain('Turn 12');
    expect(html).toContain('All model calls complete');
    expect(html).toContain('1 change needs review');
    expect(html).not.toContain('Actions for player');
    expect(html).toContain('Actions for Eli');
    expect(html).not.toContain('Portrait unavailable');
  });

  test('prioritizes actual changes and labels unnumbered entries without inventing turn numbers', () => {
    const html = renderToStaticMarkup(React.createElement(SceneSheet, {
      scene: {}, characters: [], turns: [
        { key: 't10', turnNumber: 10, changes: [] },
        { key: 't9', turnNumber: 9, changes: [] },
        { key: 'edit', manual: true, changes: [{ id: '1', kind: 'inventory', status: 'applied' }] },
        { key: 'recent', changes: [{ id: '2', kind: 'scene', status: 'pending' }] },
      ], status: {}, onAdd: () => {}, onRemove: () => {}, onPresence: () => {}, onPatch: () => {},
    }));
    expect(html).toContain('Your edits');
    expect(html).toContain('Recent change');
    expect(html).toContain('All turns');
    expect(html).not.toContain('Turn 9');
    expect(html).not.toContain('Turn —');
  });

  test('distinguishes queued and stalled Narrative State states', () => {
    const queued = renderToStaticMarkup(React.createElement(SceneSheet, {
      scene: {}, characters: [], turns: [], status: { allModelCallsComplete: false, scenePass: 'complete', storyPass: 'queued' },
      onAdd: () => {}, onRemove: () => {}, onPresence: () => {}, onPatch: () => {},
    }));
    expect(queued).toContain('Story pass queued');
    const stalled = renderToStaticMarkup(React.createElement(SceneSheet, {
      scene: {}, characters: [], turns: [], status: { allModelCallsComplete: false, attentionRequired: true, storyPass: 'stalled' },
      onAdd: () => {}, onRemove: () => {}, onPresence: () => {}, onPatch: () => {},
    }));
    expect(stalled).toContain('Narrative State needs attention');
  });
});
