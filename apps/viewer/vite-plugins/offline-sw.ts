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

// Lazy roots needed after boot for an offline snapshot reopen. Match source
// modules because the output names can consist of only a hash (#13288).
const REOPEN_MODULES = new Set([
  'src/components/viewer/Viewport.tsx', // Lazy since #13687, required to draw a reopened model.
  // Both lazy hosts activate as soon as the reopened model is present.
  'src/components/viewer/ViewportModelOverlaysActive.tsx',
  'src/components/viewer/ViewportModelAssetsActive.tsx',
  'src/lib/offline-opfs-boot.ts', 'src/hooks/opfsReopen.ts', 'src/hooks/opfsReopenSections.ts', 'src/lib/geo/georef-diagnosis.ts',
  'src/lib/overlay-parse/index.ts', 'src/lib/search/tier1-index.ts',
  'src/services/opfs-cache/opfs-cpu-geometry.ts',
  'src/lib/perf/afterLoadIdle.ts', // keeps full source revalidation on the idle queue when offline
]);
// Vite emits the worker sub-builds as assets, with the worker name intact.
const REOPEN_WORKER = /^assets\/(?:dpl_[A-Za-z0-9]+\/)?(?:opfs-io|source-identity|overlay-parse)\.worker-[\w-]+\.m?js$/;

function isReopenModule(id: string): boolean {
  const path = id.replaceAll('\\', '/');
  const viewerRoot = '/apps/viewer/';
  const start = path.lastIndexOf(viewerRoot);
  return REOPEN_MODULES.has(start < 0 ? path : path.slice(start + viewerRoot.length));
}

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
  code?: string;
  imports?: string[];
  facadeModuleId?: string | null;
  moduleIds?: readonly string[];
  viteMetadata?: { importedCss?: Set<string> };
}

/** Collect every URL needed for offline app-shell boot and instant OPFS model reopen. */
export function collectPrecacheUrls(bundle: Record<string, BundleLikeItem>): string[] {
  const urls = new Set<string>(['/index.html', '/manifest.json']);
  if (bundle['features.json']?.type === 'asset') urls.add('/features.json');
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
  const indexAsset = bundle['index.html'];
  if (indexAsset?.type === 'asset' && typeof indexAsset.source === 'string') {
    for (const url of extractIndexAssetUrls(indexAsset.source)) {
      urls.add(url);
      addChunkTree(url.slice(1));
    }
  }
  for (const [fileName, item] of Object.entries(bundle)) {
    if (item.type === 'chunk') {
      if ((item.facadeModuleId && isReopenModule(item.facadeModuleId)) || item.moduleIds?.some(isReopenModule)) addChunkTree(fileName);
    } else if (REOPEN_WORKER.test(fileName)) urls.add(`/${fileName}`);
  }
  return [...urls].sort();
}

