// @ts-nocheck
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { createCompanionClient } from '../src/lib/api-client';
import { pairConnection, pageEndpoint, savedConnection, CONNECTION_KEY, CONNECTION_HISTORY_KEY } from '../src/lib/connection';
import { createSessionStore } from '../src/lib/session-store';
import { WorkspacePicker } from '../src/features/workspaces/WorkspacePicker';
import { ConnectionScreen } from '../src/features/connection/ConnectionScreen';

describe('Companion connection and workspaces', () => {
  test.each([
    ['http://10.0.0.20:47343/', '10.0.0.20', '47343', 'http'],
    ['http://[fd7a::1]:8788/', 'fd7a::1', '8788', 'http'],
    ['https://desktop.example.ts.net/', 'desktop.example.ts.net', '443', 'https'],
    ['http://192.168.1.9/', '192.168.1.9', '80', 'http'],
    ['file:///index.html', '127.0.0.1', '47343', 'http'],
  ])('uses the page endpoint automatically for %s', (url, host, port, protocol) => {
    expect(pageEndpoint(new URL(url))).toEqual({ host, port: Number(port), protocol });
    const html = renderToStaticMarkup(React.createElement(ConnectionScreen, { client: {}, onConnected: vi.fn() }));
    expect(html).not.toMatch(/>Host|>Port|>Protocol|Saved connections/);
    expect(html.match(/<input/g)).toHaveLength(1);
    expect(html).toContain('Pairing code');
  });

  test('only restores credentials for the page origin, including from old history', () => {
    const match = { host: 'desktop', port: 443, protocol: 'https', token: 'match' };
    const storage = new Map();
    vi.stubGlobal('location', new URL('https://desktop/settings'));
    vi.stubGlobal('localStorage', { getItem: key => storage.get(key) });
    try {
      storage.set(CONNECTION_KEY, JSON.stringify({ ...match, host: 'other' }));
      const others = [{ ...match, port: 47343 }, { ...match, protocol: 'http' }];
      storage.set(CONNECTION_HISTORY_KEY, JSON.stringify(others));
      expect(savedConnection()).toBeNull();
      storage.set(CONNECTION_HISTORY_KEY, JSON.stringify([...others, match]));
      expect(savedConnection()).toMatchObject(match);
    } finally { vi.unstubAllGlobals(); }
  });

  test('pairs the current browser and activates a workspace', async () => {
    const client = {
      baseUrl: 'http://localhost:7342',
      pair: vi.fn().mockResolvedValue({ deviceId: 'd1', token: 'new-token' }),
      setToken: vi.fn(),
      activateSession: vi.fn().mockResolvedValue({ workspaceId: 'w1', revision: 1 }),
    };
    const result = await pairConnection(client, { code: '123456', deviceName: 'Phone' });
    expect(client.pair).toHaveBeenCalledWith(expect.objectContaining({ code: '123456' }));
    expect(client.setToken).toHaveBeenCalledWith('new-token');
    const store = createSessionStore(client);
    await store.activateWorkspace('w1');
    expect(client.activateSession).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1' }));
    expect(result).toMatchObject({ token: 'new-token', host: 'localhost', port: 7342, protocol: 'http' });
  });

  test('replaces the bearer token on the API client', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ deviceId: 'd1', token: 'next-token' }) })
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ workspaceId: 'w1', revision: 1 }) });
    vi.stubGlobal('fetch', fetchMock);
    const client = createCompanionClient({ baseUrl: 'http://localhost:7342', token: 'old-token' });
    const paired = await client.pair({ code: '123456' });
    client.setToken(paired.token);
    await client.activateSession({ workspaceId: 'w1', area: 'chat', thread: 'chat' });
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer next-token');
  });

  test('shows a stale session instead of overwriting it', async () => {
    const client = {
      activateSession: vi.fn().mockRejectedValue({ code: 'session_conflict', current: { workspaceId: 'w2', revision: 4 } }),
    };
    const store = createSessionStore(client);
    store.session = { workspaceId: 'w1', revision: 2 };
    await store.activateWorkspace('w2');
    expect(store.session.workspaceId).toBe('w1');
    expect(store.error).toMatchObject({ code: 'session_conflict', current: { workspaceId: 'w2', revision: 4 } });
  });

  test('renders the most recent workspace once, plus pinned rows and compact activity details', () => {
    const html = renderToStaticMarkup(React.createElement(WorkspacePicker, {
      workspaces: [
        { id: 'a', title: 'Sea Glass', messageCount: 1, updatedAt: 300, experienceMode: 'roleplay', roleplayScene: { locationName: 'The harbor' } },
        { id: 'b', title: 'Driftwood', updatedAt: 200 },
        { id: 'c', title: 'North Pier', updatedAt: 100, isPinned: true },
      ], onSelect: vi.fn(),
    }));
    expect(html).toContain('Continue');
    expect(html.match(/>Sea Glass</g)).toHaveLength(1);
    expect(html).toContain('The harbor');
    expect(html).toContain('>1<span class="message-unit"> message</span>');
    expect(html.indexOf('North Pier')).toBeLessThan(html.indexOf('Driftwood'));
    expect(html).toContain('Sort workspaces');
  });

  test('renders workspace cards and conflict guidance', () => {
    const html = renderToStaticMarkup(React.createElement(WorkspacePicker, {
      workspaces: [{ id: 'w1', title: 'The Lighthouse' }],
      error: { code: 'session_conflict', current: { workspaceId: 'w2' } },
      onSelect: () => {},
    }));
    expect(html).toContain('The Lighthouse');
    expect(html).toContain('newer session');
  });
});
