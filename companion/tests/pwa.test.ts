// @ts-nocheck
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MediaImage, mediaFallbackText } from '../src/components/MediaImage';
import { SceneSheet } from '../src/features/roleplay/SceneSheet';
import { precacheServiceWorker } from '../scripts/precache-service-worker.mjs';

describe('Companion PWA foundation', () => {
  test('generates Kallamo semantic tokens without a second palette', () => {
    const css = readFileSync('src/design/tokens.css', 'utf8');
    expect(css).toContain('--app-accent: #FBCB2D');
    expect(css).toContain('--theme-surface-canvas: #011419');
  });

  test('provides an installable app-shell manifest and static-only service worker', () => {
    const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
    expect(manifest.name).toBe('Kallamo Companion');
    expect(manifest.display).toBe('standalone');
    const worker = readFileSync('public/sw.js', 'utf8');
    expect(worker).toContain('app shell');
    expect(worker).not.toContain('network-first API placeholder');
  });

  test('renders signed media with designed fallbacks', () => {
    const html = renderToStaticMarkup(React.createElement(MediaImage, { src: 'signed-media-url', alt: 'Eli' }));
    expect(html).toContain('signed-media-url');
    expect(html).toContain('Eli');
    expect(mediaFallbackText()).toContain('unavailable');
  });

  test('keeps critical controls accessible at 200% scaling', () => {
    const html = renderToStaticMarkup(React.createElement(SceneSheet, {
      scene: { participantIds: [], nearbyIds: [], possibleObserverIds: [] },
      characters: [], turns: [], status: { allModelCallsComplete: true },
      onAdd: () => {}, onRemove: () => {}, onPresence: () => {}, onPatch: () => {}, onClose: () => {},
    }));
    expect(html).toContain('Close scene');
    expect(html).toContain('min-h-11');
  });

  test('service worker bypasses API requests and caches only the app shell', () => {
    const worker = readFileSync('public/sw.js', 'utf8');
    expect(worker).toContain("startsWith('/api/')");
    expect(worker).toContain('SHELL');
    expect(worker).toContain("caches.match('/index.html')");
  });

  test('ships correctly sized install icons', () => {
    for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512]] as const) {
      const icon = readFileSync(`public/icons/${file}`);
      expect(icon.readUInt32BE(16)).toBe(size);
      expect(icon.readUInt32BE(20)).toBe(size);
    }
  });

  test('precaches hashed JavaScript and CSS during the production build', () => {
    const dist = mkdtempSync(join(tmpdir(), 'kallamo-companion-sw-'));
    try {
      mkdirSync(join(dist, 'assets'));
      mkdirSync(join(dist, 'icons'), { recursive: true });
      writeFileSync(join(dist, 'index.html'), '<script src="/assets/index-HASH.js"></script><link href="/assets/index-HASH.css" rel="stylesheet">');
      writeFileSync(join(dist, 'assets', 'index-HASH.js'), 'app');
      writeFileSync(join(dist, 'assets', 'index-HASH.css'), 'css');
      writeFileSync(join(dist, 'sw.js'), readFileSync('public/sw.js', 'utf8'));
      const shell = precacheServiceWorker(dist);
      const worker = readFileSync(join(dist, 'sw.js'), 'utf8');
      expect(shell).toEqual(expect.arrayContaining(['/assets/index-HASH.js', '/assets/index-HASH.css']));
      expect(worker).toContain('/assets/index-HASH.js');
      expect(worker).toContain('/assets/index-HASH.css');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
