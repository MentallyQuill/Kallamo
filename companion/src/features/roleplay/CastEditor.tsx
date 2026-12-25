import { Check, Ellipsis, Eye, Gamepad2, MapPin, Plus, Search, Swords, UserMinus, X } from 'lucide-react';
import { useState } from 'react';
import { MediaImage } from '../../components/MediaImage';

const roles = {
  participating: { label: 'Participating', icon: Swords },
  nearby: { label: 'Nearby', icon: MapPin },
  observer: { label: 'Observer', icon: Eye },
};

export function CastEditor({ characters, scene, onAdd, onRemove, onPresence, client, workspaceId }: {
  characters: any[];
  scene: any;
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
  onPresence: (id: string, presence: 'participating' | 'nearby' | 'observer') => void;
  client?: any;
  workspaceId?: string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const present = new Set<string>([...(scene.participantIds || []), ...(scene.nearbyIds || []), ...(scene.possibleObserverIds || [])]);
  const known = new Map(characters.map(character => [character.id, character]));
  const available = characters.filter(character => !present.has(character.id) && character.status !== 'proposed');
  const matches = available.filter(character => [character.canonicalName, ...(character.aliases || [])]
    .some(name => String(name).toLowerCase().includes(query.trim().toLowerCase())));
  const presenceOf = (id: string) => scene.participantIds?.includes(id) ? 'participating' : scene.nearbyIds?.includes(id) ? 'nearby' : 'observer';
  const ids = [...present].sort((a, b) => Number(b === scene.playerEntityId) - Number(a === scene.playerEntityId));
  return <section aria-label="Scene cast">
    <div className="flex min-h-10 items-center justify-between gap-2 pl-1">
      <h3 className="eyebrow">In scene <span className="ml-1.5 text-text-muted tabular-nums">{ids.length}</span></h3>
      <button type="button" aria-label={adding ? 'Close character picker' : 'Add character'} aria-expanded={adding}
        onClick={() => { setAdding(!adding); setQuery(''); setOpen(null); }}
        className="inline-flex min-h-10 items-center gap-1 px-2 text-xs font-semibold text-accent">
        {adding ? <><X size={15} />Close</> : <><Plus size={15} />Add</>}
      </button>
    </div>
    {adding && <div className="ws-well mb-2 rounded-card border p-1.5">
      <label className="flex items-center gap-2 border-b border-border-subtle px-2 text-text-muted">
        <Search size={15} /><input aria-label="Search characters" placeholder="Search characters" value={query} onChange={e => setQuery(e.target.value)} className="min-h-10 min-w-0 flex-1 bg-transparent text-[16px] text-text-primary focus:outline-none" />
      </label>
      <div className="max-h-48 overflow-y-auto overscroll-contain">
        {matches.map(character => <button key={character.id} type="button" aria-label={`Add ${character.canonicalName}`}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-xs font-medium wrap-anywhere hover:bg-tint/5"
          onClick={() => { setAdding(false); onAdd(character.id); }}>
          {character.canonicalName}<Plus size={15} className="shrink-0 text-accent" />
        </button>)}
        {!matches.length && <p className="p-2 text-xs text-text-muted">{available.length ? 'No matching characters.' : 'No other characters available.'}</p>}
      </div>
    </div>}
    {!ids.length && <p className="px-1 py-2 text-xs text-text-muted">No characters in this scene.</p>}
    <div className="space-y-1">
      {ids.map(id => {
        const character = known.get(id);
        const name = character?.canonicalName || 'Unknown character';
        const player = id === scene.playerEntityId;
        const presence = presenceOf(id);
        const Icon = player ? Gamepad2 : roles[presence].icon;
        const expanded = open === id;
        const tone = player ? 'border-accent/40 bg-accent/10 text-accent' : character?.type === 'Creatures'
          ? 'border-entity-creature/25 bg-entity-creature/10 text-entity-creature'
          : 'border-entity-character/25 bg-entity-character/10 text-entity-character';
        const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part: string) => Array.from(part)[0]).join('');
        return <div key={id} className={`rounded-control ${expanded ? 'bg-tint/[0.07]' : 'bg-tint/[0.035]'}`}>
          <div className="flex min-w-0 items-center gap-2.5 py-1.5 pr-1 pl-2">
            <span aria-hidden="true" className={`relative grid h-10 w-9 shrink-0 place-items-center overflow-hidden rounded-lg border text-xs font-bold uppercase ${tone}`}>
              <MediaImage mediaId={workspaceId ? `portrait:${workspaceId}:${id}` : undefined} client={client} alt="" fallback={initials}
                className="absolute inset-0 h-full w-full" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[0.875rem] font-semibold leading-snug wrap-anywhere">{name}</span>
              <span className={`mt-0.5 flex flex-wrap items-center gap-1.5 text-[0.6875rem] font-medium ${player ? 'text-accent' : 'text-text-muted'}`}>
                <Icon size={12} />{player ? 'Playing' : roles[presence].label}
                {character?.status === 'proposed' && <span className="text-status-warning">Review</span>}
              </span>
            </span>
            {!player && <button type="button" aria-label={`Actions for ${name}`} aria-expanded={expanded}
              onClick={() => { setOpen(expanded ? null : id); setAdding(false); }}
              className="grid size-11 shrink-0 place-items-center rounded-control text-text-muted hover:bg-tint/5 hover:text-text-primary">
              {expanded ? <X size={17} /> : <Ellipsis size={19} />}
            </button>}
          </div>
          {expanded && !player && <div role="group" aria-label={`Presence for ${name}`} className="border-t border-border-subtle p-1">
            {(Object.keys(roles) as (keyof typeof roles)[]).map(key => {
              const OptionIcon = roles[key].icon;
              return <button key={key} type="button" aria-pressed={presence === key}
                className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-xs font-medium text-text-secondary hover:bg-tint/5 aria-pressed:text-accent"
                onClick={() => { setOpen(null); if (presence !== key) onPresence(id, key); }}>
                <OptionIcon size={15} />{roles[key].label}{presence === key && <Check size={15} className="ml-auto" />}
              </button>;
            })}
            <button type="button" aria-label={`Remove ${name}`} className="flex min-h-11 w-full items-center gap-2 border-t border-border-subtle px-3 text-xs font-medium text-status-danger"
              onClick={() => { if (window.confirm(`Remove ${name} from the scene?`)) { setOpen(null); onRemove(id); } }}>
              <UserMinus size={15} />Remove from scene
            </button>
          </div>}
        </div>;
      })}
    </div>
  </section>;
}
