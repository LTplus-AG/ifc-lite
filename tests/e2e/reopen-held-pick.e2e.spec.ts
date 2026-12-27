/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const FIXTURE = 'tests/models/ara3d/C20-Institute-Var-2.ifc';
const WARMUP = 'tests/models/ara3d/AC20-FZK-Haus.ifc';
const deadline = 180_000;
/** Upper limit for one click's pick to be answered. Reaching it fails the test; it never moves on to the next point. */
const PICK_ANSWER_LIMIT_MS = 60_000;
/** How long the page must run freely after the held click with no answer to it: 50 steps of 100 ms. An answered click took up to 2.5 s in CI. */
const HELD_CLICK_STEPS = 50;
type E2EModel = { id: string; geometryRestorePending?: boolean; geometryResult: { meshes: Array<{ expressId: number }> } };
type E2EState = { loading: boolean; geometryStreamingActive: boolean; models: Map<string, E2EModel>; selectedEntityId: number | null; selectedEntityIds: Set<number>; selectionRevision: number; activeModelId: string | null; setSelectedEntityId(id: number | null): void; toGlobalId(modelId: string, expressId: number): number; readSymbolicParseOutcomes?: () => { status: 'complete' | 'refused' } };
type E2EWindow = typeof globalThis & {
  __ifc_lite_geometry_restore_test__?: { holdRelease?: boolean; releaseHeld?: () => void; geometryRestoreBackstopFires?: () => number };
  __ifc_lite_viewer_store__?: { getState(): E2EState };
  __IFC_LITE_LOAD_TRACE__?: { latest(): { end: number | null; spans?: Array<{ name: string; end: number | null; attrs?: { outcome?: string; reason?: string } }> } | undefined };
  __ifc_lite_render_frame__?: () => { timestamp: number } | undefined;
  __ifc_lite_scene_owner__?: (id: number) => { flat: unknown[] | null; instance: boolean; screen: { x: number; y: number } | null };
  __ifc_lite_compact_stats__?: () => { pages: number } | null;
};
/** Compact pages the renderer draws (0 for f32 meshes, or a compact load that fell back to f32). */
const compactPages = (page: Page) => page.evaluate(() => (globalThis as E2EWindow).__ifc_lite_compact_stats__?.()?.pages ?? 0);

/** Clear the selection and return the store's selection counter, which the next click's own answer raises. */
const clearSelection = (page: Page) => page.evaluate(() => {
  const store = (globalThis as E2EWindow).__ifc_lite_viewer_store__!;
  store.getState().setSelectedEntityId(null);
  return store.getState().selectionRevision;
});

/**
 * Wait until the click made after `clearSelection` has been answered, however slow the GPU is. A hit and a miss both
 * write the selection and so raise the counter; a pick still pending, or a discarded one, does not. The first pick of a
 * page also waits for the pick pipelines, so on a slow GPU a fixed wait can end before it, and the next click then
 * replaces it (#14740).
 */
async function clickAnswered(page: Page, revision: number, label: string): Promise<void> {
  await page.waitForFunction((before) => (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState().selectionRevision > before,
    revision, { timeout: PICK_ANSWER_LIMIT_MS, polling: 100 }).catch((error: Error) => {
    if (error.name !== 'TimeoutError') throw error;
    throw new Error(`the click at probe point ${label} got no answer within ${PICK_ANSWER_LIMIT_MS / 1000} s`, { cause: error });
  });
}

async function waitForLoadedFrame(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const g = globalThis as E2EWindow;
    const end = g.__IFC_LITE_LOAD_TRACE__?.latest()?.end;
    const frame = g.__ifc_lite_render_frame__?.();
    return end != null && frame && frame.timestamp > end;
  }, null, { timeout: deadline, polling: 100 });
}

