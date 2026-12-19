/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #5865: one authored-model mobile journey and mobile axe ratchet. */
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';
import type { SceneFaceHitSnapshot } from '../../apps/viewer/src/lib/viewport-debug-hooks';
import { WORKSPACE_PANELS } from '../../apps/viewer/src/lib/panels/registry';
import { en } from '../../apps/viewer/src/i18n/en';
import { checkAxeBaseline } from './axe-baseline';
import { watchGpuDeviceLoss } from './gpu-device-loss';

declare global {
  var __ifc_lite_viewer_store__: { getState(): ViewerState };
  var __ifc_lite_scene_face_hits__: (globalId: number) => SceneFaceHitSnapshot[];
}

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
    window.localStorage.setItem('ifc-lite:collab:enabled', 'false');
  });
});

async function loadAuthoredModel(page: Page): Promise<void> {
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return state?.models.size === 1 && !state.loading && !state.geometryStreamingActive &&
      [...state.models.values()].every((model) => model.ifcDataStore && (model.geometryResult?.meshes.length ?? 0) > 0) &&
      typeof globalThis.__ifc_lite_scene_face_hits__ === 'function';
  }, undefined, { timeout: 180_000 });
}

/**
 * A GPU pick resolves only after a render pass and a `mapAsync` readback. On the
 * hosted runners' SwiftShader WebGPU that takes 1-5 s (CI run 40855310027, 100
 * taps: medians 1.0-3.0 s per runner, worst 5.0 s), so `expect.poll`'s default
 * 5 s budget raced the pick and failed with `selectedEntityId === null` while the
 * pick was still in flight; the pick itself resolved to the expected entity.
 */
const PICK_SETTLE_MS = 30_000;

type TouchPoint = { x: number; y: number; id: number };

async function touch(device: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: TouchPoint[]): Promise<void> {
  await device.send('Input.dispatchTouchEvent', { type, touchPoints: points });
}

/**
 * A one-finger drag, dispatched as one synchronous burst inside the page.
 *
 * The viewer turns a finger that rests `HOLD_MS` (500 ms, `touchLongPress.ts`)
 * without leaving tap slop into a long press: the orbit is swallowed and the
 * "Entity actions" menu opens. Sent as separate CDP `Input.dispatchTouchEvent`
 * round trips, the first move could reach the page more than 500 ms after the
 * start on a loaded runner, so the drag became a hold. One `page.evaluate`
 * runs start, moves and end in a single task, so the hold timer cannot fire
 * between them however slow the runner is (#14226).
 */
async function orbitOneFinger(page: Page, center: { x: number; y: number }): Promise<void> {
  await page.evaluate(({ x, y }) => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]');
    if (!canvas) throw new Error('viewer canvas is missing');
    const send = (type: 'touchstart' | 'touchmove' | 'touchend', px: number | null) => {
      const finger = px === null ? [] : [new Touch({ identifier: 1, target: canvas, clientX: px, clientY: y })];
      const changed = px === null ? [new Touch({ identifier: 1, target: canvas, clientX: x + 100, clientY: y })] : finger;
      canvas.dispatchEvent(new TouchEvent(type, {
        touches: finger, targetTouches: finger, changedTouches: changed, bubbles: true, cancelable: true,
      }));
    };
    send('touchstart', x);
    for (let dx = 20; dx <= 100; dx += 20) send('touchmove', x + dx);
    send('touchend', null);
  }, center);
  await page.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r)); });
}

async function visibleFaces(page: Page): Promise<Array<{ globalId: number; x: number; y: number }>> {
  return page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]');
    if (!canvas) throw new Error('viewer canvas is missing');
    const rect = canvas.getBoundingClientRect();
    const faces: Array<{ globalId: number; x: number; y: number }> = [];
    for (const [modelId, model] of state.models) for (const mesh of model.geometryResult?.meshes ?? []) {
      const globalId = state.toGlobalId(modelId, mesh.expressId);
      for (const { screen } of globalThis.__ifc_lite_scene_face_hits__(globalId)) {
        // A face under viewport UI (the mobile Home/zoom stack, the Measure HUD) is not tappable:
        // the tap lands on the UI and never reaches the canvas.
        if (screen.x > rect.left + 20 && screen.x < rect.right - 20 &&
          screen.y > rect.top + 20 && screen.y < rect.bottom - 20 &&
          document.elementFromPoint(screen.x, screen.y) === canvas) {
          faces.push({ globalId, x: screen.x, y: screen.y });
        }
      }
      if (faces.length >= 20) return faces;
    }
    if (faces.length === 0) throw new Error('no visible authored faces on the mobile canvas');
    return faces;
  });
}

async function viewpoint(page: Page) {
  return page.evaluate(() => {
    const view = globalThis.__ifc_lite_viewer_store__.getState().cameraCallbacks.getViewpoint?.();
    if (!view) throw new Error('live camera viewpoint is unavailable');
    return { position: view.position, target: view.target };
  });
}

