import type { createCompanionClient } from './api-client';

type CompanionClient = ReturnType<typeof createCompanionClient>;
type Endpoint = { host: string; port: number; protocol: 'http' | 'https' };
type Connection = Endpoint & { token: string; deviceId?: string };
export const CONNECTION_KEY = 'kallamo.companion.connection';
export const CONNECTION_HISTORY_KEY = 'kallamo.companion.connections';

export function pageEndpoint(page: Location | URL = globalThis.location): Endpoint {
  if (page?.protocol !== 'http:' && page?.protocol !== 'https:') {
    return { host: '127.0.0.1', port: 47343, protocol: 'http' };
  }
  const protocol = page.protocol === 'https:' ? 'https' : 'http';
  return { host: normalizeHost(page.hostname), port: Number(page.port || (protocol === 'https' ? 443 : 80)), protocol };
}

// Older versions allowed saving multiple bridges under one browser origin.
// Only restore credentials belonging to the bridge serving this page.
export function savedConnection(): Connection | null {
  const endpoint = pageEndpoint();
  let primary;
  try { primary = JSON.parse(localStorage.getItem(CONNECTION_KEY) || 'null'); }
  catch { /* The history may still contain a usable record. */ }
  const saved = [primary, ...readConnectionHistory()].find(item =>
    typeof item?.token === 'string' && item.token &&
    normalizeHost(item.host).toLowerCase() === endpoint.host &&
    Number(item.port ?? 47343) === endpoint.port && (item.protocol ?? 'http') === endpoint.protocol);
  return saved ? { ...endpoint, token: saved.token, deviceId: saved.deviceId } : null;
}

function normalizePort(value: unknown, protocol = 'http') {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric >= 1 && numeric <= 65535
    ? numeric
    : protocol === 'https' ? 443 : 47343;
}

export function normalizeHost(value: unknown) {
  let host = String(value || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (host.startsWith('[')) {
    const match = host.match(/^\[([^\]]+)\](?::\d+)?$/);
    host = match ? match[1] : host.replace(/^\[|\]$/g, '');
  } else if ((host.match(/:/g) || []).length === 1) host = host.slice(0, host.indexOf(':'));
  return host;
}

export function readConnectionHistory() {
  try {
    const value = JSON.parse(localStorage.getItem(CONNECTION_HISTORY_KEY) || '[]');
    if (!Array.isArray(value)) return [];
    return value.filter(connection => connection?.host && connection?.token && !/\s/.test(String(connection.host))).slice(0, 5).map(connection => ({
      ...connection,
      host: normalizeHost(connection.host),
      port: normalizePort(connection.port, connection.protocol),
      protocol: connection.protocol === 'https' ? 'https' : 'http',
    })).filter(connection => {
      try { connectionBaseUrl(connection); return Boolean(connection.host); }
      catch { return false; }
    });
  } catch { return []; }
}

export function rememberConnection(connection: any) {
  connection = connection || {};
  const next: Connection = {
    host: normalizeHost(connection.host || '127.0.0.1'), port: normalizePort(connection.port, connection.protocol),
    protocol: connection.protocol === 'https' ? 'https' : 'http', token: connection.token, deviceId: connection.deviceId,
  };
  try {
    const history = [next, ...readConnectionHistory().filter(connection =>
      connection.host !== next.host || connection.port !== next.port || connection.protocol !== next.protocol)]
      .slice(0, 5);
    localStorage.setItem(CONNECTION_KEY, JSON.stringify(next));
    localStorage.setItem(CONNECTION_HISTORY_KEY, JSON.stringify(history));
  } catch {
    try { localStorage.removeItem(CONNECTION_KEY); } catch { /* storage is optional */ }
  }
  return next;
}

export function forgetConnection(connection: any) {
  try {
    const port = normalizePort(connection?.port, connection?.protocol);
    const protocol = connection?.protocol === 'https' ? 'https' : 'http';
    const host = normalizeHost(connection?.host || '');
    const history = readConnectionHistory().filter(candidate =>
      candidate.host !== host || candidate.port !== port || candidate.protocol !== protocol || candidate.token !== connection?.token);
    try { localStorage.setItem(CONNECTION_HISTORY_KEY, JSON.stringify(history)); } catch { /* storage is optional */ }
  } catch { /* storage is optional */ }
  try {
    localStorage.removeItem(CONNECTION_KEY);
  } catch { /* storage is optional */ }
}

export function connectionBaseUrl({ host, port, protocol = 'http' }: { host: string; port: number | string; protocol?: string }) {
  const numericPort = port === undefined || port === null || port === ''
    ? protocol === 'https' ? 443 : 47343
    : Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) throw new Error('Enter a valid TCP port between 1 and 65535.');
  const rawHost = normalizeHost(host);
  if (!rawHost || /\s/.test(rawHost)) throw new Error('Enter a valid host or Tailscale address.');
  const formattedHost = rawHost.includes(':') ? `[${rawHost}]` : rawHost;
  return `${protocol === 'https' ? 'https' : 'http'}://${formattedHost}:${numericPort}`;
}

export async function pairConnection(client: CompanionClient, input: { code: string; deviceName: string }) {
  const paired = await client.pair(input);
  client.setToken(paired.token);
  return { ...paired, ...pageEndpoint(new URL(client.baseUrl)) };
}
