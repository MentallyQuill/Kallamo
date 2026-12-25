// @ts-nocheck
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { parseAppPath, parseWorkspacePath, threadForArea, workspacePath } from '../src/app/routes';
import { createSessionStore } from '../src/lib/session-store';
import { parseEventStreamChunk } from '../src/lib/events';
import { createCompanionClient } from '../src/lib/api-client';
import { SceneStore } from '../src/features/roleplay/scene-store';
import { Dialog } from '../src/components/Dialog';
import { MessageMarkdown } from '../src/features/chat/MessageMarkdown';
import { connectionBaseUrl, forgetConnection, readConnectionHistory, rememberConnection } from '../src/lib/connection';
import { applyInterfacePreferences } from '../src/lib/theme';

describe('Companion review regressions', () => {
  test('restores workspace, dashboard, and settings routes safely', () => {
    expect(parseWorkspacePath('/workspaces/w%201/roleplay')).toEqual({ workspaceId: 'w 1', area: 'roleplay' });
    expect(parseAppPath('/settings')).toEqual({ kind: 'settings' });
    expect(parseAppPath('/workspaces')).toEqual({ kind: 'dashboard' });
    expect(parseAppPath('/')).toEqual({ kind: 'root' });
    expect(parseAppPath('/workspaces/w1/unknown')).toMatchObject({ kind: 'workspace', area: 'roleplay' });
    expect(workspacePath('w 1', 'chat')).toBe('/workspaces/w%201/chat');
    expect(threadForArea('writing')).toBe('chat');
    expect(threadForArea('writing', 'roleplay')).toBe('roleplay');
  });

  test('normalizes HTTP, HTTPS, and IPv6 connection URLs', () => {
    expect(connectionBaseUrl({ host: '::1', port: 47343, protocol: 'https' })).toBe('https://[::1]:47343');
    expect(connectionBaseUrl({ host: '100.64.0.1:1234', port: 47343 })).toBe('http://100.64.0.1:47343');
    expect(connectionBaseUrl({ host: '[fd7a::1]:1234', port: 47343 })).toBe('http://[fd7a::1]:47343');
  });

  test('remembers saved connections and forgets only the revoked token', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) || null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    rememberConnection({ host: 'one', port: 47343, protocol: 'http', token: 'token-one' });
    rememberConnection({ host: 'two', port: 47343, protocol: 'https', token: 'token-two' });
    expect(readConnectionHistory()).toHaveLength(2);
    forgetConnection({ host: 'one', port: 47343, protocol: 'http', token: 'token-one' });
    expect(readConnectionHistory().map(connection => connection.host)).toEqual(['two']);
    vi.unstubAllGlobals();
  });

  test('applies Kallamo interface preferences without exposing advanced settings', () => {
    const setProperty = vi.fn();
    const root = { style: { setProperty }, dataset: {}, classList: { toggle: vi.fn() } };
    const body = { style: {} };
    vi.stubGlobal('document', { documentElement: root, body });
    applyInterfacePreferences({ interface: { accentColor: '#123ABC', fontSize: 'large', fontFamily: 'serif', layout: 'document', blur: false } });
    expect(setProperty).toHaveBeenCalledWith('--app-accent', '#123ABC');
    expect(setProperty).toHaveBeenCalledWith('--interface-font-scale', '1.25');
    expect(root.dataset.layout).toBe('document');
    expect(root.dataset.blur).toBe('off');
    expect(body.style.fontFamily).toContain('Merriweather');
    vi.unstubAllGlobals();
  });

  test('only applies session events and preserves newer revisions', async () => {
    const client = {
      getSession: vi.fn().mockResolvedValue({ workspaceId: 'w1', area: 'chat', thread: 'chat', revision: 1 }),
      listWorkspaces: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
    };
    const store = createSessionStore(client);
    await store.connect();
    expect(store.handleSessionEvent({ type: 'generation.token', data: { workspaceId: 'w1', revision: 99 } })).toBe(false);
    expect(store.session.revision).toBe(1);
    expect(store.handleSessionEvent({ type: 'session.changed', data: { workspaceId: 'w1', area: 'roleplay', thread: 'roleplay', revision: 2 } })).toBe(true);
    expect(store.session.area).toBe('roleplay');
    expect(store.handleSessionEvent({ type: 'session.changed', data: { workspaceId: 'w1', area: 'chat', thread: 'chat', revision: 2 } })).toBe(false);
  });

  test('loads every workspace page', async () => {
    const client = {
      listWorkspaces: vi.fn()
        .mockResolvedValueOnce({ items: [{ id: 'w1' }], nextCursor: 'next', hasMore: true })
        .mockResolvedValueOnce({ items: [{ id: 'w2' }], nextCursor: null, hasMore: false }),
    };
    const store = createSessionStore(client);
    expect((await store.listAllWorkspaces()).map(item => item.id)).toEqual(['w1', 'w2']);
    expect(client.listWorkspaces).toHaveBeenNthCalledWith(2, { cursor: 'next' });
  });

  test('does not let null or older snapshots erase a newer SSE session', async () => {
    const client = {
      getSession: vi.fn().mockResolvedValue(null),
      listWorkspaces: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
    };
    const store = createSessionStore(client);
    store.session = { workspaceId: 'w1', area: 'chat', thread: 'chat', revision: 5 };
    await store.connect();
    expect(store.session.revision).toBe(5);
    client.getSession.mockResolvedValue({ workspaceId: 'w2', area: 'chat', thread: 'chat', revision: 4 });
    await store.connect();
    expect(store.session.revision).toBe(5);
  });

  test('skips malformed SSE frames and normalizes resync control events', () => {
    const events = parseEventStreamChunk('data: {not-json}\n\nevent: resync\ndata: {"epoch":"new-epoch"}\n\n');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'resync', epoch: 'new-epoch', data: { epoch: 'new-epoch' } });
  });

  test('maps network failures to retryable bridge errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const client = createCompanionClient({ baseUrl: 'http://127.0.0.1:47343', token: 'token' });
    await expect(client.getSession()).rejects.toMatchObject({ code: 'bridge_unavailable', retryable: true, status: 0 });
    vi.unstubAllGlobals();
  });

  test('moves a character to observer presence without duplicate buckets', async () => {
    const client = { patchScene: vi.fn().mockResolvedValue({ scene: {}, revision: 8 }) };
    const store = new SceneStore({ client, workspaceId: 'w1' });
    store.scene = { revision: 7, participantIds: ['player', 'eli'], nearbyIds: ['eli'], possibleObserverIds: [] };
    await store.setPresence('eli', 'observer');
    expect(client.patchScene).toHaveBeenCalledWith('w1', expect.objectContaining({
      patch: { participantIds: ['player'], nearbyIds: [], possibleObserverIds: ['eli'] },
    }));
  });

  test('renders an accessible modal dialog shell', () => {
    const html = renderToStaticMarkup(React.createElement(Dialog, { label: 'Scene and changes', onClose: () => {} }, React.createElement('button', null, 'Close')));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Scene and changes"');
  });

  test('renders safe Markdown without injecting raw HTML', () => {
    const html = renderToStaticMarkup(React.createElement(MessageMarkdown, { content: '**Bold** [Kallamo](https://example.com) <script>alert(1)</script>' }));
    expect(html).toContain('<strong>Bold</strong>');
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain('<script>');
  });

  test('keeps inline code, unmatched quotes and narration outside dialogue', () => {
    const content = 'He paused — then left.\n— Hello — she said — goodbye\n`"literal"` «Oui» "unclosed';
    const html = renderToStaticMarkup(React.createElement(MessageMarkdown, { content }));
    expect(html.match(/data-mark="dash"/g)).toHaveLength(2);
    expect(html).toContain('data-mark="guillemets">«Oui»</span>');
    expect(html).not.toContain('data-mark="quotes"');
    expect(html).toContain('</span> — she said — <span');
  });

  test('loads every page of Roleplay turns', async () => {
    const client = {
      getScene: vi.fn().mockResolvedValue({ revision: 1 }),
      getWorkspaceStatus: vi.fn().mockResolvedValue({ allModelCallsComplete: true, thread: 'roleplay' }),
      listTurns: vi.fn()
        .mockResolvedValueOnce({ items: [{ key: 'new' }], nextCursor: 'older', hasMore: true })
        .mockResolvedValueOnce({ items: [{ key: 'old' }], hasMore: false }),
    };
    const store = new SceneStore({ client, workspaceId: 'w1' });
    await store.load();
    expect(store.turns.map(turn => turn.key)).toEqual(['new', 'old']);
    expect(client.listTurns).toHaveBeenNthCalledWith(2, 'w1', { cursor: 'older', limit: 50 });
    expect(client.getWorkspaceStatus).toHaveBeenCalledWith('w1', { thread: 'roleplay' });
  });

  test('loads beyond one hundred turn and workspace pages', async () => {
    const turnClient = {
      listTurns: vi.fn().mockImplementation((workspaceId, query = {}) => {
        const page = query.cursor ? Number(query.cursor) : 0;
        return Promise.resolve({
          items: [{ key: `turn-${page}` }],
          nextCursor: page < 100 ? String(page + 1) : null,
          hasMore: page < 100,
        });
      }),
    };
    const sceneStore = new SceneStore({ client: turnClient, workspaceId: 'w1' });
    expect(await sceneStore.listAllTurns()).toHaveLength(101);

    const workspaceClient = {
      listWorkspaces: vi.fn().mockImplementation((query = {}) => {
        const page = query.cursor ? Number(query.cursor) : 0;
        return Promise.resolve({
          items: [{ id: `w${page}` }],
          nextCursor: page < 100 ? String(page + 1) : null,
          hasMore: page < 100,
        });
      }),
    };
    const sessionStore = createSessionStore(workspaceClient);
    expect(await sessionStore.listAllWorkspaces()).toHaveLength(101);
  });
});
