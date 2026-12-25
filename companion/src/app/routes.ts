export const WORKSPACE_AREAS = ['chat', 'roleplay', 'writing', 'worldbuild', 'memory', 'files', 'configuration'] as const;

export type WorkspaceArea = typeof WORKSPACE_AREAS[number];
export type AppRoute =
  | { kind: 'workspace'; workspaceId: string; area: WorkspaceArea }
  | { kind: 'root' }
  | { kind: 'dashboard' }
  | { kind: 'settings' }
  | null;

export function threadForArea(area: string, currentThread: 'chat' | 'roleplay' = 'chat'): 'chat' | 'roleplay' {
  if (area === 'chat' || area === 'roleplay') return area;
  return currentThread;
}

export function workspacePath(workspaceId: string, area = 'roleplay') {
  return `/workspaces/${encodeURIComponent(workspaceId)}/${area}`;
}

export function parseWorkspacePath(pathname: string) {
  const match = pathname.match(/^\/workspaces\/([^/]+)(?:\/([^/]+))?\/?$/);
  if (!match) return null;
  try {
    const workspaceId = decodeURIComponent(match[1]);
    const requestedArea = match[2] || 'roleplay';
    const area = WORKSPACE_AREAS.includes(requestedArea as WorkspaceArea) ? requestedArea as WorkspaceArea : 'roleplay';
    return { workspaceId, area };
  } catch {
    return null;
  }
}

export function parseAppPath(pathname: string): AppRoute {
  if (pathname === '/settings' || pathname === '/settings/') return { kind: 'settings' };
  if (pathname === '/') return { kind: 'root' };
  if (pathname === '/workspaces' || pathname === '/workspaces/') return { kind: 'dashboard' };
  const workspace = parseWorkspacePath(pathname);
  return workspace ? { kind: 'workspace', ...workspace } : null;
}
