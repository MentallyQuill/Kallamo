// @ts-nocheck
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createCompanionClient } from '../src/lib/api-client';
import { createEventClient, parseEventStreamChunk } from '../src/lib/events';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Companion API client', () => {
  test('batches token checkpoints, reconnects at the last event, and cancels pending retries', async () => {
    vi.useFakeTimers();
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    const frames = Array.from({ length: 100 }, (_, index) =>
      'id: e' + index + '\nevent: generation.token\ndata: {"epoch":"epoch-a","data":{"contentDelta":"😀"}}\n\n').join('');
    const bytes = new TextEncoder().encode(frames);
    const body = new ReadableStream({ start(controller) {
      const cut = bytes.indexOf(240) + 1;
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.close();
    } });
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, body }).mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    const onEvent = vi.fn();
    const client = createEventClient({ baseUrl: 'http://desktop', token: 'test', onEvent, onStatus: vi.fn() });
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(onEvent).toHaveBeenCalledTimes(100);
    expect(onEvent.mock.calls[0][0].data.contentDelta).toBe('😀');
    expect(storage.setItem).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(storage.setItem).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers).toMatchObject({ 'Last-Event-ID': 'e99', 'X-Kallamo-Epoch': 'epoch-a' });
    client.close();
    await connecting;
    expect(vi.getTimerCount()).toBe(0);
  });

  test('remains usable with blocked browser storage', async () => {
    vi.stubGlobal('localStorage', { getItem() { throw new Error('Storage disabled'); } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 401 }));
    const onUnauthorized = vi.fn();
    const client = createEventClient({ baseUrl: 'http://desktop', token: 'test', onEvent: vi.fn(), onStatus: vi.fn(), onUnauthorized });
    await client.connect();
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  test('uses bearer authorization and parses versioned API errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => JSON.stringify({ revision: 1 }) });
    vi.stubGlobal('fetch', fetchMock);
    const client = createCompanionClient({ baseUrl: 'http://localhost:7342', token: 'device-token' });
    await client.getSession();
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:7342/api/v1/session', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer device-token' }),
    }));
  });

  test('parses SSE event envelopes', () => {
    const events = parseEventStreamChunk('id: e1\nepoch: x\nevent: generation.token\ndata: {"workspaceId":"w1","data":{"contentDelta":"Hi"}}\n\n');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: 'e1', type: 'generation.token', workspaceId: 'w1' });
  });

  test('exposes revisioned per-message mutation routes', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => JSON.stringify({ success: true, revision: 5 }) });
    vi.stubGlobal('fetch', fetchMock);
    const client = createCompanionClient({ baseUrl: 'http://localhost:7342', token: 'token' });
    await client.deleteMessage('ws', 'm1', { idempotencyKey: 'd1' });
    await client.revertMessage('ws', 'm1', { expectedRevision: 4 });
    await client.moveMessages('ws', { messageIds: ['m1'], toThread: 'chat' });
    await client.planMove('ws', { messageIds: ['m1'], toThread: 'chat' });
    await client.updateMessage('ws', 'm1', { content: 'Edited' });
    expect(fetchMock.mock.calls.map(call => [call[0], call[1].method])).toEqual([
      ['http://localhost:7342/api/v1/workspaces/ws/messages/m1/delete', 'POST'],
      ['http://localhost:7342/api/v1/workspaces/ws/messages/m1/revert', 'POST'],
      ['http://localhost:7342/api/v1/workspaces/ws/messages/move', 'POST'],
      ['http://localhost:7342/api/v1/workspaces/ws/messages/move/plan', 'POST'],
      ['http://localhost:7342/api/v1/workspaces/ws/messages/m1', 'PATCH'],
    ]);
  });

  test('requests a snapshot resync when the bridge epoch changes', async () => {
    const onResync = vi.fn();
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: resync\ndata: {"epoch":"new-epoch"}\n\n'));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, body: stream }));
    const client = createEventClient({ baseUrl: 'http://localhost:7342', token: 'token', onEvent: vi.fn(), onStatus: vi.fn(), onResync });
    const connecting = client.connect();
    await vi.waitFor(() => expect(onResync).toHaveBeenCalled());
    client.close();
    await connecting;
  });

  test('reports unauthorized SSE responses without reconnecting', async () => {
    const onUnauthorized = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, body: null }));
    const client = createEventClient({ baseUrl: 'http://localhost:7342', token: 'expired', onEvent: vi.fn(), onStatus: vi.fn(), onUnauthorized });
    await client.connect();
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });
});
