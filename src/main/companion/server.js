const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { createRouter, sendJson, sendError } = require('./router');
const { EVENT_TYPES, API_VERSION, CONTRACT_VERSION } = require('../../shared/companion/contracts');
const { readJsonSetting } = require('./settings');
const { version: KALLAMO_VERSION } = require('../../../package.json');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function createCompanionServer(options) {
  const { auth, sessionStore, eventBus, mediaService, staticDir = null, allowedOrigins = [], allowedHosts = [], adapters = null, maxClients = 8, db = null } = options;
  const router = createRouter();
  const originAllowlist = (Array.isArray(allowedOrigins) ? allowedOrigins : [allowedOrigins]).filter(Boolean).map(String);
  const hostAllowlist = (Array.isArray(allowedHosts) ? allowedHosts : [allowedHosts]).filter(Boolean).map(hostnameFromHost);
  const clients = new Map();
  const heartbeats = new Map();
  let url = '';
  let closePromise = null;
  const commandTimes = [];

  function hostnameFromHost(hostHeader) {
    const value = String(hostHeader || '').trim().toLowerCase();
    if (!value) return '';
    if (value.startsWith('[')) {
      const closing = value.indexOf(']');
      return closing >= 0 ? value.slice(1, closing) : value.slice(1);
    }
    // An unbracketed value with multiple colons is an IPv6 host, not host:port.
    if (value.indexOf(':') !== value.lastIndexOf(':')) return value;
    const colon = value.lastIndexOf(':');
    return colon > 0 ? value.slice(0, colon) : value;
  }

  function ipv4Number(hostname) {
    if (net.isIP(hostname) !== 4) return null;
    return hostname.split('.').reduce((value, part) => (value << 8) | Number(part), 0) >>> 0;
  }

  function localAddressAllowed(hostname) {
    if (hostname === 'localhost' || hostname === '::1') return true;
    if (/(^|\.)(tailscale\.net|ts\.net)$/.test(hostname)) return true;
    if (net.isIP(hostname) === 6) return /^(?:fc|fd)/i.test(hostname);
    const address = ipv4Number(hostname);
    if (address === null) return false;
    const first = (address >>> 24) & 255;
    const second = (address >>> 16) & 255;
    if (first === 127 || first === 10 || first === 192 && second === 168) return true;
    if (first === 172 && second >= 16 && second <= 31) return true;
    // Tailscale uses the CGNAT 100.64.0.0/10 range.
    return first === 100 && second >= 64 && second <= 127;
  }

  function tailscaleAddressAllowed(hostname) {
    if (net.isIP(hostname) === 6) return /^(?:fc|fd)/i.test(hostname);
    const address = ipv4Number(hostname);
    if (address === null) return false;
    const first = (address >>> 24) & 255;
    const second = (address >>> 16) & 255;
    return first === 100 && second >= 64 && second <= 127;
  }

  function hostAllowed(hostHeader) {
    const hostname = hostnameFromHost(hostHeader);
    const allowed = hostAllowlist;
    if (allowed.includes(hostname)) return true;
    const wildcard = allowed.some(host => host === '0.0.0.0' || host === '::');
    if (!allowed.length || wildcard) return localAddressAllowed(hostname);
    // MagicDNS and Tailscale Serve names are valid for wildcard or
    // Tailscale-IP binds, but not for a loopback-only bridge.
    if (/(^|\.)(tailscale\.net|ts\.net)$/.test(hostname) && allowed.some(tailscaleAddressAllowed)) return true;
    const loopbackOnly = allowed.some(host => host === '127.0.0.1' || host === '::1' || host === 'localhost');
    return loopbackOnly && (hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost');
  }

  function originAllowed(origin, hostHeader) {
    if (!origin) return true;
    if (originAllowlist.includes(origin)) return true;
    try {
      const parsed = new URL(origin);
      const requestHost = String(hostHeader || '').toLowerCase();
      // The PWA is normally served by this same bridge. Permit that same-origin
      // request without turning CORS into a wildcard for arbitrary websites.
      return parsed.host.toLowerCase() === requestHost;
    } catch {
      return false;
    }
  }

  function endClient(client) {
    const interval = heartbeats.get(client);
    if (interval) clearInterval(interval);
    heartbeats.delete(client);
    clients.delete(client);
    if (!client.writableEnded) client.end();
  }

  function closeDeviceClients(deviceId) {
    for (const [client, clientDeviceId] of clients) if (clientDeviceId === deviceId) endClient(client);
  }

  const publicRoute = (method, pathname) =>
    (method === 'GET' && pathname === '/api/v1/health') ||
    (method === 'POST' && pathname === '/api/v1/pair');

  router.register('GET', '/api/v1/health', async () => ({
    ok: true, apiVersion: API_VERSION, version: KALLAMO_VERSION, kallamoVersion: KALLAMO_VERSION, epoch: eventBus?.epoch || null,
  }));
  router.register('GET', '/api/v1/capabilities', async () => ({
    apiVersion: API_VERSION, contractVersion: CONTRACT_VERSION, epoch: eventBus?.epoch || null, events: eventBus ? [...EVENT_TYPES] : [],
    areas: {
      chat: adapters?.messages ? 'full' : 'shell', roleplay: adapters?.scene ? 'full' : 'shell',
      writing: 'shell', worldbuild: 'shell', memory: 'shell', files: 'shell', configuration: 'shell',
    },
    attachments: Boolean(db), reviewActions: Boolean(adapters?.messages?.deleteMessage), preferences: Boolean(db), locations: Boolean(adapters?.scene?.listLocations), media: Boolean(mediaService),
  }));
  router.register('GET', '/api/v1/preferences', async () => {
    const stored = db ? readJsonSetting(db, 'interface', {}) : {};
    const source = stored && typeof stored === 'object' ? stored : {};
    const preferences = {};
    for (const key of ['fontFamily', 'fontSize', 'layout', 'blur', 'accentColor', 'coloredDialogue', 'dialogueMarkers', 'dialogueColor', 'codeTheme', 'lineNumbers']) {
      const value = source[key];
      if (value === undefined) continue;
      if (key === 'dialogueMarkers' && Array.isArray(value)) preferences[key] = value.slice(0, 10).map(String);
      else if (key === 'blur' || key === 'coloredDialogue' || key === 'lineNumbers') preferences[key] = Boolean(value);
      else if (typeof value === 'string') preferences[key] = value.slice(0, 200);
    }
    return { interface: preferences };
  });
  router.register('POST', '/api/v1/pair', async ({ body }) => {
    const paired = auth.pair(body.code, body.deviceName);
    if (!paired) return { status: 401, body: { error: { code: 'invalid_pairing_code', message: 'Pairing code is invalid or expired.', retryable: false } } };
    return paired;
  });
  router.register('GET', '/api/v1/session', async () => sessionStore.getSession());
  router.register('POST', '/api/v1/session', async ({ body, req }) => {
    const result = sessionStore.setSession(body, req.deviceId);
    if (result.error) {
      const conflict = ['session_conflict', 'idempotency_conflict'].includes(result.error.code);
      return {
        status: conflict ? 409 : 400,
        body: {
          error: {
            code: result.error.code,
            message: result.error.message || (result.error.code === 'invalid_workspace'
              ? 'Workspace not found.'
              : conflict ? 'The session changed after this request was prepared.' : 'The session request is invalid.'),
            retryable: false,
            details: { current: result.error.current || null, validation: result.error.details || null },
          },
        },
      };
    }
    return result;
  });
  router.register('GET', '/api/v1/devices', async () => auth.listDevices());
  router.register('POST', '/api/v1/devices/:deviceId/rotate', async ({ params, req }) => {
    const rotated = auth.rotateDevice(params.deviceId, req.token);
    if (!rotated) return { status: 401, body: { error: { code: 'unauthorized', message: 'Device token is invalid.', retryable: false } } };
    closeDeviceClients(params.deviceId);
    return rotated;
  });
  router.register('DELETE', '/api/v1/devices/:deviceId', async ({ params, req }) => {
    if (!auth.revokeDevice(params.deviceId, req.token)) return { status: 401, body: { error: { code: 'unauthorized', message: 'Device token is invalid.', retryable: false } } };
    closeDeviceClients(params.deviceId);
    return { success: true };
  });
  router.register('GET', '/api/v1/events', async ({ req, res }) => {
    if (clients.size >= maxClients) return { status: 503, body: { error: { code: 'bridge_unavailable', message: 'Too many event streams are connected.', retryable: true } } };
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive',
    });
    let initial = 'retry: 3000\n\n';
    const lastEventId = req.headers['last-event-id'];
    const frameEvent = event => `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    const resyncFrame = () => {
      const event = {
        id: `resync-${eventBus.epoch}`, epoch: eventBus.epoch, type: 'resync', workspaceId: '__bridge__',
        revision: 0, timestamp: new Date().toISOString(), data: { epoch: eventBus.epoch, reason: 'snapshot_required' },
      };
      return frameEvent(event);
    };
    if (lastEventId) {
      const replay = eventBus.snapshotSince(req.headers['x-kallamo-epoch'], lastEventId);
      if (replay.reset) initial += resyncFrame();
      if (!replay.reset) for (const event of replay.events) initial += frameEvent(event);
    } else {
      initial += resyncFrame();
    }
    res.write(initial);
    clients.set(res, req.deviceId);
    const unsubscribe = eventBus.subscribe(event => {
      if (!res.writableEnded) res.write(frameEvent(event));
    });
    let heartbeat = null;
    const cleanup = () => {
      clients.delete(res);
      if (heartbeat) clearInterval(heartbeat);
      heartbeats.delete(res);
      unsubscribe();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': heartbeat\n\n');
    }, 15000);
    heartbeats.set(res, heartbeat);
    heartbeat.unref();
  });
  router.register('GET', '/api/v1/media/:mediaId', async ({ params, query, res }) => {
    if (!mediaService.verifyMediaSignature(params.mediaId, query.expires, query.signature)) {
      return { status: 403, body: { error: { code: 'forbidden', message: 'Media signature is invalid or expired.', retryable: false } } };
    }
    const media = mediaService.resolveMedia(params.mediaId);
    if (!media) return { status: 404, body: { error: { code: 'not_found', message: 'Media not found.', retryable: false } } };
    res.writeHead(200, { 'Content-Type': media.mimeType, 'Cache-Control': 'private, max-age=60', 'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'" });
    const stream = fs.createReadStream(media.path, { autoClose: true });
    stream.on('error', () => { if (!res.writableEnded) res.destroy(); });
    stream.pipe(res);
  });
  router.register('GET', '/api/v1/media/url/:mediaId', async ({ params }) => ({
    url: mediaService.signMediaUrl(params.mediaId),
  }));
  if (adapters?.workspaces) require('./adapters').registerAdapterRoutes(router, adapters);

  async function staticFile(file) {
    try { return (await fs.promises.stat(file)).isFile(); }
    catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
      throw error;
    }
  }

  async function serveStatic(req, res, pathname) {
    if (!staticDir || !['GET', 'HEAD'].includes(req.method)) return false;
    const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const absolute = path.normalize(path.join(staticDir, requested));
    const relative = path.relative(staticDir, absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return false;
    let file = absolute;
    const navigation = pathname === '/' || !path.extname(pathname) || String(req.headers.accept || '').includes('text/html');
    if (!await staticFile(file)) {
      if (!navigation) return false;
      file = path.join(staticDir, 'index.html');
      if (file === absolute || !await staticFile(file)) return false;
    }
    const fingerprinted = file === absolute && /^assets\/[^/]+-[\w-]{8,}\.(?:js|css|woff2)$/.test(requested);
    res.writeHead(200, {
      'Content-Type': STATIC_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': fingerprinted ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') { res.end(); return true; }
    const stream = fs.createReadStream(file);
    stream.on('error', () => { if (!res.writableEnded) res.destroy(); });
    stream.pipe(res);
    return true;
  }

  const server = http.createServer(async (req, res) => {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'");
      const url = new URL(req.url, 'http://localhost');
      const origin = req.headers.origin;
      if (!originAllowed(origin, req.headers.host)) {
        return sendError(res, 403, 'origin_rejected', 'Origin is not allowed.');
      }
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      }
      if (!hostAllowed(req.headers.host)) return sendError(res, 403, 'forbidden', 'Host is not allowed.');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization,Content-Type,Last-Event-ID,X-Kallamo-Epoch',
        });
        return res.end();
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const now = Date.now();
        while (commandTimes.length && now - commandTimes[0] > 60_000) commandTimes.shift();
        if (commandTimes.length >= 120) return sendError(res, 429, 'rate_limited', 'Too many commands. Slow down and retry.', true);
        commandTimes.push(now);
      }
      const matched = router.match(req.method, url.pathname);
      if (!matched) {
        if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return sendError(res, 404, 'not_found', 'Route not found.');
        if (await serveStatic(req, res, url.pathname)) return;
        return sendError(res, 404, 'not_found', 'Static asset not found.');
      }
      const isMedia = url.pathname.startsWith('/api/v1/media/') && !url.pathname.startsWith('/api/v1/media/url/');
      if (!publicRoute(req.method, url.pathname) && !isMedia) {
        const authorization = req.headers.authorization || '';
        const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
        const device = auth.authorize(token);
        if (!device) return sendError(res, 401, 'unauthorized', 'A valid device token is required.');
        req.token = token;
        req.deviceId = device.deviceId;
      }
      await router.handle(req, res, url, matched);
    } catch (error) {
      const conflict = ['generation_in_progress', 'scene_conflict', 'session_conflict', 'idempotency_conflict', 'message_conflict'].includes(error.code);
      const clientError = ['invalid_regenerate_target', 'invalid_request', 'invalid_scene_patch', 'invalid_workspace', 'invalid_thread', 'invalid_alternative'].includes(error.code);
      const status = error.status || (error.code === 'not_found' ? 404 : conflict ? 409 : clientError ? 400 : 500);
      const code = error.code || (status === 413 ? 'payload_too_large' : status === 400 ? 'invalid_request' : 'internal_error');
      if (!res.writableEnded) {
        if (res.headersSent) return res.end();
        const message = status >= 500 ? 'Bridge request failed.' : error.message || 'Bridge request failed.';
        const details = status >= 500 ? undefined : {
          ...(error.details || {}), ...(error.current ? { current: error.current } : {}),
        };
        sendError(res, status, code, message, false, details && Object.keys(details).length ? details : undefined);
      }
    }
  });

  async function listen(port = 0, host = '127.0.0.1') {
    await new Promise((resolve, reject) => {
      const onError = error => { server.off('listening', onListening); reject(error); };
      const onListening = () => { server.off('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    const address = server.address();
    const urlHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
    const formattedHost = urlHost.includes(':') && !urlHost.startsWith('[') ? `[${urlHost}]` : urlHost;
    url = `http://${formattedHost}:${address.port}`;
    return url;
  }

  function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      for (const interval of heartbeats.values()) clearInterval(interval);
      heartbeats.clear();
      for (const client of clients.keys()) if (!client.writableEnded) client.end();
      clients.clear();
      if (!server.listening) return;
      const closing = new Promise(resolve => server.close(resolve));
      server.closeAllConnections?.();
      await closing;
    })();
    return closePromise;
  }

  return { server, router, listen, close, closeDevice: closeDeviceClients, get url() { return url; } };
}

module.exports = { createCompanionServer };
