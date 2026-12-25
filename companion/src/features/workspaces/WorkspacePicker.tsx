import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, Drama, MapPin, MessageSquare, MessagesSquare, Pin, Search, Settings, X } from 'lucide-react';
import { MediaImage } from '../../components/MediaImage';
import type { createCompanionClient } from '../../lib/api-client';
import { useVisibleViewport } from '../../lib/use-visible-viewport';
import { ContourCover } from './ContourCover';

type Client = ReturnType<typeof createCompanionClient>;
type Workspace = {
  id: string;
  title: string;
  cover?: { mediaId?: string } | null;
  experienceMode?: string;
  updatedAt?: number | null;
  isPinned?: boolean;
  messageCount?: number;
  roleplayScene?: { locationName?: string; backgroundMediaId?: string | null } | null;
};

function timeAgo(timestamp: number, now: number) {
  const minutes = Math.round((now - timestamp) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + ' h ago';
  const days = Math.round(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return days + ' days ago';
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric',
    year: new Date(timestamp).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric',
  });
}

function Artwork({ workspace, client, banner = false }: { workspace: Workspace; client?: Client; banner?: boolean }) {
  const container = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(banner || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !container.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '160px' });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [visible]);
  const scene = workspace.roleplayScene?.backgroundMediaId;
  const cover = workspace.cover?.mediaId;
  const fallback = <ContourCover title={workspace.title} banner={banner} />;
  return <span aria-hidden="true" ref={container} className={banner ? 'absolute inset-0' : 'relative size-11 shrink-0 overflow-hidden rounded-control bg-surface-inset ring-1 ring-inset ring-tint/10'}>
    {visible && (client && (scene || cover)
      ? <MediaImage key={scene || cover} mediaId={scene || cover} fallbackMediaId={scene ? cover : undefined}
          client={client} alt="" className="absolute inset-0 size-full object-[center_40%]" fallback={fallback} />
      : fallback)}
  </span>;
}

function Activity({ workspace, now }: { workspace: Workspace; now: number }) {
  const { messageCount, updatedAt } = workspace;
  return <>
    {messageCount != null && <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <MessagesSquare size={13} className="compact-count hidden" aria-hidden="true" />
      <span>{messageCount.toLocaleString()}<span className="message-unit">{messageCount === 1 ? ' message' : ' messages'}</span></span>
    </span>}
    {messageCount != null && !!updatedAt && <span aria-hidden="true">·</span>}
    {!!updatedAt && <time className="whitespace-nowrap" dateTime={new Date(updatedAt).toISOString()} title={new Date(updatedAt).toLocaleString()}>{timeAgo(updatedAt, now)}</time>}
  </>;
}

function Mode({ roleplay, badge = false }: { roleplay: boolean; badge?: boolean }) {
  const Icon = roleplay ? Drama : MessageSquare;
  return <span className={'inline-flex shrink-0 items-center gap-1 font-medium ' +
    (badge ? 'rounded-full border px-2 py-0.5 text-xs backdrop-blur-md ' + (roleplay
      ? 'border-roleplay/45 bg-roleplay-soft/55 text-roleplay-text' : 'border-tint/15 bg-scrim/60 text-text-secondary')
      : roleplay ? 'text-roleplay-text' : 'text-text-secondary')}>
    <Icon aria-hidden="true" size={14} />{roleplay ? 'Roleplay' : 'Standard'}
  </span>;
}

