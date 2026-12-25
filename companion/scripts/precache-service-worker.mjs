import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function assetFiles(directory, root = directory) {
  if (!existsSync(directory)) return [];
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...assetFiles(absolute, root));
    else if (entry.isFile()) files.push(`/assets/${relative(root, absolute).split(sep).join('/')}`);
  }
  return files;
}

export function precacheServiceWorker(distDir = 'dist') {
  const htmlPath = join(distDir, 'index.html');
  const workerPath = join(distDir, 'sw.js');
  if (!existsSync(htmlPath) || !existsSync(workerPath)) {
    throw new Error('Cannot precache Companion assets: dist/index.html or dist/sw.js is missing.');
  }
  const html = readFileSync(htmlPath, 'utf8');
  const shell = new Set(['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png']);
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) shell.add(match[1]);
  for (const asset of assetFiles(join(distDir, 'assets'))) shell.add(asset);
  const worker = readFileSync(workerPath, 'utf8');
  const shellPattern = /const SHELL = \[[^\]]*\];/;
  if (!shellPattern.test(worker)) throw new Error('Cannot precache Companion assets: SHELL declaration is missing from sw.js.');
  writeFileSync(workerPath, worker.replace(shellPattern, `const SHELL = ${JSON.stringify([...shell].sort())};`));
  return [...shell].sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const shell = precacheServiceWorker();
  console.log(`SERVICE_WORKER_PRECACHE_OK assets=${shell.length}`);
}
