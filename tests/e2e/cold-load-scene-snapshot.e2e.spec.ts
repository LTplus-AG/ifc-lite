/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * W2 (load hillclimb, reopen lane): a primary cold load of a cacheable file
 * leaves its finished scene beside its cache entry once it settles, so the
 * FIRST reopen draws that scene instead of streaming the cache hit. Before
 * W2 only a streamed hit wrote one, so only the second reopen adopted it.
 *
 * Everything read back from the page is a count, a name or a size: never a
 * mesh array, a store map or an IndexedDB value.
 *
 * Two readiness conditions keep this deterministic on a software GPU (CI's
 * SwiftShader), where the product is slow but correct:
 * - The viewport, and with it quantized-batch admission, starts with the first
 *   file. On a slow GPU admission can land after the cold load's finalize; the
 *   batches are then f32 while the policy says quantized, and the writer refuses
 *   the capture (`policy-changed`, correct). The cold page therefore opens a
 *   small uncached fixture first and waits for the viewer's admission line.
 * - Frame stats describe the LAST rendered frame. Adoption uploads every batch
 *   at once, and on a software GPU the frame pacer holds the next frame (#5865)
 *   until the queue drains: the frame on record at "interactive" can predate
 *   the adoption. Output is read from a frame rendered after the load ended.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

// The two smallest cached ("source" tier, >= 10 MiB) fixtures: C20-Institute 10.3 MiB, ISSUE_129 11.5 MiB.
const FIXTURES = ['tests/models/ara3d/C20-Institute-Var-2.ifc', 'tests/models/ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc'];
const LOAD_TIMEOUT_MS = 180_000;
// Below the 10 MiB cache tier, so it leaves no entry: it only starts the viewport.
const WARM_UP_FIXTURE = 'tests/models/ara3d/AC20-FZK-Haus.ifc';
const WORLD_VIEW_FIXTURE = 'tests/models/ara3d/ISSUE_159_kleine_Wohnung_R22.ifc';
// Both fixtures are past the small-file tier, so they load as compact GPU records (cache v29): a compact entry
// stores its paged meshes as their records, and the reopen draws them from pages again without decoding one.

/** Match the emitted URL, including builds that name lazy chunks by hash alone. */
function lazyChunkPath(source: string): string {
  const manifest = JSON.parse(readFileSync(resolve('apps/viewer/dist/.vite/manifest.json'), 'utf8')) as
    Record<string, { file: string; isDynamicEntry?: boolean }>;
  const entry = manifest[source];
  if (!entry?.isDynamicEntry) throw new Error(`No lazy viewer build entry for ${source}`);
  return `/${entry.file}`;
}

interface LoadSummary {
  spans: string[];
  meshes: number;
  snapshotWrite: { ended: boolean; outcome: unknown } | null;
  /** Per element: one hash of its meshes' origin, positions, normals, indices and colour bytes, order-independent. */
  elements: [number, string][];
  instanced: { drawn: number | null; gpuBytes: number | null };
  /** Compact pages drawn, and compact meshes decoded to f32 in this page before the summary read any mesh. */
  compact: { pages: number; decoded: number } | null;
}

/** Open the fixture in a fresh page and wait until the load is complete and the store settled. */
async function openFixture(page: Page, fixture: string): Promise<void> {
  // Exercise the legacy IndexedDB W2 scene-snapshot fallback explicitly (`perf.opfsCache=0`).
  if (page.url() === 'about:blank') await page.goto('/?perfTrace=1&perf.opfsCache=0');
  await page.waitForFunction(() => Boolean((globalThis as Record<string, unknown>).__ifc_lite_viewer_store__));
  // A page that already loaded a file still holds that load's (finished) trace: wait for this one.
  const previous = await page.evaluate(() => (globalThis as Record<string, any>).__IFC_LITE_LOAD_TRACE__?.latest()?.loadId ?? null);
  await page.locator('#file-input-open').setInputFiles(resolve(process.cwd(), fixture));
  await page.waitForFunction((previous) => {
    const g = globalThis as Record<string, any>;
    const load = g.__IFC_LITE_LOAD_TRACE__?.latest();
    const state = g.__ifc_lite_viewer_store__.getState();
    return Boolean(load && load.loadId !== previous && load.end !== null && !state.loading && !state.geometryStreamingActive && (state.geometryResult?.meshes?.length ?? 0) > 0);
  }, previous, { timeout: LOAD_TIMEOUT_MS, polling: 250 });
}

/** Open a fixture in a fresh page whose renderer has already settled quantized admission. */
async function admittedPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  const admitted = page.waitForEvent('console', { predicate: (msg) => msg.text().startsWith('[Viewport] quantized vertices'), timeout: LOAD_TIMEOUT_MS });
  await openFixture(page, WARM_UP_FIXTURE);
  await admitted;
  return page;
}

