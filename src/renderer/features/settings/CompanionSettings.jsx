import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../../context/AppContext';
import Button from '../../components/ui/Button';
import Toggle from '../../components/ui/Toggle';
import { SettingsGroup, SettingsRow } from './SettingsUi';

export default function CompanionSettings() {
  const { electronAPI, showToast } = useApp();
  const [settings, setSettings] = useState({ enabled: false, devices: [] });
  const [pairingCode, setPairingCode] = useState('');
  const [bindHost, setBindHost] = useState('127.0.0.1');
  const [bindPort, setBindPort] = useState('47343');

  const load = useCallback(async () => {
    const next = await electronAPI.getCompanionSettings?.();
    if (next) setSettings(next);
  }, [electronAPI]);

  useEffect(() => { load().catch(error => showToast(error.message, 'error')); }, [load, showToast]);
  useEffect(() => {
    if (!settings.enabled) setPairingCode('');
    if (settings.host) setBindHost(settings.host);
    if (settings.port) setBindPort(String(settings.port));
  }, [settings.enabled, settings.host, settings.port]);

  const run = async action => {
    try { await action(); await load(); }
    catch (error) { showToast(error.message, 'error'); }
  };
  const pair = async () => run(async () => {
    const result = await electronAPI.createCompanionPairingCode();
    setPairingCode(result.pairingCode);
  });

  return (
    <SettingsGroup title="Kallamo Companion" aside="Browser access over LAN or Tailscale">
      <SettingsRow label="Enable Companion bridge" description="Serve the companion PWA and its local HTTP/SSE API.">
        <Toggle checked={Boolean(settings.enabled)} ariaLabel="Enable Companion bridge" onChange={enabled => run(() => electronAPI.setCompanionEnabled(enabled))} />
      </SettingsRow>
      <SettingsRow label="Pair a browser device" description="Open the bridge address in your browser. Enter the one-time code within five minutes.">
        <Button size="sm" disabled={!settings.enabled} onClick={pair}>Pair new device</Button>
      </SettingsRow>
      <SettingsRow label="LAN / Tailscale bind address" description="Use this PC’s private LAN or Tailscale IP. HTTP is unencrypted. Never forward this port to the internet.">
        <div className="flex min-w-64 gap-2">
          <input aria-label="Companion bind host" value={bindHost} onChange={event => setBindHost(event.target.value)} className="min-w-0 flex-1 rounded-control border border-border-default bg-surface-input px-2 py-1 text-xs" />
          <input aria-label="Companion bind port" value={bindPort} onChange={event => setBindPort(event.target.value)} className="w-20 rounded-control border border-border-default bg-surface-input px-2 py-1 text-xs" />
          <Button size="sm" variant="ghost" onClick={() => run(() => electronAPI.setCompanionBind(bindHost, Number(bindPort)))}>Save bind</Button>
        </div>
      </SettingsRow>
      {pairingCode && <div className="border-t border-border-subtle px-5 py-3 font-mono text-lg text-accent" aria-live="polite">{pairingCode}</div>}
      <SettingsRow label="Paired devices" description="Revoke access without changing workspace data.">
        <div className="flex min-w-56 flex-col gap-2">
          {(settings.devices || []).map(device => (
            <div key={device.deviceId} className="flex items-center justify-between gap-3 text-xs">
              <span className="truncate">{device.name}{device.revokedAt ? ' (revoked)' : ''}</span>
              {!device.revokedAt && <Button size="sm" variant="ghost" onClick={() => run(() => electronAPI.revokeCompanionDevice(device.deviceId))}>Revoke</Button>}
            </div>
          ))}
          {!settings.devices?.length && <span className="text-xs text-text-subtle">No devices paired.</span>}
        </div>
      </SettingsRow>
      <SettingsRow label="Rotate a device" description="Use Rotate in the browser to receive a replacement token, or pair again here.">
        <Button size="sm" variant="ghost" disabled={!settings.enabled} onClick={pair}>New pairing code</Button>
      </SettingsRow>
    </SettingsGroup>
  );
}
