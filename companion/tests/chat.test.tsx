// @ts-nocheck
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { createDraftStore } from '../src/lib/drafts';
import { ChatMessageStore } from '../src/features/chat/message-store';
import { GenerationBubble } from '../src/features/chat/GenerationBubble';
import { eventMatchesChat, isGeneratingStream } from '../src/features/chat/ChatScreen';
import { isComposerSubmitKey } from '../src/features/chat/ChatComposer';
import { MessageList } from '../src/features/chat/MessageList';
import { MessageMenu } from '../src/features/chat/MessageMenu';
import { AlternativeSwitcher } from '../src/features/chat/AlternativeSwitcher';

describe('Companion chat', () => {
  test('keeps a complete UTF-8 tail when a limit falls inside an emoji', () => {
    const store = new ChatMessageStore({ client: {}, workspaceId: 'w1' });
    const reply = store.appendToken('run', { contentDelta: '😀'.repeat(20000) + '!' });
    expect(new TextEncoder().encode(reply.content).length).toBeLessThanOrEqual(65536);
    expect(reply.content).not.toContain('�');
    expect(reply.content.endsWith('😀!')).toBe(true);
  });

  test('late history and run snapshots cannot overwrite a newer reply', async () => {
    let resolveHistory, resolveRun;
    const client = {
      listMessages: vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveHistory = resolve; }))
        .mockResolvedValue({ items: [{ id: 'new' }] }),
      getRun: () => new Promise(resolve => { resolveRun = resolve; }),
    };
    const store = new ChatMessageStore({ client, workspaceId: 'w1' });
    const earlier = store.load();
    const restoring = store.restoreRun('old');
    await store.load();
    store.appendToken('new', { contentDelta: 'Live text' });
    resolveHistory({ items: [{ id: 'old' }], hasMore: true });
    resolveRun({ snapshot: { runId: 'old', state: 'generating' } });
    await Promise.all([earlier, restoring]);
    expect(store.messages).toEqual([{ id: 'new' }]);
    expect(store.hasMore).toBe(false);
    expect(store.streaming).toMatchObject({ runId: 'new', content: 'Live text' });
  });

  test('updates the rendered reply when the closing quote arrives on a later token', () => {
    const store = new ChatMessageStore({ client: {}, drafts: createDraftStore(), workspaceId: 'w1' });
    const first = store.appendToken('run', { contentDelta: '“Wait' });
    const second = store.appendToken('run', { contentDelta: ' **here**.”' });
    expect(first.content).toBe('“Wait');
    expect(second).not.toBe(first);
    const html = renderToStaticMarkup(React.createElement(GenerationBubble, { streaming: second }));
    expect(html).toContain('data-mark="quotes">“Wait <strong>here</strong>.”</span>');
  });

  test('preserves offline drafts without acknowledging sends', async () => {
    const drafts = createDraftStore();
    const client = { sendMessage: vi.fn().mockRejectedValue({ code: 'bridge_unavailable' }) };
    const store = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    const result = await store.send('Keep this draft', 'p1');
    expect(result.error).toMatchObject({ code: 'bridge_unavailable' });
    expect(drafts.get('w1:roleplay')).toBe('Keep this draft');
  });

  test('restores an in-flight run snapshot', async () => {
    const client = {
      getRun: vi.fn().mockResolvedValue({ snapshot: { content: 'Partial', reasoning: 'Thinking', progress: { step: 2 } } }),
    };
    const store = new ChatMessageStore({ client, drafts: createDraftStore(), workspaceId: 'w1', thread: 'roleplay' });
    await store.restoreRun('r1');
    expect(store.streaming).toMatchObject({ content: 'Partial', reasoning: 'Thinking' });
    const html = renderToStaticMarkup(React.createElement(GenerationBubble, { streaming: store.streaming }));
    expect(html).toContain('Partial');
    expect(html).toContain('step 2');
  });

  test('paginates history and sends edit, regenerate, and cancel commands', async () => {
    const client = {
      listMessages: vi.fn().mockResolvedValue({ items: [{ id: 'm1' }], nextCursor: 'older', hasMore: true }),
      sendMessage: vi.fn().mockResolvedValue({ runId: 'r1' }),
      cancelRun: vi.fn().mockResolvedValue({}),
      getRun: vi.fn().mockResolvedValue({ snapshot: {} }),
    };
    const store = new ChatMessageStore({ client, drafts: createDraftStore(), workspaceId: 'w1', thread: 'roleplay' });
    await store.load();
    expect(store.messages).toHaveLength(1);
    expect(store.hasMore).toBe(true);
    await store.send('Edited', 'p1', { historyEdit: { messageId: 'm1', content: 'Edited' } });
    expect(client.sendMessage).toHaveBeenCalledWith('w1', expect.objectContaining({ historyEdit: { messageId: 'm1', content: 'Edited' } }));
    await store.send('Again', 'p1', { regenerateMessageId: 'm1' });
    expect(client.sendMessage).toHaveBeenCalledWith('w1', expect.objectContaining({ regenerateMessageId: 'm1' }));
    await store.cancel('r1');
    expect(client.cancelRun).toHaveBeenCalledWith('r1');
  });

  test('clears only the matching completed draft and preserves newer edits', async () => {
    const drafts = createDraftStore();
    drafts.set('w1:roleplay', 'sent draft');
    drafts.set('w1:roleplay:pending', 'sent draft');
    const client = { listMessages: vi.fn().mockResolvedValue({ items: [{ id: 'm1' }], hasMore: false }) };
    const store = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    store.pendingRunId = 'r1';
    await store.completeRun('r1', 'm1');
    expect(drafts.get('w1:roleplay')).toBe('');
    drafts.set('w1:roleplay', 'newer edit');
    drafts.set('w1:roleplay:pending', 'sent draft');
    await store.completeRun('r1', 'm1');
    expect(drafts.get('w1:roleplay')).toBe('newer edit');
  });

  test('does not erase an unrelated draft when restoring a terminal run', async () => {
    const drafts = createDraftStore();
    drafts.set('w1:roleplay', 'unrelated new draft');
    const client = {
      getRun: vi.fn().mockResolvedValue({ snapshot: { state: 'complete' } }),
      listMessages: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
    };
    const store = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await store.restoreRun('r1');
    expect(drafts.get('w1:roleplay')).toBe('unrelated new draft');
  });

  test('does not clear a newer unsent draft when an older run completes', async () => {
    const drafts = createDraftStore();
    drafts.set('w1:roleplay', 'new unsent draft');
    drafts.set('w1:roleplay:pending', 'new unsent draft');
    const client = { listMessages: vi.fn().mockResolvedValue({ items: [{ id: 'm1' }], hasMore: false }) };
    const store = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    store.pendingRunId = 'r1';
    store.pendingSend = { key: 'new-key', payload: 'new', draft: 'new unsent draft', clearDraftOnComplete: true, runId: null };
    await store.completeRun('r1', 'm1');
    expect(drafts.get('w1:roleplay')).toBe('new unsent draft');
    expect(store.pendingSend).not.toBeNull();
  });

  test('ignores restored runs and events belonging to another thread', async () => {
    const client = {
      getRun: vi.fn().mockResolvedValue({ workspaceId: 'w1', thread: 'chat', snapshot: { state: 'generating', thread: 'chat' } }),
      getWorkspaceStatus: vi.fn().mockResolvedValue({ runId: 'r-chat', thread: 'chat' }),
    };
    const store = new ChatMessageStore({ client, drafts: createDraftStore(), workspaceId: 'w1', thread: 'roleplay' });
    await store.restoreRun('r-chat');
    expect(store.streaming).toBeNull();
    await store.restoreActiveRun();
    expect(client.getWorkspaceStatus).toHaveBeenCalledWith('w1', { thread: 'roleplay' });
    expect(store.streaming).toBeNull();
    expect(eventMatchesChat({ workspaceId: 'w1', data: { thread: 'chat' } }, 'w1', 'roleplay')).toBe(false);
    expect(eventMatchesChat({ workspaceId: 'w1', data: { thread: 'roleplay' } }, 'w1', 'roleplay')).toBe(true);
  });

  test('uses Enter to send while Shift+Enter and IME composition remain newlines', () => {
    expect(isComposerSubmitKey({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(isComposerSubmitKey({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(isComposerSubmitKey({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true } })).toBe(false);
  });

  test('does not fail initial loading when status points to a completed run', async () => {
    const client = {
      getWorkspaceStatus: vi.fn().mockResolvedValue({ runId: 'r-complete', thread: 'roleplay' }),
      getRun: vi.fn().mockResolvedValue({
        workspaceId: 'w1', thread: 'roleplay',
        snapshot: { state: 'complete', messageId: 'message-outside-page' },
      }),
      listMessages: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
    };
    const store = new ChatMessageStore({ client, drafts: createDraftStore(), workspaceId: 'w1', thread: 'roleplay' });
    await expect(store.restoreActiveRun()).resolves.toBeNull();
    expect(store.streaming).toBeNull();
    expect(client.listMessages).not.toHaveBeenCalled();
  });

  test('clears accepted drafts on terminal restore but preserves newer edits', async () => {
    const drafts = createDraftStore();
    const client = {
      baseUrl: 'http://bridge-one',
      getWorkspaceStatus: vi.fn().mockResolvedValue({ runId: 'r-complete', thread: 'roleplay' }),
      getRun: vi.fn().mockResolvedValue({ workspaceId: 'w1', thread: 'roleplay', snapshot: { state: 'complete' } }),
    };
    const store = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    drafts.set(store.draftKey, 'sent');
    drafts.set(store.pendingDraftKey, 'sent');
    drafts.set(store.pendingDraftMetaKey, JSON.stringify({ clearDraftOnComplete: true, runId: 'r-complete' }));
    await store.restoreActiveRun();
    expect(store.getDraft()).toBe('');
    expect(drafts.get(store.pendingDraftKey)).toBe('');
    drafts.set(store.draftKey, 'newer edit');
    drafts.set(store.pendingDraftKey, 'sent');
    drafts.set(store.pendingDraftMetaKey, JSON.stringify({ clearDraftOnComplete: true, runId: 'r-complete' }));
    await store.restoreActiveRun();
    expect(store.getDraft()).toBe('newer edit');
    expect(drafts.get(store.pendingDraftKey)).toBe('');
  });

  test('preserves drafts and surfaces interrupted or unrelated terminal runs', async () => {
    const drafts = createDraftStore();
    const client = {
      baseUrl: 'http://bridge-one',
      getWorkspaceStatus: vi.fn().mockResolvedValue({ runId: 'r-failed', thread: 'roleplay' }),
      getRun: vi.fn().mockResolvedValue({
        workspaceId: 'w1', thread: 'roleplay',
        snapshot: { state: 'failed', error: { message: 'Generation was interrupted by an application restart.' } },
      }),
    };
    const store = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    drafts.set(store.draftKey, 'sent');
    drafts.set(store.pendingDraftKey, 'sent');
    drafts.set(store.pendingDraftMetaKey, JSON.stringify({ clearDraftOnComplete: true, runId: 'r-failed' }));
    await store.restoreActiveRun();
    expect(store.getDraft()).toBe('sent');
    expect(drafts.get(store.pendingDraftKey)).toBe('sent');
    expect(store.streaming.error.message).toContain('interrupted');

    client.getWorkspaceStatus.mockResolvedValue({ runId: 'r-complete', thread: 'roleplay' });
    client.getRun.mockResolvedValue({ workspaceId: 'w1', thread: 'roleplay', snapshot: { state: 'complete' } });
    drafts.set(store.pendingDraftMetaKey, JSON.stringify({ clearDraftOnComplete: true, runId: 'r-other' }));
    await store.restoreActiveRun();
    expect(store.getDraft()).toBe('sent');
    expect(drafts.get(store.pendingDraftKey)).toBe('sent');
  });

  test('scopes drafts by bridge connection', () => {
    const one = new ChatMessageStore({ client: { baseUrl: 'http://one' }, workspaceId: 'w1', thread: 'chat' });
    const two = new ChatMessageStore({ client: { baseUrl: 'http://two' }, workspaceId: 'w1', thread: 'chat' });
    expect(one.draftKey).not.toBe(two.draftKey);
    one.drafts.set(one.draftKey, 'one draft');
    expect(two.getDraft()).toBe('');
  });

  test('reuses the persisted idempotency key for an identical retry after reload', async () => {
    const drafts = createDraftStore();
    const client = { baseUrl: 'http://retry', sendMessage: vi.fn().mockResolvedValue({ runId: 'r-retry' }), cancelRun: vi.fn().mockResolvedValue({}) };
    const first = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await first.send('retry draft', 'p1');
    const firstKey = client.sendMessage.mock.calls[0][1].idempotencyKey;
    const reloaded = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await reloaded.send('retry draft', 'p1');
    expect(client.sendMessage).toHaveBeenNthCalledWith(2, 'w1', expect.objectContaining({ idempotencyKey: firstKey }));
    await reloaded.cancel('r-retry');
    const afterCancel = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await afterCancel.send('retry draft', 'p1');
    expect(client.sendMessage).toHaveBeenNthCalledWith(3, 'w1', expect.objectContaining({ idempotencyKey: firstKey }));
  });

  test('preserves retry metadata when a run snapshot is missing', async () => {
    const drafts = createDraftStore();
    const client = {
      baseUrl: 'http://missing',
      sendMessage: vi.fn().mockResolvedValue({ runId: 'r-missing' }),
      getRun: vi.fn().mockRejectedValue({ status: 404, code: 'not_found' }),
    };
    const first = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await first.send('missing draft', 'p1');
    const firstKey = client.sendMessage.mock.calls[0][1].idempotencyKey;
    const reloaded = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await reloaded.send('missing draft', 'p1');
    expect(client.sendMessage).toHaveBeenNthCalledWith(2, 'w1', expect.objectContaining({ idempotencyKey: firstKey }));
  });

  test('retains run correlation after an offline identical retry', async () => {
    const drafts = createDraftStore();
    const client = {
      baseUrl: 'http://offline-retry',
      sendMessage: vi.fn().mockResolvedValueOnce({ runId: 'r-offline' }).mockRejectedValueOnce({ code: 'bridge_unavailable' }),
    };
    const first = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await first.send('offline draft', 'p1');
    const reloaded = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    await reloaded.send('offline draft', 'p1');
    expect(reloaded.readPendingDraftMeta().runId).toBe('r-offline');
    client.listMessages = vi.fn().mockResolvedValue({ items: [{ id: 'm1' }], hasMore: false });
    await reloaded.completeRun('r-offline', 'm1');
    expect(reloaded.getDraft()).toBe('');
  });

  test('marks live failed runs terminal for the composer', () => {
    const store = new ChatMessageStore({ client: {}, drafts: createDraftStore(), workspaceId: 'w1', thread: 'roleplay' });
    store.streaming = { runId: 'r1', state: 'generating', content: 'partial' };
    store.failRun('r1', { message: 'failed' });
    expect(store.streaming.state).toBe('failed');
    expect(isGeneratingStream(store.streaming)).toBe(false);
    const empty = new ChatMessageStore({ client: {}, drafts: createDraftStore(), workspaceId: 'w1', thread: 'roleplay' });
    empty.failRun('r2', { message: 'failed' });
    expect(empty.streaming.state).toBe('failed');
    expect(isGeneratingStream(empty.streaming)).toBe(false);
  });

  test('offers regeneration only for the latest AI reply', () => {
    const html = renderToStaticMarkup(React.createElement(MessageList, {
      messages: [{ id: 'a1', role: 'ai', content: 'First' }, { id: 'a2', role: 'ai', content: 'Second' }],
      onRegenerate: () => {},
    }));
    expect(html).toContain('Regenerate message a2');
    expect(html).not.toContain('Regenerate message a1');
    const withLaterUser = renderToStaticMarkup(React.createElement(MessageList, {
      messages: [{ id: 'a2', role: 'ai', content: 'Second' }, { id: 'u3', role: 'user', content: 'Later' }],
      onRegenerate: () => {},
    }));
    expect(withLaterUser).not.toContain('Regenerate message a2');
  });

  test('uses Send rather than Stop for failed terminal runs', () => {
    expect(isGeneratingStream({ state: 'generating' })).toBe(true);
    expect(isGeneratingStream({ content: 'partial' })).toBe(true);
    expect(isGeneratingStream({ state: 'failed', error: { message: 'failed' } })).toBe(false);
    expect(isGeneratingStream({ state: 'cancelled' })).toBe(false);
    expect(isGeneratingStream({ state: 'overflow' })).toBe(true);
  });

  test('moveMessages reloads both threads and stores the new revision', async () => {
    const client = {
      listMessages: vi.fn().mockResolvedValue({ items: [], hasMore: false, messageRevision: 5 }),
      moveMessages: vi.fn().mockResolvedValue({ success: true, revision: 5 }),
    };
    const store = new ChatMessageStore({ client, workspaceId: 'w1', thread: 'roleplay' });
    const result = await store.moveMessages({ messageIds: ['m1'], toThread: 'chat', expectedRevision: 4 });
    expect(result.revision).toBe(5);
    expect(client.moveMessages).toHaveBeenCalledWith('w1', expect.objectContaining({
      messageIds: ['m1'], toThread: 'chat', expectedRevision: 4,
    }));
    expect(client.listMessages).toHaveBeenCalledWith('w1', { thread: 'roleplay' });
    expect(client.listMessages).toHaveBeenCalledWith('w1', { thread: 'chat' });
    expect(store.messageRevision).toBe(5);
  });

  test('message conflicts reload history without discarding the draft', async () => {
    const drafts = createDraftStore();
    const client = {
      listMessages: vi.fn().mockResolvedValue({ items: [], hasMore: false, messageRevision: 6 }),
      deleteMessage: vi.fn().mockRejectedValue({ code: 'message_conflict' }),
    };
    const store = new ChatMessageStore({ client, drafts, workspaceId: 'w1', thread: 'roleplay' });
    drafts.set(store.draftKey, 'keep this draft');
    const result = await store.deleteMessage('m1', { expectedRevision: 2 });
    expect(result.error.code).toBe('message_conflict');
    expect(client.listMessages).toHaveBeenCalled();
    expect(store.getDraft()).toBe('keep this draft');
  });

  test('move events match either conversation', () => {
    const event = { workspaceId: 'w1', data: { thread: 'roleplay', fromThread: 'roleplay', toThread: 'chat' } };
    expect(eventMatchesChat(event, 'w1', 'chat')).toBe(true);
    expect(eventMatchesChat(event, 'w1', 'roleplay')).toBe(true);
    expect(eventMatchesChat(event, 'w2', 'chat')).toBe(false);
  });

  test('message menu exposes context, move, revert, and delete actions', () => {
    const html = renderToStaticMarkup(React.createElement(MessageMenu, {
      message: { id: 'm1', role: 'ai', excluded: false }, moveTo: 'chat', defaultOpen: true,
    }));
    expect(html).toContain('Drop from context');
    expect(html).toContain('Only this message');
    expect(html).toContain('This and everything after');
    expect(html).toContain('Choose messages');
    expect(html).toContain('Revert roleplay here');
    expect(html).toContain('Delete message');
  });

  test('alternative switcher shows position and boundary state', () => {
    const html = renderToStaticMarkup(React.createElement(AlternativeSwitcher, {
      alternatives: { activeIndex: 1, list: [{ content: 'One' }, { content: 'Two' }] }, onSwitch: () => {},
    }));
    expect(html).toContain('2 of 2');
    expect(html).toContain('Previous reply');
    expect(html).toContain('Next reply');
    expect(html).toContain('disabled');
  });

  test('saved AI messages expose reasoning, diagnostics, attachment media, and archive actions', () => {
    const message = {
      id: 'a1', role: 'ai', content: '<reasoning>Consider the scene</reasoning>Reply',
      debugNotice: JSON.stringify({ usage: { total: { input: 2, output: 1, total: 3 } }, context: { historyDropped: 2 } }),
      attachments: [{ name: 'scene.png', mediaId: 'media-1' }],
    };
    const html = renderToStaticMarkup(React.createElement(MessageList, {
      messages: [message], workspaceId: 'w1', client: { getMediaUrl: vi.fn() }, onArchive: () => {},
    }));
    expect(html).toContain('Reasoning');
    expect(html).toContain('Consider the scene');
    expect(html).toContain('Diagnostics');
    expect(html).toContain('scene.png');
    expect(html).toContain('Context trimmed');
  });
});
