/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildServiceWorkerSource, collectPrecacheUrls, computePrecacheDigest, offlineServiceWorker } from '../../vite-plugins/offline-sw.js';
import { registerOfflineServiceWorker } from './offline-sw.js';
import { useViewerStore } from '@/store';

class FakeResponse {
  readonly status: number;
  readonly statusText: string;
  readonly ok: boolean;
  readonly headers: Headers;
  readonly type: string;
  readonly redirected: boolean;
  readonly body: string;
  readonly url: string;
  constructor(body: string | null = '', init: { status?: number; statusText?: string; headers?: Record<string, string> | Headers; type?: string; redirected?: boolean; url?: string } = {}) {
    this.body = body ?? '';
    this.status = init.status ?? 200;
    this.statusText = init.statusText ?? 'OK';
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = init.headers instanceof Headers ? new Headers(init.headers) : new Headers(init.headers);
    this.type = init.type ?? 'basic';
    this.redirected = init.redirected ?? false;
    this.url = init.url ?? '';
  }
  clone(): FakeResponse {
    return new FakeResponse(this.body, { status: this.status, statusText: this.statusText, headers: this.headers, type: this.type, redirected: this.redirected, url: this.url });
  }
  static redirect(url: string): FakeResponse {
    return new FakeResponse(null, { status: 302, headers: { Location: url } });
  }
  async text(): Promise<string> { return this.body; }
}

class FakeRequest {
  readonly url: string;
  readonly method: string;
  readonly mode: string;
  readonly cache: string | undefined;
  readonly priority: string | undefined;
  constructor(input: string, init: { method?: string; mode?: string; cache?: string; priority?: string } = {}) {
    this.url = input.startsWith('http') ? input : `https://app.test${input}`;
    this.method = init.method ?? 'GET';
    this.mode = init.mode ?? 'cors';
    this.cache = init.cache;
    this.priority = init.priority;
  }
}

function createSwHarness(
  cacheName: string,
  precacheUrls: string[],
  fetchImpl: (req: FakeRequest) => Promise<FakeResponse>,
  initialCaches: Record<string, Record<string, FakeResponse>> = {},
  shellMarker: string | null = null,
  retainedEnabled = false,
  beforePut?: (pathname: string) => Promise<void>,
) {
  const store = new Map<string, Map<string, FakeResponse>>(Object.entries(initialCaches).map(([k, v]) => [k, new Map(Object.entries(v))]));
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  let skipWaitingCount = 0, claimCount = 0;
  const cachesApi = {
    async keys() { return [...store.keys()]; },
    async delete(name: string) { return store.delete(name); },
    async open(name: string) {
      let bucket = store.get(name);
      if (!bucket) { bucket = new Map(); store.set(name, bucket); }
      return {
        async put(key: string | FakeRequest, val: FakeResponse) {
          const pathname = typeof key === 'string' ? key : new URL(key.url).pathname;
          await beforePut?.(pathname);
          bucket!.set(pathname, val);
        },
        async match(key: string | FakeRequest) { return bucket!.get(typeof key === 'string' ? key : new URL(key.url).pathname); },
      };
    },
  };
  const selfObj = {
    location: { origin: 'https://app.test' },
    addEventListener(type: string, fn: (ev: unknown) => void) { (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn); },
    async skipWaiting() { skipWaitingCount++; },
    clients: { async claim() { claimCount++; } },
  };
  vm.runInNewContext(buildServiceWorkerSource(cacheName, precacheUrls, shellMarker, retainedEnabled), {
    self: selfObj, caches: cachesApi,
    fetch: (req: FakeRequest | string) => fetchImpl(typeof req === 'string' ? new FakeRequest(req) : req),
    Request: FakeRequest, Response: FakeResponse, Headers, URL,
  }, { filename: 'sw.js' });
  const dispatchLifecycle = async (type: 'install' | 'activate') => {
    const promises: Promise<unknown>[] = [];
    for (const fn of listeners.get(type) ?? []) fn({ waitUntil: (p: Promise<unknown>) => promises.push(p) });
    await Promise.all(promises);
  };
  const dispatchFetchEvent = (req: FakeRequest): { response: Promise<FakeResponse> | null; completed: Promise<unknown[]> } => {
    let response: Promise<FakeResponse> | null = null;
    const pending: Promise<unknown>[] = [];
    for (const fn of listeners.get('fetch') ?? []) {
      fn({ request: req, respondWith: (p: Promise<FakeResponse>) => { response = p; }, waitUntil: (p: Promise<unknown>) => pending.push(p) });
    }
    return { response, completed: Promise.all(pending) };
  };
  const dispatchFetch = (req: FakeRequest): Promise<FakeResponse> | null => dispatchFetchEvent(req).response;
  return { store, dispatchLifecycle, dispatchFetch, dispatchFetchEvent, getCounts: () => ({ skipWaitingCount, claimCount }) };
}

