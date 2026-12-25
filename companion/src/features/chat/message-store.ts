import { createDraftStore } from '../../lib/drafts';

function utf8Tail(value: string, limit: number) {
  // Each UTF-16 code unit costs at most three UTF-8 bytes. Most turns
  // never need to be encoded just to check their size.
  if (value.length * 3 <= limit) return value;
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= limit) return value;
  let start = bytes.length - limit;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return new TextDecoder().decode(bytes.subarray(start));
}

export class ChatMessageStore {
  client: any;
  drafts: ReturnType<typeof createDraftStore>;
  workspaceId: string;
  thread: string;
  messages: any[] = [];
  private historyVersion = 0;
  private appliedHistoryVersion = 0;
  streaming: any = null;
  hasMore = false;
  nextCursor: any = null;
  targetId: string | null = null;
  pendingSend: { key: string; payload: string; draft: string; clearDraftOnComplete: boolean; runId: string | null } | null = null;
  pendingRunId: string | null = null;
  messageRevision = 0;
  threadCache = new Map<string, any>();

  constructor({ client, drafts = createDraftStore(), workspaceId, thread = 'roleplay' }: {
    client: any;
    drafts?: ReturnType<typeof createDraftStore>;
    workspaceId: string;
    thread?: string;
  }) {
    this.client = client;
    this.drafts = drafts;
    this.workspaceId = workspaceId;
    this.thread = thread;
  }

  get draftKey() {
    const connection = this.client.baseUrl ? `${this.client.baseUrl}:` : '';
    return `${connection}${this.workspaceId}:${this.thread}`;
  }
  get pendingDraftKey() { return `${this.draftKey}:pending`; }
  get pendingDraftMetaKey() { return `${this.pendingDraftKey}:meta`; }
  getDraft() { return this.drafts.get(this.draftKey); }

  clearPendingDraftState() {
    this.drafts.clear(this.pendingDraftKey);
    this.drafts.clear(this.pendingDraftMetaKey);
  }

  readPendingDraftMeta() {
    try { return JSON.parse(this.drafts.get(this.pendingDraftMetaKey) || '{}'); } catch { return {}; }
  }

  writePendingDraftMeta(runId: string | null = null) {
    const previous = this.readPendingDraftMeta();
    this.drafts.set(this.pendingDraftMetaKey, JSON.stringify({
      clearDraftOnComplete: this.pendingSend?.clearDraftOnComplete ?? previous.clearDraftOnComplete ?? true,
      runId,
      idempotencyKey: this.pendingSend?.key || previous.idempotencyKey || '',
      payload: this.pendingSend?.payload || previous.payload || '',
    }));
  }

  reconcilePendingDraft(runId: string) {
    const meta = this.readPendingDraftMeta();
    const pendingRunId = this.pendingSend?.runId || this.pendingRunId || meta.runId || null;
    if (!pendingRunId || pendingRunId !== runId) return false;
    const pendingDraft = this.pendingSend?.draft ?? this.drafts.get(this.pendingDraftKey);
    const clearOnComplete = this.pendingSend?.clearDraftOnComplete ?? meta.clearDraftOnComplete;
    if (pendingDraft && this.drafts.get(this.draftKey) === pendingDraft && clearOnComplete !== false) {
      this.drafts.clear(this.draftKey);
    }
    this.clearPendingDraftState();
    return true;
  }

  async load() {
    const version = ++this.historyVersion;
    const page = await this.client.listMessages(this.workspaceId, { thread: this.thread });
    if (version < this.appliedHistoryVersion) return page;
    this.appliedHistoryVersion = version;
    const revision = Number(page?.messageRevision);
    if (Number.isFinite(revision)) this.messageRevision = Math.max(this.messageRevision, revision);
    this.messages = page?.items || [];
    this.nextCursor = page?.nextCursor || null;
    this.hasMore = Boolean(page?.hasMore);
    return page;
  }

