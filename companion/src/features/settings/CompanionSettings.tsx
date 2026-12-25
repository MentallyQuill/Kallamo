import { useEffect, useState } from 'react';
import { ChevronDown, KeyRound, LayoutTemplate, MonitorSmartphone, Quote, Smartphone, Type, Unplug, X } from 'lucide-react';
import type { createCompanionClient } from '../../lib/api-client';

type Device = { deviceId: string; name: string; createdAt: string; lastUsedAt?: string; revokedAt?: string };
type Appearance = {
  fontFamily?: string; fontSize?: string; layout?: string; coloredDialogue?: boolean; dialogueMarkers?: string[];
};
type Action = 'rotate' | 'disconnect';

function shortDate(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  return new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function DesktopAppearance({ settings }: { settings: Appearance }) {
  const font = settings.fontFamily === 'serif' ? 'Merriweather'
    : ['mono', 'monospace'].includes(settings.fontFamily || '') ? 'JetBrains Mono' : 'Inter';
  const size = settings.fontSize === 'small' ? 'Small' : settings.fontSize === 'large' ? 'Large' : 'Medium';
  const markers = settings.coloredDialogue ? settings.dialogueMarkers || ['quotes', 'dash'] : [];
  const samples = [
    markers.includes('quotes') && '“Quotes”', markers.includes('dash') && '— Dash', markers.includes('guillemets') && '«Guillemets»',
  ].filter(Boolean).join(' · ');
  return <section>
    <h3 className="eyebrow mb-2">Appearance from desktop</h3>
    <dl className="card-surface divide-y divide-border-subtle px-3 text-xs">
      {[
        { Icon: Type, label: 'Font', value: font + ' · ' + size },
        { Icon: LayoutTemplate, label: 'Chat layout', value: settings.layout === 'document' ? 'Document' : 'Bubbles' },
        { Icon: Quote, label: 'Dialogue', value: samples || 'Off' },
      ].map(({ Icon, label, value }) => <div key={label} className="flex min-h-9 items-center justify-between gap-3 py-2">
        <dt className="flex shrink-0 items-center gap-2 text-text-muted"><Icon size={15} />{label}</dt>
        <dd className="text-right font-medium" style={label === 'Dialogue' && samples ? { color: 'var(--dialogue-color)' } : undefined}>{value}</dd>
      </div>)}
    </dl>
  </section>;
}

export function CompanionSettings({ client, currentDeviceId, status, preferences, onClose, onRotate, onRevoke }: {
  client: ReturnType<typeof createCompanionClient>;
  currentDeviceId?: string;
  status: 'connected' | 'reconnecting' | 'offline';
  preferences?: Appearance;
  onClose: () => void;
  onRotate: (token: string) => Promise<void>;
  onRevoke: () => void;
}) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    client.listDevices().then(list => {
      if (active && Array.isArray(list)) setDevices(list.filter(device => !device.revokedAt));
    }).catch(() => { if (active) setError('Could not load paired devices.'); });
    return () => { active = false; };
  }, [client]);

  const current = devices.find(device => device.deviceId === currentDeviceId);
  const others = devices.filter(device => device !== current);
  const paired = shortDate(current?.createdAt);

  async function confirm() {
    if (!current || !action || busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'rotate') {
        const result = await client.rotateDevice(current.deviceId);
        await onRotate(result.token);
        setMessage('Access key replaced.');
      } else {
        await client.revokeDevice(current.deviceId);
        onRevoke();
      }
      setAction(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update this device.');
    } finally { setBusy(false); }
  }

  return <section aria-label="Companion connection controls">
    <header className="ws-head sticky top-0 flex min-h-12 items-center gap-2 border-b pl-4 pr-1.5">
      <MonitorSmartphone size={18} className="shrink-0 text-accent" />
      <h2 className="text-xs font-bold tracking-[0.16em] text-accent uppercase">Companion</h2>
      <button type="button" aria-label="Close connection settings" onClick={onClose}
        className="ml-auto grid size-11 place-items-center rounded-control text-text-secondary hover:bg-tint/5"><X size={20} /></button>
    </header>
    <div className="space-y-4 px-4 pt-4">
      <section>
        <h3 className="eyebrow mb-2">This browser</h3>
        <div className="card-surface divide-y divide-border-subtle">
          <div className="flex flex-wrap items-center gap-2.5 px-3 py-2.5">
            <span className="grid size-9 place-items-center rounded-control bg-accent/10 text-accent"><Smartphone size={19} /></span>
            <div className="min-w-0 flex-1 basis-24">
              <div className="text-sm font-semibold [overflow-wrap:anywhere]">{current?.name || 'This browser'}</div>
              {paired && <p className="text-xs text-text-muted">Paired {paired}</p>}
            </div>
            <span role="status" className="flex items-center gap-1.5 text-xs font-medium text-text-secondary capitalize">
              <span className={'size-2 rounded-full ' + (status === 'connected' ? 'bg-status-success' : status === 'offline' ? 'bg-status-danger' : 'bg-status-warning')} />
              {status}
            </span>
          </div>
          {current && (action ? <div className="px-3 pt-2.5 text-xs">
            <p>{action === 'rotate' ? 'Replace this browser’s access key? The old key will stop working.' : 'Disconnect this browser? You’ll need a new pairing code to reconnect.'}</p>
            <div className="flex justify-end gap-4 font-semibold">
              <button type="button" disabled={busy} onClick={() => setAction(null)} className="min-h-11 text-text-secondary">Cancel</button>
              <button type="button" disabled={busy} onClick={confirm} className={action === 'rotate' ? 'min-h-11 text-accent' : 'min-h-11 text-status-danger'}>
                {action === 'rotate' ? 'Replace key' : 'Disconnect browser'}
              </button>
            </div>
          </div> : <div className="grid grid-cols-2 divide-x divide-border-subtle text-xs font-medium">
            <button type="button" onClick={() => { setAction('rotate'); setMessage(''); }}
              className="flex min-h-11 items-center justify-center gap-2 text-text-secondary hover:bg-tint/5"><KeyRound size={15} />Rotate key</button>
            <button type="button" onClick={() => { setAction('disconnect'); setMessage(''); }}
              className="flex min-h-11 items-center justify-center gap-2 text-status-danger hover:bg-tint/5"><Unplug size={15} />Disconnect</button>
          </div>)}
        </div>
        {message && <p role="status" className="mt-2 text-xs text-status-success">{message}</p>}
        {error && <p role="alert" className="mt-2 text-xs text-status-danger">{error}</p>}
      </section>
      {preferences && <DesktopAppearance settings={preferences} />}
      {others.length > 0 && <div className="card-surface px-3 text-xs">
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 font-semibold">
            Other paired devices <span className="text-text-muted">{others.length}</span>
            <ChevronDown size={16} className="ml-auto text-text-muted group-open:rotate-180" />
          </summary>
          {others.map(device => <div key={device.deviceId} className="flex flex-wrap justify-between gap-2 border-t border-border-subtle py-2">
            <span className="min-w-0 break-words">{device.name}</span>
            {device.lastUsedAt && <span className="text-text-muted">Last used {shortDate(device.lastUsedAt)}</span>}
          </div>)}
          <p className="pb-3 text-text-muted">Manage these devices in Kallamo on your computer.</p>
        </details>
      </div>}
    </div>
  </section>;
}