async function summary(page: Page): Promise<LoadSummary> {
  // A frame rendered after the load ended (both on the page's performance clock).
  await page.waitForFunction(() => {
    const g = globalThis as Record<string, any>;
    const load = g.__IFC_LITE_LOAD_TRACE__?.latest();
    const frame = g.__ifc_lite_render_frame__?.();
    return Boolean(load && load.end !== null && frame && frame.timestamp > load.end);
  }, null, { timeout: LOAD_TIMEOUT_MS, polling: 100 });
  return page.evaluate(async () => {
    const g = globalThis as Record<string, any>;
    // Before any mesh is read below (reading a compact mesh's arrays decodes it).
    const compactStats = g.__ifc_lite_compact_stats__?.();
    const compact = compactStats ? { pages: compactStats.pages as number, decoded: compactStats.decoded.meshes as number } : null;
    const load = g.__IFC_LITE_LOAD_TRACE__.latest();
    const write = load.spans.find((s: { name: string }) => s.name === 'cache.writeSceneSnapshot');
    const meshes = g.__ifc_lite_viewer_store__.getState().geometryResult?.meshes ?? [];
    const fnv = (h: number, bytes: Uint8Array) => { for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); } return h >>> 0; };
    const view = (a: ArrayBufferView | undefined) => (a ? new Uint8Array(a.buffer, a.byteOffset, a.byteLength) : new Uint8Array(0));
    const perElement = new Map<number, number[]>();
    for (const m of meshes) {
      let h = fnv(0x811c9dc5, view(new Float64Array(m.origin ?? [0, 0, 0])));
      h = fnv(h, view(m.positions)); h = fnv(h, view(m.normals)); h = fnv(h, view(m.indices)); h = fnv(h, view(new Float32Array(m.color)));
      (perElement.get(m.expressId) ?? perElement.set(m.expressId, []).get(m.expressId)!).push(h);
    }
    const stats = g.__ifc_lite_render_stats__?.();
    return {
      spans: [...new Set<string>(load.spans.map((s: { name: string }) => s.name))],
      meshes: meshes.length,
      snapshotWrite: write ? { ended: write.end !== null, outcome: write.attrs?.outcome ?? null } : null,
      elements: [...perElement].map(([id, hs]) => [id, hs.sort((a, b) => a - b).join('.')] as [number, string]),
      instanced: { drawn: stats?.frame?.instancedDrawn ?? null, gpuBytes: stats?.gpu?.instanced ?? null },
      compact,
    };
  });
}

/** Elements whose meshes differ between two loads (at most ten ids), and how many there are. */
function differingElements(a: LoadSummary, b: LoadSummary): { count: number; first: number[] } {
  const other = new Map(b.elements);
  const ids = new Set([...a.elements.map(([id]) => id), ...other.keys()]);
  const mine = new Map(a.elements);
  const differing = [...ids].filter((id) => mine.get(id) !== other.get(id));
  return { count: differing.length, first: differing.slice(0, 10) };
}

/** Per cache entry: whether it carries a scene snapshot, and its size. */
async function cachedEntries(page: Page): Promise<{ snapshotBytes: number | null }[]> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('ifc-lite-cache');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction('models').objectStore('models').getAll();
      all.onerror = () => reject(all.error);
      all.onsuccess = () => {
        open.result.close();
        resolve(all.result.map((e: { sceneSnapshot?: Blob }) => ({ snapshotBytes: e.sceneSnapshot ? e.sceneSnapshot.size : null })));
      };
    };
  }));
}

