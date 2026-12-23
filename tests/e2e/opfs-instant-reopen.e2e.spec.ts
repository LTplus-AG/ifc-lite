/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// OPFS snapshot parity, offline reload, and invalidation when the IFC bytes change.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const FZK_FIXTURE = 'tests/models/ara3d/AC20-FZK-Haus.ifc';
const FZK_PROPERTY_ENTITY = 14502; // IfcStair Wendeltreppe with Pset_StairCommon.
const COMPACT_FIXTURE = 'tests/models/ara3d/C20-Institute-Var-2.ifc';
const LOAD_TIMEOUT_MS = 180_000;

interface E2EStoreState {
  loading: boolean;
  geometryStreamingActive: boolean;
  selectedEntityId: number | null;
  typeVisibility: { ifcAnnotations: boolean; ifcGrid: boolean };
  toggleTypeVisibility(type: 'ifcAnnotations' | 'ifcGrid'): void;
  activeModelId: string | null;
  ifcDataStore: {
    entities: { count: number; getTypeName(id: number): string };
    spatialHierarchy?: { storeyElevations: Map<number, number>; byStorey: Map<number, number[]> };
    getProperties(id: number): unknown[];
  } | null;
  models: Map<string, { id: string; visible: boolean; idOffset: number; geometryRestorePending?: boolean }>;
  resolveGlobalIdFromModels(globalId: number): { modelId: string; expressId: number } | null;
  setModelVisibility(modelId: string, visible: boolean): void;
  clearAllModels(): void;
  setSelectedEntityId(id: number | null): void;
}

interface E2EWindow {
  __ifc_lite_viewer_store__?: { getState(): E2EStoreState };
  __IFC_LITE_LOAD_TRACE__?: {
    latest(): {
      loadId: string;
      start: number;
      end: number | null;
      attrs?: { loadPath?: string; cacheTier?: string };
      spans: Array<{ name: string; end: number | null; attrs?: Record<string, unknown> }>;
    } | undefined;
  };
  __ifc_lite_render_frame__?: () => { timestamp: number; batchesDrawn: number; instancedDrawn: number } | undefined;
  __ifc_lite_compact_stats__?: () => { pages: number; decoded: { meshes: number } } | null;
  __ifc_lite_render_stats__?: () => { gpu: { meshes: number } };
  __e2e_finalize_hold__?: { held(): number; release(): number };
  /** The ids the uploaded batches highlight, and when the renderer wrote them. */
  __e2e_batch_highlight__?: { ids: number[]; writtenAt: number };
  __e2e_finalize_after_click__?: () => string;
}

