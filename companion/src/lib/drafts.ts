const memory = new Map<string, string>();

function storage(): Storage | null {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function createDraftStore() {
  return {
    get(key: string) {
      try { return storage()?.getItem(key) ?? memory.get(key) ?? ''; }
      catch { return memory.get(key) || ''; }
    },
    set(key: string, value: string) {
      memory.set(key, value);
      try { storage()?.setItem(key, value); } catch { /* memory fallback */ }
    },
    clear(key: string) {
      memory.delete(key);
      try { storage()?.removeItem(key); } catch { /* memory fallback */ }
    },
  };
}
