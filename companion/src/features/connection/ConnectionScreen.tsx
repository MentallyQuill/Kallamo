import { useState } from 'react';
import { Check, Pencil, Smartphone } from 'lucide-react';
import type { createCompanionClient } from '../../lib/api-client';
import { pairConnection } from '../../lib/connection';
import { useVisibleViewport } from '../../lib/use-visible-viewport';

function browserName() {
  const agent = globalThis.navigator?.userAgent || '';
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent)) return 'iPad';
  if (/Android/.test(agent)) return /Mobile/.test(agent) ? 'Android phone' : 'Android tablet';
  return 'Web browser';
}

export function ConnectionScreen({ client, onConnected }: {
  client: ReturnType<typeof createCompanionClient>;
  onConnected: (connection: Awaited<ReturnType<typeof pairConnection>>) => void | Promise<void>;
}) {
  const frame = useVisibleViewport<HTMLElement>();
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState(browserName);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!code || busy) return;
    setBusy(true);
    setError('');
    try {
      const connection = await pairConnection(client, { code, deviceName: deviceName.trim() || browserName() });
      await onConnected(connection);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not connect to Kallamo.');
    } finally { setBusy(false); }
  }

  return <main ref={frame} className="workspace-frame ws-page flex flex-col overflow-y-auto">
    <div className="mx-auto my-auto w-full max-w-[26rem] shrink-0 px-4 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      <header className="mb-5 flex items-center justify-center gap-3">
        <img src="/icons/icon-192.png" alt="" width="48" height="48" />
        <div><h1 className="text-2xl leading-tight font-bold tracking-tight">Kallamo</h1>
          <p className="text-xs font-bold tracking-[0.16em] text-accent uppercase">Companion</p></div>
      </header>
      <form onSubmit={submit} className="surface-rail rounded-card border border-border-subtle p-4 shadow-overlay">
        <h2 className="font-semibold text-text-primary">Pair this browser</h2>
        <p className="mt-1 text-sm leading-snug text-text-secondary">
          On your computer, open <strong className="font-medium whitespace-nowrap text-text-primary">Settings → About</strong> in Kallamo and select <strong className="font-medium text-text-primary">Pair new device</strong>.
        </p>
        <label className="mt-4 block">
          <span className="eyebrow">Pairing code</span>
          <input required autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false}
            enterKeyHint="go" placeholder="XXXX XXXX XXXX" value={code}
            onChange={event => { setCode(event.target.value.replace(/[\s-]+/g, '').toUpperCase()); setError(''); }}
            className="field-input mt-1.5 min-h-12 px-2 text-center font-mono text-lg tracking-[0.12em]" />
        </label>
        <div className="my-2 flex min-h-11 items-center gap-2 text-sm text-text-secondary">
          <Smartphone size={16} className="shrink-0 text-text-muted" />
          {editing ? <>
            <input autoFocus aria-label="Device name" maxLength={100} value={deviceName}
              onChange={event => setDeviceName(event.target.value)} placeholder={browserName()}
              className="field-input min-h-10 min-w-0 flex-1 px-2 text-base" />
            <button type="button" aria-label="Done editing device name" onClick={() => setEditing(false)}
              className="grid size-11 place-items-center text-accent"><Check size={18} /></button>
          </> : <button type="button" aria-label="Edit device name" onClick={() => setEditing(true)}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left">
            <span className="truncate">{deviceName.trim() || browserName()}</span>
            <Pencil size={14} className="shrink-0 text-text-muted" />
          </button>}
        </div>
        {error && <p role="alert" className="mb-3 text-sm text-status-danger">{error}</p>}
        <button type="submit" disabled={!code || busy} className="min-h-11 w-full rounded-control bg-accent text-sm font-semibold text-on-accent disabled:opacity-60">
          {busy ? 'Pairing…' : 'Pair and connect'}
        </button>
      </form>
    </div>
  </main>;
}