async function openAndWaitComplete(page: Page, filePath: string, { hideSymbolic = false } = {}): Promise<void> {
  await page.waitForFunction(() => Boolean((globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__), null, { timeout: LOAD_TIMEOUT_MS });
  if (hideSymbolic) await page.evaluate(() => {
    const state = (globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__!.getState();
    for (const type of ['ifcAnnotations', 'ifcGrid'] as const) {
      if (state.typeVisibility[type]) state.toggleTypeVisibility(type);
    }
  });
  const prev = await page.evaluate(() => (globalThis as unknown as E2EWindow).__IFC_LITE_LOAD_TRACE__?.latest()?.loadId ?? null);
  await page.locator('#file-input-open').setInputFiles(filePath);
  await page.waitForFunction((previous) => {
    const g = globalThis as unknown as E2EWindow;
    const load = g.__IFC_LITE_LOAD_TRACE__?.latest();
    const s = g.__ifc_lite_viewer_store__?.getState();
    const pending = [...(s?.models?.values() ?? [])].some((m) => m.geometryRestorePending);
    const frame = g.__ifc_lite_render_frame__?.();
    return Boolean(load && load.loadId !== previous && load.end !== null && s && !s.loading && !s.geometryStreamingActive && !pending && s.ifcDataStore && frame && frame.timestamp >= load.start
      && (frame.batchesDrawn + frame.instancedDrawn > 0));
  }, prev, { timeout: LOAD_TIMEOUT_MS, polling: 100 });
}

function modelDraws(page: Page): Promise<number> {
  return page.evaluate(() => {
    const frame = (globalThis as unknown as E2EWindow).__ifc_lite_render_frame__?.();
    return frame ? frame.batchesDrawn + frame.instancedDrawn : -1;
  });
}

async function observeFileIdentity(page: Page) {
  const input = page.locator('#file-input-open');
  await input.evaluate(element => {
    if (!(element instanceof HTMLInputElement)) throw new Error('Missing IFC file input');
    element.addEventListener('change', () => {
      const file = element.files?.[0];
      if (file) element.dataset.fixtureIdentity = JSON.stringify([file.name, file.size, file.lastModified]);
    }, { capture: true, once: true });
  });
  return () => input.getAttribute('data-fixture-identity');
}

async function waitForOpfsWrite(page: Page): Promise<Record<string, unknown> | undefined> {
  await page.waitForFunction(() => {
    const load = (globalThis as unknown as E2EWindow).__IFC_LITE_LOAD_TRACE__?.latest();
    return Boolean(load?.spans.some((s) => s.name === 'cache.writeSceneSnapshot' && s.end !== null));
  }, null, { timeout: LOAD_TIMEOUT_MS, polling: 200 });
  return page.evaluate(() => (globalThis as unknown as E2EWindow).__IFC_LITE_LOAD_TRACE__?.latest()
    ?.spans.find((s) => s.name === 'cache.writeSceneSnapshot')?.attrs);
}

/**
 * Hold the scene's finalize once its last upload is done, until `finalizeAfterClick` releases it. The app starts it from
 * a zero-delay timer; only that timer is kept back, and one the app cancels meanwhile never runs. Also notes what the
 * renderer writes to its `entity-highlight` buffer. Call before `goto`: with `perfTrace` the renderer wraps its queue's
 * own `writeBuffer` when it starts, so a later change to the prototype would see nothing.
 */
async function holdFinalize(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const nativeSet = window.setTimeout, nativeClear = window.clearTimeout;
    const held = new Map<unknown, () => void>();
    let released = false;
    const holdingSet = (callback: TimerHandler, delay?: number, ...args: unknown[]): number => {
      if (released || delay || typeof callback !== 'function' || !String(callback).includes('starting finalize')) return nativeSet(callback, delay, ...args);
      const id = nativeSet(() => { /* reserves an id the app can cancel */ }, 0);
      held.set(id, () => callback(...args));
      return id;
    };
    const holdingClear = (id?: number): void => { held.delete(id); nativeClear(id); };
    Object.assign(globalThis, { setTimeout: holdingSet, clearTimeout: holdingClear });
    (globalThis as unknown as E2EWindow).__e2e_finalize_hold__ = {
      held: () => held.size,
      release: () => { released = true; const runs = [...held.values()]; held.clear(); for (const run of runs) run(); return runs.length; },
    };
    const nativeWriteBuffer = GPUQueue.prototype.writeBuffer;
    GPUQueue.prototype.writeBuffer = function (this: GPUQueue, ...args: Parameters<GPUQueue['writeBuffer']>) {
      nativeWriteBuffer.apply(this, args);
      const [buffer, , image] = args; // [count, ids...]
      if (buffer.label === 'entity-highlight' && image instanceof Uint32Array) {
        (globalThis as unknown as E2EWindow).__e2e_batch_highlight__ = { ids: [...image.subarray(1, 1 + image[0])], writtenAt: performance.now() };
      }
    };
  });
}

