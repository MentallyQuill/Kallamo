const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const pkg = require('../package.json');
const { PROFILE_NAME } = require('../src/main/database/data-dir');
const release = path.join(__dirname, '../release');
const app = path.join(release, 'win-unpacked', 'resources', 'app.asar');
const read = name => asar.extractFile(app, path.normalize(name)).toString('utf8');
const manifest = JSON.parse(read('package.json'));
assert.equal(manifest.name, 'kallamo-companion-beta');
assert.equal(manifest.version, pkg.version);
assert.ok(manifest.dependencies.ajv && read('node_modules/ajv/package.json'));
assert.equal(PROFILE_NAME, 'Kallamo Companion Beta');
assert.equal(pkg.build.productName, PROFILE_NAME);
assert.equal(pkg.build.nsis.shortcutName, PROFILE_NAME);
assert.equal(pkg.build.appId, 'io.github.mentallyquill.kallamo.companion.beta');
assert.equal(pkg.build.nsis.include, undefined);
assert.equal(pkg.build.fileAssociations, undefined);
assert.equal(pkg.build.publish, null);
assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
assert.ok(fs.existsSync(path.join(release, 'win-unpacked', PROFILE_NAME + '.exe')));
assert.ok(fs.statSync(path.join(release, 'Kallamo-Companion-Setup-' + pkg.version + '.exe')).size > 0);
assert.ok(read('src/main.js').includes("app.setPath('userData', profile)"));
assert.ok(!read('src/main.js').includes("require('./main/updater')"));
assert.ok(!read('src/main/database.js').includes('oldDataDir'));
for (const name of ['ipc-handlers', 'rag-service', 'workflow-runner']) {
  assert.ok(read('src/main/' + name + '.js').includes("require('./database/data-dir').dataDirectory()"));
}
assert.ok(read('src/main/companion/index.js').includes("'companion.bridge.enabled', false"));
const html = read('dist/companion/index.html');
const worker = read('dist/companion/sw.js');
const assets = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), m => m[1]);
assert.ok(assets.some(f => f.endsWith('.js')) && assets.some(f => f.endsWith('.css')));
for (const asset of assets) {
  assert.ok(worker.includes(asset));
  assert.ok(asar.statFile(app, path.normalize('dist/companion' + asset)).size > 0);
}
console.log('Verified installer, isolated beta identity, manual updates, desktop bridge and bundled Companion assets.');