for (const FIXTURE of FIXTURES) test.describe(`cold load scene snapshot (W2, compact): ${FIXTURE.split('/').pop()}`, () => {
  test.skip(!existsSync(join(process.cwd(), FIXTURE)), `${FIXTURE} missing — run \`pnpm fixtures\``);

  test('a cold load leaves a snapshot on its entry, and the first reopen adopts it with identical output', async ({ context }) => {
    test.skip(!existsSync(join(process.cwd(), WARM_UP_FIXTURE)), `${WARM_UP_FIXTURE} missing — run \`pnpm fixtures\``);
    const cold = await admittedPage(context);
    await openFixture(cold, FIXTURE);
    // The deferred write is an open `cache.writeSceneSnapshot` span until it lands.
    await cold.waitForFunction(() => {
      const load = (globalThis as Record<string, any>).__IFC_LITE_LOAD_TRACE__.latest();
      return load.spans.some((s: { name: string; end: number | null }) => s.name === 'cache.writeSceneSnapshot' && s.end !== null);
    }, null, { timeout: 120_000, polling: 250 });
    const coldLoad = await summary(cold);
    expect(coldLoad.spans, 'the cold load streamed and finalized').toContain('scene.finalize');
    expect(coldLoad.snapshotWrite).toEqual({ ended: true, outcome: 'written' });
    const entries = await cachedEntries(cold);
    expect(entries).toHaveLength(1);
    expect(entries[0].snapshotBytes, 'the entry carries the cold load\'s scene').toBeGreaterThan(0);
    await cold.close();

    const reopen = await context.newPage();
    await openFixture(reopen, FIXTURE);
    const warm = await summary(reopen);
    expect(coldLoad.compact?.pages, 'the cold load drew compact pages, with no flag').toBeGreaterThan(0);
    expect(warm.compact?.pages, 'the reopen draws compact pages again').toBeGreaterThan(0);
    expect(warm.compact?.decoded, 'and decoded no compact mesh to f32').toBe(0);
    expect(warm.spans, 'the first reopen is a cache hit').toContain('cache.storeReady');
    expect(warm.spans, 'the first reopen drew the stored scene').toContain('scene.snapshotAdopted');
    expect(warm.spans, 'and did not stream and finalize the hit').not.toContain('scene.finalize');
    expect(warm.meshes, 'the reopen restored every mesh of the cold load').toBe(coldLoad.meshes);
    expect(coldLoad.elements.length, 'elements compared').toBeGreaterThan(0);
    expect(differingElements(coldLoad, warm), 'per-element output (origin, positions, normals, indices, colour) equals the cold load').toEqual({ count: 0, first: [] });
    expect(warm.instanced, 'instanced output: templates drawn and their GPU bytes').toEqual(coldLoad.instanced);
    await reopen.close();
  });
});