export function WorkspacePicker({ workspaces = [], error, loading = false, onSelect, onRetry, onSettings, client }: {
  workspaces: Workspace[];
  error?: { code?: string; message?: string; current?: { workspaceId?: string } };
  loading?: boolean;
  onSelect: (workspaceId: string) => void;
  onRetry?: () => void;
  onSettings?: () => void;
  client?: Client;
}) {
  const frame = useVisibleViewport<HTMLElement>();
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'Recent' | 'Name'>('Recent');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { list.current?.scrollTo(0, 0); }, [query, sort]);
  const needle = query.trim().toLowerCase();
  const { featured, rows } = useMemo(() => {
    const matches = workspaces.filter(workspace => !needle || workspace.title.toLowerCase().includes(needle)
      || workspace.id.toLowerCase().includes(needle) || workspace.roleplayScene?.locationName?.toLowerCase().includes(needle));
    // The bridge orders the complete, paginated list by last update.
    const featured = !needle && sort === 'Recent' ? matches.shift() : undefined;
    const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
    matches.sort((a, b) => Number(!!b.isPinned) - Number(!!a.isPinned)
      || (sort === 'Name' ? collator.compare(a.title, b.title) : 0));
    return { featured, rows: matches };
  }, [workspaces, needle, sort]);
  const count = rows.length + Number(!!featured);
  const clear = () => { setQuery(''); search.current?.focus(); };

  return <main ref={frame} className="workspace-frame ws-page flex min-h-0 flex-col overflow-hidden text-text-primary">
    <header className="ws-head shrink-0 border-b border-border-subtle">
      <div className="mx-auto max-w-3xl px-3 pb-2.5">
        <div className="flex min-h-13 items-center gap-2.5">
          <img src="/icons/icon-192.png" alt="Kallamo" className="size-7 rounded-control" />
          <h1 className="text-lg leading-tight font-bold tracking-tight">Workspaces</h1>
          <span aria-live="polite" className="text-xs text-text-muted tabular-nums">{needle ? count + ' / ' + workspaces.length : count}</span>
          {onSettings && <button type="button" aria-label="Connection settings" title="Connection settings" onClick={onSettings}
            className="ml-auto -mr-2 grid size-11 shrink-0 place-items-center rounded-control text-text-muted hover:bg-tint/5"><Settings size={19} /></button>}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-muted" size={16} />
            <input ref={search} aria-label="Search workspaces" placeholder="Search" enterKeyHint="search" autoComplete="off"
              value={query} onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape') clear();
                if (event.key === 'Enter') event.currentTarget.blur();
              }} className="field-input h-10 pr-9 pl-9 text-[16px]" />
            {query && <button type="button" aria-label="Clear search" onClick={clear}
              className="absolute inset-y-0 right-0 grid w-10 place-items-center text-text-muted"><X size={16} /></button>}
          </div>
          <div role="group" aria-label="Sort workspaces" className="flex h-10 shrink-0 rounded-control border border-border-subtle bg-surface-input p-0.5">
            {(['Recent', 'Name'] as const).map(option => <button type="button" key={option} aria-pressed={sort === option}
              onClick={() => setSort(option)} className="rounded-[0.45rem] px-2.5 text-xs font-semibold text-text-muted hover:text-text-primary aria-pressed:bg-accent/15 aria-pressed:text-accent">{option}</button>)}
          </div>
        </div>
      </div>
    </header>
    <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-3xl px-3 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {error && <div role="alert" className="mb-3 rounded-control border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-text-secondary">
          <p>{error.code === 'session_conflict' ? 'A newer session is available. Reload it before selecting another workspace.' : error.message || 'Workspaces could not be loaded.'}</p>
          {onRetry && <button type="button" onClick={onRetry} className="mt-2 min-h-11 rounded-control px-3 text-accent">Reload workspaces</button>}
        </div>}
        {loading && !count && <p role="status" className="text-sm text-text-muted">Loading workspaces…</p>}
        {featured && <button type="button" onClick={() => onSelect(featured.id)}
          className="group relative mb-1.5 flex min-h-32 w-full flex-col items-start justify-between gap-3 overflow-hidden rounded-card border border-tint/10 p-3.5 text-left hover:border-accent/50 focus-visible:ring-2 focus-visible:ring-accent/50">
          <Artwork workspace={featured} client={client} banner />
          <span className="absolute inset-0 bg-linear-to-t from-scrim/95 via-scrim/60 to-scrim/10" />
          <span className="relative flex w-full items-center gap-2">
            <Mode roleplay={featured.experienceMode === 'roleplay'} badge />
            {featured.isPinned && <Pin size={15} aria-label="Pinned" className="text-accent" />}
            <span className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-xs font-bold text-on-accent">
              Continue <ArrowRight size={15} aria-hidden="true" />
            </span>
          </span>
          <span className="relative flex w-full min-w-0 flex-col gap-1">
            <span className="text-lg leading-tight font-bold tracking-tight [overflow-wrap:anywhere]">{featured.title}</span>
            {featured.roleplayScene?.locationName && <span className="flex items-center gap-1.5 text-xs text-text-secondary">
              <MapPin aria-hidden="true" className="shrink-0 text-entity-location" size={14} />
              <span className="truncate">{featured.roleplayScene.locationName}</span>
            </span>}
            <span className="flex flex-wrap items-center gap-x-1.5 text-xs font-semibold text-accent tabular-nums">
              <Activity workspace={featured} now={now} />
            </span>
          </span>
        </button>}
        <div className="library-rows divide-y divide-border-subtle">
          {rows.map(workspace => <button key={workspace.id} type="button" onClick={() => onSelect(workspace.id)}
            className="flex min-h-16 w-full items-center gap-3 px-1 py-2 text-left hover:bg-tint/5 focus-visible:ring-2 focus-visible:ring-accent/50">
            <Artwork workspace={workspace} client={client} />
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="flex items-start gap-1.5">
                {workspace.isPinned && <Pin aria-label="Pinned" size={14} className="mt-0.5 shrink-0 text-accent" />}
                <span className="line-clamp-2 text-sm leading-tight font-semibold [overflow-wrap:anywhere]">{workspace.title}</span>
              </span>
              <span className="flex flex-wrap items-center gap-x-1.5 text-xs leading-snug text-text-muted tabular-nums">
                <Mode roleplay={workspace.experienceMode === 'roleplay'} />
                {(workspace.messageCount != null || !!workspace.updatedAt) && <span aria-hidden="true">·</span>}
                <Activity workspace={workspace} now={now} />
              </span>
            </span>
            <ChevronRight aria-hidden="true" size={16} className="library-chevron shrink-0 text-text-subtle" />
          </button>)}
        </div>
        {!loading && !count && !error && <div className="py-8 text-center text-sm text-text-muted">
          <p>{needle ? 'No matching workspaces' : 'No workspaces yet. Create one in desktop Kallamo.'}</p>
          {needle && <button type="button" onClick={clear} className="min-h-11 px-3 font-medium text-accent">Show all workspaces</button>}
        </div>}
      </div>
    </div>
  </main>;
}
