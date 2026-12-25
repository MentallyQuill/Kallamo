// @ts-nocheck
import { describe, expect, test } from 'vitest';
import {
  API_VERSION,
  EVENT_TYPES,
  validateEvent,
  validateRequest,
  validateQuery,
} from '../../src/shared/companion/contracts';

describe('Kallamo Companion v1 contracts', () => {
  test('validates session, message, scene, error, and event envelopes', () => {
    expect(API_VERSION).toBe('v1');
    expect(validateRequest('session', {
      workspaceId: 'w1', area: 'chat', thread: 'chat',
    }).success).toBe(true);
    expect(validateRequest('session', {
      workspaceId: 'w1', area: 'unknown', thread: 'chat',
    }).success).toBe(false);
    expect(validateRequest('sendMessage', {
      thread: 'roleplay', content: 'Hello', targetId: 'profile-1',
    }).success).toBe(true);
    expect(validateRequest('patchScene', {
      expectedRevision: 7,
      patch: { participantIds: ['p1'], nearbyIds: [] },
    }).success).toBe(true);
    expect(validateRequest('error', {
      error: { code: 'scene_conflict', message: 'Conflict', retryable: false },
    }).success).toBe(true);
    expect(validateEvent({
      id: 'e1', epoch: 'x', type: 'generation.token', workspaceId: 'w1',
      revision: 1, timestamp: '2026-12-24T10:00:00.000Z', data: {},
    }).success).toBe(true);
  });

  test('rejects malformed required fields and preserves additive optional fields', () => {
    expect(validateRequest('session', { area: 'chat', thread: 'chat' }).success).toBe(false);
    expect(validateRequest('session', {
      workspaceId: 'w1', area: 'chat', thread: 'chat', futureOption: true,
    }).success).toBe(true);
    expect(validateRequest('patchScene', {
      patch: { participantIds: 'not-an-array' },
    }).success).toBe(false);
    expect(validateEvent({
      id: 'e1', epoch: 'x', type: 'generation.token', workspaceId: 'w1',
      revision: 1, timestamp: 'not-a-date', data: {},
    }).success).toBe(false);
  });

  test('exposes every required event family', () => {
    for (const type of [
      'session.changed', 'workspace.changed', 'preferences.changed', 'messages.changed',
      'generation.started', 'generation.progress', 'generation.token',
      'generation.completed', 'generation.failed', 'generation.cancelled',
      'narrative.status', 'scene.changed', 'changes.changed',
      'run.error', 'run.overflow',
    ]) {
      expect(EVENT_TYPES).toContain(type);
    }
  });

  test('covers every v1 command and read route', () => {
    const validBodies = {
      health: {}, capabilities: {}, preferences: {},
      session: { workspaceId: 'w1', area: 'chat', thread: 'chat' },
      pair: { code: '123456', deviceName: 'Phone' },
      devices: {}, deviceRotate: {}, deviceRevoke: {},
      workspaces: {}, workspace: {},
      experienceMode: { mode: 'roleplay' }, targets: {},
      messages: { thread: 'chat' },
      sendMessage: { thread: 'chat', content: 'Hello', targetId: 'p1' },
      cancelRun: {}, run: {}, status: {}, scene: {},
      patchScene: { patch: { participantIds: [] } },
      characters: {}, locations: {}, turns: {}, changes: {}, events: {}, media: {},
    };
    for (const [route, body] of Object.entries(validBodies)) {
      expect(validateRequest(route, body).success).toBe(true);
    }
    expect(validateRequest('not-a-route', {}).success).toBe(false);
  });

  test('validates every declared event type', () => {
    for (const type of EVENT_TYPES) {
      expect(validateEvent({
        id: 'e1', epoch: 'x', type, workspaceId: 'w1', revision: 1,
        timestamp: '2026-12-24T10:00:00.000Z', data: {},
      }).success).toBe(true);
    }
  });

  test('validates HTTP query contracts without weakening body validation', () => {
    expect(validateQuery('messages', { thread: 'chat', limit: '50' }).success).toBe(true);
    expect(validateQuery('messages', { thread: 'chat', limit: '0' }).success).toBe(false);
    expect(validateQuery('turns', { cursor: 'anchor', limit: '12' }).success).toBe(true);
    expect(validateQuery('status', { thread: 'roleplay' }).success).toBe(true);
    expect(validateQuery('status', { thread: 'other' }).success).toBe(false);
    expect(validateQuery('changes', { status: 'pending' }).success).toBe(true);
    expect(validateQuery('changes', { status: 'unknown' }).success).toBe(false);
  });
});
