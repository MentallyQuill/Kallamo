import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConnectionScreen } from './features/connection/ConnectionScreen';
import { WorkspacePicker } from './features/workspaces/WorkspacePicker';
import { WorkspaceShell } from './features/workspace/WorkspaceShell';
import { ChatScreen, type ChatEventHandlers } from './features/chat/ChatScreen';
import { SceneSheet } from './features/roleplay/SceneSheet';
import { SceneStore } from './features/roleplay/scene-store';
import { CompanionSettings } from './features/settings/CompanionSettings';
import { Dialog } from './components/Dialog';
import {
  parseAppPath, threadForArea, workspacePath,
  WORKSPACE_AREAS, type WorkspaceArea,
} from './app/routes';
import { createCompanionClient } from './lib/api-client';
import { createSessionStore } from './lib/session-store';
import { createEventClient } from './lib/events';
import { applyInterfacePreferences } from './lib/theme';
import { connectionBaseUrl, forgetConnection, pageEndpoint, rememberConnection, savedConnection } from './lib/connection';
import { readWorkspaceCache, writeWorkspaceCache } from './lib/workspace-cache';

export default function App() {
  const initialRouteRef = useRef(parseAppPath(typeof window !== 'undefined' ? window.location.pathname : '/'));
  const initialRoute = initialRouteRef.current;
  const initialWorkspace = initialRoute?.kind === 'workspace' ? initialRoute : null;
  const [connection, setConnection] = useState(savedConnection);
  const [selectedWorkspace, setSelectedWorkspace] = useState<string | null>(initialWorkspace?.workspaceId || null);
  const [area, setArea] = useState<WorkspaceArea>(initialWorkspace?.area || 'roleplay');
  const [sceneOpen, setSceneOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(initialRoute?.kind === 'settings');
  const [sceneState, setSceneState] = useState<any>({ scene: {}, characters: [], turns: [], status: {} });
  const [sceneError, setSceneError] = useState<any>(null);
  const [workspaces, setWorkspaces] = useState<any[]>(() => {
    try { return readWorkspaceCache(connection ? connectionBaseUrl(connection) : ''); }
    catch { return []; }
  });
  const [workspacesLoading, setWorkspacesLoading] = useState(Boolean(connection));
  const [workspaceError, setWorkspaceError] = useState<any>(null);
  const [capabilityError, setCapabilityError] = useState<any>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [capabilities, setCapabilities] = useState<any>(null);
  const [preferences, setPreferences] = useState<any>(null);
  const [bridgeStatus, setBridgeStatus] = useState<'connected' | 'reconnecting' | 'offline'>('reconnecting');

  const client = useMemo(() => createCompanionClient({
    baseUrl: connectionBaseUrl(pageEndpoint()),
    token: connection?.token || '',
  }), [connection]);
  const store = useMemo(() => createSessionStore(client), [client]);
  const [snapshotClient, setSnapshotClient] = useState<typeof client | null>(null);
  const sceneStore = useMemo(() => selectedWorkspace ? new SceneStore({ client, workspaceId: selectedWorkspace }) : null, [client, selectedWorkspace]);
  const chatEvents = useRef<ChatEventHandlers | null>(null);
  const selectedWorkspaceRef = useRef(selectedWorkspace);
  const sceneStoreRef = useRef(sceneStore);
  const sessionStoreRef = useRef(store);
  const clientRef = useRef(client);
  const selectionPendingRef = useRef(false);
  const pendingSelectionRef = useRef<{ workspaceId: string; area: string; thread: string } | null>(null);
  const selectionVersionRef = useRef(0);
  const sceneLoadVersionRef = useRef(0);
  selectedWorkspaceRef.current = selectedWorkspace;
  sceneStoreRef.current = sceneOpen ? sceneStore : null;
  sessionStoreRef.current = store;
  clientRef.current = client;

  const refreshSessionAndWorkspaces = useCallback(async () => {
    let result: any;
    try {
      result = await store.connect();
    } catch (error) {
      if (sessionStoreRef.current !== store) return null;
      throw error;
    }
    if (sessionStoreRef.current !== store) return null;
    setWorkspaces(result.workspaces);
    try { writeWorkspaceCache(client.baseUrl, result.workspaces); } catch { /* storage is optional */ }
    setWorkspaceError(null);
    return result;
  }, [store]);

  const loadScene = useCallback(async () => {
    const sceneStore = sceneStoreRef.current;
    if (!sceneStore || clientRef.current !== client) return null;
    const version = ++sceneLoadVersionRef.current;
    try {
      const next = await sceneStore.load();
      if (!next || version !== sceneLoadVersionRef.current) return null;
      setSceneState(next);
      setSceneError(null);
      return next;
    } catch (error) {
      if (version !== sceneLoadVersionRef.current) throw error;
      handleUnauthorized(error);
      setSceneError(error);
      throw error;
    }
  }, [client]);

  const preferenceRequest = useRef(0);
  const refreshPreferences = useCallback(async () => {
    const request = ++preferenceRequest.current;
    try {
      const next = await client.getPreferences();
      if (clientRef.current !== client || request !== preferenceRequest.current) return;
      setPreferences(next);
    } catch (error) {
      if (clientRef.current !== client || request !== preferenceRequest.current) return null;
      handleUnauthorized(error);
      throw error;
    }
  }, [client]);

  useEffect(() => { applyInterfacePreferences(preferences); }, [preferences]);

  useEffect(() => {
    if (!connection || snapshotClient !== client) return;
    let active = true;
    setSessionReady(false);
    setWorkspacesLoading(true);
    refreshSessionAndWorkspaces().then(result => {
      if (!active || !result) return;
      const route = parseAppPath(window.location.pathname);
      if (!route) window.history.replaceState({}, '', '/workspaces');
      if (route?.kind !== 'workspace' && route?.kind !== 'dashboard' && result.session?.workspaceId) {
        setSelectedWorkspace(result.session.workspaceId);
        setArea(WORKSPACE_AREAS.includes(result.session.area as WorkspaceArea) ? result.session.area as WorkspaceArea : 'roleplay');
        window.history.replaceState({}, '', workspacePath(result.session.workspaceId, result.session.area));
      }
      setSessionReady(true);
    }).catch(error => {
      if (!active) return;
      if (handleUnauthorized(error)) return;
      setWorkspaceError(error);
      setSessionReady(true);
    }).finally(() => { if (active) setWorkspacesLoading(false); });
    client.getCapabilities().then(value => {
      if (!active) return;
      setCapabilities(value);
      setCapabilityError(value?.apiVersion && value.apiVersion !== 'v1'
        ? { code: 'incompatible_api', message: `Companion supports API v1; Kallamo returned ${value.apiVersion}.` }
        : null);
    }).catch(error => { if (active) handleUnauthorized(error); });
    refreshPreferences().catch(() => {});
    return () => { active = false; };
  }, [connection, client, snapshotClient, store, refreshSessionAndWorkspaces, refreshPreferences]);

  useEffect(() => {
    if (!connection || snapshotClient !== client || !sessionReady || !selectedWorkspace) return;
    if (store.session?.workspaceId === selectedWorkspace && store.session?.area === area) return;
    let active = true;
    const thread = threadForArea(area, store.session?.thread === 'roleplay' ? 'roleplay' : 'chat');
    const version = ++selectionVersionRef.current;
    pendingSelectionRef.current = { workspaceId: selectedWorkspace, area, thread };
    selectionPendingRef.current = true;
    store.activateWorkspace(selectedWorkspace, area, thread).then(result => {
      if (!active || version !== selectionVersionRef.current) return;
      if (result.error) setWorkspaceError(result.error);
      else {
        setWorkspaceError(null);
        setArea(WORKSPACE_AREAS.includes(result.area as WorkspaceArea) ? result.area as WorkspaceArea : area);
        window.history.replaceState({}, '', workspacePath(selectedWorkspace, result.area || area));
      }
    }).finally(() => {
      if (version === selectionVersionRef.current) {
        selectionPendingRef.current = false;
        pendingSelectionRef.current = null;
      }
    });
    return () => { active = false; };
  }, [connection, snapshotClient, client, sessionReady, selectedWorkspace, area, store]);

  useEffect(() => {
    if (!sceneOpen || !sceneStore) return;
    setSceneState({ scene: {}, characters: [], turns: [], status: {} });
    setSceneError(null);
    loadScene().catch(() => {});
    return () => {
      sceneLoadVersionRef.current += 1;
      sceneStore.cancelLoad();
    };
  }, [sceneOpen, sceneStore, loadScene]);

  useEffect(() => {
    if (sceneOpen && (capabilities?.areas?.roleplay === 'shell' || capabilities?.areas?.roleplay === 'unsupported')) setSceneOpen(false);
  }, [sceneOpen, capabilities]);

  useEffect(() => {
    if (!selectedWorkspace || !sessionReady || snapshotClient !== client || workspaces.some(item => item.id === selectedWorkspace)) return;
    let active = true;
    client.getWorkspace(selectedWorkspace).then(workspace => {
      if (!active || workspace?.id !== selectedWorkspace) return;
      setWorkspaces(previous => {
        const exists = previous.some(item => item.id === workspace.id);
        return exists ? previous.map(item => item.id === workspace.id ? { ...item, ...workspace } : item) : [...previous, workspace];
      });
    }).catch(() => {});
    return () => { active = false; };
  }, [client, snapshotClient, selectedWorkspace, sessionReady, workspaces]);

  useEffect(() => {
    if (!connection) return;
    // A single turn can emit several change notifications in quick succession.
    // Group the expensive snapshots, while delivering chat deltas immediately.
    let sceneTimer: ReturnType<typeof setTimeout> | undefined;
    let workspaceTimer: ReturnType<typeof setTimeout> | undefined;
    // Subscribe before taking the initial snapshot so a change cannot slip
    // through the gap. A slow or unavailable stream must not block HTTP reads.
    let started = false;
    const startSnapshot = () => {
      if (started) return false;
      started = true;
      setSnapshotClient(client);
      return true;
    };
    const fallback = setTimeout(startSnapshot, 1200);
    const events = createEventClient({
      baseUrl: client.baseUrl,
      token: client.token,
      scope: 'app',
      onOpen: startSnapshot,
      onStatus: setBridgeStatus,
      onUnauthorized: () => { handleUnauthorized({ status: 401 }); },
      onResync: () => {
        const sessionRefresh = refreshSessionAndWorkspaces().then(result => {
          if (!result) return;
          if (selectionPendingRef.current || parseAppPath(window.location.pathname)?.kind === 'dashboard') {
            setSessionReady(true);
            return;
          }
          if (result.session?.workspaceId) {
            setSelectedWorkspace(result.session.workspaceId);
            setArea(WORKSPACE_AREAS.includes(result.session.area as WorkspaceArea) ? result.session.area as WorkspaceArea : 'roleplay');
            window.history.replaceState({}, '', workspacePath(result.session.workspaceId, result.session.area));
          } else if (!result.session?.workspaceId) {
            setSelectedWorkspace(null);
            setSceneOpen(false);
            if (window.location.pathname !== '/workspaces') window.history.pushState({}, '', '/workspaces');
          }
          setSessionReady(true);
        }).catch(error => {
          if (!handleUnauthorized(error)) setWorkspaceError(error);
          throw error;
        });
        const sceneRefresh = loadScene().catch(() => {});
        const preferenceRefresh = refreshPreferences().catch(() => {});
        const chatRefresh = chatEvents.current?.onResync();
        return Promise.all([sessionRefresh, sceneRefresh, preferenceRefresh, chatRefresh]);
      },
      onEvent: event => {
        if (event.type === 'preferences.changed') {
          if (event.workspaceId && event.workspaceId !== '__bridge__') {
            refreshSessionAndWorkspaces().catch(error => handleUnauthorized(error));
          } else refreshPreferences().catch(() => {});
          return;
        }
        if (event.type === 'session.changed') {
          if (!store.handleSessionEvent(event)) return;
          const next = store.session;
          const pending = pendingSelectionRef.current;
          const matchesPending = pending && next?.workspaceId === pending.workspaceId && next.area === pending.area && next.thread === pending.thread;
          // The bridge can echo our selection before POST /session returns.
          // Let the original navigation push its entry so Back restores the list.
          if (matchesPending) return;
          if (pending) {
            setWorkspaceError({ code: 'session_conflict', current: next, message: 'The active session changed while this selection was being prepared. Reload it before trying again.' });
            setSessionReady(true);
            return;
          }
          setWorkspaceError(null);
          setSessionReady(true);
          if (next?.workspaceId) {
            setSelectedWorkspace(next.workspaceId);
            setArea(WORKSPACE_AREAS.includes(next.area as WorkspaceArea) ? next.area as WorkspaceArea : 'roleplay');
            window.history.replaceState({}, '', workspacePath(next.workspaceId, next.area));
          } else {
            setSelectedWorkspace(null);
            setSceneOpen(false);
            if (window.location.pathname !== '/workspaces') window.history.pushState({}, '', '/workspaces');
          }
          return;
        }
        if (!event.workspaceId) return;
        if (selectedWorkspaceRef.current && event.workspaceId !== selectedWorkspaceRef.current) return;
        chatEvents.current?.onEvent(event);
        if (sceneStoreRef.current && !sceneTimer && ['workspace.changed', 'scene.changed', 'changes.changed', 'narrative.status', 'generation.completed', 'generation.failed', 'generation.cancelled', 'run.error', 'run.overflow', 'messages.changed'].includes(event.type)) {
          sceneTimer = setTimeout(() => {
            sceneTimer = undefined;
            if (event.workspaceId === selectedWorkspaceRef.current) loadScene().catch(() => {});
          }, 80);
        }
        if (!workspaceTimer && ['workspace.changed', 'messages.changed', 'generation.completed', 'scene.changed'].includes(event.type)) {
          workspaceTimer = setTimeout(() => {
            workspaceTimer = undefined;
            refreshSessionAndWorkspaces().catch(error => { if (!handleUnauthorized(error)) setWorkspaceError(error); });
          }, 80);
        }
      },
    });
    events.connect();
    return () => {
      clearTimeout(fallback);
      clearTimeout(sceneTimer);
      clearTimeout(workspaceTimer);
      events.close();
    };
  }, [client, store, refreshSessionAndWorkspaces, loadScene, refreshPreferences]);

  useEffect(() => {
    const restore = () => {
      const route = parseAppPath(window.location.pathname);
      if (route?.kind === 'workspace') {
        setWorkspaceError(null);
        setSelectedWorkspace(route.workspaceId);
        setArea(route.area);
        setSettingsOpen(false);
      } else if (route?.kind === 'dashboard' || route?.kind === 'root') {
        setWorkspaceError(null);
        setSelectedWorkspace(null);
        setSettingsOpen(false);
      } else if (route?.kind === 'settings') setSettingsOpen(true);
      else if (!route) {
        setSelectedWorkspace(null);
        setSettingsOpen(false);
      }
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  async function connected(next: any) {
    const normalized = rememberConnection(next);
    try { connectionBaseUrl(normalized); }
    catch (error) { forgetConnection(normalized); throw error; }
    if (!connection) {
      selectionVersionRef.current += 1;
      selectionPendingRef.current = false;
      pendingSelectionRef.current = null;
      const currentRoute = parseAppPath(window.location.pathname);
      if (currentRoute?.kind === 'settings') {
        setSettingsOpen(false);
        window.history.replaceState({}, '', '/workspaces');
      }
      const route = currentRoute || initialRouteRef.current;
      setSelectedWorkspace(route?.kind === 'workspace' ? route.workspaceId : null);
      setArea(route?.kind === 'workspace' ? route.area : 'roleplay');
      setWorkspaces(readWorkspaceCache(connectionBaseUrl(normalized)));
      setCapabilities(null);
      setPreferences(null);
      setSceneOpen(false);
    }
    setCapabilityError(null);
    setWorkspaceError(null);
    setBridgeStatus('reconnecting');
    setSessionReady(false);
    setConnection(normalized);
  }

  function handleUnauthorized(error: any) {
    if (error?.status !== 401) return false;
    if (clientRef.current !== client) return true;
    forgetConnection(connection);
    selectionVersionRef.current += 1;
    selectionPendingRef.current = false;
    pendingSelectionRef.current = null;
    setBridgeStatus('offline');
    setSnapshotClient(null);
    setConnection(null);
    setSelectedWorkspace(null);
    setSceneOpen(false);
    setSettingsOpen(false);
    setWorkspaceError(null);
    return true;
  }

  async function selectWorkspace(workspaceId: string) {
    const mode = workspaces.find(workspace => workspace.id === workspaceId)?.experienceMode;
    const target = mode === 'standard' ? 'chat' : 'roleplay';
    const version = ++selectionVersionRef.current;
    pendingSelectionRef.current = { workspaceId, area: target, thread: target };
    selectionPendingRef.current = true;
    try {
      const result = await store.activateWorkspace(workspaceId, target, target);
      if (version !== selectionVersionRef.current) return;
      if (!result.error) {
        setSelectedWorkspace(workspaceId);
        setArea(result.area || target);
        setWorkspaceError(null);
        window.history.pushState({}, '', workspacePath(workspaceId, result.area || target));
      } else if (!handleUnauthorized(result.error)) setWorkspaceError(result.error);
    } finally {
      if (version === selectionVersionRef.current) {
        selectionPendingRef.current = false;
        pendingSelectionRef.current = null;
      }
    }
  }

  async function changeArea(nextArea: string) {
    if (!selectedWorkspace) return;
    const version = ++selectionVersionRef.current;
    const next = WORKSPACE_AREAS.includes(nextArea as WorkspaceArea) ? nextArea as WorkspaceArea : 'roleplay';
    const thread = threadForArea(next, store.session?.thread === 'roleplay' ? 'roleplay' : 'chat');
    pendingSelectionRef.current = { workspaceId: selectedWorkspace, area: next, thread };
    if (capabilities?.areas?.[next] === 'unsupported') {
      pendingSelectionRef.current = null;
      selectionPendingRef.current = false;
      setWorkspaceError({ code: 'area_unavailable', message: `${next} is not available through this Kallamo bridge.` });
      return;
    }
    selectionPendingRef.current = true;
    try {
      const result = await store.activateWorkspace(selectedWorkspace, next, thread);
      if (version !== selectionVersionRef.current) return;
      if (result.error) {
        if (!handleUnauthorized(result.error)) setWorkspaceError(result.error);
        return;
      }
      setArea(result.area || next);
      setWorkspaceError(null);
      window.history.pushState({}, '', workspacePath(selectedWorkspace, result.area || next));
    } finally {
      if (version === selectionVersionRef.current) {
        selectionPendingRef.current = false;
        pendingSelectionRef.current = null;
      }
    }
  }

  async function changeExperienceMode(mode: 'standard' | 'roleplay') {
    if (!selectedWorkspace) return;
    try {
      await client.setExperienceMode(selectedWorkspace, mode);
      setWorkspaces(previous => previous.map(workspace => workspace.id === selectedWorkspace ? { ...workspace, experienceMode: mode } : workspace));
      setWorkspaceError(null);
    } catch (error) { if (!handleUnauthorized(error)) setWorkspaceError(error); }
  }

  function backToWorkspaces() {
    selectionVersionRef.current += 1;
    selectionPendingRef.current = false;
    pendingSelectionRef.current = null;
    setSelectedWorkspace(null);
    setSceneOpen(false);
    setSettingsOpen(false);
    setWorkspaceError(null);
    store.error = null;
    window.history.pushState({}, '', '/workspaces');
  }

  function openSettings() {
    setSceneOpen(false);
    setSettingsOpen(true);
    window.history.pushState({}, '', '/settings');
  }

  function openScene() {
    setSettingsOpen(false);
    setSceneError(null);
    setSceneOpen(true);
  }

  function closeSettings() {
    setSettingsOpen(false);
    window.history.replaceState({}, '', selectedWorkspace ? workspacePath(selectedWorkspace, area) : '/workspaces');
  }

  async function retrySession() {
    selectionVersionRef.current += 1;
    selectionPendingRef.current = false;
    pendingSelectionRef.current = null;
    try {
      const result = await refreshSessionAndWorkspaces();
      if (!result) return;
      if (result.session?.workspaceId) {
        setSelectedWorkspace(result.session.workspaceId);
        setArea(WORKSPACE_AREAS.includes(result.session.area as WorkspaceArea) ? result.session.area as WorkspaceArea : 'roleplay');
      } else {
        setSelectedWorkspace(null);
        if (window.location.pathname !== '/workspaces') window.history.pushState({}, '', '/workspaces');
      }
      setWorkspaceError(null);
    } catch (error) { if (!handleUnauthorized(error)) setWorkspaceError(error); }
  }

  async function updateScene(action: () => Promise<any>) {
    if (!sceneStore || sceneStoreRef.current !== sceneStore) return;
    try {
      const result = await action();
      if (sceneStoreRef.current !== sceneStore) return result;
      if (result?.error) {
        const current = result.error.current;
        if (current) setSceneState((previous: any) => ({ ...previous, scene: current }));
        setSceneError(result.error);
        return result;
      }
      setSceneError(null);
      await loadScene();
      return result;
    } catch (error) {
      if (sceneStoreRef.current !== sceneStore) return { error };
      handleUnauthorized(error);
      setSceneError(error);
      return { error };
    }
  }

  const settingsDialog = settingsOpen && connection ? <Dialog label="Companion connection settings" onClose={closeSettings} className="surface-rail max-w-lg">
    <CompanionSettings client={client} status={bridgeStatus} preferences={preferences?.interface}
      currentDeviceId={connection.deviceId} onClose={closeSettings}
      onRevoke={() => handleUnauthorized({ status: 401 })} onRotate={token => connected({ ...connection, token })} />
  </Dialog> : null;

  if (!connection) return <ConnectionScreen client={client} onConnected={connected} />;
  if (selectedWorkspace) {
    const workspace = workspaces.find(item => item.id === selectedWorkspace);
    const chatThread = store.session?.thread === 'roleplay' ? 'roleplay' : 'chat';
    return <>
      <WorkspaceShell
        workspaceId={selectedWorkspace}
        workspaceTitle={workspace?.title}
        area={area}
        experienceMode={workspace?.experienceMode || 'standard'}
        onExperienceModeChange={changeExperienceMode}
        capabilities={capabilities}
        error={workspaceError || capabilityError}
        onAreaChange={changeArea}
        onBack={backToWorkspaces}
        onScene={openScene}
        onSettings={openSettings}
        onRetry={retrySession}
        connectionStatus={bridgeStatus}
        sceneEnabled={capabilities?.areas?.roleplay !== 'shell' && capabilities?.areas?.roleplay !== 'unsupported'}
      >
        {!sessionReady || snapshotClient !== client ? <p role="status" className="p-4 text-sm text-text-muted">Loading workspace…</p>
          : area === 'chat' || area === 'roleplay'
          ? <ChatScreen eventHandlers={chatEvents} key={`${selectedWorkspace}:${chatThread}`} client={client} workspaceId={selectedWorkspace} thread={chatThread} offline={bridgeStatus !== 'connected'}
              userBubbleOpacity={workspace?.userBubbleOpacity} aiBubbleOpacity={workspace?.aiBubbleOpacity} />
          : <section className="m-6 min-h-0 flex-1 overflow-y-auto rounded-card border border-border-default bg-surface-panel p-6 text-text-secondary">This area is available in desktop Kallamo. The Companion MVP provides navigation and read-only status.</section>}
      </WorkspaceShell>
      {sceneOpen && sceneStore && <Dialog sidebar key={selectedWorkspace} label="Scene and changes" onClose={() => setSceneOpen(false)}>
        <SceneSheet
          scene={sceneState.scene}
          characters={sceneState.characters}
          locations={sceneState.locations || []}
          turns={sceneState.turns}
          status={sceneState.status}
          error={sceneError}
          onRefresh={() => { loadScene().catch(() => {}); }}
          onAdd={id => updateScene(() => sceneStore.addCharacter(id))}
          onRemove={id => updateScene(() => sceneStore.removeCharacter(id))}
          onPresence={(id, presence) => updateScene(() => sceneStore.setPresence(id, presence))}
          onPatch={patch => updateScene(() => sceneStore.patch(patch))}
          onClose={() => setSceneOpen(false)}
          client={client}
          workspaceId={selectedWorkspace}
        />
      </Dialog>}
      {settingsDialog}
    </>;
  }
  return <>
    <WorkspacePicker
      workspaces={workspaces}
      error={workspaceError || capabilityError || store.error}
      loading={workspacesLoading}
      onSelect={selectWorkspace}
      onRetry={retrySession}
      onSettings={openSettings}
      client={client}
    />
    {settingsDialog}
  </>;
}
