const PREFIX = 'kallamo.companion.workspaces:';

export function readWorkspaceCache(baseUrl: string) {
  if (!baseUrl) return [];
  try {
    const value = JSON.parse(localStorage.getItem(`${PREFIX}${baseUrl}`) || '[]');
    return Array.isArray(value)
      ? value.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string').slice(0, 500)
      : [];
  } catch { return []; }
}

export function writeWorkspaceCache(baseUrl: string, workspaces: any[]) {
  if (!baseUrl) return;
  try { localStorage.setItem(`${PREFIX}${baseUrl}`, JSON.stringify((workspaces || []).slice(0, 500))); }
  catch { /* storage is optional */ }
}