function panelName(id: string): string {
  const panel = WORKSPACE_PANELS.find((item) => item.id === id);
  if (!panel) throw new Error(`Unregistered panel ${id}`);
  const name = en[panel.titleKey];
  if (typeof name !== 'string') throw new Error(`Panel ${id} has no text title`);
  return name;
}

test('mobile Cancel stops a federated IFC load and preserves the open model (#12458)', async ({ page }) => {
  await loadAuthoredModel(page);
  const modelIds = () => page.evaluate(() => [...globalThis.__ifc_lite_viewer_store__.getState().models.keys()]);
  const original = await modelIds();
  // Hold only the incoming file's header read. The picker, loader, cancellation
  // binding and toolbar are real. Release the read after tapping Cancel so a
  // stale continuation has the opportunity to commit the cancelled model.
  await page.evaluate(() => {
    const slice = File.prototype.slice;
    File.prototype.slice = function (...args) {
      const blob = slice.apply(this, args);
      if (this.name !== 'building-architecture-rev-b.ifc') return blob;
      File.prototype.slice = slice;
      const read = blob.arrayBuffer.bind(blob);
      blob.arrayBuffer = async () => {
        document.documentElement.dataset.testRead = 'pending';
        await new Promise<void>(resolve => window.addEventListener('test-release-ifc', () => resolve(), { once: true }));
        return read();
      };
      return blob;
    };
  });
  const cancel = page.locator('[data-command-surface="mobile"] [data-command-id="file:cancel-load"]');
  const incoming = 'apps/viewer/public/samples/building-architecture-rev-b.ifc';
  // The picker awaits each addModel call before starting the next file.
  // Seeing the second file loaded proves the cancelled call has returned.
  await page.locator('#file-input-add').setInputFiles([incoming, 'apps/viewer/public/samples/hello-wall.ifc']);
  await expect(page.locator('html')).toHaveAttribute('data-test-read', 'pending');
  try {
    await cancel.tap();
    await expect(cancel).toHaveCount(0);
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event('test-release-ifc')));
  }
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    return !state.loading && [...state.models.values()].some(model =>
      model.name === 'hello-wall.ifc' && model.ifcDataStore && model.geometryResult?.meshes.length);
  });
  const settled = await page.evaluate(() => [...globalThis.__ifc_lite_viewer_store__.getState().models.values()]
    .filter(model => model.name !== 'hello-wall.ifc').map(model => model.id));
  expect(settled).toEqual(original);
  await page.locator('#file-input-add').setInputFiles(incoming);
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    return !state.loading && state.models.size === 3 &&
      [...state.models.values()].every(model => model.ifcDataStore && model.geometryResult?.meshes.length);
  });
  expect(await modelIds()).toContain(original[0]);
});

test('mobile empty and authored-model screens stay within their axe baselines (#5865)', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Open file' })).toBeVisible();
  const empty = await checkAxeBaseline(page, 'mobile-empty');
  expect(empty.counts['button-name']).toBeUndefined();
  expect(empty.counts['meta-viewport']).toBeUndefined();
  expect(empty.failure).toBeNull();

  await loadAuthoredModel(page);
  const loaded = await checkAxeBaseline(page, 'mobile-loaded');
  expect(loaded.counts['button-name']).toBeUndefined();
  expect(loaded.counts['meta-viewport']).toBeUndefined();
  expect(loaded.failure).toBeNull();
});

