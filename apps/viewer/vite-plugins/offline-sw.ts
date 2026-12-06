/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Vite build plugin that emits a build-stamped offline app-shell Service Worker
 * (`dist/sw.js`) so the viewer boots offline and serves OPFS-cached models with
 * zero network requests while preserving COOP/COEP (`crossOriginIsolated`).
 */

import crypto from 'node:crypto';
import type { Plugin } from 'vite';

const CRITICAL_LAZY_PATTERN = /(?:opfs|sceneSnapshot|georef-diagnosis|symbolic-|overlay-parse|tier1-index|useIfcCache|offline-sw|maplibre-gl)/i;
const SHELL_ASSET_REF_RE = /(?:src|href)=["'](\/[^"']+)["']/g;

function extractIndexAssetUrls(html: string): string[] {
  const urls: string[] = [];
  for (const match of html.matchAll(SHELL_ASSET_REF_RE)) {
    const url = match[1];
    if (!url || url.startsWith('//') || url.includes('?')) continue;
    if (/\.(?:js|mjs|css|svg|png|ico|json|webmanifest|wasm|woff2?)$/i.test(url)) {
      urls.push(url);
    }
  }
  return urls;
}

interface BundleLikeItem {
  type: 'asset' | 'chunk';
  source?: string | Uint8Array;
  isEntry?: boolean;
  imports?: string[];
  viteMetadata?: { importedCss?: Set<string> };
}

/** Collect every URL needed for offline app-shell boot and instant OPFS model reopen. */
export function collectPrecacheUrls(bundle: Record<string, BundleLikeItem>): string[] {
  const urls = new Set<string>(['/', '/index.html', '/manifest.json']);
  const indexAsset = bundle['index.html'];
  if (indexAsset && indexAsset.type === 'asset' && typeof indexAsset.source === 'string') {
    for (const ref of extractIndexAssetUrls(indexAsset.source)) urls.add(ref);
  }
  const visitedChunks = new Set<string>();
  const addChunkTree = (fileName: string) => {
    if (visitedChunks.has(fileName)) return;
    visitedChunks.add(fileName);
    const item = bundle[fileName];
    if (!item || item.type !== 'chunk') return;
    urls.add(`/${fileName}`);
    for (const css of item.viteMetadata?.importedCss ?? []) urls.add(`/${css}`);
    for (const dep of item.imports ?? []) addChunkTree(dep);
  };
  for (const [fileName, item] of Object.entries(bundle)) {
    if (fileName.endsWith('.map')) continue;
    if (item.type === 'chunk' && item.isEntry) addChunkTree(fileName);
    else if (fileName.startsWith('assets/') && (fileName.endsWith('.css') || CRITICAL_LAZY_PATTERN.test(fileName))) {
      urls.add(`/${fileName}`);
      if (item.type === 'chunk') addChunkTree(fileName);
    }
  }
  return [...urls].sort();
}

export function buildServiceWorkerSource(cacheName: string, precacheUrls: string[]): string {
  const serialized = JSON.stringify(precacheUrls);
  return `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
'use strict';

const CACHE_PREFIX = 'ifc-lite-shell-';
const CACHE_NAME = ${JSON.stringify(cacheName)};
const PRECACHE_URLS = ${serialized};
const BYPASS_PREFIXES = ['/api/', '/oauth/', '/open-artifact', '/smlib/', '/retained-engine/'];

function ensureIsolationHeaders(response) {
  if (!response || response.type !== 'basic') return response;
  const coop = response.headers.get('Cross-Origin-Opener-Policy');
  const coep = response.headers.get('Cross-Origin-Embedder-Policy');
  if (coop && coep) return response;
  const headers = new Headers(response.headers);
  if (!coop) headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (!coep) headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function precacheBatch(cache, urls) {
  const BATCH = 12;
  for (let i = 0; i < urls.length; i += BATCH) {
    const slice = urls.slice(i, i + BATCH);
    await Promise.allSettled(slice.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res.ok) await cache.put(url, ensureIsolationHeaders(res));
      } catch (_) {
        // Optional or transient precache miss; runtime fetch fills the cache.
      }
    }));
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await precacheBatch(cache, PRECACHE_URLS);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
        .map((k) => caches.delete(k)),
    );
    await self.clients.claim();
  })());
});

function shouldBypass(url) {
  if (url.origin !== self.location.origin) return true;
  if (url.pathname === '/sw.js') return true;
  return BYPASS_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

async function handleNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) {
      const isolated = ensureIsolationHeaders(fresh.clone());
      void cache.put('/index.html', isolated.clone()).catch(() => {});
      return isolated;
    }
    return fresh;
  } catch (_) {
    const cached = (await cache.match('/index.html')) || (await cache.match('/'));
    if (cached) return ensureIsolationHeaders(cached);
    throw new Error('Offline and no cached app shell available');
  }
}

async function handleImmutableAsset(request, pathname) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(pathname) || await cache.match(request);
  if (cached) return ensureIsolationHeaders(cached);
  const fresh = await fetch(request);
  if (fresh && fresh.ok) {
    void cache.put(pathname, ensureIsolationHeaders(fresh.clone())).catch(() => {});
  }
  return fresh;
}

async function handleShellStatic(request, pathname) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) {
      void cache.put(pathname, ensureIsolationHeaders(fresh.clone())).catch(() => {});
    }
    return fresh;
  } catch (_) {
    const cached = await cache.match(pathname) || await cache.match(request);
    if (cached) return ensureIsolationHeaders(cached);
    throw new Error('Offline asset miss: ' + pathname);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (shouldBypass(url)) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(handleImmutableAsset(request, url.pathname));
    return;
  }
  if (
    url.pathname === '/manifest.json'
    || url.pathname === '/features.json'
    || url.pathname.startsWith('/favicon')
    || url.pathname.startsWith('/icons/')
  ) {
    event.respondWith(handleShellStatic(request, url.pathname));
  }
});
`;
}

export function offlineServiceWorker(): Plugin {
  return {
    name: 'ifc-lite-offline-sw',
    apply: 'build',
    generateBundle(_options, bundle) {
      const sorted = collectPrecacheUrls(bundle as Record<string, BundleLikeItem>);
      const digest = crypto.createHash('sha256').update(sorted.join('\n')).digest('hex').slice(0, 12);
      const cacheName = `ifc-lite-shell-${digest}`;
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: buildServiceWorkerSource(cacheName, sorted),
      });
    },
  };
}
