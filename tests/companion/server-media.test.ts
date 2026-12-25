// @ts-nocheck
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openTestDatabase } from '../sqlite-test-database';

const require = createRequire(import.meta.url);
const { createAuthStore } = require('../../src/main/companion/auth.js');
const { createEventBus } = require('../../src/main/companion/event-bus.js');
const { createSessionStore } = require('../../src/main/companion/session-store.js');
const { createMediaService } = require('../../src/main/companion/media.js');
const { createCompanionServer } = require('../../src/main/companion/server.js');
const { startCompanionBridge } = require('../../src/main/companion/index.js');

let db;
let dataDir;
let staticDir;
let server;
let token;
let mediaService;
let eventBus;

function getWithHost(url: string, host: string, bearer: string) {
  return new Promise<number>((resolve, reject) => {
    const target = new URL(url);
    const req = request({
      hostname: target.hostname, port: target.port, path: `${target.pathname}${target.search}`,
      method: 'GET', headers: { Host: host, Authorization: `Bearer ${bearer}` },
    }, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode || 0));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeEach(async () => {
  db = openTestDatabase(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, backgroundImage TEXT);
    CREATE TABLE worldbuild_entity_images (workspace_id TEXT, entity_id TEXT, kind TEXT, image_path TEXT, focus TEXT);
    CREATE TABLE roleplay_location_backgrounds (workspace_id TEXT, location_id TEXT, image_path TEXT, focus TEXT);
    INSERT INTO chats (id, title) VALUES ('w1', 'One');
  `);
  dataDir = mkdtempSync(join(tmpdir(), 'kallamo-companion-media-'));
  staticDir = mkdtempSync(join(tmpdir(), 'kallamo-companion-static-'));
  mkdirSync(join(dataDir, 'WorldbuildImages'), { recursive: true });
  writeFileSync(join(dataDir, 'WorldbuildImages', 'portrait.png'), 'png-test');
  writeFileSync(join(staticDir, 'index.html'), '<html>Kallamo Companion</html>');
  db.prepare("INSERT INTO worldbuild_entity_images (workspace_id, entity_id, kind, image_path) VALUES ('w1', 'e1', 'portrait', 'WorldbuildImages/portrait.png')").run();

  const auth = createAuthStore(db);
  auth.createPairingCode('123456');
  token = auth.pair('123456', 'Phone').token;
  eventBus = createEventBus();
  mediaService = createMediaService(db, dataDir);
  server = createCompanionServer({
    auth,
    sessionStore: createSessionStore(db, eventBus),
    eventBus,
    mediaService,
    staticDir,
    db,
  });
  await server.listen(0, '127.0.0.1');
});

afterEach(async () => {
  await server?.close();
  db?.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(staticDir, { recursive: true, force: true });
});

describe('Companion HTTP server', () => {
  test('serves health, requires authorization, and reserves API routes', async () => {
    expect((await fetch(`${server.url}/api/v1/health`)).status).toBe(200);
    expect((await fetch(`${server.url}/api/v1/session`)).status).toBe(401);
    const exactApi = await fetch(`${server.url}/api`);
    expect(exactApi.status).toBe(404);
    expect(exactApi.headers.get('content-type')).toContain('application/json');
    expect((await fetch(`${server.url}/api/v1/session`, {
      headers: { Authorization: `Bearer ${token}` },
    })).status).toBe(200);
    expect((await fetch(`${server.url}/api/v1/not-a-route`)).status).toBe(404);
  });

  test('serves the static PWA shell without capturing API 404s', async () => {
    const response = await fetch(`${server.url}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(await response.text()).toContain('Kallamo Companion');
    expect((await fetch(`${server.url}/api/v1/not-a-route`)).headers.get('content-type')).toContain('application/json');
  });

  test('caches fingerprinted bundles but revalidates the worker and navigation shell', async () => {
    mkdirSync(join(staticDir, 'assets'), { recursive: true });
    writeFileSync(join(staticDir, 'assets', 'index-aBcd1234.js'), 'test');
    writeFileSync(join(staticDir, 'sw.js'), 'test');
    const asset = await fetch(`${server.url}/assets/index-aBcd1234.js`, { method: 'HEAD' });
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect(await asset.text()).toBe('');
    for (const path of ['/sw.js', '/workspaces/w1/chat']) {
      const response = await fetch(server.url + path);
      expect(response.headers.get('cache-control')).toBe('no-cache');
    }
  });

  test('falls back for browser routes but returns 404 for missing assets', async () => {
    const route = await fetch(`${server.url}/workspaces/w1/chat`, { headers: { Accept: 'text/html' } });
    expect(route.status).toBe(200);
    expect(await route.text()).toContain('Kallamo Companion');
    const asset = await fetch(`${server.url}/assets/missing.js`);
    expect(asset.status).toBe(404);
    expect(asset.headers.get('content-type')).toContain('application/json');
  });

  test('returns actionable regeneration validation errors', async () => {
    server.router.register('POST', '/api/v1/test-invalid-regeneration', async () => {
      const error = new Error('Only the latest AI reply can be regenerated.');
      error.code = 'invalid_regenerate_target';
      throw error;
    });
    const response = await fetch(`${server.url}/api/v1/test-invalid-regeneration`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_regenerate_target', message: 'Only the latest AI reply can be regenerated.' } });
  });

  test('allowlists signed media and rejects traversal', async () => {
    const signed = mediaService.signMediaUrl('portrait:w1:e1');
    const response = await fetch(`${server.url}${signed}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('png-test');
    expect((await fetch(`${server.url}/api/v1/media/..%2Fsecret.db`)).status).toBe(403);
  });

  test('signs media URLs for browser image elements', async () => {
    const response = await fetch(`${server.url}/api/v1/media/url/portrait:w1:e1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.url).toContain('/api/v1/media/');
    expect((await fetch(`${server.url}${body.url}`)).status).toBe(200);
  });

  test('replays missed events and requests resync on epoch change', async () => {
    const first = eventBus.publish({ type: 'session.changed', workspaceId: 'w1', revision: 1, data: { workspaceId: 'w1' } });
    const second = eventBus.publish({ type: 'session.changed', workspaceId: 'w1', revision: 2, data: { workspaceId: 'w1' } });
    const response = await fetch(`${server.url}/api/v1/events`, {
      headers: { Authorization: `Bearer ${token}`, 'Last-Event-ID': first.id, 'X-Kallamo-Epoch': eventBus.epoch },
    });
    const reader = response.body.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    expect(text).toContain(second.id);
    await reader.cancel();

    const resetResponse = await fetch(`${server.url}/api/v1/events`, {
      headers: { Authorization: `Bearer ${token}`, 'Last-Event-ID': first.id, 'X-Kallamo-Epoch': 'other-epoch' },
    });
    const resetReader = resetResponse.body.getReader();
    const resetChunk = await resetReader.read();
    expect(new TextDecoder().decode(resetChunk.value)).toContain('event: resync');
    await resetReader.cancel();
  });

  test('opens an authenticated SSE stream and closes it cleanly', async () => {
    const response = await fetch(`${server.url}/api/v1/events`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    await response.body.cancel();
  });

  test('closes a device event stream when its token rotates', async () => {
    const devices = await (await fetch(`${server.url}/api/v1/devices`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const response = await fetch(`${server.url}/api/v1/events`, { headers: { Authorization: `Bearer ${token}` } });
    const reader = response.body.getReader();
    await reader.read();
    const rotated = await fetch(`${server.url}/api/v1/devices/${devices[0].deviceId}/rotate`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` },
    });
    expect(rotated.status).toBe(200);
    expect((await reader.read()).done).toBe(true);
  });

  test('starts only when enabled and closes the bridge cleanly', async () => {
    await server.close();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('companion.bridge.enabled', 'false')").run();
    const disabled = await startCompanionBridge({ db, port: 0, staticDir });
    expect(disabled.enabled).toBe(false);
    await disabled.close();

    db.prepare("UPDATE settings SET value = 'true' WHERE key = 'companion.bridge.enabled'").run();
    const bridge = await startCompanionBridge({ db, port: 0, staticDir, adapters: {} });
    expect(bridge.enabled).toBe(true);
    expect(bridge.url).toContain('127.0.0.1');
    await bridge.close();
  });

  test('wires bridge startup and shutdown into the Electron main process', () => {
    const source = readFileSync(require.resolve('../../src/main.js'), 'utf8');
    expect(source).toContain('startCompanionBridge');
    expect(source).toContain('(hub?.bridge || companionBridge)?.close()');
    expect(source).toContain('runRegistry?.flush');
  });

  test('reads companion bind host and port from settings', () => {
    const source = readFileSync(require.resolve('../../src/main/companion/index.js'), 'utf8');
    expect(source).toContain('companion.bridge.host');
    expect(source).toContain('companion.bridge.port');
  });

  test('accepts same-origin browser commands and Tailscale host headers', async () => {
    const origin = server.url;
    const response = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ workspaceId: 'w1', area: 'chat', thread: 'chat' }),
    });
    expect(response.status).toBe(200);
    const port = new URL(server.url).port;
    expect(await getWithHost(`${server.url}/api/v1/session`, `100.64.0.1:${port}`, token)).toBe(200);
    expect(await getWithHost(`${server.url}/api/v1/session`, `[fd7a:115c:a1e0::1]:${port}`, token)).toBe(200);
    expect(await getWithHost(`${server.url}/api/v1/session`, `kallamo.tailscale.net:${port}`, token)).toBe(200);
    expect(await getWithHost(`${server.url}/api/v1/session`, `example.com:${port}`, token)).toBe(403);
  });

  test('accepts Tailscale hostnames when bound to a Tailscale IP', async () => {
    const tailscaleServer = createCompanionServer({
      auth: createAuthStore(db),
      sessionStore: createSessionStore(db, eventBus),
      eventBus,
      mediaService,
      staticDir,
      allowedHosts: ['100.64.0.1'],
    });
    await tailscaleServer.listen(0, '127.0.0.1');
    try {
      const port = new URL(tailscaleServer.url).port;
      expect(await getWithHost(`${tailscaleServer.url}/api/v1/session`, `kallamo.tailscale.net:${port}`, token)).toBe(200);
      expect(await getWithHost(`${tailscaleServer.url}/api/v1/session`, `kallamo.ts.net:${port}`, token)).toBe(200);
      expect(await getWithHost(`${tailscaleServer.url}/api/v1/session`, `example.com:${port}`, token)).toBe(403);
    } finally {
      await tailscaleServer.close();
    }
  });

  test('rejects Tailscale hostnames for a loopback-only bind', async () => {
    const loopbackServer = createCompanionServer({
      auth: createAuthStore(db),
      sessionStore: createSessionStore(db, eventBus),
      eventBus,
      mediaService,
      staticDir,
      allowedHosts: ['127.0.0.1'],
    });
    await loopbackServer.listen(0, '127.0.0.1');
    try {
      const port = new URL(loopbackServer.url).port;
      expect(await getWithHost(`${loopbackServer.url}/api/v1/session`, `kallamo.tailscale.net:${port}`, token)).toBe(403);
      expect(await getWithHost(`${loopbackServer.url}/api/v1/session`, `127.0.0.1:${port}`, token)).toBe(200);
    } finally {
      await loopbackServer.close();
    }
  });

  test('isolates the production shell and excludes development origins by default', async () => {
    const shell = await fetch(server.url);
    expect(shell.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(shell.headers.get('x-frame-options')).toBe('DENY');
    const other = await fetch(server.url + '/api/v1/health', { headers: { Origin: 'http://localhost:5173' } });
    expect(other.status).toBe(403);
  });

  test('allows same-origin CORS preflight and rejects other origins', async () => {
    const preflight = await fetch(`${server.url}/api/v1/session`, {
      method: 'OPTIONS', headers: { Origin: server.url, 'Access-Control-Request-Method': 'POST' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(server.url);
    const rejected = await fetch(`${server.url}/api/v1/session`, {
      method: 'OPTIONS', headers: { Origin: 'https://example.com' },
    });
    expect(rejected.status).toBe(403);
  });

  test('projects only safe interface preferences', async () => {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('interface', ?)").run(JSON.stringify({
      accentColor: '#123ABC', fontSize: 'large', blur: false, advanced: { apiKey: 'secret' },
      fontFamily: 'monospace', coloredDialogue: true, dialogueMarkers: ['quotes'], dialogueColor: '#d38100',
      codeTheme: 'tokyo-night-dark', lineNumbers: true,
    }));
    const response = await fetch(`${server.url}/api/v1/preferences`, { headers: { Authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.interface).toEqual({
      accentColor: '#123ABC', fontSize: 'large', blur: false, fontFamily: 'monospace',
      coloredDialogue: true, dialogueMarkers: ['quotes'], dialogueColor: '#d38100',
      codeTheme: 'tokyo-night-dark', lineNumbers: true,
    });
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(JSON.stringify(body)).not.toContain('advanced');
  });
});
