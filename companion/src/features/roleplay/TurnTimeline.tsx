import { useState } from 'react';
import { Award, BookOpen, ChevronDown, ChevronRight, ChevronsUp, Clock3, Gauge, HeartPulse, MapPin, Package, SquarePlus, type LucideIcon } from 'lucide-react';

const kinds: Record<string, [string, LucideIcon, string]> = {
  scene: ['Scene', MapPin, 'text-entity-location'],
  narrative: ['Narrative', BookOpen, 'text-entity-event'],
  inventory: ['Inventory', Package, 'text-entity-item'],
  resource: ['State', Gauge, 'text-status-warning'],
  progress: ['Progress', ChevronsUp, 'text-entity-creature'],
  skill: ['Skill', Award, 'text-entity-creature'],
  condition: ['Condition', HeartPulse, 'text-status-danger'],
  entity: ['Entity', SquarePlus, 'text-entity-concept'],
  time: ['Time', Clock3, 'text-status-info'],
};
const kindOf = (kind: string) => Object.hasOwn(kinds, kind) ? kinds[kind] : kinds.entity;
const needsReview = (change: any) => ['pending', 'proposed', 'conflicting'].includes(change.status);
const recentLimit = 5;

function changeText(change: any, names: Map<string, string>) {
  const detail = change.detail ?? {};
  const text = [change.summary, detail.summary, detail.description, detail.reason, detail.event?.summary, detail]
    .find(value => typeof value === 'string' && value.trim());
  if (text) return text;
  const parts: string[] = [];
  if (change.kind === 'scene') {
    if ('locationId' in Object(detail)) parts.push(detail.locationId ? names.get(detail.locationId) || 'Location changed' : 'Location cleared');
    for (const [key, label] of [['participantIds', 'In scene'], ['nearbyIds', 'Nearby'], ['possibleObserverIds', 'Observers']]) {
      if (!Array.isArray(detail[key])) continue;
      const people = detail[key].map((id: string) => names.get(id) || 'Unknown character');
      parts.push(`${label} · ${people.join(', ') || 'None'}`);
    }
  }
  if (change.kind === 'inventory') {
    const destination = names.get(detail.toHolderId || detail.locationId);
    if (destination) parts.push(`Item moved to ${destination}`);
    else if (typeof detail.equipped === 'boolean') parts.push(detail.equipped ? 'Item equipped' : 'Item unequipped');
  }
  return parts.join('\n');
}

function Change({ change, names }: { change: any; names: Map<string, string> }) {
  const [label, Icon, tone] = kindOf(change.kind);
  const detail = changeText(change, names);
  return <li className="rounded-lg bg-tint/[0.035] px-2.5 py-2 text-xs">
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <Icon size={14} className={tone} /><span className="font-semibold text-text-primary">{label}</span>
      <span className={`ml-auto text-[0.6875rem] font-medium capitalize ${needsReview(change) ? 'text-status-warning' : 'text-text-muted'}`}>{change.status || 'Applied'}</span>
    </div>
    {detail && <p className="mt-1 leading-relaxed whitespace-pre-line text-text-secondary wrap-anywhere">{detail}</p>}
  </li>;
}

export function TurnTimeline({ turns, names = new Map() }: { turns: any[]; names?: Map<string, string> }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [limit, setLimit] = useState(recentLimit);
  const changed = turns.filter(turn => turn.changes?.length);
  const entries = all ? turns : changed;
  const visible = entries.slice(0, limit);
  return <section aria-label="Turn history" className="border-t border-border-subtle pt-1">
    <div className="flex min-h-10 items-center justify-between gap-2 pl-1">
      <h3 className="eyebrow">{all ? 'All turns' : 'Recent changes'}</h3>
      {!!turns.length && <button type="button" className="inline-flex min-h-10 items-center px-2 text-xs font-medium text-text-secondary"
        onClick={() => { setAll(!all); setLimit(recentLimit); setExpanded(null); }}>
        {all ? 'Changes only' : 'All turns'}<ChevronRight size={14} className="ml-1 text-text-muted" />
      </button>}
    </div>
    {!visible.length && <p className="px-1 py-2 text-xs text-text-muted">No turn changes yet.</p>}
    <ol>
      {visible.map((turn, index) => {
        const changes: any[] = turn.changes || [];
        const pending = changes.filter(needsReview).length;
        const categories = [...new Set<string>(changes.map(change => change.kind))];
        const open = expanded === turn.key;
        const manual = turn.manual;
        const title = manual ? 'Your edits' : turn.turnNumber ? `Turn ${turn.turnNumber}` : 'Recent change';
        const label = changes.length === 1 ? '1 change' : `${changes.length} changes`;
        return <li key={turn.key} className="relative">
          {index < visible.length - 1 && <span aria-hidden="true" className="absolute top-[22px] -bottom-[22px] left-[14px] w-px bg-border-default" />}
          <button type="button" disabled={!changes.length} aria-expanded={changes.length ? open : undefined}
            aria-controls={open ? `turn-${turn.key}` : undefined} onClick={() => setExpanded(open ? null : turn.key)}
            className="turn-row relative flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-[10px] text-left text-xs enabled:hover:bg-tint/[0.04] disabled:text-text-subtle aria-expanded:bg-tint/5">
            <span aria-hidden="true" className={`relative size-[9px] shrink-0 rounded-full border ${manual ? 'border-accent' : changes.length ? 'border-entity-event' : 'border-text-subtle'} ${open ? manual ? 'bg-accent' : 'bg-entity-event' : 'bg-surface-panel'}`} />
            <span className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className={`min-w-0 font-semibold tabular-nums wrap-anywhere ${manual ? 'text-accent' : changes.length ? 'text-entity-event' : 'text-text-muted'}`}>{title}</span>
              <span aria-hidden="true" className="turn-kinds truncate text-[0.75rem] text-text-muted">{categories.map(kind => kindOf(kind)[0]).join(' · ')}</span>
            </span>
            {pending > 0 && <span className="turn-pending shrink-0 rounded-full bg-status-warning/10 px-1.5 py-0.5 text-[0.6875rem] font-medium text-status-warning">{pending} <span>waiting</span></span>}
            <span className="flex max-w-[30%] flex-wrap items-center justify-end gap-1.5">
              {categories.map(kind => {
                const [name, Icon, tone] = kindOf(kind);
                return <Icon key={kind} aria-label={name} size={14} className={tone} />;
              })}
            </span>
            <span className="text-text-muted tabular-nums">{changes.length}<span className="sr-only">{changes.length === 1 ? ' change' : ' changes'}</span></span>
            <ChevronRight size={15} className={`shrink-0 text-text-subtle ${open ? 'rotate-90' : ''} ${!changes.length ? 'invisible' : ''}`} />
          </button>
          {open && <ul aria-label={label} id={`turn-${turn.key}`} className="mr-1 mb-2 ml-7 space-y-1">
            {changes.map(change => <Change key={`${change.kind}:${change.id}`} change={change} names={names} />)}
          </ul>}
        </li>;
      })}
    </ol>
    {entries.length > recentLimit && <button type="button" className="ml-7 inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold text-text-muted"
      onClick={() => setLimit(limit >= entries.length ? recentLimit : entries.length)}>
      <ChevronDown size={14} className={limit >= entries.length ? 'rotate-180' : ''} />
      {limit >= entries.length ? 'Show fewer' : `Show ${entries.length - limit} more`}
    </button>}
  </section>;
}