/**
 * Click after the last upload and let the finalize start while the mesh copies the click left are in the scene: they must
 * not cost the load its saved scene (#14580). The finalize is released once, at the first of these:
 * - A pick on a small model copies the meshes before it reads its result back with `mapAsync`, and most copies are freed
 *   once it is done. The poll below can see them while the pick still waits for its pipelines. If it comes too late, the
 *   page has looked in that `mapAsync` call, armed before the click, and released before the pick could go on.
 * - A pick on a larger model copies nothing. The highlight of the element it selected may, in a later frame, and then
 *   keeps its copies while the element stays selected, so the poll finds them.
 * - The highlight needs no copies if the uploaded batches can draw the element, which depends on how much was uploaded
 *   before the click. The poll then waits until the batch highlight was prepared (the renderer wrote the element's id to
 *   its `entity-highlight` buffer) and a frame was submitted afterwards. That is no proof that the frame shows it.
 *   With no copies this test cannot catch #14580: scene-snapshot-compact.test.ts does in every run.
 */
async function finalizeAfterClick(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as E2EWindow).__e2e_finalize_hold__!.held()),
    { timeout: LOAD_TIMEOUT_MS, message: '#14580 the finalize waits for the click' }).toBe(1);
  const box = await page.locator('canvas[data-viewport="main"]').boundingBox();
  if (!box) throw new Error('Render canvas missing');
  const bytesBefore = await page.evaluate(() => {
    const g = globalThis as unknown as E2EWindow;
    const copyBytes = () => g.__ifc_lite_render_stats__!().gpu.meshes;
    const selected = () => g.__ifc_lite_viewer_store__!.getState().selectedEntityId;
    const nativeMapAsync = GPUBuffer.prototype.mapAsync;
    let readBacks = 0;
    let reason: string | null = null;
    let released = false;
    const release = (why: string): void => {
      reason = why;
      GPUBuffer.prototype.mapAsync = nativeMapAsync;
      queueMicrotask(() => { // after the step that found the reason, before a read-back's result can arrive
        released = g.__e2e_finalize_hold__!.release() === 1;
      });
    };
    const releaseOnCopies = (seen: string): void => {
      const bytes = reason === null ? copyBytes() : 0;
      if (bytes > 0) release(`${bytes} bytes of mesh copies, seen ${seen}`);
    };
    const releaseOnBatchHighlight = (): void => {
      const id = selected(), highlight = g.__e2e_batch_highlight__;
      if (reason !== null || id === null || !highlight?.ids.includes(id)) return;
      const frame = g.__ifc_lite_render_frame__!();
      if (frame && frame.timestamp >= highlight.writtenAt) release('no mesh copies, the batches drew the highlight');
    };
    GPUBuffer.prototype.mapAsync = function (this: GPUBuffer, ...args: Parameters<GPUBuffer['mapAsync']>) {
      const result = nativeMapAsync.apply(this, args);
      readBacks++;
      releaseOnCopies('at a read-back');
      return result;
    };
    g.__e2e_finalize_after_click__ = () => {
      releaseOnCopies('by the poll');
      releaseOnBatchHighlight();
      return released ? `finalize released: ${reason}`
        : reason !== null ? `finalize never released, although the click left ${reason}`
          : `the click left no mesh copies and no highlight drawn from the batches (${readBacks} GPU read-backs, selected ${selected()}, `
            + `batches highlight ${g.__e2e_batch_highlight__?.ids.join(', ') || 'nothing'})`;
    };
    return copyBytes();
  });
  expect(bytesBefore, '#14580 no mesh copies before the click').toBe(0);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const outcome = () => page.evaluate(() => (globalThis as unknown as E2EWindow).__e2e_finalize_after_click__!());
  await expect.poll(outcome, { timeout: 30_000, message: '#14580 the click lets the finalize run' }).toMatch(/^finalize released: /);
  console.log(`#14580 ${await outcome()}`); // which of the three it was: that depends on how fast the machine uploads
}

/**
 * Open a file only once the renderer has started; a slow start is a separate matter from what these tests check. The
 * viewer keeps no scene of a cold load that ends before it (`not-armed`, `not-streamed`, #14598), and a reopen waits
 * three seconds for it, then loads the file from scratch.
 */