/** Content-derived cache digest covering both URLs and unhashed shell asset bytes. */
export function computePrecacheDigest(bundle: Record<string, BundleLikeItem>, precacheUrls: readonly string[]): string {
  const hash = crypto.createHash('sha256');
  for (const url of precacheUrls) {
    hash.update(url).update('\0');
    const key = url.startsWith('/') ? url.slice(1) : url;
    const item = bundle[key];
    if (item?.type === 'asset' && item.source !== undefined) hash.update(item.source);
    else if (item?.type === 'chunk' && typeof item.code === 'string') hash.update(item.code);
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

export function buildServiceWorkerSource(
  cacheName: string, precacheUrls: string[], shellMarker: string | null = null, retainedEnabled = false,
): string {
  const bypassPrefixes = ['/api/', '/oauth/', '/open-artifact'];
  if (retainedEnabled) bypassPrefixes.push('/smlib/', '/retained-engine/');
  const coreUrls = precacheUrls.filter((u) => u === '/index.html' || u.startsWith('/assets/'));
  const optionalUrls = precacheUrls.filter((u) => u !== '/index.html' && !u.startsWith('/assets/'));
  return `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
'use strict';

const CACHE_PREFIX = 'ifc-lite-shell-';
const CACHE_NAME = ${JSON.stringify(cacheName)};
const CORE_PRECACHE_URLS = ${JSON.stringify(coreUrls)};
const OPTIONAL_PRECACHE_URLS = ${JSON.stringify(optionalUrls)};
const SHELL_MARKER = ${JSON.stringify(shellMarker)};
const BYPASS_PREFIXES = ${JSON.stringify(bypassPrefixes)};

function isHtmlResponse(response) {
  const ct = (response.headers && response.headers.get('content-type')) || '';
  return ct.toLowerCase().includes('text/html');
}

function isCacheableAsset(response) {
  return Boolean(response && response.type === 'basic' && response.status === 200 && !isHtmlResponse(response));
}

function ensureIsolationHeaders(response) {
  if (!response || response.type !== 'basic') return response;
  const coop = response.headers.get('Cross-Origin-Opener-Policy');
  const coep = response.headers.get('Cross-Origin-Embedder-Policy');
  if (coop && coep && !response.redirected) return response;
  const headers = new Headers(response.headers);
  if (!coop) headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (!coep) headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function precacheList(cache, urls, required) {
  // Keep spare connections for model loading and on-demand imports. Hashed
  // assets fetched by the page may already be in the browser HTTP cache.
  const BATCH = 2;
  for (let i = 0; i < urls.length; i += BATCH) {
    const slice = urls.slice(i, i + BATCH);
    const results = await Promise.allSettled(slice.map(async (url) => {
      const isShell = url === '/' || url === '/index.html';
      const cacheMode = isShell ? 'reload' : url.startsWith('/assets/') ? 'force-cache' : 'no-cache';
      const res = await fetch(new Request(url, { cache: cacheMode, priority: 'low' }));
      let valid;
      if (isShell) {
        valid = Boolean(res && res.type === 'basic' && res.status === 200 && !res.redirected && isHtmlResponse(res));
        if (valid && SHELL_MARKER) {
          const html = await res.clone().text();
          valid = html.includes(SHELL_MARKER);
        }
      } else {
        valid = isCacheableAsset(res);
      }
      if (!valid) throw new Error('Uncacheable precache response for ' + url + ' (' + (res ? res.status : 'none') + ')');
      await cache.put(url, ensureIsolationHeaders(res));
    }));
    if (required) {
      for (const r of results) {
        if (r.status === 'rejected') throw r.reason;
      }
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    const reusingShell = cacheNames.includes(CACHE_NAME);
    const priorShell = cacheNames.some((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME);
    const cache = await caches.open(CACHE_NAME);
    try {
      await precacheList(cache, CORE_PRECACHE_URLS, true);
    } catch (err) {
      if (!reusingShell) await caches.delete(CACHE_NAME).catch(error => {
        console.warn('[offline-sw] Partial shell cleanup failed:', error);
      });
      throw err;
    }
    await precacheList(cache, OPTIONAL_PRECACHE_URLS, false);
    // Activate immediately on first install so the first offline reload works;
    // wait on upgrades so open tabs on older builds keep their hashed chunks.
    if (!priorShell) await self.skipWaiting();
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
  try {
    const fresh = await fetch(request);
    // Native manual redirects pass through. A followed redirect needs an actual
    // navigation redirect so the target document resolves relative URLs correctly.
    if (fresh.redirected) return Response.redirect(fresh.url);
    // Never overwrite /index.html inside this build's immutable CACHE_NAME when
    // online: a newer deploy's HTML must only promote with its matching SW cache.
    return fresh && fresh.ok ? ensureIsolationHeaders(fresh) : fresh;
  } catch (_) {
    const cache = await caches.open(CACHE_NAME);
    const cached = (await cache.match('/index.html')) || (await cache.match('/'));
    if (cached) return ensureIsolationHeaders(cached);
    throw new Error('Offline and no cached app shell available');
  }
}

async function handleImmutableAsset(request, pathname, save) {
  const cache = await caches.open(CACHE_NAME);
  const cached = (await cache.match(pathname)) || (await cache.match(request));
  if (cached) return ensureIsolationHeaders(cached);
  const fresh = await fetch(request);
  if (isCacheableAsset(fresh)) {
    const isolated = ensureIsolationHeaders(fresh);
    save(cache.put(pathname, isolated.clone()));
    return isolated;
  }
  return fresh;
}

async function handleShellStatic(request, pathname, save) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const fresh = await fetch(request);
    if (isCacheableAsset(fresh)) {
      const isolated = ensureIsolationHeaders(fresh);
      save(cache.put(pathname, isolated.clone()));
      return isolated;
    }
    return fresh;
  } catch (_) {
    const cached = (await cache.match(pathname)) || (await cache.match(request));
    if (cached) return ensureIsolationHeaders(cached);
    throw new Error('Offline asset miss: ' + pathname);
  }
}

function respondWithCachedAsset(event, pathname, handler) {
  let write;
  const response = handler(event.request, pathname, (pending) => {
    write = pending.catch(error => {
      console.warn('[offline-sw] Asset cache write failed:', pathname, error);
    });
  });
  event.respondWith(response);
  // Register synchronously, before returning from the event callback. The
  // browser receives the response while the worker stays alive to persist it.
  event.waitUntil(response.then(() => write, () => undefined));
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
    respondWithCachedAsset(event, url.pathname, handleImmutableAsset);
    return;
  }
  if (
    url.pathname === '/manifest.json'
    || url.pathname === '/features.json'
    || url.pathname.startsWith('/favicon')
    || url.pathname.startsWith('/icons/')
  ) {
    respondWithCachedAsset(event, url.pathname, handleShellStatic);
  }
});
`;
}

export function offlineServiceWorker(retainedEnabled = false): Plugin {
  return {
    name: 'ifc-lite-offline-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const typed = bundle as Record<string, BundleLikeItem>;
      const sorted = collectPrecacheUrls(typed);
      const digest = computePrecacheDigest(typed, sorted);
      const cacheName = `ifc-lite-shell-${digest}`;
      const indexAsset = typed['index.html'];
      const shellMarker = indexAsset?.type === 'asset' && typeof indexAsset.source === 'string'
        ? (extractIndexAssetUrls(indexAsset.source).find((u) => u.startsWith('/assets/') && /\.(?:js|mjs)$/i.test(u)) ?? null)
        : null;
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: buildServiceWorkerSource(cacheName, sorted, shellMarker, retainedEnabled),
      });
    },
  };
}
