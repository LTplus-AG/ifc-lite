/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #9507 - wheel zoom in the real viewer, measured per frame in Chromium.
 *
 * Zooms OUT throughout: zoom-out never picks a surface (#5393), so each ratio
 * depends only on the wheel path, not on what geometry sits under the cursor.
 * A 100 px notch moves the camera by ~10 % of its distance; half of that moves
 * the orbit target too (the anti-Zeno dolly), so the camera-to-target distance
 * this measures grows ~5 % per notch.
 */

import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const IFC = 'tests/models/ara3d/AC20-FZK-Haus.ifc';

test('wheel zoom eases a notch, bounds a burst and reads line-mode wheels like pixels (#9507)', async ({ page }) => {
  test.skip(!existsSync(IFC), `${IFC} missing — run \`pnpm fixtures\``);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await page.locator('#file-input-open').setInputFiles(join(process.cwd(), IFC));
  await page.waitForFunction(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__?: { getState(): {
      loading: boolean;
      models: Map<string, unknown>;
      cameraCallbacks: { getViewpoint?: () => unknown };
    } } }).__ifc_lite_viewer_store__;
    const state = store?.getState();
    return !!state && !state.loading && state.models.size === 1 && !!state.cameraCallbacks.getViewpoint?.();
  }, undefined, { timeout: 180_000 });

  const result = await page.evaluate(async () => {
    type Point = { x: number; y: number; z: number };
    type Viewpoint = { position: Point; target: Point };
    const store = (globalThis as { __ifc_lite_viewer_store__: {
      getState(): { cameraCallbacks: { getViewpoint(): Viewpoint } };
    } }).__ifc_lite_viewer_store__;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]');
    if (!canvas) throw new Error('main viewer canvas missing');
    const rect = canvas.getBoundingClientRect();
    const distance = () => {
      const v = store.getState().cameraCallbacks.getViewpoint();
      return Math.hypot(v.position.x - v.target.x, v.position.y - v.target.y, v.position.z - v.target.z);
    };
    const wheel = (deltaY: number, deltaMode = 0) => canvas.dispatchEvent(new WheelEvent('wheel', {
      deltaY, deltaMode, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      bubbles: true, cancelable: true,
    }));
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const nextFrameBefore = (deadline: number) => new Promise<boolean>((resolve) => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) { resolve(false); return; }
      let rafId = 0;
      const timer = setTimeout(() => { cancelAnimationFrame(rafId); resolve(false); }, remaining);
      rafId = requestAnimationFrame(() => { clearTimeout(timer); resolve(true); });
    });
    const STILL_FRAMES = 15;
    const SETTLE_TIMEOUT_MS = 30_000;
    // Settled = the camera held still for 15 frames. Not a fixed wait: a slow
    // software renderer (CI) draws few frames (2–3.4 s/frame under SwiftShader
    // ReadPixels stalls), and the ease counts a long frame as at most 50 ms, so
    // it takes longer in wall time there. The 30 s cap stays well below the test
    // timeout and reports frames drawn and camera deltas so endless movement is
    // distinct from a slow renderer.
    const settle = async (phase: string) => {
      const started = performance.now();
      const deadline = started + SETTLE_TIMEOUT_MS;
      let still = 0;
      let drawn = 0;
      let last = distance();
      let lastDelta = 0;
      let lastChange = 0;
      let lastChangeFrame = 0;
      while (still < STILL_FRAMES && performance.now() < deadline) {
        if (!await nextFrameBefore(deadline)) break;
        drawn += 1;
        const now = distance();
        lastDelta = now - last;
        if (lastDelta === 0) {
          still += 1;
        } else {
          still = 0;
          lastChange = lastDelta;
          lastChangeFrame = drawn;
        }
        last = now;
      }
      if (still < STILL_FRAMES) {
        const elapsedMs = Math.round(performance.now() - started);
        throw new Error(
          `the camera never settled after ${phase} within ${elapsedMs} ms `
          + `(${drawn} frames drawn, ${still}/${STILL_FRAMES} still, `
          + `last delta=${lastDelta.toExponential(3)}, `
          + `last change=${lastChange.toExponential(3)} at frame ${lastChangeFrame})`,
        );
      }
    };

    // One notch, sampled every frame.
    const start = distance();
    wheel(100);
    const inEvent = distance() / start;
    const frames: number[] = [];
    for (let i = 0; i < 20; i++) { await nextFrame(); frames.push(distance() / start); }
    await settle('notch');
    const notch = distance() / start;

    // A fast spin: twenty notches inside one task.
    const burstStart = distance();
    for (let i = 0; i < 20; i++) wheel(100);
    await settle('burst');
    const burst = distance() / burstStart;

    // Firefox line mode: three lines is one notch.
    const lineStart = distance();
    wheel(3, 1);
    await settle('line');
    const line = distance() / lineStart;

    return { inEvent, frames, notch, burst, line };
  });

  console.log(`[#9507 evidence] ${JSON.stringify(result)}`);
  // The response starts in the event, but it is a slice, not the whole jump.
  expect(result.inEvent).toBeGreaterThan(1);
  expect(result.inEvent).toBeLessThan(1.025);
  // It keeps moving over later frames.
  const moving = result.frames.filter((r, i) => r > (i === 0 ? result.inEvent : result.frames[i - 1]) + 1e-9);
  expect(moving.length).toBeGreaterThanOrEqual(5);
  // And lands at about one notch.
  expect(result.notch).toBeGreaterThan(1.045);
  expect(result.notch).toBeLessThan(1.06);
  // Twenty notches at once queue at most about three; the old per-event cap gave 1.05^20 ≈ 2.65.
  expect(result.burst).toBeLessThan(1.25);
  expect(result.burst).toBeGreaterThan(1.12);
  // A line-mode notch zooms like a pixel-mode one.
  expect(result.line).toBeCloseTo(result.notch, 2);
});