test.describe('optional snapshot chunks', () => {
  test.use({ serviceWorkers: 'block' });

  for (const chunk of ['coldSceneCapture', 'opfsSnapshotWrite', 'sceneSnapshotWrite']) {
    test(`#12980 an unavailable ${chunk} chunk preserves the completed load and writes IndexedDB`, async ({ context }) => {
      const fixture = FIXTURES[0];
      test.skip(!existsSync(join(process.cwd(), fixture)) || !existsSync(join(process.cwd(), WARM_UP_FIXTURE)),
        'IFC fixtures missing — run `pnpm fixtures`');
      // The software GPU settles deferred quantization after a real frame.
      // Warm with OPFS disabled and a below-threshold fixture so the targeted chunk is still lazy.
      const page = await admittedPage(context);
      const blocked: string[] = [];
      const pathname = lazyChunkPath(`src/hooks/${chunk}.ts`);
      await context.route(url => url.pathname === pathname, route => {
        blocked.push(route.request().url());
        return route.abort();
      });
      if (chunk !== 'sceneSnapshotWrite') {
        await page.evaluate(() => history.replaceState(history.state, '', '/?perfTrace=1'));
      }
      await openFixture(page, fixture);
      await expect.poll(() => blocked.length, { timeout: LOAD_TIMEOUT_MS }).toBeGreaterThan(0);
      expect(await page.evaluate(() => {
        const state = (globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState();
        return { loadState: state.getActiveModel()?.loadState, error: state.error };
      })).toEqual({ loadState: 'complete', error: null });
      await expect.poll(async () => (await cachedEntries(page)).length, { timeout: LOAD_TIMEOUT_MS }).toBe(1);
    });
  }
});

test('#12980 a missing offline boot chunk preserves the open viewer', async ({ page }) => {
  test.skip(!existsSync(WARM_UP_FIXTURE), `${WARM_UP_FIXTURE} missing — run \`pnpm fixtures\``);
  let failImport!: () => void;
  const held = new Promise<void>(resolve => { failImport = resolve; });
  const pathname = lazyChunkPath('src/lib/offline-opfs-boot.ts');
  await page.route(url => url.pathname === pathname, async route => {
    await held;
    await route.fulfill({ status: 404 });
  });

  try {
    await page.goto('/?perfTrace=1&sw=0', { waitUntil: 'domcontentloaded' });
    await openFixture(page, WARM_UP_FIXTURE);
    const originalDocument = await page.evaluate(() => performance.timeOrigin);
    const skipped = page.waitForEvent('console', { predicate: msg => msg.text().startsWith('[offline-opfs-boot] skipped:') });
    failImport();
    await skipped;
    const current = await page.evaluate(async () => {
      // Give the preload recovery listener its deferred task, if it ran.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      return {
        document: performance.timeOrigin,
        reloadAttempt: sessionStorage.getItem('ifclite:chunk-skew-reload-ts'),
      };
    });
    expect(current).toEqual({ document: originalDocument, reloadAttempt: null });
  } finally {
    failImport();
  }
});

test('#12980 viewport prewarming leaves welcome-screen arrow keys available', async ({ page }) => {
  test.skip(!existsSync(join(process.cwd(), WARM_UP_FIXTURE)), 'Warmup IFC missing — run pnpm fixtures');
  await page.goto('/?perfTrace=1&perf.opfsCache=0');
  await page.waitForFunction(() => {
    const state = (globalThis as Record<string, any>).__ifc_lite_viewer_store__?.getState();
    return !!state?.cameraCallbacks?.getViewpoint?.();
  }, null, { timeout: LOAD_TIMEOUT_MS });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const arrowIsHandled = () => page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
    window.dispatchEvent(event);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown' }));
    return event.defaultPrevented;
  });
  expect(await arrowIsHandled()).toBe(false);
  await openFixture(page, WARM_UP_FIXTURE);
  await expect.poll(arrowIsHandled, { timeout: LOAD_TIMEOUT_MS }).toBe(true);
});

test('#12980 opening a file retries a failed welcome-screen viewport', async ({ page }) => {
  test.skip(!existsSync(join(process.cwd(), WARM_UP_FIXTURE)), 'Warmup IFC missing — run pnpm fixtures');
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    let first = true;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
      if (kind === 'webgpu' && first) {
        first = false;
        return null;
      }
      return Reflect.apply(getContext, this, [kind, ...args]);
    };
  });
  const failed = page.waitForEvent('console', {
    predicate: msg => msg.text().includes('[Viewport] Renderer init failed: Failed to get WebGPU context'),
    timeout: LOAD_TIMEOUT_MS,
  });
  await page.goto('/?perfTrace=1&perf.opfsCache=0');
  await failed;
  await openFixture(page, WARM_UP_FIXTURE);
  await expect.poll(() => page.evaluate(() => {
    const frame = (globalThis as Record<string, any>).__ifc_lite_render_frame__?.();
    return frame?.batchesDrawn ?? 0;
  }), { timeout: LOAD_TIMEOUT_MS }).toBeGreaterThan(0);
});

