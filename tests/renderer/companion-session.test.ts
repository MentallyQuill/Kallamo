// @ts-nocheck
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { applyRemoteSession } = require('../../src/renderer/features/chat/companion-session.js');

describe('desktop Companion session synchronization', () => {
  test('applies companion session changes once without an IPC loop', () => {
    const calls = [];
    const handleSelectChat = vi.fn((...args) => calls.push(['select', ...args]));
    const setActiveWorkspaceView = vi.fn((...args) => calls.push(['area', ...args]));
    const setCompanionSession = vi.fn((...args) => calls.push(['publish', ...args]));
    const applied = applyRemoteSession({
      session: { workspaceId: 'w1', area: 'roleplay', thread: 'roleplay', revision: 2, source: 'phone' },
      currentRevision: 1, handleSelectChat, setActiveWorkspaceView, setCompanionSession,
    });
    expect(applied).toBe(true);
    expect(calls).toEqual([
      ['select', 'w1', { thread: 'roleplay' }],
      ['area', 'roleplay'],
    ]);
    expect(setCompanionSession).not.toHaveBeenCalled();
  });

  test('ignores stale revisions', () => {
    const handleSelectChat = () => { throw new Error('must not select'); };
    expect(applyRemoteSession({
      session: { workspaceId: 'w1', area: 'chat', thread: 'chat', revision: 1 },
      currentRevision: 2, handleSelectChat,
    })).toBe(false);
  });

  test('applies a newer conflict snapshot without creating an IPC loop', () => {
    const handleSelectChat = vi.fn();
    const setActiveWorkspaceView = vi.fn();
    const setCompanionSession = vi.fn();
    expect(applyRemoteSession({
      session: { workspaceId: 'w2', area: 'roleplay', thread: 'roleplay', revision: 4, source: 'phone' },
      currentRevision: 2, force: true, handleSelectChat, setActiveWorkspaceView, setCompanionSession,
    })).toBe(true);
    expect(handleSelectChat).toHaveBeenCalledWith('w2', { thread: 'roleplay' });
    expect(setActiveWorkspaceView).toHaveBeenCalledWith('roleplay');
    expect(setCompanionSession).not.toHaveBeenCalled();
  });

  test('exposes session commands through preload and renderer', () => {
    const preload = readFileSync(require.resolve('../../src/preload.js'), 'utf8');
    const context = readFileSync(require.resolve('../../src/renderer/context/AppContext.jsx'), 'utf8');
    expect(preload).toContain('setCompanionSession');
    expect(preload).toContain('onCompanionSessionChanged');
    expect(preload).toContain('onCompanionGenerationChanged');
    expect(preload).toContain('onCompanionMessagesChanged');
    expect(context).toContain('onCompanionSessionChanged');
    expect(context).toContain('setCompanionSession');
    expect(context).toContain('sessionWriteRef');
    expect(context).toContain('force: true');
    const handlers = readFileSync(require.resolve('../../src/main/ipc-handlers.js'), 'utf8');
    expect(handlers).toContain('notifyRoleplayResourceChanges');
    expect(handlers).toContain("type: 'workspace.changed'");
    const chatSource = readFileSync(require.resolve('../../src/renderer/features/chat/useChatSession.js'), 'utf8');
    expect(chatSource).toContain('userMessageId: userMsg.id');
    expect(chatSource).toContain('previous.filter(message => message.id !== userMsg.id)');
  });
});
