import { useState } from 'react';
import { useVisibleViewport } from '../../lib/use-visible-viewport';
import { ArrowLeft, ChevronDown, PanelsTopLeft, Settings, X } from 'lucide-react';
import { Dialog } from '../../components/Dialog';
import { AreaSwitcher } from './AreaSwitcher';

export function WorkspaceShell({ workspaceId, workspaceTitle, area, experienceMode = 'standard', onExperienceModeChange, onAreaChange, onBack, children, onScene, onSettings, capabilities, error, onRetry, connectionStatus = 'connected', sceneEnabled = true }: {
  workspaceId: string;
  workspaceTitle?: string;
  area: string;
  experienceMode?: 'standard' | 'roleplay';
  onExperienceModeChange?: (mode: 'standard' | 'roleplay') => void;
  onAreaChange: (area: string) => void;
  onBack: () => void;
  children: React.ReactNode;
  onScene: () => void;
  onSettings?: () => void;
  capabilities?: any;
  error?: any;
  onRetry?: () => void;
  connectionStatus?: 'connected' | 'reconnecting' | 'offline';
  sceneEnabled?: boolean;
}) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const shell = useVisibleViewport<HTMLElement>();
  return (
    <main ref={shell} className="workspace-frame ws-page flex min-h-0 flex-col overflow-hidden text-text-primary">
      <header className="ws-head flex shrink-0 items-center gap-1 border-b px-1.5 py-1">
        <button type="button" aria-label="Back to workspaces" onClick={onBack} className="grid size-11 shrink-0 place-items-center text-text-secondary"><ArrowLeft size={21} /></button>
        <h1 className="min-w-0 flex-1">
          <button type="button" aria-label={`Workspace options: ${workspaceTitle || workspaceId}, ${area}`} aria-expanded={optionsOpen} aria-haspopup="dialog" onClick={() => setOptionsOpen(true)} className="flex min-h-11 w-full flex-col justify-center text-left">
            <span className="w-full truncate text-sm font-semibold">{workspaceTitle || workspaceId}</span>
            <span className="flex items-center gap-1 text-xs font-medium capitalize text-accent">{area}<ChevronDown size={14} /></span>
          </button>
        </h1>
        <button type="button" aria-label="Scene / Changes" onClick={onScene} disabled={!sceneEnabled} title={!sceneEnabled ? 'Scene details require the Roleplay bridge capability' : undefined} className="flex min-h-11 shrink-0 items-center gap-1.5 px-2 text-xs font-medium text-text-secondary disabled:opacity-40"><PanelsTopLeft size={18} />Scene</button>
        {onSettings && <button type="button" aria-label="Connection settings" onClick={onSettings} className="grid size-11 shrink-0 place-items-center text-text-muted"><Settings size={19} /></button>}
      </header>
      {connectionStatus !== 'connected' && <div role="status" className="mx-3 mt-3 shrink-0 rounded-control bg-status-warning/10 p-3 text-sm text-text-secondary">{connectionStatus === 'offline' ? 'Offline — drafts are preserved. Reconnect to send.' : 'Reconnecting to Kallamo…'}</div>}
      {error && <div role="alert" className="mx-3 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-control border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-text-secondary">
        <span>{error.code === 'session_conflict' ? 'The active session changed. Reload it before changing area again.' : error.message || 'The workspace could not be synchronized.'}</span>
        {onRetry && <button type="button" onClick={onRetry} className="min-h-11 shrink-0 rounded-control px-3 text-accent">Reload</button>}
      </div>}
      <div id={`workspace-panel-${area}`} role="region" aria-label={area} className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      {optionsOpen && <Dialog label="Workspace options" onClose={() => setOptionsOpen(false)} className="surface-rail border border-border-default p-4">
        <div className="mb-3 flex items-center justify-between gap-2"><h2 className="text-base font-semibold">{workspaceTitle || workspaceId}</h2>
          <button aria-label="Close workspace options" className="grid size-11 shrink-0 place-items-center" onClick={() => setOptionsOpen(false)}><X size={20} /></button>
        </div>
        <h3 className="eyebrow mb-2 text-text-muted">Workspace area</h3>
        <AreaSwitcher active={area} onChange={next => { setOptionsOpen(false); onAreaChange(next); }} capabilities={capabilities} />
        {onExperienceModeChange && <>
          <h3 className="eyebrow mb-2 mt-5 text-text-muted">Experience mode</h3>
          <div role="group" aria-label="Experience mode" className="flex flex-wrap gap-2">
            {(['standard', 'roleplay'] as const).map(mode => <button key={mode} type="button" aria-pressed={experienceMode === mode} onClick={() => onExperienceModeChange(mode)} className={`min-h-11 flex-1 rounded-control border px-3 text-xs font-semibold capitalize ${experienceMode === mode ? 'border-accent/50 bg-accent/10 text-accent' : 'border-border-default text-text-muted'}`}>{mode}</button>)}
          </div>
        </>}
      </Dialog>}
    </main>
  );
}