async function waitForRenderer(page: Page): Promise<void> {
  await page.waitForFunction(() => typeof (globalThis as unknown as E2EWindow).__ifc_lite_render_frame__ === 'function', null, { timeout: LOAD_TIMEOUT_MS });
}

/** Call once the scene has settled (written or adopted): the finalize's last camera fit voids a pick in flight. */
async function pickOnCanvas(page: Page, preferred?: [number, number]): Promise<{ fraction: [number, number]; expressId: number }> {
  const canvas = page.locator('canvas[data-viewport="main"]');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Render canvas missing');
  const probes: Array<[number, number]> = preferred ? [preferred] : [[0.5, 0.5], [0.5, 0.55], [0.45, 0.55], [0.55, 0.45], [0.5, 0.4]];
  for (const [fx, fy] of probes) {
    await page.evaluate(() => (globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__!.getState().setSelectedEntityId(null));
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    const hit = await expect.poll(
      () => page.evaluate(() => {
        const s = (globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__!.getState();
        if (s.selectedEntityId === null) return null;
        return s.resolveGlobalIdFromModels(s.selectedEntityId)?.expressId ?? s.selectedEntityId;
      }),
      { timeout: 15_000 },
    ).not.toBeNull().then(
      () => page.evaluate(() => {
        const s = (globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__!.getState();
        return s.resolveGlobalIdFromModels(s.selectedEntityId!)?.expressId ?? s.selectedEntityId!;
      }),
      () => null,
    );
    if (typeof hit === 'number' && Number.isInteger(hit) && hit > 0) return { fraction: [fx, fy], expressId: hit };
  }
  throw new Error('Pick probe did not select any entity on canvas');
}

async function readDigest(page: Page, sampleExpressId?: number) {
  return page.evaluate((eid) => {
    const g = globalThis as unknown as E2EWindow;
    const load = g.__IFC_LITE_LOAD_TRACE__?.latest();
    const ds = g.__ifc_lite_viewer_store__!.getState().ifcDataStore!;
    const storeys = [...(ds.spatialHierarchy?.storeyElevations.entries() ?? [])].sort((a, b) => a[0] - b[0]);
    const props = eid !== undefined ? ds.getProperties(eid) : undefined;
    return {
      loadPath: load?.attrs?.loadPath ?? null,
      cacheTier: load?.attrs?.cacheTier ?? null,
      spans: [...new Set(load?.spans.map((s) => s.name) ?? [])],
      entityCount: ds.entities?.count,
      storeys,
      props,
      sampleType: eid === undefined ? null : ds.entities.getTypeName(eid),
      compact: g.__ifc_lite_compact_stats__?.() ?? null,
    };
  }, sampleExpressId);
}

test.describe('OPFS instant reopen and offline app shell', () => {
  test('cold open caches in OPFS, warm & offline reopens skip parse with full parity, and edits invalidate', async ({ context }) => {
    test.skip(!existsSync(join(process.cwd(), FZK_FIXTURE)), `${FZK_FIXTURE} missing — run \`pnpm fixtures\``);
    const tempDir = mkdtempSync(join(tmpdir(), 'opfs-reopen-e2e-'));
    const tempIfc = join(tempDir, 'AC20-FZK-Haus-e2e.ifc');
    try {
      const originalBytes = readFileSync(join(process.cwd(), FZK_FIXTURE));
      writeFileSync(tempIfc, originalBytes);
      // Use a whole-second stamp so restoring it is exact on disk and in File.
      const stamp = new Date('2025-01-01T00:00:00Z');
      utimesSync(tempIfc, stamp, stamp);

      // 1. Cold open + OPFS write
      const coldPage = await context.newPage();
      await holdFinalize(coldPage);
      await coldPage.goto('/?perfTrace=1');
      await waitForRenderer(coldPage);
      const readColdIdentity = await observeFileIdentity(coldPage);
      await openAndWaitComplete(coldPage, tempIfc);
      const coldIdentity = await readColdIdentity();
      expect(coldIdentity).toBe(JSON.stringify(['AC20-FZK-Haus-e2e.ifc', originalBytes.length, stamp.getTime()]));
      await finalizeAfterClick(coldPage);
      const writeAttrs = await waitForOpfsWrite(coldPage);
      expect(writeAttrs).toMatchObject({ outcome: 'written', storage: 'opfs' });
      const coldPick = await pickOnCanvas(coldPage);
      const coldDigest = await readDigest(coldPage, FZK_PROPERTY_ENTITY);
      expect(coldDigest.entityCount, '#12981 cold entity index is populated').toBeGreaterThan(0);
      expect(coldDigest.storeys.length).toBeGreaterThan(0);
      expect(coldDigest.props).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Pset_StairCommon' })]));
      expect(coldDigest.loadPath).toBe('wasm');

      // The online warm page lets the controlling worker cache optional diagnostics.
      await coldPage.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: LOAD_TIMEOUT_MS });
      await coldPage.close();

      // 2. Online warm reopen from OPFS (zero WASM parse)
      const warmPage = await context.newPage();
      await warmPage.goto('/?perfTrace=1');
      await waitForRenderer(warmPage);
      await openAndWaitComplete(warmPage, tempIfc);
      const warmPick = await pickOnCanvas(warmPage, coldPick.fraction);
      const warmDigest = await readDigest(warmPage, FZK_PROPERTY_ENTITY);
      expect(warmDigest.loadPath).toBe('cache');
      expect(warmDigest.cacheTier).toBe('opfs');
      expect(warmDigest.spans).toContain('scene.snapshotAdopted');
      expect(warmDigest.spans).not.toContain('scene.finalize');
      expect(warmDigest.spans).not.toContain('geometry.pool');
      expect(warmDigest.entityCount).toBe(coldDigest.entityCount);
      expect(warmDigest.storeys).toEqual(coldDigest.storeys);
      expect(warmDigest.props).toEqual(coldDigest.props);
      expect(warmPick.expressId).toBe(coldPick.expressId);

      // Verify hide, unhide, and clearAllModels lifecycle on committed OPFS snapshot
      await warmPage.evaluate(() => {
        const s = (globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__!.getState();
        if (s.activeModelId) s.setModelVisibility(s.activeModelId, false);
      });
      await expect.poll(() => modelDraws(warmPage), { timeout: 10_000, message: '#12981 hide removes flat and instanced draws' }).toBe(0);
      await warmPage.evaluate(() => {
        const s = (globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__!.getState();
        if (s.activeModelId) s.setModelVisibility(s.activeModelId, true);
      });
      await expect.poll(() => modelDraws(warmPage), { timeout: 10_000 }).toBeGreaterThan(0);

      // 3. Offline reload via Service Worker + OPFS reopen with crossOriginIsolated preserved
      await context.setOffline(true);
      await warmPage.reload({ waitUntil: 'domcontentloaded' });
      expect(await warmPage.evaluate(() => window.crossOriginIsolated)).toBe(true);
      await waitForRenderer(warmPage);
      await openAndWaitComplete(warmPage, tempIfc);
      const offlinePick = await pickOnCanvas(warmPage, coldPick.fraction);
      const offlineDigest = await readDigest(warmPage, FZK_PROPERTY_ENTITY);
      expect(offlineDigest.loadPath).toBe('cache');
      expect(offlineDigest.cacheTier).toBe('opfs');
      expect(offlineDigest.spans, '#12981 offline reopen adopts the GPU snapshot').toContain('scene.snapshotAdopted');
      expect(offlineDigest.spans).not.toContain('scene.finalize');
      expect(offlineDigest.entityCount).toBe(coldDigest.entityCount);
      expect(offlineDigest.storeys).toEqual(coldDigest.storeys);
      expect(offlineDigest.props).toEqual(coldDigest.props);
      expect(offlinePick.expressId).toBe(coldPick.expressId);
      await warmPage.evaluate(() => (globalThis as unknown as E2EWindow).__ifc_lite_viewer_store__!.getState().clearAllModels());
      await expect.poll(() => modelDraws(warmPage), { timeout: 10_000, message: '#12981 clearAllModels removes flat and instanced draws' }).toBe(0);
      await context.setOffline(false);
      await warmPage.close();

      // 4. Change only header bytes and verify a fresh parse with the same file identity.
      const headerOffset = originalBytes.indexOf('FZK-Haus');
      expect(headerOffset).toBeGreaterThanOrEqual(0);
      expect(headerOffset + 'FZK-Haus'.length).toBeLessThanOrEqual(4096);
      const modified = Buffer.from(originalBytes);
      modified.write('FZK-Edit', headerOffset, 'ascii');
      expect(modified.equals(originalBytes)).toBe(false);
      writeFileSync(tempIfc, modified);
      utimesSync(tempIfc, stamp, stamp);
      expect(statSync(tempIfc)).toMatchObject({ atime: stamp, mtime: stamp, size: originalBytes.length });
      const editedPage = await context.newPage();
      await editedPage.goto('/?perfTrace=1');
      const readEditedIdentity = await observeFileIdentity(editedPage);
      await openAndWaitComplete(editedPage, tempIfc);
      expect(await readEditedIdentity()).toBe(coldIdentity);
      const editedDigest = await readDigest(editedPage);
      expect(editedDigest.loadPath).toBe('wasm');
      await editedPage.close();
    } finally {
      await context.setOffline(false).catch(() => { /* swallow-ok: restore network state */ });
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('compact-paged model reopens from OPFS with compact pages intact and zero f32 decodes', async ({ context }) => {
    test.skip(!existsSync(join(process.cwd(), COMPACT_FIXTURE)), `${COMPACT_FIXTURE} missing — run \`pnpm fixtures\``);
    const fixturePath = join(process.cwd(), COMPACT_FIXTURE);

    const coldPage = await context.newPage();
    await holdFinalize(coldPage);
    await coldPage.goto('/?perfTrace=1');
    await waitForRenderer(coldPage);
    await openAndWaitComplete(coldPage, fixturePath, { hideSymbolic: true }); // annotations overlay the centre
    await finalizeAfterClick(coldPage);
    const writeAttrs = await waitForOpfsWrite(coldPage);
    expect(writeAttrs).toMatchObject({ outcome: 'written', storage: 'opfs' });
    const coldPick = await pickOnCanvas(coldPage); // the compact roof mesh
    const coldDigest = await readDigest(coldPage, coldPick.expressId);
    expect(coldDigest.entityCount, '#12981 cold entity index is populated').toBeGreaterThan(0);
    expect(coldDigest.sampleType).toBe('IfcSlab');
    expect(coldDigest.compact?.pages).toBeGreaterThan(0);
    await coldPage.close();

    const warmPage = await context.newPage();
    await warmPage.goto('/?perfTrace=1');
    await waitForRenderer(warmPage);
    await openAndWaitComplete(warmPage, fixturePath, { hideSymbolic: true });
    const warmPick = await pickOnCanvas(warmPage, coldPick.fraction);
    const warmDigest = await readDigest(warmPage);
    expect(warmDigest.loadPath).toBe('cache');
    expect(warmDigest.cacheTier).toBe('opfs');
    expect(warmDigest.spans).toContain('scene.snapshotAdopted');
    expect(warmDigest.spans).not.toContain('scene.finalize');
    expect(warmDigest.compact?.pages).toBeGreaterThan(0);
    expect(warmDigest.compact?.decoded?.meshes).toBe(0);
    expect(warmDigest.entityCount).toBe(coldDigest.entityCount);
    expect(warmPick.expressId).toBe(coldPick.expressId);
    await warmPage.close();
  });
});
