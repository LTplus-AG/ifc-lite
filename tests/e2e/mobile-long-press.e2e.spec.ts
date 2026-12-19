/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #5859: a real finger hold opens the picked entity menu on authored IFC. */
import { expect, test } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';
import type { SceneFaceHitSnapshot } from '../../apps/viewer/src/lib/viewport-debug-hooks';
import { watchGpuDeviceLoss } from './gpu-device-loss';

declare global {
  var __ifc_lite_viewer_store__: { getState(): ViewerState };
  var __ifc_lite_scene_face_hits__: (globalId: number) => SceneFaceHitSnapshot[];
}

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('long press on an authored element opens its context menu once (#5859)', async ({ page }, info) => {
  // Every step past the load needs the renderer's resident scene: a hosted
  // software device lost mid-load never uploads it (#6232 F3).
  const gpu = await watchGpuDeviceLoss(page);
  await page.addInitScript(() => {
    window.localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
  });
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return state?.models.size === 1 && !state.loading && !state.geometryStreamingActive &&
      [...state.models.values()].every((model) => model.ifcDataStore && (model.geometryResult?.meshes.length ?? 0) > 0) &&
      typeof globalThis.__ifc_lite_scene_face_hits__ === 'function';
  }, undefined, { timeout: 180_000 });

  const target = await gpu.requireLiveGpu('visible-face search', () => page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    const [modelId, model] = [...state.models][0];
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]');
    if (!canvas) throw new Error('viewer canvas is missing');
    const rect = canvas.getBoundingClientRect();
    for (const mesh of model.geometryResult!.meshes) {
      const globalId = state.toGlobalId(modelId, mesh.expressId);
      const hit = globalThis.__ifc_lite_scene_face_hits__(globalId).find(({ screen }) =>
        screen.x > rect.left + 20 && screen.x < rect.right - 20 &&
        screen.y > rect.top + 20 && screen.y < rect.bottom - 20);
      if (hit) return { globalId, ...hit.screen };
    }
    throw new Error('no visible authored element face was found for a long press');
  }));

  const device = await page.context().newCDPSession(page);
  await device.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x, y: target.y, id: 1 }] });
  try {
    await gpu.requireLiveGpu('long-press menu', () =>
      expect(page.getByRole('menu', { name: 'Entity actions' })).toBeVisible({ timeout: 10_000 }));
    await gpu.requireLiveGpu('long-press entity pick', () =>
      expect.poll(() => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().contextMenu.entityId))
        .toBe(target.globalId));
    await info.attach('mobile-long-press-entity-menu.png', { body: await page.screenshot(), contentType: 'image/png' });
  } finally {
    await device.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await device.detach();
  }
});

/**
 * A one-finger drag whose first move is held back by a stalled main thread
 * stays a drag (#14238). The page blocks the main thread past HOLD_MS (500 ms)
 * right after touchstart, as a slow synchronous pivot raycast would. The
 * finger's moves are then delivered on the next frame, the way the browser
 * holds back real touchmoves (rAF-aligned input), so the hold timer's task runs
 * first. The orbit must still apply, and no Entity actions menu may open.
 */
test('a drag delayed past the long-press threshold by a main-thread stall still orbits (#14238)', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
  });
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return state?.models.size === 1 && !state.loading && !state.geometryStreamingActive &&
      [...state.models.values()].every((model) => model.ifcDataStore && (model.geometryResult?.meshes.length ?? 0) > 0);
  }, undefined, { timeout: 180_000 });
  const viewpoint = () => page.evaluate(() => {
    const view = globalThis.__ifc_lite_viewer_store__.getState().cameraCallbacks.getViewpoint?.();
    if (!view) throw new Error('live camera viewpoint is unavailable');
    return view.position;
  });
  const before = await viewpoint();

  await page.evaluate(() => new Promise<void>((resolve) => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]');
    if (!canvas) throw new Error('viewer canvas is missing');
    const rect = canvas.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const send = (type: 'touchstart' | 'touchmove' | 'touchend', px: number) => {
      const touch = new Touch({ identifier: 1, target: canvas, clientX: px, clientY: y });
      const touches = type === 'touchend' ? [] : [touch];
      canvas.dispatchEvent(new TouchEvent(type, { touches, targetTouches: touches, changedTouches: [touch], bubbles: true, cancelable: true }));
    };
    send('touchstart', x);
    // Queued before the stall ends, so it runs at the next frame ahead of anything the hold timer queues.
    requestAnimationFrame(() => {
      for (let dx = 20; dx <= 100; dx += 20) send('touchmove', x + dx);
      send('touchend', x + 100);
      resolve();
    });
    const until = performance.now() + 700;
    while (performance.now() < until) { /* stall the main thread past HOLD_MS */ }
  }));
  await page.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r)); });

  expect(await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().contextMenu.isOpen)).toBe(false);
  await expect(page.getByRole('menu', { name: 'Entity actions' })).toHaveCount(0);
  expect(await viewpoint()).not.toEqual(before);
});
