// Run on a disposable Windows test account after dist:beta.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const { chromium, _electron } = require('../companion/node_modules/playwright');
const { PROFILE_NAME } = require('../src/main/database/data-dir');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-smoke-'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  console.log('Launching the packaged desktop with an empty test database');
  const desktop = await _electron.launch({
    executablePath: path.resolve(__dirname, '../release/win-unpacked', PROFILE_NAME + '.exe'),
    // Hosted Windows machines have no interactive graphics session.
    args: process.env.GITHUB_ACTIONS ? ['--disable-gpu', '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] : [],
    env: { ...process.env, APPDATA: tmp, LOCALAPPDATA: tmp },
    timeout: 30000,
  });
  console.log('Electron connected');
  const child = desktop.process();
  child.stderr.on('data', bytes => {
    if (/error|uncaught|failed|cannot find/i.test(String(bytes))) console.error(String(bytes).slice(0, 1000));
  });
  const watchdog = setTimeout(() => {
    console.error('The packaged app exceeded its two-minute test deadline.');
    child.kill();
    process.exitCode = 1;
  }, 120_000);
  let browser;
  try {
    const profile = await desktop.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), PROFILE_NAME);
    console.log('Verified the isolated Electron profile');
    // DevTools are disabled in the packaged renderer, so use Electron's window
    // list and invoke the same preload API as the desktop Settings panel.
    const deadline = Date.now() + 45000;
    let id;
    await new Promise(resolve => setTimeout(resolve, 2500));
    while (Date.now() < deadline) {
      id = await desktop.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('/dist/index.html') && !win.webContents.isLoading())?.id || 0);
      if (id) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (!id) throw Error('Renderer did not load: ' + await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.webContents.getURL())));
    const win = { evaluate: (fn, arg) => desktop.evaluate(({ BrowserWindow }, params) =>
      BrowserWindow.fromId(params.id).webContents.executeJavaScript(params.expression),
      { id, expression: '(' + fn.toString() + ')(' + (JSON.stringify(arg) || '') + ')' }) };
    console.log('Desktop renderer loaded');
    const settings = await win.evaluate(() => window.electronAPI.getCompanionSettings());
    assert.equal(settings.enabled, false);
    assert.equal(settings.host, '127.0.0.1');
    assert.equal(settings.devices.length, 0);
    assert.ok(fs.existsSync(path.join(tmp, PROFILE_NAME, 'kallamo.db')));
    assert.ok(!fs.existsSync(path.join(tmp, 'Kallamo')));
    await win.evaluate(port => window.electronAPI.setCompanionBind('127.0.0.1', port), port);
    await win.evaluate(() => window.electronAPI.setCompanionEnabled(true));
    assert.equal((await fetch(base + '/api/v1/workspaces')).status, 401);
    const { pairingCode } = await win.evaluate(() => window.electronAPI.createCompanionPairingCode());
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => console.error(error.message));
    page.on('response', response => { if (response.status() >= 400) console.error(new URL(response.url()).pathname, response.status()); });
    const loaded = page.waitForResponse(r => r.url().includes('/api/v1/workspaces') && r.status() === 200);
    await page.goto(base);
    console.log('Web client loaded');
    await page.getByLabel('Pairing code').fill(pairingCode);
    await page.getByRole('button', { name: 'Pair and connect' }).click();
    const workspacesResponse = await loaded;
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller);
    const workspaces = await workspacesResponse.json();
    assert.ok(workspaces.items.length > 0, 'Fresh profile should contain the starter workspaces');
    const search = page.getByLabel('Search workspaces');
    const back = page.getByRole('button', { name: 'Back to workspaces' });
    await search.or(back).first().waitFor();
    if (await back.isVisible()) await back.click();
    await search.waitFor();
    await page.getByText(workspaces.items[0].title, { exact: true }).first().waitFor();
    const cachedPaths = await page.evaluate(async () => {
      const paths = [];
      for (const key of await caches.keys()) {
        const cache = await caches.open(key);
        for (const req of await cache.keys()) paths.push(new URL(req.url).pathname);
      }
      return paths;
    });
    assert.ok(cachedPaths.includes('/index.html'));
    assert.ok(!cachedPaths.some(path => path.startsWith('/api/')));
    const authorization = await workspacesResponse.request().headerValue('authorization');
    assert.ok(authorization);
    const devices = await win.evaluate(() => window.electronAPI.listCompanionDevices());
    assert.equal(devices.length, 1);
    await win.evaluate(id => window.electronAPI.revokeCompanionDevice(id), devices[0].deviceId);
    assert.ok((await win.evaluate(() => window.electronAPI.listCompanionDevices()))[0].revokedAt);
    const rejected = await fetch(base + '/api/v1/workspaces', { headers: { authorization } });
    assert.equal(rejected.status, 401);
    await win.evaluate(() => window.electronAPI.setCompanionEnabled(false));
    await assert.rejects(fetch(base + '/api/v1/health'));
    console.log('Packaged desktop and phone browser verified with a disposable profile, pairing, workspace access, offline shell isolation, revocation and shutdown.');
  } finally {
    await browser?.close();
    const stop = setTimeout(() => child.kill(), 12_000);
    try { await desktop.close(); }
    finally { clearTimeout(stop); clearTimeout(watchdog); }
    if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('companion-smoke-')) {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
