import { useState } from 'react';
import { CheckCircle2, ChevronDown, CircleAlert, Clapperboard, LoaderCircle, MapPin, X } from 'lucide-react';
import { CastEditor } from './CastEditor';
import { TurnTimeline } from './TurnTimeline';
import { MediaImage } from '../../components/MediaImage';

export function SceneSheet({ scene, characters, locations = [], turns, status, error, onRefresh, onAdd, onRemove, onPresence, onPatch, onClose, client, workspaceId }: {
  scene: any;
  characters: any[];
  locations?: any[];
  turns: any[];
  status: any;
  error?: any;
  onRefresh?: () => void;
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
  onPresence: (id: string, presence: 'participating' | 'nearby' | 'observer') => void;
  onPatch: (patch: Record<string, unknown>) => void;
  onClose?: () => void;
  client?: any;
  workspaceId?: string;
}) {
  const [statusOpen, setStatusOpen] = useState(false);
  const complete = status?.allModelCallsComplete;
  const pending = status?.pendingReviewCount || 0;
  const currentTurn = turns.find(turn => turn.turnNumber)?.turnNumber;
  const location = locations.find(item => item.id === scene.locationId);
  const passes = [['Reply', status?.generation], ['Scene', status?.scenePass], ['Story', status?.storyPass]]
    .filter(([, value]) => value && value !== 'not_applicable');
  const working = passes.find(([, value]) => ['queued', 'processing', 'running'].includes(value));
  const attention = status?.attentionRequired || status?.generation === 'failed';
  const statusLabel = attention ? 'Narrative State needs attention'
    : status?.generation === 'generating' ? 'Generating reply'
    : status?.generation === 'cancelled' ? 'Generation cancelled'
    : working ? `${working[0]} pass ${working[1]}`
    : complete ? 'All model calls complete' : 'Updating Narrative State…';
  const StatusIcon = attention ? CircleAlert : complete ? CheckCircle2 : LoaderCircle;
  const names = new Map([...characters, ...locations].map(entity => [entity.id, entity.canonicalName]));
  return <section aria-label="Scene and changes content" className="scene-panel flex h-full min-w-0 flex-col pt-[env(safe-area-inset-top)]">
    <header className="ws-head flex min-h-12 shrink-0 items-center gap-2.5 border-b pl-4 pr-1.5">
      <Clapperboard size={18} className="shrink-0 text-accent" />
      <h2 className="text-xs font-bold tracking-[0.16em] text-accent uppercase">Roleplay</h2>
      {currentTurn && <span className="min-w-0 border-l border-border-default pl-2.5 text-xs font-medium text-text-muted tabular-nums">Turn {currentTurn}</span>}
      {onClose && <button type="button" aria-label="Close scene" onClick={onClose} className="ml-auto grid min-h-11 min-w-11 shrink-0 place-items-center rounded-control text-text-secondary hover:bg-tint/5"><X size={20} /></button>}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className={`border-b text-xs ${attention || pending ? 'border-accent/15 bg-accent/[0.06] text-accent' : 'border-border-subtle text-text-secondary'}`}>
        <button type="button" aria-expanded={statusOpen} onClick={() => setStatusOpen(!statusOpen)} className="flex min-h-10 w-full items-center gap-2 px-4 py-1.5 text-left">
          <StatusIcon aria-hidden="true" size={15} className={`shrink-0 ${!attention && !complete ? 'motion-safe:animate-spin text-accent' : complete && !attention ? 'text-status-success' : ''}`} />
          <span className="min-w-0 flex-1" aria-live="polite">{statusLabel}</span>
          {pending > 0 && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[0.6875rem] font-semibold text-accent">
            <span aria-hidden="true">{pending}<span className="waiting-label"> waiting</span></span><span className="sr-only">{pending} {pending === 1 ? 'change needs' : 'changes need'} review</span>
          </span>}
          <ChevronDown size={15} className={`shrink-0 ${statusOpen ? 'rotate-180' : ''}`} />
        </button>
        {statusOpen && <div className="px-4 pb-3 text-text-secondary">
          {passes.map(([label, value]) => <div key={label} className="flex justify-between gap-2 py-0.5"><span>{label}</span>
            <span className={`capitalize ${['failed', 'stalled'].includes(value) ? 'text-status-warning' : ''}`}>{String(value).replaceAll('_', ' ')}</span></div>)}
          {(attention || pending > 0) && <p className="mt-1 text-text-muted">Review in desktop Kallamo.</p>}
          {onRefresh && <button className="min-h-10 font-semibold text-accent" onClick={onRefresh}>Refresh status</button>}
        </div>}
      </div>
      <div className="space-y-2.5 px-3 pt-3">
        {error && <div role="alert" className="rounded-control bg-status-warning/10 px-3 py-2 text-xs text-text-secondary">
          <p>{error.code === 'scene_conflict' ? 'The scene changed on desktop. Reload it before editing again.' : error.message || 'The scene edit could not be saved.'}</p>
          {onRefresh && <button type="button" onClick={onRefresh} className="min-h-10 text-accent">Reload scene</button>}
        </div>}
        <label className="relative flex min-h-16 items-end overflow-hidden rounded-card border border-entity-location/25 bg-linear-to-br from-entity-location/12 to-transparent p-2.5 focus-within:ring-2 focus-within:ring-accent/50">
          {client && scene.backgroundMediaId && <MediaImage mediaId={scene.backgroundMediaId} client={client} alt="" fallback={null} className="absolute inset-0 h-full w-full opacity-35" />}
          <span className="relative flex min-w-0 flex-1 items-center gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-entity-location/30 bg-entity-location/15 text-entity-location"><MapPin size={17} /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[0.6875rem] font-medium text-entity-location">Current location</span>
              <span className="mt-0.5 block text-sm font-semibold leading-snug wrap-anywhere">{location?.canonicalName || (scene.locationId ? 'Unknown location' : 'Choose a location')}</span>
            </span>
            <ChevronDown size={16} className="shrink-0 text-text-secondary" />
          </span>
          <select aria-label="Current location" value={scene.locationId || ''} onChange={event => onPatch({ locationId: event.target.value || null })} className="absolute inset-0 h-full w-full cursor-pointer opacity-0">
            <option value="">No current location</option>
            {locations.map(item => <option key={item.id} value={item.id}>{item.canonicalName}</option>)}
            {scene.locationId && !location && <option value={scene.locationId}>Unknown location</option>}
          </select>
        </label>
        <CastEditor characters={characters} scene={scene} onAdd={onAdd} onRemove={onRemove} onPresence={onPresence} client={client} workspaceId={workspaceId} />
        <TurnTimeline turns={turns} names={names} />
      </div>
    </div>
  </section>;
}