  async reloadThread(thread: string) {
    const page = await this.client.listMessages(this.workspaceId, { thread });
    const revision = Number(page?.messageRevision);
    if (Number.isFinite(revision)) this.messageRevision = Math.max(this.messageRevision, revision);
    this.threadCache.set(thread, page);
    if (thread === this.thread) {
      this.messages = page?.items || [];
      this.nextCursor = page?.nextCursor || null;
      this.hasMore = Boolean(page?.hasMore);
    }
    return page;
  }

  async reloadThreads(threads: string[] = []) {
    const unique = [...new Set(threads.filter(Boolean))];
    if (!unique.length) unique.push(this.thread);
    await Promise.all(unique.map(thread => this.reloadThread(thread)));
    if (!unique.includes(this.thread)) await this.load();
  }

  commandBody(body: Record<string, unknown> = {}) {
    const payload = { ...body };
    if (payload.expectedRevision === undefined && this.messageRevision > 0) payload.expectedRevision = this.messageRevision;
    if (!payload.idempotencyKey) payload.idempotencyKey = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    return payload;
  }

  observeRevision(result: any) {
    const revision = Number(result?.revision ?? result?.data?.revision);
    if (Number.isFinite(revision)) this.messageRevision = Math.max(this.messageRevision, revision);
  }

  async mutate(request: () => Promise<any>, threads: string[] = []) {
    try {
      const result = await request();
      this.observeRevision(result);
      await this.reloadThreads(threads);
      return result;
    } catch (error: any) {
      if (error?.code === 'message_conflict') await this.reloadThreads(threads).catch(() => {});
      return { error };
    }
  }

  async handleMessageChange(event: any) {
    this.observeRevision(event?.data || event);
    const data = event?.data || {};
    const threads = [data.thread, data.fromThread, data.toThread, data.previousThread].filter(Boolean);
    await this.reloadThreads(threads);
  }

  deleteMessage(messageId: string, body: Record<string, unknown> = {}) {
    return this.mutate(() => this.client.deleteMessage(this.workspaceId, messageId, this.commandBody(body)), [this.thread]);
  }

  revertMessage(messageId: string, body: Record<string, unknown> = {}) {
    return this.mutate(() => this.client.revertMessage(this.workspaceId, messageId, this.commandBody(body)), [this.thread]);
  }

  revertToMessage(messageId: string, body: Record<string, unknown> = {}) {
    return this.revertMessage(messageId, body);
  }

  moveMessages(body: Record<string, unknown>) {
    const threads = [body.fromThread as string || this.thread, body.toThread as string].filter(Boolean);
    return this.mutate(() => this.client.moveMessages(this.workspaceId, this.commandBody(body)), threads);
  }

  async planMove(body: Record<string, unknown>) {
    try { return await this.client.planMove(this.workspaceId, body); }
    catch (error) { return { error }; }
  }

  updateMessage(messageId: string, body: Record<string, unknown>) {
    return this.mutate(() => this.client.updateMessage(this.workspaceId, messageId, this.commandBody(body)), [this.thread]);
  }

  editMessage(messageId: string, content: string, body: Record<string, unknown> = {}) {
    return this.updateMessage(messageId, { ...body, content });
  }

  setExcluded(messageIds: string[], excluded: boolean, body: Record<string, unknown> = {}) {
    const messageId = messageIds[0];
    return this.updateMessage(messageId, { ...body, messageIds, excluded });
  }

  switchAlternative(messageId: string, activeIndex: number, body: Record<string, unknown> = {}) {
    return this.updateMessage(messageId, { ...body, activeIndex });
  }

  async archiveMessage(message: any, body: Record<string, unknown> = {}) {
    try {
      const result = await this.client.archiveMessages(this.workspaceId, {
        thread: this.thread, messageIds: [message.id], ...body,
      });
      this.observeRevision(result);
      await this.reloadThreads([this.thread]);
      return result;
    } catch (error) { return { error }; }
  }

