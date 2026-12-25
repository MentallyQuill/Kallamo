const fs = require('fs');
const path = require('path');

const workspace = path.resolve(__dirname, '..');
const contract = root => fs.readFileSync(path.join(root, 'docs/companion-openapi.yaml'), 'utf8').replace(/\r\n/g, '\n');
if (contract(workspace) !== contract(path.join(workspace, 'companion'))) throw Error('Desktop and web OpenAPI snapshots differ.');
const destination = path.join(workspace, 'dist', 'companion');
const relative = path.relative(workspace, destination);
if (relative.startsWith('..') || path.isAbsolute(relative)) {
  throw new Error('Companion destination must stay inside Kallamo.');
}

const required = [
  'index.html',
  'sw.js',
  'manifest.webmanifest',
  path.join('icons', 'icon-192.png'),
  path.join('icons', 'icon-512.png'),
];
for (const file of required) {
  const absolute = path.join(destination, file);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
    throw new Error(`Packaged Companion asset is missing: ${absolute}`);
  }
}

const assetsDirectory = path.join(destination, 'assets');
const assets = fs.existsSync(assetsDirectory) ? fs.readdirSync(assetsDirectory) : [];
if (!assets.some(file => file.endsWith('.js')) || !assets.some(file => file.endsWith('.css'))) {
  throw new Error('Packaged Companion JavaScript and CSS assets are missing.');
}

const html = fs.readFileSync(path.join(destination, 'index.html'), 'utf8');
const worker = fs.readFileSync(path.join(destination, 'sw.js'), 'utf8');
for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
  if (!worker.includes(`"${match[1]}"`)) {
    throw new Error(`Packaged Companion service worker does not precache ${match[1]}.`);
  }
}

console.log(`COMPANION_DIST_OK ${destination}`);