for (const scenario of ['after', 'during', 'active', 'destroyed']) test(
  scenario === 'active' ? '#12980 closing the last model retires a renderer that failed while active'
    : scenario === 'destroyed' ? '#12980 a destroyed welcome device waits for a model before requesting another GPU'
    : `#12980 opening a file ${scenario} failed prewarm recovery recreates the viewport`, async ({ page }) => {
  test.skip(!existsSync(join(process.cwd(), WARM_UP_FIXTURE)), 'Warmup IFC missing — run pnpm fixtures');
  await page.addInitScript((reason) => {
    const adapter = (globalThis as { GPUAdapter?: {
      prototype: { requestDevice(...args: unknown[]): Promise<{ destroy(): void }> };
    } }).GPUAdapter;
    if (!adapter) throw new Error('WebGPU adapter is unavailable');
    const nativeRequest = adapter.prototype.requestDevice;
    let first = true;
    let lostCanvas: Element | null = null;
    const finishRecovery = new Promise<void>(resolve => {
      window.addEventListener('test-finish-prewarm-recovery', () => resolve(), { once: true });
    });
    let calls = 0;
    adapter.prototype.requestDevice = async function (this: unknown, ...args: unknown[]) {
      document.documentElement.dataset.requestDeviceCalls = String(++calls);
      if (lostCanvas?.isConnected) {
        document.documentElement.dataset.prewarmRecoveryStarted = 'true';
        await finishRecovery;
        throw new DOMException('Fixture rejected a recovery device', 'OperationError');
      }
      const device = await nativeRequest.apply(this, args);
      if (first) {
        first = false;
        const lost = new Promise<{ reason: string; message: string }>((resolveLoss) => {
          window.addEventListener('test-lose-prewarm-device', () => {
            lostCanvas = document.querySelector('canvas[data-viewport="main"]');
            document.documentElement.dataset.requestDeviceCallsAtLoss = String(calls);
            device.destroy();
            resolveLoss({ reason, message: 'Fixture lost the prewarm device' });
          }, { once: true });
        });
        Object.defineProperty(device, 'lost', { value: lost });
      }
      return device;
    };
  }, scenario === 'destroyed' || scenario === 'active' ? 'destroyed' : 'unknown');
  await page.goto('/?perfTrace=1&perf.opfsCache=0');
  await page.waitForFunction(() => {
    const store = (globalThis as Record<string, any>).__ifc_lite_viewer_store__;
    return !!store?.getState().cameraCallbacks?.getViewpoint?.();
  }, null, { timeout: LOAD_TIMEOUT_MS });
  const canvas = page.locator('canvas[data-viewport="main"]');
  await expect(canvas).toHaveCount(1);
  const originalCanvas = await canvas.elementHandle();
  if (scenario === 'active') await openFixture(page, WARM_UP_FIXTURE);
  await page.evaluate(() => window.dispatchEvent(new Event('test-lose-prewarm-device')));
  if (scenario === 'destroyed') {
    await expect(canvas).toHaveCount(0);
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-request-device-calls',
      (await html.getAttribute('data-request-device-calls-at-loss')) ?? '');
  } else {
    await expect(page.locator('html')).toHaveAttribute('data-prewarm-recovery-started', 'true');
  }
  if (scenario === 'during') {
    await page.locator('#file-input-open').setInputFiles(resolve(process.cwd(), WARM_UP_FIXTURE));
    await expect(canvas).toBeVisible();
  }
  await page.evaluate(() => window.dispatchEvent(new Event('test-finish-prewarm-recovery')));
  if (scenario === 'active') {
    await expect(page.getByText(/The 3D view could not recover automatically/)).toBeVisible();
    expect(await originalCanvas.evaluate(element => element.isConnected)).toBe(true);
    await page.evaluate(() => {
      const state = (globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState();
      state.removeModel(state.activeModelId);
    });
  }
  await page.waitForFunction(old => !old.isConnected, originalCanvas, { timeout: 10_000 });
  await originalCanvas.dispose();
  if (scenario !== 'during') await openFixture(page, WARM_UP_FIXTURE);
  await expect(canvas).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const globals = globalThis as Record<string, any>;
    const model = globals.__ifc_lite_viewer_store__?.getState().getActiveModel();
    return model?.loadState === 'complete' ? globals.__ifc_lite_render_frame__?.()?.batchesDrawn ?? 0 : 0;
  }), { timeout: LOAD_TIMEOUT_MS }).toBeGreaterThan(0);
});


