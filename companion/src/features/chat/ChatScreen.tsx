import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createDraftStore } from '../../lib/drafts';
import type { CompanionEvent } from '../../lib/events';
import { ChatMessageStore } from './message-store';
import { MessageList } from './MessageList';
import { GenerationBubble } from './GenerationBubble';
import { ChatComposer } from './ChatComposer';
import { Dialog } from '../../components/Dialog';

export function eventMatchesChat(event: any, workspaceId: string, thread: string) {
  if (event.workspaceId !== workspaceId) return false;
  const data = event.data || {};
  const threads = [data.thread, data.fromThread, data.toThread, data.previousThread].filter(Boolean);
  return !threads.length || threads.includes(thread);
}

export function isGeneratingStream(streaming: any) {
  return Boolean(streaming && (!streaming.state || streaming.state === 'generating' || streaming.state === 'overflow'));
}

export type ChatEventHandlers = {
  onEvent: (event: CompanionEvent) => void;
  onResync: () => Promise<void>;
};

export function ChatScreen({ eventHandlers, client, workspaceId, thread = 'roleplay', offline = false, userBubbleOpacity = 100, aiBubbleOpacity = 0 }: {
  eventHandlers: RefObject<ChatEventHandlers | null>;
  client: any;
  workspaceId: string;
  thread?: string;
  offline?: boolean;
  userBubbleOpacity?: number;
  aiBubbleOpacity?: number;
}) {
  const store = useMemo(() => new ChatMessageStore({ client, drafts: createDraftStore(), workspaceId, thread }), [client, workspaceId, thread]);
  const [messages, setMessages] = useState<any[]>([]);
  const [streaming, setStreaming] = useState<any>(null);
  const [draft, setDraft] = useState(() => store.getDraft());
  const [targets, setTargets] = useState<any[]>([]);
  const [targetId, setTargetId] = useState('');
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [sendError, setSendError] = useState('');
  const [messageAction, setMessageAction] = useState<any>(null);
  const [deleteAttachedFiles, setDeleteAttachedFiles] = useState(false);
  const [rebuildMixed, setRebuildMixed] = useState(false);
  const [moveSelection, setMoveSelection] = useState<string[]>([]);
  const [movePlan, setMovePlan] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const editingPreviousDraftRef = useRef('');
  const threadRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const mountedStoreRef = useRef<ChatMessageStore | null>(store);
  mountedStoreRef.current = store;
  const moveTo = thread === 'chat' ? 'roleplay' : 'chat';

  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    // Keep the latest turn in view when the keyboard opens or text reflows.
    // Scrolling the document here can move the composer behind browser chrome.
    const pin = () => { if (following.current) thread.scrollTop = thread.scrollHeight; };
    const observer = new ResizeObserver(pin);
    observer.observe(thread);
    observer.observe(thread.firstElementChild!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setMessages([]);
    setStreaming(null);
    setTargets([]);
    setTargetId('');
    setHasMore(false);
    setSendError('');
    setEditingMessageId(null);
    editingPreviousDraftRef.current = '';
    setDraft(store.getDraft());
  }, [store]);

  useEffect(() => () => { mountedStoreRef.current = null; }, []);

  const updateDraft = useCallback((value: string) => {
    setDraft(value);
    store.drafts.set(store.draftKey, value);
  }, [store]);

  function publishStore() {
    if (mountedStoreRef.current !== store) return;
    setMessages(store.messages);
    setStreaming(store.streaming);
    setHasMore(store.hasMore);
    setDraft(store.getDraft());
  }

  useEffect(() => {
    let active = true;
    let frame: number | undefined;
    async function refresh(allThreads = false) {
      try {
        const history = allThreads ? store.reloadThreads(['chat', 'roleplay']) : store.load();
        const [, , targetList] = await Promise.all([history, store.restoreActiveRun(), client.getTargets(workspaceId)]);
        if (!active) return;
        publishStore();
        const nextTargets = Array.isArray(targetList) ? targetList : [];
        setTargets(nextTargets);
        setTargetId(current => nextTargets.some(target => target.id === current) ? current : nextTargets[0]?.id || '');
      } catch (error: any) {
        if (active) setSendError(error.message || 'Chat history could not be loaded.');
        throw error;
      }
    }
    setLoading(true);
    refresh().catch(() => {}).finally(() => { if (active) setLoading(false); });
    eventHandlers.current = {
      onResync: () => refresh(true),
      onEvent: event => {
        if (!eventMatchesChat(event, workspaceId, thread)) return;
        if (event.type === 'messages.changed') {
          store.handleMessageChange(event).then(() => {
            if (mountedStoreRef.current === store) publishStore();
          }).catch(() => {});
          return;
        }
        if (event.type === 'generation.started' && event.runId) {
          store.streaming = { runId: event.runId, state: 'generating' };
          setStreaming(store.streaming);
          if (event.data?.source === 'desktop') store.load().then(publishStore).catch(() => {});
          return;
        }
        const activeRunId = store.streaming?.runId || store.pendingRunId;
        if (event.runId && activeRunId && event.runId !== activeRunId) return;
        if (event.type === 'generation.token' || event.type === 'generation.progress') {
          if (!event.runId || !activeRunId) return;
          store.appendToken(event.runId, event.data);
          if (frame === undefined) frame = requestAnimationFrame(() => {
            frame = undefined;
            if (active) setStreaming(store.streaming);
          });
        }
        if (event.type === 'generation.completed') {
          if (event.runId && (store.pendingRunId === event.runId || store.streaming?.runId === event.runId || !store.pendingRunId)) {
            store.completeRun(event.runId, (event.data?.message as any)?.id || (event.data?.messageId as string | undefined) || null).then(() => {
              if (mountedStoreRef.current !== store) return;
              publishStore();
              setSendError('');
            }).catch(error => { if (mountedStoreRef.current === store) setSendError(error.message || 'The reply was saved, but history could not be refreshed.'); });
          }
        }
        if (event.type === 'generation.failed' || event.type === 'generation.cancelled') {
          if (event.type === 'generation.failed' && event.runId) store.failRun(event.runId, event.data);
          if (event.type === 'generation.cancelled') {
            store.streaming = null;
            store.pendingRunId = null;
            store.pendingSend = null;
            setStreaming(null);
          }
          store.load().catch(() => {}).finally(publishStore);
          if (event.type === 'generation.failed') setSendError(String(event.data?.message || event.data?.errorMessage || 'Generation failed. Your draft is preserved.'));
        }
        if (event.type === 'run.error') {
          if (event.runId) store.failRun(event.runId, event.data);
          setStreaming(store.streaming);
          setSendError(String(event.data?.message || event.data?.errorMessage || 'Generation needs attention. Your draft is preserved.'));
        }
        if (event.type === 'run.overflow' && event.runId) {
          store.streaming = { ...(store.streaming || {}), runId: event.runId, state: 'overflow', error: event.data };
          setStreaming(store.streaming);
          setSendError('Context overflow — continue in desktop Kallamo to review the paused run. Your draft and run are preserved.');
        }
      },
    };
    return () => {
      active = false;
      if (frame !== undefined) cancelAnimationFrame(frame);
      eventHandlers.current = null;
    };
  }, [client, store, workspaceId, thread, eventHandlers]);

  async function send() {
    setSendError('');
    if (offline) {
      setSendError('Draft preserved — reconnect to send.');
      return;
    }
    if (!draft.trim()) return;
    if (!targetId) {
      setSendError('Configure an AI profile or workflow in desktop Kallamo before sending.');
      return;
    }
    following.current = true;
    const result = await store.send(draft, targetId, editingMessageId ? { historyEdit: { messageId: editingMessageId, content: draft } } : {});
    if (mountedStoreRef.current !== store) return;
    if (result.error) {
      setSendError(result.error.code === 'bridge_unavailable' ? 'Draft preserved — reconnect to send.' : result.error.message || 'Could not send the message. Your draft is preserved.');
      return;
    }
    setEditingMessageId(null);
    try {
      await store.load();
      publishStore();
    } catch (error: any) {
      if (mountedStoreRef.current !== store) return;
      setSendError(error.message || 'The message was accepted, but history could not be refreshed.');
    }
  }

  async function cancel() {
    if (!streaming?.runId) return;
    try {
      await store.cancel(streaming.runId);
      if (mountedStoreRef.current !== store) return;
      setStreaming(null);
      setDraft(store.getDraft());
    } catch (error: any) { if (mountedStoreRef.current === store) setSendError(error.message || 'Could not cancel generation.'); }
  }

  const editMessage = useCallback((message: any) => {
    editingPreviousDraftRef.current = store.getDraft();
    setEditingMessageId(message.id);
    updateDraft(message.content || '');
    setSendError('');
  }, [store, updateDraft]);

  const regenerateMessage = useCallback(async (message: any) => {
    const latestMessage = messages.at(-1);
    if (!latestMessage || latestMessage.role === 'user' || message.id !== latestMessage.id) {
      setSendError('Regenerate is available only for the latest reply.');
      return;
    }
    if (!targetId) {
      setSendError('Configure an AI profile or workflow in desktop Kallamo before regenerating.');
      return;
    }
    setSendError('');
    const messageIndex = messages.findIndex(item => item.id === message.id);
    const lastUserMessage = [...messages.slice(0, Math.max(0, messageIndex))].reverse().find(item => item.role === 'user');
    const result = await store.send(lastUserMessage?.content || message.content || '', targetId, { regenerateMessageId: message.id, preserveDraft: true });
    if (mountedStoreRef.current !== store) return;
    if (result.error) setSendError(result.error.message || 'Could not regenerate the message. Your draft is preserved.');
    else {
      await store.load().then(publishStore).catch(() => {});
    }
  }, [store, messages, targetId]);

  const requestMove = useCallback((message: any, mode: 'after' | 'only' | 'choose') => {
    const index = messages.findIndex(item => item.id === message.id);
    const ids = mode === 'after'
      ? messages.slice(Math.max(0, index)).map(item => item.id)
      : [message.id];
    setMoveSelection(ids);
    setMovePlan(null);
    setMessageAction({ type: 'move', message, mode });
  }, [messages]);

  useEffect(() => {
    if (messageAction?.type !== 'move' || !moveSelection.length) return;
    let active = true;
    store.planMove({ messageIds: moveSelection, toThread: moveTo }).then(plan => {
      if (active && !plan?.error) setMovePlan(plan);
    }).catch(() => {});
    return () => { active = false; };
  }, [messageAction, moveSelection, moveTo, store]);

  const closeMessageAction = () => {
    setMessageAction(null);
    setMovePlan(null);
    setDeleteAttachedFiles(false);
    setRebuildMixed(false);
  };

  const confirmMessageAction = async () => {
    if (!messageAction) return;
    let result: any;
    if (messageAction.type === 'delete') {
      result = await store.deleteMessage(messageAction.message.id, { deleteAttachedFilesFromMemory: deleteAttachedFiles });
    } else if (messageAction.type === 'revert') {
      result = await store.revertMessage(messageAction.message.id);
    } else if (messageAction.type === 'move') {
      result = await store.moveMessages({
        messageIds: moveSelection, toThread: moveTo, rebuildMixed,
        ...(targetId ? { profileId: targetId } : {}),
      });
    }
    if (result?.error) {
      setSendError(result.error.message || result.error.code || 'The message action could not be completed.');
      return;
    }
    closeMessageAction();
    publishStore();
  };

  const toggleExcluded = useCallback(async (message: any) => {
    const result = await store.setExcluded([message.id], !message.excluded);
    if (result?.error) setSendError(result.error.message || 'Could not update context visibility.');
    else publishStore();
  }, [store]);

  const switchAlternative = useCallback(async (message: any, activeIndex: number) => {
    const result = await store.switchAlternative(message.id, activeIndex);
    if (result?.error) setSendError(result.error.message || 'Could not switch replies.');
    else publishStore();
  }, [store]);

  const saveAiEdit = useCallback(async (message: any, content: string) => {
    const result = await store.editMessage(message.id, content);
    if (result?.error) throw result.error;
    publishStore();
  }, [store]);

  const archiveMessage = useCallback(async (message: any) => {
    const result = await store.archiveMessage(message, targetId ? { profileId: targetId } : {});
    if (result?.error) setSendError(result.error.message || 'Could not archive this message.');
    else publishStore();
  }, [store, targetId]);

  return <section aria-label="Conversation" className="conversation flex min-h-0 flex-1 flex-col text-text-primary"
    style={{ '--user-opacity': `${userBubbleOpacity}%`, '--ai-opacity': `${aiBubbleOpacity}%` } as React.CSSProperties}>
    <div ref={threadRef} onScroll={event => {
      const el = event.currentTarget;
      following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48;
    }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-3 pt-4 pb-1 sm:px-5">
      {loading && <p role="status" className="text-sm text-text-muted">Loading conversation…</p>}
      {hasMore && <button type="button" onClick={() => store.loadOlder().then(publishStore).catch(error => setSendError(error.message))} className="min-h-11 self-center text-xs text-accent">Show earlier messages</button>}
      {!loading && !messages.length && <div className="rounded-card border border-border-subtle bg-surface-panel p-6 text-center text-sm text-text-muted">No messages yet. Write the first turn to start this conversation.</div>}
      <MessageList messages={messages} onEdit={editMessage} onRegenerate={regenerateMessage}
        onToggleExcluded={toggleExcluded} onMove={requestMove}
        onRevert={message => { setMovePlan(null); setMessageAction({ type: 'revert', message }); }}
        onDelete={message => { setDeleteAttachedFiles(false); setMessageAction({ type: 'delete', message }); }}
        onSwitchAlternative={switchAlternative} onSaveEdit={saveAiEdit} moveTo={moveTo}
        client={client} workspaceId={workspaceId} onArchive={archiveMessage} />
      <GenerationBubble streaming={streaming} />
      </div>
    </div>
    <div className="composer-dock mx-auto w-full max-w-3xl shrink-0 px-2.5 pt-1.5 sm:px-5">
      <div className="composer-notices overflow-y-auto">
      {editingMessageId && <div role="status" className="mb-2 flex items-center justify-between rounded-control bg-surface-input p-2 text-xs text-text-secondary"><span>Editing message</span><button type="button" onClick={() => { setEditingMessageId(null); updateDraft(editingPreviousDraftRef.current); }} className="min-h-11 px-2 text-accent">Cancel edit</button></div>}
      {sendError && <p role="alert" className="mb-2 rounded-control bg-status-warning/10 p-2 text-sm text-text-secondary">{sendError}</p>}
      </div>
      <ChatComposer draft={draft} onChange={updateDraft} onSend={send} onCancel={cancel} isGenerating={isGeneratingStream(streaming)} targets={targets} targetId={targetId} onTarget={setTargetId} offline={offline} />
    </div>
    {messageAction && <Dialog label={messageAction.type === 'delete' ? 'Delete message' : messageAction.type === 'revert' ? 'Revert conversation' : 'Move messages'} onClose={closeMessageAction}>
      <div className="flex flex-col gap-4 p-6 text-text-primary">
        <h2 className="text-lg font-semibold">{messageAction.type === 'delete' ? 'Delete this message?' : messageAction.type === 'revert' ? 'Revert to this message?' : `Move to ${moveTo === 'chat' ? 'Chat' : 'Roleplay'}`}</h2>
        {messageAction.type === 'delete' && <>
          <p className="text-sm text-text-muted">This permanently removes the message. This cannot be undone.</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={deleteAttachedFiles} onChange={event => setDeleteAttachedFiles(event.target.checked)} />Also delete attached files from memory</label>
        </>}
        {messageAction.type === 'revert' && <p className="text-sm text-text-muted">Every message after this one in the selected conversation will be permanently deleted.</p>}
        {messageAction.type === 'move' && <>
          {messageAction.mode === 'choose' && <div className="flex max-h-56 flex-col gap-2 overflow-y-auto rounded-control border border-border-subtle p-3">
            {messages.map(message => <label key={message.id} className="flex items-start gap-2 text-sm"><input type="checkbox" checked={moveSelection.includes(message.id)} onChange={event => setMoveSelection(current => event.target.checked ? [...current, message.id] : current.filter(id => id !== message.id))} /><span>{message.content?.slice(0, 100) || message.id}</span></label>)}
          </div>}
          <p className="text-sm text-text-muted">{movePlan ? `${movePlan.moving?.length || moveSelection.length} messages will move. ${movePlan.takesBack || 0} narrative turn(s) will be taken back.` : 'Preparing the move preview…'}</p>
          {!!movePlan?.mixedSummaries?.length && <p className="text-sm text-text-muted">{movePlan.mixedSummaries.length} mixed summary(s) will be rebuilt when requested.</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={rebuildMixed} onChange={event => setRebuildMixed(event.target.checked)} />Rebuild mixed summaries after moving</label>
        </>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={closeMessageAction} className="min-h-11 rounded-control px-4 text-sm">Cancel</button>
          <button type="button" onClick={confirmMessageAction} disabled={messageAction.type === 'move' && !moveSelection.length} className="min-h-11 rounded-control bg-accent px-4 text-sm font-semibold text-surface-canvas disabled:opacity-40">{messageAction.type === 'delete' ? 'Delete message' : messageAction.type === 'revert' ? 'Revert here' : 'Move messages'}</button>
        </div>
      </div>
    </Dialog>}
  </section>;
}