  async loadOlder() {
    if (!this.hasMore || !this.nextCursor) return;
    const version = this.appliedHistoryVersion;
    const before = this.nextCursor;
    const page = await this.client.listMessages(this.workspaceId, { thread: this.thread, before });
    if (version !== this.appliedHistoryVersion || before !== this.nextCursor) return;
    const known = new Set(this.messages.map((message: any) => message.id));
    this.messages = [...(page?.items || []).filter((message: any) => !known.has(message.id)), ...this.messages];
    this.nextCursor = page?.nextCursor || null;
    this.hasMore = Boolean(page?.hasMore);
  }

  async send(content: string, targetId: string, options: Record<string, unknown> = {}) {
    const { idempotencyKey: suppliedKey, preserveDraft = false, ...commandOptions } = options;
    const pendingDraft = preserveDraft ? this.drafts.get(this.draftKey) : content;
    if (!preserveDraft) this.drafts.set(this.draftKey, content);
    this.drafts.set(this.pendingDraftKey, pendingDraft);
    const previousMeta = this.readPendingDraftMeta();
    const payload = JSON.stringify({ workspaceId: this.workspaceId, thread: this.thread, content, targetId, ...commandOptions });
    const previousRunId = previousMeta.payload === payload ? (this.pendingRunId || previousMeta.runId || null) : null;
    const idempotencyKey = suppliedKey as string
      || (this.pendingSend?.payload === payload ? this.pendingSend.key : null)
      || (previousMeta.payload === payload ? previousMeta.idempotencyKey : null)
      || globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    this.pendingSend = { key: idempotencyKey, payload, draft: pendingDraft, clearDraftOnComplete: !preserveDraft, runId: previousRunId };
    this.writePendingDraftMeta(previousRunId);
    try {
      const result = await this.client.sendMessage(this.workspaceId, {
        thread: this.thread, content, targetId, ...commandOptions, idempotencyKey,
      });
      if (!result) return { error: { code: 'invalid_response', message: 'Kallamo returned an empty send response.' } };
      this.pendingRunId = result.runId || null;
      if (this.pendingSend) this.pendingSend.runId = result.runId || null;
      this.writePendingDraftMeta(this.pendingRunId);
      if (result.runId && this.client.getRun) {
        const previous = this.streaming;
        const run = await this.client.getRun(result.runId);
        if (this.pendingRunId !== result.runId || this.streaming !== previous) return result;
        const snapshot = run?.snapshot || run;
        if (snapshot?.state === 'complete') await this.completeRun(result.runId, snapshot.messageId || null);
        else if (snapshot?.state === 'failed' || snapshot?.state === 'cancelled') {
          if (snapshot.state === 'failed') this.failRun(result.runId, snapshot.error);
          this.pendingRunId = null;
          this.pendingSend = null;
          this.streaming = snapshot.state === 'failed' ? this.streaming : null;
          // Failed and cancelled runs retain their draft and run correlation so
          // a reload cannot silently discard an accepted turn.
        } else this.streaming = snapshot && (!snapshot.state || snapshot.state === 'generating') ? snapshot : null;
      }
      return result;
    } catch (error) {
      if ((error as any)?.status === 404 && (error as any)?.code === 'not_found') {
        this.pendingRunId = null;
        this.pendingSend = null;
      }
      return { error };
    }
  }

