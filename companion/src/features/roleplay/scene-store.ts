export class SceneStore {
  client: any;
  workspaceId: string;
  scene: any = null;
  characters: any[] = [];
  locations: any[] = [];
  turns: any[] = [];
  status: any = null;
  error: any = null;
  private loadVersion = 0;
  pendingPatch: { payload: string; key: string } | null = null;

  constructor({ client, workspaceId }: { client: any; workspaceId: string }) {
    this.client = client;
    this.workspaceId = workspaceId;
  }

  cancelLoad() {
    this.loadVersion++;
  }

  async listAll(method: 'listCharacters' | 'listLocations' | 'listTurns') {
    if (!this.client[method]) return [];
    const version = this.loadVersion;
    const limit = method === 'listTurns' ? 50 : 100;
    const items: any[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    while (version === this.loadVersion) {
      if (cursor && seen.has(cursor)) throw new Error('Companion returned a repeated pagination cursor.');
      if (cursor) seen.add(cursor);
      let result: any;
      try {
        result = await this.client[method](this.workspaceId, { limit, cursor });
      } catch (error: any) {
        if (method === 'listLocations' && error?.status === 404) return items;
        throw error;
      }
      items.push(...(result?.items || result || []));
      cursor = result?.nextCursor || null;
      if (!result?.hasMore || !cursor) break;
    }
    return items;
  }

  listAllTurns() {
    return this.listAll('listTurns');
  }

  async load() {
    const version = ++this.loadVersion;
    const [scene, characters, locations, turns, status] = await Promise.all([
      this.client.getScene(this.workspaceId),
      this.listAll('listCharacters'),
      this.listAll('listLocations'),
      this.listAllTurns(),
      this.client.getWorkspaceStatus(this.workspaceId, { thread: 'roleplay' }),
    ]);
    // A slower, older response must not replace the revision used for edits.
    if (version !== this.loadVersion) return null;
    this.scene = scene || {};
    this.characters = characters;
    this.locations = locations;
    this.turns = turns || [];
    this.status = status;
    return { scene: this.scene, characters: this.characters, locations: this.locations, turns: this.turns, status: status || {} };
  }

  async patch(patch: Record<string, unknown>) {
    const expectedRevision = this.scene?.revision;
    const payload = JSON.stringify({ workspaceId: this.workspaceId, expectedRevision, patch });
    const idempotencyKey = this.pendingPatch?.payload === payload
      ? this.pendingPatch.key
      : globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    this.pendingPatch = { payload, key: idempotencyKey };
    try {
      const result = await this.client.patchScene(this.workspaceId, {
        expectedRevision,
        patch,
        idempotencyKey,
      });
      if (result?.error) {
        this.error = result.error;
        const current = result.error.current;
        if (current && typeof current === 'object' && ('participantIds' in current || 'revision' in current)) this.scene = current;
        return result;
      }
      this.scene = result?.scene || this.scene;
      this.error = null;
      this.pendingPatch = null;
      return result;
    } catch (error) {
      this.error = error;
      const current = (error as any)?.current;
      if (current && typeof current === 'object' && ('participantIds' in current || 'revision' in current)) this.scene = current;
      return { error };
    }
  }

  async addCharacter(entityId: string) {
    const current = this.scene || {};
    const without = (ids: string[] = []) => ids.filter(id => id !== entityId);
    return this.patch({
      participantIds: [...new Set([...without(current.participantIds), entityId])],
      possibleObserverIds: without(current.possibleObserverIds),
      nearbyIds: without(current.nearbyIds),
    });
  }

  async removeCharacter(entityId: string) {
    const current = this.scene || {};
    const without = (ids: string[] = []) => ids.filter(id => id !== entityId);
    return this.patch({
      participantIds: without(current.participantIds),
      possibleObserverIds: without(current.possibleObserverIds),
      nearbyIds: without(current.nearbyIds),
    });
  }

  async setPresence(entityId: string, presence: 'participating' | 'nearby' | 'observer') {
    const current = this.scene || {};
    const without = (ids: string[] = []) => ids.filter(id => id !== entityId);
    const patch: Record<string, unknown> = {
      participantIds: without(current.participantIds),
      possibleObserverIds: without(current.possibleObserverIds),
      nearbyIds: without(current.nearbyIds),
    };
    const key = presence === 'nearby' ? 'nearbyIds' : presence === 'observer' ? 'possibleObserverIds' : 'participantIds';
    patch[key] = [...(patch[key] as string[]), entityId];
    return this.patch(patch);
  }

  async refreshTurns() {
    this.turns = await this.listAllTurns();
    return this.turns;
  }
}