// The fixture is past the small-file tier, so it loads as compact GPU records, and its reopen draws its paged meshes from pages again.
test('#10218 reopen ignores a viewport click until restored geometry can be picked (compact)', async ({ context }) => {
  test.skip(!existsSync(join(process.cwd(), FIXTURE)) || !existsSync(join(process.cwd(), WARMUP)), 'IFC fixtures missing — run `pnpm fixtures`');
  const settled = () => {
    const s = (globalThis as E2EWindow).__ifc_lite_viewer_store__?.getState();
    return Boolean(s && !s.loading && !s.geometryStreamingActive);
  };
  // Cold load (as cold-load-scene-snapshot does): warm-up model first, then the fixture, until its scene snapshot is written.
  const cold = await context.newPage();
  // Listen before startup, then let the warm-up load and quantized admission finish.
  const admitted = cold.waitForEvent('console', {
    predicate: (msg) => msg.text().startsWith('[Viewport] quantized vertices'),
    timeout: deadline,
  });
  await cold.goto('/?perfTrace=1');
  await cold.waitForFunction(() => Boolean((globalThis as E2EWindow).__ifc_lite_viewer_store__));
  await cold.locator('#file-input-open').setInputFiles(join(process.cwd(), WARMUP));
  await cold.waitForFunction(settled, null, { timeout: deadline });
  await admitted;
  await cold.locator('#file-input-open').setInputFiles(join(process.cwd(), FIXTURE));
  await cold.waitForFunction(() => {
    const load = (globalThis as E2EWindow).__IFC_LITE_LOAD_TRACE__?.latest();
    return Boolean(load?.spans?.some((s: { name: string; end: number | null }) => s.name === 'cache.writeSceneSnapshot' && s.end !== null));
  }, null, { timeout: deadline, polling: 250 });
  const snapshot = await cold.evaluate(() => (globalThis as E2EWindow).__IFC_LITE_LOAD_TRACE__?.latest()
    ?.spans?.find((span) => span.name === 'cache.writeSceneSnapshot')?.attrs);
  expect(snapshot, 'the cold load must write the scene that the reopen will adopt').toMatchObject({ outcome: 'written' });
  await waitForLoadedFrame(cold);
  expect(await compactPages(cold), 'the cold load draws compact pages, with no flag').toBeGreaterThan(0);
  // Wait for symbolic overlays to finish uploading on the cold page so the probe below picks a
  // 3D compact mesh point that no 2D IfcAnnotation overlay sits in front of (symbolic overlays
  // parse asynchronously after reopen, independent of the compact geometry restore under test).
  await cold.waitForFunction(() => (globalThis as E2EWindow).__ifc_lite_viewer_store__?.getState().readSymbolicParseOutcomes?.().status === 'complete',
    null, { timeout: deadline, polling: 100 });
  await cold.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  // A point of the canvas that selects a 3D mesh element of the fixture, and that element's express id (offsets differ per page).
  const selectedExpressId = (page: Page) => page.evaluate(() => {
    const s = (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState() as unknown as { selectedEntityId: number | null; activeModelId: string | null; models: Map<string, { idOffset: number }> };
    const offset = s.activeModelId ? s.models.get(s.activeModelId)?.idOffset ?? 0 : 0;
    return s.selectedEntityId === null ? null : s.selectedEntityId - offset;
  });
  const selectedOwnsSceneGeometry = (page: Page) => page.evaluate(() => {
    const g = globalThis as E2EWindow;
    const id = g.__ifc_lite_viewer_store__!.getState().selectedEntityId;
    if (id === null) return false;
    const owner = g.__ifc_lite_scene_owner__?.(id);
    return Boolean(owner && ((owner.flat?.length ?? 0) > 0 || owner.instance));
  });
  const coldCanvas = cold.locator('canvas').first();
  const box = await coldCanvas.boundingBox();
  if (!box) throw new Error('no render canvas');
  let point: { x: number; y: number } | null = null;
  let expected: number | null = null;
  const probed: string[] = [];
  for (const [fx, fy] of [[0.6, 0.5], [0.5, 0.55], [0.5, 0.4], [0.45, 0.6], [0.4, 0.45]] as const) {
    // Cleared first, so what is selected afterwards is this click's own answer; a click that hits nothing leaves it null.
    const revision = await clearSelection(cold);
    await coldCanvas.click({ position: { x: box.width * fx, y: box.height * fy } });
    await clickAnswered(cold, revision, `${fx}, ${fy}`);
    const picked = await selectedExpressId(cold);
    probed.push(`${fx}, ${fy}: ${picked === null ? 'nothing' : `#${picked}`}`);
    if (picked !== null && await selectedOwnsSceneGeometry(cold)) {
      expected = picked;
      point = { x: box.x + box.width * fx, y: box.y + box.height * fy };
      break;
    }
  }
  if (!point || expected === null) throw new Error(`no probe point selects a 3D mesh element of the cold-loaded model (${probed.join('; ')})`);
  await cold.close();

  // Reopen in a fresh page (a primary cache hit that adopts the stored scene), with the restore held until this test releases it.
  // A timed release raced the page: on CI's software GPU the first frame after the reopen blocks it for 2 to 4 s.
  const page = await context.newPage();
  await page.addInitScript(() => {
    (globalThis as E2EWindow).__ifc_lite_geometry_restore_test__ = { holdRelease: true };
  });
  await page.goto('/?perfTrace=1');
  await page.waitForFunction(() => Boolean((globalThis as E2EWindow).__ifc_lite_viewer_store__));
  await page.locator('#file-input-open').setInputFiles(join(process.cwd(), FIXTURE));
  await page.waitForFunction(() => {
    const g = globalThis as E2EWindow;
    const s = g.__ifc_lite_viewer_store__?.getState();
    const names = g.__IFC_LITE_LOAD_TRACE__?.latest()?.spans?.map((span: { name: string }) => span.name) ?? [];
    return Boolean(s?.models && [...s.models.values()].some((m: E2EModel) => m.geometryRestorePending)
      && names.includes('scene.snapshotAdopted'));
  }, null, { timeout: deadline, polling: 50 });

  // Tree-style selection remains usable during restore; the viewport click is ignored.
  // Geometry is not published during the hold (only metadata is): select a known element by id, as the tree does.
  const heldSelection = await page.evaluate((expressId) => {
    const state = (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState();
    const [modelId] = [...state.models][0]!;
    state.setSelectedEntityId(state.toGlobalId(modelId, expressId));
    const after = (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState(); // a set makes a new state object: re-read
    return { id: after.selectedEntityId, ids: [...after.selectedEntityIds], revision: after.selectionRevision };
  }, expected);
  expect(heldSelection.id, 'the tree-style selection took effect during the hold').not.toBeNull();
  expect(await page.evaluate(() => [...(globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState().models.values()].some((m) => m.geometryRestorePending)),
    'the click lands while the geometry restore still holds').toBe(true);
  await page.mouse.click(point.x, point.y);
  // Any answer to the click, a hit or a miss, raises the selection counter, and it can come late: watch before the release.
  // Each step needs a free main thread, so a blocked page does not use up the time.
  const afterHeldClick = await page.evaluate(async ({ revision, steps }) => {
    const read = () => (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState();
    for (let i = 0; i < steps && read().selectionRevision === revision; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const state = read();
    return { selection: { id: state.selectedEntityId, ids: [...state.selectedEntityIds], revision: state.selectionRevision },
      held: [...state.models.values()].some((model) => model.geometryRestorePending) };
  }, { revision: heldSelection.revision, steps: HELD_CLICK_STEPS });
  expect(afterHeldClick, 'the held click is ignored, and the hold lasts until the test ends it').toEqual({ selection: heldSelection, held: true });
  await page.evaluate(() => (globalThis as E2EWindow).__ifc_lite_geometry_restore_test__!.releaseHeld!());
  await page.waitForFunction(() => {
    const state = (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState();
    return ![...state.models.values()].some((model: E2EModel) => model.geometryRestorePending);
  }, null, { timeout: deadline, polling: 50 });
  expect(await page.evaluate(() => {
    const state = (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState();
    return { id: state.selectedEntityId, ids: [...state.selectedEntityIds] };
  })).toEqual({ id: heldSelection.id, ids: heldSelection.ids });
  await waitForLoadedFrame(page);
  expect(await compactPages(page), 'the reopen draws its paged meshes from pages again').toBeGreaterThan(0);
  // Clear it, so the post-release click has to select on its own.
  await page.evaluate(() => (globalThis as E2EWindow).__ifc_lite_viewer_store__!.getState().setSelectedEntityId(null));
  expect(await selectedExpressId(page)).toBeNull();
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => selectedExpressId(page), {
    timeout: 20_000,
    intervals: [100, 250, 500],
    message: 'a post-release click selects the element at the probe point',
  }).toBe(expected);
  expect(await page.evaluate(() => (globalThis as E2EWindow).__ifc_lite_geometry_restore_test__?.geometryRestoreBackstopFires?.())).toBe(0);
});