  async restoreRun(runId: string, { includeTerminal = true }: { includeTerminal?: boolean } = {}) {
    const previous = this.streaming;
    let run: any;
    try {
      run = await this.client.getRun(runId);
    } catch (error) {
      if (this.streaming !== previous) return this.streaming;
      if ((error as any)?.status === 404) {
        this.streaming = null;
        this.pendingRunId = null;
        this.pendingSend = null;
      }
      throw error;
    }
    if (this.streaming !== previous) return this.streaming;
    const snapshot = run?.snapshot || run;
    const wrongWorkspace = (run?.workspaceId && run.workspaceId !== this.workspaceId)
      || (snapshot?.workspaceId && snapshot.workspaceId !== this.workspaceId);
    const wrongThread = (run?.thread && run.thread !== this.thread)
      || (snapshot?.thread && snapshot.thread !== this.thread);
    if (wrongWorkspace || wrongThread) {
      this.streaming = null;
      if (this.pendingRunId === runId) this.pendingRunId = null;
      return null;
    }
    if (!includeTerminal && snapshot?.state && snapshot.state !== 'generating') {
      const meta = this.readPendingDraftMeta();
      const pendingRunId = this.pendingSend?.runId || this.pendingRunId || meta.runId || null;
      if (snapshot.state === 'complete') {
        this.streaming = null;
        if (pendingRunId === runId && this.reconcilePendingDraft(runId)) {
          this.pendingRunId = null;
          this.pendingSend = null;
        }
        return null;
      }
      this.streaming = snapshot.error ? snapshot : {
        ...snapshot,
        error: { message: snapshot.state === 'cancelled' ? 'Generation cancelled.' : 'Generation needs attention.' },
      };
      return this.streaming;
    }
    if (snapshot?.state === 'failed' || snapshot?.state === 'cancelled') {
      this.streaming = snapshot.error ? snapshot : {
        ...snapshot,
        error: { message: snapshot.state === 'cancelled' ? 'Generation cancelled.' : 'Generation needs attention.' },
      };
      return this.streaming;
    }
    if (snapshot?.state === 'complete') {
      await this.completeRun(runId, snapshot.messageId || null);
      return null;
    }
    this.streaming = snapshot && (!snapshot.state || snapshot.state === 'generating') ? snapshot : null;
    return this.streaming;
  }

  async restoreActiveRun() {
    if (!this.client.getWorkspaceStatus) return null;
    const previous = this.streaming;
    const status = await this.client.getWorkspaceStatus(this.workspaceId, { thread: this.thread });
    if (this.streaming !== previous) return this.streaming;
    if (status?.thread && status.thread !== this.thread) {
      this.streaming = null;
      return null;
    }
    if (!status.runId) {
      this.streaming = null;
      return null;
    }
    return this.restoreRun(status.runId, { includeTerminal: false });
  }

  async completeRun(runId: string, messageId: string | null = null) {
    await this.load();
    if (this.streaming?.runId && this.streaming.runId !== runId) return;
    if (messageId && !this.messages.some((message: any) => message.id === messageId)) {
      throw new Error('The reply completed, but it is not visible yet. Your draft is preserved.');
    }
    if (this.pendingSend && this.pendingSend.runId !== runId) {
      this.streaming = null;
      if (this.pendingRunId === runId) this.pendingRunId = null;
      return;
    }
    const meta = this.readPendingDraftMeta();
    const pendingRunId = this.pendingSend?.runId || this.pendingRunId || meta.runId || null;
    if (pendingRunId && pendingRunId !== runId) {
      this.streaming = null;
      return;
    }
    if (!this.reconcilePendingDraft(runId)) {
      this.streaming = null;
      return;
    }
    this.streaming = null;
    if (this.pendingRunId === runId || !this.pendingRunId) {
      this.pendingRunId = null;
      this.pendingSend = null;
    }
  }

  failRun(runId: string, error: any) {
    this.streaming = { ...(this.streaming || {}), runId, state: 'failed', error };
    return this.streaming;
  }

  appendToken(runId: string, payload: any) {
    if (this.streaming?.runId && this.streaming.runId !== runId) return this.streaming;
    // React must see a new snapshot when a token completes a dialogue span.
    const previous = this.streaming;
    this.streaming = {
      ...previous, runId,
      content: payload.contentDelta ? utf8Tail((previous?.content || '') + payload.contentDelta, 64 * 1024) : previous?.content || '',
      reasoning: payload.reasoningDelta ? utf8Tail((previous?.reasoning || '') + payload.reasoningDelta, 16 * 1024) : previous?.reasoning || '',
      progress: previous?.progress ?? null,
    };
    if (payload.step || payload.status || payload.profileName) {
      this.streaming.progress = { ...(this.streaming.progress || {}), ...payload };
    }
    return this.streaming;
  }

  async cancel(runId: string) {
    const result = await this.client.cancelRun(runId);
    this.streaming = null;
    this.pendingRunId = null;
    this.pendingSend = null;
    return result;
  }

  setTarget(targetId: string) { this.targetId = targetId; }
}