test('the Panels sheet opens every available registry panel on a phone (#5865)', async ({ page }) => {
  // Showing Render starts the path tracer, whose worker compiles MuTracer at
  // once. On CI's SwiftShader that cannot be cancelled and holds the shared
  // GPU process for 20 s or more, so the next test's adapter request timed out
  // (#13081). No other CI spec shows Render; any spec that later does needs
  // the same stub. An empty worker never reports ready, so the start waits
  // until the panel closes, well inside the client's 30 s ready timeout. The
  // stub keeps the served COEP header, without which a cross-origin-isolated
  // page refuses the worker.
  await page.context().route('**/photoreal-render.worker*', async (route) => {
    const coep = (await route.fetch()).headers()['cross-origin-embedder-policy'];
    await route.fulfill({
      contentType: 'text/javascript',
      headers: coep ? { 'cross-origin-embedder-policy': coep } : {},
      body: '',
    });
  });
  await loadAuthoredModel(page);
  const available = await page.evaluate(() => {
    const { sidebarOrder, sidebarHiddenIds } = globalThis.__ifc_lite_viewer_store__.getState();
    return sidebarOrder.filter((id) =>
      (!sidebarHiddenIds.includes(id) || id === 'properties') &&
      id !== 'collab');
  });
  const registered = WORKSPACE_PANELS.filter(({ id }) => id !== 'collab');
  expect(available).toContain('pointclouds'); // #5873: the empty panel is reachable before a scan loads.
  expect([...available].sort()).toEqual(registered.map(({ id }) => id).sort());

  const launcher = page.getByRole('button', { name: 'Panels', exact: true });
  // One labelled phone target in the bottom half, off the model, not three
  // tiles over its top-left quarter (#8802 R6).
  const launcherBox = await launcher.boundingBox();
  expect(launcherBox, 'the Panels button is laid out').not.toBeNull();
  expect(launcherBox!.height).toBeGreaterThanOrEqual(44);
  expect(launcherBox!.y).toBeGreaterThan(844 / 2);
  await expect(page.getByRole('button', { name: 'Open Hierarchy', exact: true })).toHaveCount(0);
  for (const [index, id] of available.entries()) {
    await expect(launcher).toBeVisible();
    await launcher.click();
    const list = page.locator('ul').filter({ has: page.getByRole('button', { name: panelName('clash'), exact: true }) });
    if (index === 0) {
      await expect(list.locator(':scope > li > button')).toHaveCount(registered.length);
      expect((await list.locator(':scope > li > button').allTextContents()).map((name) => name.trim()))
        .toEqual(available.map(panelName));
    }
    await list.getByRole('button', { name: panelName(id), exact: true }).click();
    const state = await page.evaluate(() => {
      const { leftPanelCollapsed, rightPanelCollapsed, sidebarActivePanel } = globalThis.__ifc_lite_viewer_store__.getState();
      return { leftPanelCollapsed, rightPanelCollapsed, sidebarActivePanel };
    });
    if (id === 'hierarchy') expect(state.leftPanelCollapsed).toBe(false);
    else {
      expect(state.rightPanelCollapsed, `${id} did not open the mobile sheet`).toBe(false);
      const sheet = page.locator('div.absolute.inset-x-0');
      await expect(sheet.getByText(panelName(id), { exact: true }).first()).toBeVisible();
      if (id === 'idsStudio') {
        await expect(sheet.getByRole('heading', { name: en['idsStudio.empty.heading'] })).toBeVisible();
      } else if (id === 'charts') {
        await expect(sheet.getByRole('button', { name: en['chartsPanel.addChartButton'], exact: true })).toBeVisible();
      }
    }
    await page.getByRole('button', { name: 'Close panels', exact: true }).first().click({ position: { x: 190, y: 30 } });
  }
});

test('one finger orbits, two fingers pinch, taps select and measure, and hold opens the entity menu (#5865)', async ({ page }, info) => {
  const gpu = await watchGpuDeviceLoss(page);
  const requireRenderer = gpu.requireLiveGpu;
  await loadAuthoredModel(page);
  const canvas = page.locator('canvas[data-viewport="main"]');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('mobile canvas is not laid out');
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const device = await page.context().newCDPSession(page);
  try {
    const beforeOrbit = await viewpoint(page);
    await orbitOneFinger(page, center);
    const afterOrbit = await viewpoint(page);
    expect(afterOrbit.position).not.toEqual(beforeOrbit.position);

    const distance = ({ position, target }: Awaited<ReturnType<typeof viewpoint>>) =>
      Math.hypot(position.x - target.x, position.y - target.y, position.z - target.z);
    const beforePinch = await viewpoint(page);
    await touch(device, 'touchStart', [
      { x: center.x - 20, y: center.y, id: 1 }, { x: center.x + 20, y: center.y, id: 2 },
    ]);
    for (let spread = 40; spread <= 100; spread += 20) {
      await touch(device, 'touchMove', [
        { x: center.x - spread, y: center.y, id: 1 }, { x: center.x + spread, y: center.y, id: 2 },
      ]);
    }
    await touch(device, 'touchEnd', []);
    expect(distance(await viewpoint(page))).toBeLessThan(distance(beforePinch));
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);

    const faces = await requireRenderer('visible-face projection', () => visibleFaces(page));
    const first = faces[0];
    await page.touchscreen.tap(first.x, first.y);
    await requireRenderer('tap selection', () => expect.poll(
      () => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().selectedEntityId),
      { timeout: PICK_SETTLE_MS },
    ).toBe(first.globalId));

    await page.getByRole('button', { name: 'Measure', exact: true }).click();
    // Pick the two taps with the Measure UI on screen, so neither lands on it.
    const measureFaces = await requireRenderer('visible-face projection', () => visibleFaces(page));
    const start = measureFaces[0];
    const end = measureFaces.find((face) => Math.hypot(face.x - start.x, face.y - start.y) > 25);
    if (!end) throw new Error('two distinct visible face points are required for Measure');
    await page.touchscreen.tap(start.x, start.y);
    await page.touchscreen.tap(end.x, end.y);
    await requireRenderer('two-tap measurement', () => expect.poll(
      () => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().measurements.length),
      { timeout: PICK_SETTLE_MS },
    ).toBeGreaterThan(0));

    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await touch(device, 'touchStart', [{ x: first.x, y: first.y, id: 1 }]);
    await requireRenderer('long-press menu', () =>
      expect(page.getByRole('menu', { name: 'Entity actions' })).toBeVisible({ timeout: 10_000 }));
    await requireRenderer('long-press entity pick', () => expect.poll(
      () => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().contextMenu.entityId),
      { timeout: PICK_SETTLE_MS },
    ).toBe(first.globalId));
    await info.attach('mobile-journey-authored-ifc.png', { body: await page.screenshot(), contentType: 'image/png' });
    await touch(device, 'touchEnd', []);
  } finally {
    await device.detach();
  }
});
