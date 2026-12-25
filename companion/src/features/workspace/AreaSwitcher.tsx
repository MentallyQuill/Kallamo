import { areaCapability } from './area';

const AREAS = ['chat', 'roleplay', 'writing', 'worldbuild', 'memory', 'files', 'configuration'];

export function AreaSwitcher({ active, onChange, capabilities }: { active: string; onChange: (area: string) => void; capabilities?: any }) {
  return (
    <nav aria-label="Workspace areas" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-1 rounded-lg border border-border-subtle bg-surface-input p-1">
      {AREAS.map(area => <button key={area} type="button" aria-pressed={active === area} disabled={capabilities?.areas?.[area] === 'unsupported'} onClick={() => onChange(area)}
        className={`flex min-h-11 items-center justify-between rounded-md px-3 py-2 text-xs font-semibold capitalize disabled:opacity-40 ${active === area ? 'bg-accent text-on-accent' : 'text-text-secondary'}`}>
        {area}{(capabilities?.areas?.[area] || areaCapability(area)) === 'shell' && <span className="ml-1 text-[0.625rem] font-normal opacity-70">Desktop</span>}
      </button>)}
    </nav>
  );
}