test('#12980 Frame Building excludes the authored site after an offline OPFS reopen', async ({ context }) => {
  test.skip(!existsSync(join(process.cwd(), WARM_UP_FIXTURE)), 'Authored IFC missing — run pnpm fixtures');
  const moveCamera = async (page: Page, command: 'fitAll' | 'frameBuildingExtent') => {
    await page.evaluate(name => (globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState().cameraCallbacks[name](), command);
    await page.waitForFunction(() => !(globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState().cameraCallbacks.isCameraTweening());
    return page.evaluate(() => {
      const { x, y, z } = (globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState().cameraCallbacks.getViewpoint().target;
      return [x, y, z] as [number, number, number];
    });
  };
  const cold = await admittedPage(context);
  await cold.evaluate(() => history.replaceState(history.state, '', '/?perfTrace=1'));
  await openFixture(cold, WARM_UP_FIXTURE);
  await cold.waitForFunction(() => (globalThis as Record<string, any>).__IFC_LITE_LOAD_TRACE__.latest().spans.some(
    (span: { name: string; attrs?: { storage?: string; outcome?: string } }) =>
      span.name === 'cache.writeSceneSnapshot' && span.attrs?.storage === 'opfs' && span.attrs.outcome === 'written'),
  null, { timeout: LOAD_TIMEOUT_MS });
  const all = await moveCamera(cold, 'fitAll');
  const building = await moveCamera(cold, 'frameBuildingExtent');
  expect(Math.hypot(...building.map((value, axis) => value - all[axis]))).toBeGreaterThan(0.01);
  await cold.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: LOAD_TIMEOUT_MS });
  const reopenAssets = ['src/lib/offline-opfs-boot.ts', 'src/hooks/opfsReopen.ts'].map(lazyChunkPath);
  const cached = await cold.evaluate(paths => Promise.all(paths.map(async path => Boolean(await caches.match(path)))), reopenAssets);
  expect(cached, 'the installed service worker precached the hashed reopen modules').toEqual([true, true]);
  await cold.close();

  await context.setOffline(true);
  const warm = await context.newPage();
  try {
    await warm.goto('/');
    expect(await warm.evaluate(() => crossOriginIsolated)).toBe(true);
    const featureCount = await warm.evaluate(async () => {
      const response = await fetch('/features.json');
      if (!response.ok) throw new Error(`Offline feature catalogue returned ${response.status}`);
      return (await response.json()).features.length as number;
    });
    expect(featureCount).toBeGreaterThan(0);
    const reopenedFromOpfs = warm.waitForEvent('console', {
      predicate: message => message.text().startsWith('[OPFS Cache] INSTANT REOPEN '),
      timeout: LOAD_TIMEOUT_MS,
    });
    await Promise.all([
      reopenedFromOpfs,
      warm.locator('#file-input-open').setInputFiles(resolve(process.cwd(), WARM_UP_FIXTURE)),
    ]);
    await warm.waitForFunction(() => {
      const globals = globalThis as Record<string, any>;
      const state = globals.__ifc_lite_viewer_store__?.getState();
      const model = state?.getActiveModel();
      return state?.loading === false && model?.loadState === 'complete' && model.cacheState === 'hit'
        && Boolean(model.ifcDataStore) && model.geometryResult?.meshes.length === 0
        && (globals.__ifc_lite_render_frame__?.()?.batchesDrawn ?? 0) > 0;
    }, null, { timeout: LOAD_TIMEOUT_MS });
    const reopened = await moveCamera(warm, 'frameBuildingExtent');
    for (let axis = 0; axis < building.length; axis++) expect(reopened[axis]).toBeCloseTo(building[axis], 2);
  } finally {
    await warm.close();
    await context.setOffline(false);
  }
});

test('#12980 clears pending cache state after a sub-threshold World View IFC is refused by OPFS', async ({ context }) => {
  test.skip(!existsSync(join(process.cwd(), WORLD_VIEW_FIXTURE)) || !existsSync(join(process.cwd(), WARM_UP_FIXTURE)),
    'World View IFC fixtures missing — run pnpm fixtures');
  expect(statSync(WORLD_VIEW_FIXTURE).size).toBeLessThan(10 * 1024 * 1024);
  const page = await admittedPage(context);
  await page.evaluate(() => history.replaceState(history.state, '', '/?perfTrace=1'));
  await openFixture(page, WORLD_VIEW_FIXTURE);
  await expect.poll(() => page.evaluate(() => {
    const globals = globalThis as Record<string, any>;
    const model = globals.__ifc_lite_viewer_store__.getState().getActiveModel();
    const load = globals.__IFC_LITE_LOAD_TRACE__.latest();
    const refused = load.spans.some((span: { name: string; attrs?: { outcome?: string; reason?: string } }) =>
      span.name === 'cache.writeSceneSnapshot' && span.attrs?.outcome === 'refused' && span.attrs.reason === 'world-view-needs-meshes');
    const idbWrite = load.spans.some((span: { name: string }) => span.name === 'cache.write');
    return { loadState: model?.loadState, cacheState: model?.cacheState, tier: load.attrs.cacheTier, refused, idbWrite };
  }), { timeout: LOAD_TIMEOUT_MS }).toEqual({ loadState: 'complete', cacheState: 'none', tier: 'none', refused: true, idbWrite: false });
  await page.close();
});

test('#12980 a cached georeferenced IFC renders in World View', async ({ context }) => {
  const authored = WORLD_VIEW_FIXTURE;
  test.skip(!existsSync(join(process.cwd(), authored)) || !existsSync(join(process.cwd(), WARM_UP_FIXTURE)),
    'World View IFC fixtures missing — run pnpm fixtures');
  const temporary = mkdtempSync(join(tmpdir(), 'cached-world-view-'));
  try {
    const file = join(temporary, 'kleine-Wohnung-R22.ifc');
    // Bring the authored Revit file just above the 10 MiB IndexedDB
    // threshold without touching its STEP records or the corpus fixture.
    const bytes = readFileSync(join(process.cwd(), authored));
    writeFileSync(file, Buffer.concat([bytes, Buffer.alloc(512 * 1024, 0x20)]));
    const cold = await admittedPage(context);
    await cold.evaluate(() => history.replaceState(history.state, '', '/?perfTrace=1'));
    await openFixture(cold, file);
    await expect.poll(async () => (await cachedEntries(cold)).length, { timeout: LOAD_TIMEOUT_MS }).toBe(1);
    await cold.close();

    const warm = await context.newPage();
    await warm.goto('/?perfTrace=1');
    await openFixture(warm, file);
    const path = await warm.evaluate(() => {
      const attrs = (globalThis as Record<string, any>).__IFC_LITE_LOAD_TRACE__.latest().attrs;
      return { path: attrs.loadPath, tier: attrs.cacheTier };
    });
    expect(path.path).toBe('cache');
    expect(path.tier).not.toBe('opfs');
    await warm.waitForFunction(() =>
      (globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState().cesiumAvailable,
    null, { timeout: LOAD_TIMEOUT_MS });
    await warm.evaluate(() => (globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState().setCesiumEnabled(true));
    // This flag is set only after the real Cesium primitive reaches readiness
    // and completes a post-render frame in swapCesiumModel.
    await warm.waitForFunction(() =>
      (globalThis as Record<string, any>).__ifc_lite_viewer_store__.getState().cesiumGlbLoaded,
    null, { timeout: LOAD_TIMEOUT_MS });
    await expect(warm.locator('.cesium-widget canvas')).toBeVisible();
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