describe('offlineServiceWorker Vite plugin', () => {
  it('#12980 precaches only the HTML shell and offline reopen roots with hash-only output names', () => {
    const bundle = {
      'index.html': { type: 'asset' as const, source: '<html><head><link rel="stylesheet" href="/assets/main.css"><script type="module" src="/assets/entry.js"></script></head></html>' },
      'assets/entry.js': { type: 'chunk' as const, isEntry: true, code: 'console.log("v1")', imports: ['assets/vendor.js'], viteMetadata: { importedCss: new Set(['assets/extra.css']) } },
      'assets/vendor.js': { type: 'chunk' as const, isEntry: false, code: 'export {}', imports: [] },
      'assets/BwnvW1DM.js': {
        type: 'chunk' as const, code: 'export {}', facadeModuleId: '/repo/apps/viewer/src/hooks/opfsReopen.ts',
        imports: ['assets/C4x0QGBD.js'],
      },
      'assets/OpfsSec1.js': {
        type: 'chunk' as const, code: 'export {}', facadeModuleId: '/repo/apps/viewer/src/hooks/opfsReopenSections.ts',
        imports: [],
      },
      'assets/source-identity.worker-abc12345.js': { type: 'asset' as const, source: 'export {}' },
      'assets/dpl_release1/opfs-io.worker-abc12345.js': { type: 'asset' as const, source: 'export {}' },
      'assets/C4x0QGBD.js': { type: 'chunk' as const, code: 'export {}', imports: [] },
      'assets/maplibre-gl-huge.js': { type: 'chunk' as const, isEntry: false, code: 'export {}', imports: [] },
      'assets/cesium-huge.js': { type: 'chunk' as const, isEntry: false, code: 'export {}', imports: [] },
      'assets/cesium-unused.css': { type: 'asset' as const, source: 'body {}' },
      'assets/auxiliary-entry.js': { type: 'chunk' as const, isEntry: true, code: 'export {}' },
      'assets/8sfBXqdg.js': {
        type: 'chunk' as const, code: 'export {}', moduleIds: ['/repo/apps/viewer/src/lib/offline-opfs-boot.ts'],
      },
      'assets/K83nD2wf.js': {
        type: 'chunk' as const, facadeModuleId: '/repo/apps/viewer/src/components/viewer/Viewport.tsx',
        imports: ['assets/renderer.js'],
      },
      'assets/renderer.js': { type: 'chunk' as const, imports: [] },
      'assets/Xv42s.js': {
        type: 'chunk' as const, moduleIds: ['/repo/apps/viewer/src/components/viewer/ViewportModelOverlaysActive.tsx'],
      },
      'assets/Gf58w.js': {
        type: 'chunk' as const, moduleIds: ['/repo/apps/viewer/src/components/viewer/ViewportModelAssetsActive.tsx'],
      },
      'assets/DEV9tD9N.js': {
        type: 'chunk' as const, code: 'export {}', moduleIds: ['/repo/apps/viewer/src/hooks/opfsSnapshotWrite.ts'],
      },
      'assets/entry.js.map': { type: 'asset' as const, source: '{}' },
      'features.json': { type: 'asset' as const, source: '{"version":1}' },
    };
    const urls = collectPrecacheUrls(bundle);
    for (const expected of ['/index.html', '/manifest.json', '/assets/entry.js', '/assets/vendor.js', '/assets/main.css', '/assets/extra.css', '/assets/BwnvW1DM.js', '/assets/OpfsSec1.js', '/assets/C4x0QGBD.js', '/assets/source-identity.worker-abc12345.js', '/assets/dpl_release1/opfs-io.worker-abc12345.js', '/assets/8sfBXqdg.js']) {
      assert.ok(urls.includes(expected), expected);
    }
    assert.ok(urls.includes('/assets/K83nD2wf.js'), '#13687 offline reopen needs the lazy viewport');
    assert.ok(urls.includes('/assets/renderer.js'), '#13687 the viewport must load its dependencies offline');
    assert.ok(urls.includes('/assets/Xv42s.js'), '#13687 model overlays mount on offline reopen');
    assert.ok(urls.includes('/assets/Gf58w.js'), '#13687 model assets mount on offline reopen');
    assert.ok(urls.includes('/features.json'), '#12980 installs the catalogue even without a link in index.html');
    assert.equal(urls.includes('/assets/maplibre-gl-huge.js'), false);
    assert.equal(urls.includes('/assets/cesium-huge.js'), false);
    assert.equal(urls.includes('/assets/cesium-unused.css'), false);
    assert.equal(urls.includes('/assets/auxiliary-entry.js'), false);
    assert.equal(urls.includes('/assets/DEV9tD9N.js'), false);
    assert.equal(urls.includes('/'), false, 'only one shell HTML request');
    assert.equal(urls.includes('/assets/entry.js.map'), false);
    assert.notEqual(
      computePrecacheDigest(bundle, urls),
      computePrecacheDigest({ ...bundle, 'index.html': { type: 'asset' as const, source: `${bundle['index.html'].source}<!-- v2 -->` } }, urls),
    );
  });

  it('#12980 reuses HTTP cache for low-priority asset requests and bounds concurrent precaching', async () => {
    const urls = ['/index.html', '/assets/entry.js', '/assets/vendor.js', '/assets/reopen.js', '/manifest.json'];
    const requests: FakeRequest[] = [];
    let active = 0;
    let peak = 0;
    const h = createSwHarness('ifc-lite-shell-v1', urls, async (req) => {
      requests.push(req);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return new URL(req.url).pathname === '/index.html'
        ? new FakeResponse('<html>shell</html>', { headers: { 'content-type': 'text/html' } })
        : new FakeResponse('asset');
    });
    await h.dispatchLifecycle('install');
    assert.equal(peak, 2);
    assert.deepEqual(requests.map(req => [new URL(req.url).pathname, req.cache, req.priority]), [
      ['/index.html', 'reload', 'low'],
      ['/assets/entry.js', 'force-cache', 'low'],
      ['/assets/vendor.js', 'force-cache', 'low'],
      ['/assets/reopen.js', 'force-cache', 'low'],
      ['/manifest.json', 'no-cache', 'low'],
    ]);
    assert.equal(h.store.get('ifc-lite-shell-v1')?.size, urls.length);
  });

  it('#12980 keeps both runtime cache writes alive after sending the response', async () => {
    for (const path of ['/assets/optional.js', '/features.json']) {
      let release!: () => void;
      const blocked = new Promise<void>(resolve => { release = resolve; });
      const h = createSwHarness('ifc-lite-shell-v1', [], async () => new FakeResponse('test'), {}, null, false, () => blocked);
      const { response, completed } = h.dispatchFetchEvent(new FakeRequest(path));
      const sent = await response;
      assert.ok(sent);
      assert.equal(await sent.text(), 'test');
      assert.equal(h.store.get('ifc-lite-shell-v1')?.has(path), false);
      let settled = false;
      void completed.then(() => { settled = true; });
      await Promise.resolve();
      assert.equal(settled, false);
      release();
      await completed;
      assert.equal(await h.store.get('ifc-lite-shell-v1')?.get(path)?.text(), 'test');
    }
  });

  it('executes install/activate/fetch with COOP/COEP headers, offline shell, no HTML asset poisoning, and safe upgrades', async () => {
    let online = true;
    const h = createSwHarness('ifc-lite-shell-v1', ['/', '/index.html', '/assets/entry.js'], async (req) => {
      if (!online) throw new Error('offline');
      const path = new URL(req.url).pathname;
      if (path === '/assets/portal.js') return new FakeResponse('<html>login</html>', { headers: { 'content-type': 'text/html' } });
      if (path === '/assets/lazy.js') return new FakeResponse('export const x=1;', { headers: { 'content-type': 'application/javascript' } });
      if (path === '/index.html' || path === '/') return new FakeResponse('<html><script src="/assets/entry.js"></script></html>', { headers: { 'content-type': 'text/html' } });
      if (path === '/workspace') return new FakeResponse('<html>login</html>', {
        headers: { 'content-type': 'text/html' }, redirected: true, url: 'https://app.test/auth/login?return=workspace',
      });
      if (path === '/manual') return new FakeResponse(null, { status: 0, type: 'opaqueredirect' });
      return new FakeResponse('console.log(1)', { headers: { 'content-type': 'application/javascript' } });
    });
    await h.dispatchLifecycle('install');
    assert.equal(h.getCounts().skipWaitingCount, 1);
    const cachedIndex = h.store.get('ifc-lite-shell-v1')?.get('/index.html');
    assert.ok(cachedIndex);
    assert.equal(cachedIndex.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
    assert.equal(cachedIndex.headers.get('Cross-Origin-Embedder-Policy'), 'credentialless');
    assert.equal(cachedIndex.redirected, false);

    // Captive-portal HTML under /assets/* is never cached; valid JS is cached with isolation headers
    assert.equal((await h.dispatchFetch(new FakeRequest('/assets/portal.js'))!).status, 200);
    assert.equal(h.store.get('ifc-lite-shell-v1')?.has('/assets/portal.js'), false);
    const lazyRes = await h.dispatchFetch(new FakeRequest('/assets/lazy.js'))!;
    assert.equal(lazyRes.headers.get('Cross-Origin-Embedder-Policy'), 'credentialless');
    assert.equal(h.store.get('ifc-lite-shell-v1')?.has('/assets/lazy.js'), true);

    // Online navigation never overwrites cached v1 /index.html; offline serves cached v1 shell
    h.store.get('ifc-lite-shell-v1')!.set('/index.html', new FakeResponse('<html>v1-shell</html>', { headers: { 'content-type': 'text/html' } }));
    const navOnline = await h.dispatchFetch(new FakeRequest('/', { mode: 'navigate' }))!;
    assert.equal(navOnline.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
    const redirected = await h.dispatchFetch(new FakeRequest('/workspace', { mode: 'navigate' }))!;
    assert.equal(redirected.status, 302, '#12980 directs the browser to the login URL');
    assert.equal(redirected.headers.get('Location'), 'https://app.test/auth/login?return=workspace');
    const manual = await h.dispatchFetch(new FakeRequest('/manual', { mode: 'navigate' }))!;
    assert.equal(manual.type, 'opaqueredirect');
    assert.equal(h.store.get('ifc-lite-shell-v1')!.get('/index.html')!.body, '<html>v1-shell</html>');
    online = false;
    const navOffline = await h.dispatchFetch(new FakeRequest('/workspace', { mode: 'navigate' }))!;
    assert.equal(navOffline.body, '<html>v1-shell</html>');
    assert.equal(navOffline.headers.get('Cross-Origin-Embedder-Policy'), 'credentialless');

    for (const bypass of ['/api/models', '/oauth/callback', '/sw.js']) assert.equal(h.dispatchFetch(new FakeRequest(bypass)), null);

    const retained = createSwHarness('ifc-lite-shell-retained', [], async () => assert.fail('must bypass'), {}, null, true);
    for (const url of ['/smlib/worker.mjs', '/retained-engine/engine.wasm']) {
      assert.equal(retained.dispatchFetch(new FakeRequest(url, { mode: 'navigate' })), null);
    }

    // Redirected or captive-portal /index.html responses must abort install instead of poisoning the offline shell
    const redirectedShell = createSwHarness('ifc-lite-shell-redir', ['/index.html', '/assets/entry.js'], async (req) => {
      const path = new URL(req.url).pathname;
      if (path === '/index.html') return new FakeResponse('<html>login</html>', { headers: { 'content-type': 'text/html' }, redirected: true });
      return new FakeResponse('console.log(1)', { headers: { 'content-type': 'application/javascript' } });
    }, {}, '/assets/entry.js');
    await assert.rejects(() => redirectedShell.dispatchLifecycle('install'));
    assert.equal(redirectedShell.store.has('ifc-lite-shell-redir'), false);

    const captivePortal = createSwHarness('ifc-lite-shell-portal', ['/index.html', '/assets/entry.js'], async (req) => {
      const path = new URL(req.url).pathname;
      if (path === '/index.html') return new FakeResponse('<html>WiFi Sign In</html>', { headers: { 'content-type': 'text/html' } });
      return new FakeResponse('console.log(1)', { headers: { 'content-type': 'application/javascript' } });
    }, {}, '/assets/entry.js');
    await assert.rejects(() => captivePortal.dispatchLifecycle('install'));
    assert.equal(captivePortal.store.has('ifc-lite-shell-portal'), false);
  });

  it('#12980 preserves a cache still used by clients when reinstalling the same shell fails', async () => {
    const name = 'ifc-lite-shell-existing';
    const cachedShell = new FakeResponse('<html>working</html>', { headers: { 'content-type': 'text/html' } });
    let offline = false;
    const h = createSwHarness(name, ['/index.html', '/assets/entry.js'], async () => {
      if (offline) throw new Error('offline');
      return new FakeResponse('unavailable', { status: 503 });
    }, { [name]: { '/index.html': cachedShell } });
    await assert.rejects(() => h.dispatchLifecycle('install'), /Uncacheable precache response/);
    offline = true;
    const response = await h.dispatchFetch(new FakeRequest('/', { mode: 'navigate' }))!;
    assert.equal(response.body, cachedShell.body);
  });

  it('aborts install when a core shell asset fails and avoids skipWaiting when upgrading an existing shell', async () => {
    const failing = createSwHarness(
      'ifc-lite-shell-broken', ['/index.html', '/assets/entry.js'],
      async (req) => new URL(req.url).pathname === '/assets/entry.js'
        ? new FakeResponse('not found', { status: 404 })
        : new FakeResponse('<html>ok</html>', { headers: { 'content-type': 'text/html' } }),
      { 'ifc-lite-shell-working': { '/index.html': new FakeResponse('<html>working</html>') } },
    );
    await assert.rejects(() => failing.dispatchLifecycle('install'));
    assert.equal(failing.store.has('ifc-lite-shell-working'), true);
    assert.equal(failing.store.has('ifc-lite-shell-broken'), false);

    const upgrade = createSwHarness(
      'ifc-lite-shell-v2', ['/index.html', '/assets/entry.js'],
      async (req) => new URL(req.url).pathname === '/index.html'
        ? new FakeResponse('<html>v2</html>', { headers: { 'content-type': 'text/html' } })
        : new FakeResponse('ok', { headers: { 'content-type': 'application/javascript' } }),
      { 'ifc-lite-shell-v1': { '/index.html': new FakeResponse('<html>v1</html>') }, 'unrelated-cache': {} },
    );
    await upgrade.dispatchLifecycle('install');
    assert.equal(upgrade.getCounts().skipWaitingCount, 0);
    await upgrade.dispatchLifecycle('activate');
    assert.equal(upgrade.store.has('ifc-lite-shell-v1'), false);
    assert.equal(upgrade.store.has('ifc-lite-shell-v2'), true);
    assert.equal(upgrade.store.has('unrelated-cache'), true);
  });

  it('?sw=0 only unregisters the viewer /sw.js registration and leaves sibling app workers intact', async () => {
    const unregistered: string[] = [];
    const prevWin = globalThis.window;
    const prevNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { protocol: 'https:', origin: 'https://app.test', search: '?sw=0' } },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          async getRegistrations() {
            return [
              { active: { scriptURL: 'https://app.test/sw.js' }, async unregister() { unregistered.push('viewer'); return true; } },
              { active: { scriptURL: 'https://app.test/other-app/sw.js' }, async unregister() { unregistered.push('other'); return true; } },
              { active: { scriptURL: 'https://app.test/sw.js' }, waiting: { scriptURL: 'https://app.test/host-sw.js' },
                async unregister() { unregistered.push('host update'); return true; } },
            ];
          },
        },
      },
    });
    try {
      registerOfflineServiceWorker();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(unregistered, ['viewer']);
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWin });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
  });

  type RegistrationWorkers = Partial<Record<'active' | 'waiting' | 'installing', { scriptURL: string }>>;

  function registrationBrowser(t: TestContext, registration?: () => RegistrationWorkers | undefined) {
    const originalLoading = useViewerStore.getState().loading;
    const idle: Array<() => void> = [];
    const registrations: Array<{ url: string; scope: string }> = [];
    const browser = {
      window: { location: { protocol: 'https:', origin: 'https://app.test', search: '?sw=1' } },
      document: { readyState: 'complete' },
      navigator: { serviceWorker: {
        async getRegistration(url: string) { assert.equal(url, '/'); return registration?.(); },
        async register(url: string, { scope }: { scope: string }) { registrations.push({ url, scope }); },
      } },
      requestIdleCallback: (callback: () => void) => idle.push(callback),
    };
    for (const [key, value] of Object.entries(browser)) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    t.after(() => useViewerStore.setState({ loading: originalLoading }));
    return { idle, registrations };
  }

  it('#12980 preserves an embedding host’s active or pending root service worker', async t => {
    const host = { scriptURL: 'https://app.test/host-sw.js' };
    const viewer = { scriptURL: 'https://app.test/sw.js' };
    let registration: RegistrationWorkers;
    const { idle, registrations } = registrationBrowser(t, () => registration);
    useViewerStore.setState({ loading: false });
    for (const existing of [{ active: host }, { installing: host }, { active: viewer, waiting: host }]) {
      registration = existing;
      registerOfflineServiceWorker();
      idle.shift()!();
      await Promise.resolve();
      assert.deepEqual(registrations, []);
    }
    registration = { active: viewer, installing: viewer };
    registerOfflineServiceWorker();
    idle.shift()!();
    await Promise.resolve();
    assert.deepEqual(registrations, [{ url: '/sw.js', scope: '/' }]);
  });

  it('#12980 registers after a foreground load outlasts the scene-settle deadline', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const { idle, registrations } = registrationBrowser(t);

    useViewerStore.setState({ loading: true });
    registerOfflineServiceWorker();
    idle.shift()!();
    t.mock.timers.tick(120_000);
    assert.equal(idle.length, 1, 'the expired wait schedules another idle scene check');
    idle.shift()!();
    assert.deepEqual(registrations, [], 'the scene is still loading after the deadline');

    useViewerStore.setState({ loading: false });
    t.mock.timers.tick(100);
    t.mock.timers.tick(1_000);
    assert.equal(idle.length, 1);
    idle.shift()!();
    await Promise.resolve();
    assert.deepEqual(registrations, [{ url: '/sw.js', scope: '/' }]);
  });

  it('registers offlineServiceWorker with enforce: post so generateBundle runs after vite:build-html emits index.html', () => {
    assert.equal(offlineServiceWorker().enforce, 'post');
  });
});
