/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Functional E2E smoke for the real viewer: real browser, real WASM
 * pipeline (buildPrePassOnce → processGeometryBatch), real renderer.
 *
 * This is the only test that catches "renders wrong" regressions —
 * the benchmark suite measures timing, every unit test mocks the WASM
 * boundary, and the Rust tests exercise a different mesh pipeline than
 * the viewer (see AGENTS.md §Geometry & WASM, issues #858/#957).
 *
 * State assertions go through the Zustand store singleton the app
 * registers at `globalThis.__ifc_lite_viewer_store__` (store/index.ts).
 */

import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { ViewerBenchmarkPage } from '../benchmark/viewer-benchmark-page';
import { checkAxeBaseline } from './axe-baseline';
import { GPU_STRICT } from './gpu-device-loss';

const FIXTURE = 'tests/models/ara3d/AC20-FZK-Haus.ifc';
// Keep in sync with tests/benchmark/viewer-benchmark.spec.ts expectedMeshCounts.
// 317 verified against the raw WASM pipeline (parseMeshesViaPrePass) on
// 2026-06-10: 285 instance meshes + 32 type meshes (#957 type-geometry pass)
// incl. 7 IfcSpace (spaces feature #1022). A drift in EITHER direction means
// the geometry pipeline changed — update this only as a conscious decision.
const EXPECTED_MESHES = 317;
const MESH_TOLERANCE = 0.05;

const STORE_KEY = '__ifc_lite_viewer_store__';

// GitHub-hosted runners only offer WebGPU over SwiftShader, and that
// device is unstable under load (partial createBuffer failures +
// "Instance dropped in popErrorScope" device loss) on both the
// headless shell and real Chrome. E2E_GPU_STRICT=0 (set by the CI job)
// keeps the CPU-side pipeline assertions gating while skipping the
// checks that need a healthy GPU device: the pick pass, screenshot
// density, and zero-GPU-error strictness. Locally (real GPU) everything
// runs. Flip the env in .github/workflows/test.yml if runner WebGPU
// ever stabilizes.

/** Read a snapshot of viewer state through the app's store singleton. */
async function storeState<T>(page: Page, pick: string): Promise<T> {
  return page.evaluate(
    ({ key, pickExpr }) => {
      const store = (globalThis as Record<string, any>)[key];
      if (!store) throw new Error(`viewer store singleton ${key} not found`);
      const state = store.getState();
      // eslint-disable-next-line no-new-func
      return new Function('state', `return (${pickExpr});`)(state);
    },
    { key: STORE_KEY, pickExpr: pick },
  ) as Promise<T>;
}

/** Invoke a store action inside the app. */
async function storeAction(page: Page, expr: string): Promise<void> {
  await page.evaluate(
    ({ key, actionExpr }) => {
      const store = (globalThis as Record<string, any>)[key];
      if (!store) throw new Error(`viewer store singleton ${key} not found`);
      const state = store.getState();
      // eslint-disable-next-line no-new-func
      new Function('state', `${actionExpr};`)(state);
    },
    { key: STORE_KEY, actionExpr: expr },
  );
}

/**
 * Wait for the geometry stream to finish by watching the viewer's own
 * console summary, and return the streamed mesh count. (The benchmark
 * page's waitForCompletion also gates on 2D-canvas pixel sampling,
 * which can't read a WebGPU canvas and spins to timeout — we only need
 * the log markers here.)
 */
async function waitForMeshCount(getConsoleLogs: () => string[], page: Page, timeoutMs: number): Promise<number> {
  const started = Date.now();
  // Finalization can merge meshes, so prefer the stream count when both are logged.
  const patterns = [
    /Geometry streaming complete: \d+ batches, (\d+) meshes/,
    /\([\d.]+MB\)\s+→\s+(\d+)\s+meshes/,
  ];
  while (Date.now() - started < timeoutMs) {
    const logs = getConsoleLogs().join('\n');
    for (const re of patterns) {
      const m = logs.match(re);
      if (m) return parseInt(m[1], 10);
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`geometry stream did not complete within ${timeoutMs}ms`);
}

test('#13814 MCP playground loads directly in a fresh browser context', async ({ page }) => {
  // Visiting the viewer first can initialize the shared schema chunk and hide the cycle.
  await page.goto('/mcp/playground');
  await expect(page.getByRole('heading', { name: 'Playground.', exact: true })).toBeVisible();
});

test('serves the Subsoil package handoff discovery document directly', async ({ request }) => {
  const response = await request.get('/.well-known/appspecific/dev.subsoil.handoff.json', { maxRedirects: 0 });

  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toMatch(/^application\/json\b/);
  expect(await response.json()).toEqual({
    version: 1,
    apps: [{
      id: 'ifc-lite',
      name: 'IFC Lite',
      description: 'Open and inspect IFC models in your browser.',
      icon_path: '/favicon.svg',
      protocol: 'oci-handoff/1',
      launch_path: '/open-artifact',
      callback_paths: ['/open-artifact/callback', '/oauth/registry/callback'],
      handles: [{ artifact_type: 'application/vnd.ifc-lite.ifc.v1', intents: ['view', 'edit'] }],
      file_handles: [
        { media_type: 'application/x-step', intents: ['view'] },
        { media_type: 'model/step', intents: ['view'] },
      ],
    }],
  });

  const icon = await request.get('/favicon.svg', { maxRedirects: 0 });
  expect(icon.status()).toBe(200);
  expect(icon.headers()['content-type']).toMatch(/^image\/svg\+xml\b/);
});

test.describe('Viewer functional smoke (AC20-FZK-Haus)', () => {
  test.skip(!existsSync(join(process.cwd(), FIXTURE)), `${FIXTURE} missing — run \`pnpm fixtures\``);

  test('a cold model URL renders geometry without a file picker', async ({ page }, testInfo) => {
    const path = '/AC20-FZK-Haus.ifc';
    await page.route(`**${path}`, (route) => route.fulfill({ path: FIXTURE, contentType: 'application/x-step' }));
    const pageErrors: Error[] = [];
    const consoleLogs: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    page.on('console', (message) => consoleLogs.push(message.text()));
    await page.goto(`/?model=${encodeURIComponent(path)}`, { waitUntil: 'commit' });
    if (GPU_STRICT) {
      const firstDraw = await page.waitForFunction(() => {
        const host = globalThis as typeof globalThis & {
          __ifc_lite_render_frame__?: () => { drawCalls: number; timestamp: number } | null;
        };
        const frame = host.__ifc_lite_render_frame__?.();
        return frame && frame.drawCalls > 0 ? frame.timestamp : null;
      });
      await testInfo.attach('cold model URL timings', {
        contentType: 'application/json',
        body: JSON.stringify({ navigationToFirstDrawMs: await firstDraw.jsonValue() }),
      });
    }
    await expect(page.getByRole('heading', { name: 'AC20-FZK-Haus.ifc', exact: true })).toBeVisible({ timeout: 30_000 });
    const meshes = await waitForMeshCount(() => consoleLogs, page, 60_000);
    expect(meshes).toBeGreaterThanOrEqual(EXPECTED_MESHES * (1 - MESH_TOLERANCE));
    expect(meshes).toBeLessThanOrEqual(EXPECTED_MESHES * (1 + MESH_TOLERANCE));
    await expect(page.locator('canvas').first()).toBeVisible();
    const relevantErrors = GPU_STRICT
      ? pageErrors
      : pageErrors.filter(
          (e) => !/popErrorScope|GPUDevice|GPUAdapter|device.*lost|createBuffer/i.test(String(e)),
        );
    expect(relevantErrors).toEqual([]);
  });

  // One page/load shared by the steps below: the load is the expensive
  // part; the functional checks build on each other deliberately.
  test('load → geometry → pick → section plane survive end to end', async ({ page }) => {
    // Collect uncaught errors across the WHOLE interaction flow (pick,
    // Escape, section plane) — asserted at the end of the test.
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    const viewer = new ViewerBenchmarkPage(page);
    await viewer.setup({ until: 'file-input' });
    await viewer.loadFile(join(process.cwd(), FIXTURE));

    // ── 1. Geometry made it through the real WASM pipeline ──────────
    const meshes = await waitForMeshCount(() => viewer.getConsoleLogs(), page, 120000);
    expect(meshes).toBeGreaterThanOrEqual(EXPECTED_MESHES * (1 - MESH_TOLERANCE));
    expect(meshes).toBeLessThanOrEqual(EXPECTED_MESHES * (1 + MESH_TOLERANCE));

    // Rendered-content check via PNG compression density. WebGPU
    // canvases can't be pixel-sampled through a 2D context, so use the
    // screenshot's bytes-per-pixel: a near-uniform (blank) canvas
    // compresses to ~0.004 B/px, a rendered building to ≥0.02 B/px.
    // Pixel count comes from the PNG's own IHDR header, so the check is
    // resolution- and devicePixelRatio-independent.
    await page.waitForTimeout(1500); // let the camera fit + first frames land
    const canvas = page.locator('canvas').first();
    await expect(canvas, 'render canvas mounted').toBeVisible();
    if (GPU_STRICT) {
      const canvasShot = await canvas.screenshot();
      const pngWidth = canvasShot.readUInt32BE(16);
      const pngHeight = canvasShot.readUInt32BE(20);
      const bytesPerPixel = canvasShot.byteLength / (pngWidth * pngHeight);
      expect(
        bytesPerPixel,
        `screenshot density ${bytesPerPixel.toFixed(4)} B/px (${canvasShot.byteLength}B @ ${pngWidth}x${pngHeight}) — a blank canvas sits near 0.004`,
      ).toBeGreaterThan(0.01);
    } else {
      console.log('[e2e] E2E_GPU_STRICT=0 — skipping screenshot-density check (software WebGPU)');
    }

    // Data model landed in the store (parse path, not just geometry).
    // The metadata parse finishes after the geometry stream — poll.
    let entityCount = 0;
    const dataDeadline = Date.now() + 60000;
    while (Date.now() < dataDeadline) {
      entityCount = await storeState<number>(
        page,
        'state.ifcDataStore ? state.ifcDataStore.entityCount : 0',
      );
      if (entityCount > 100) break;
      await page.waitForTimeout(250);
    }
    expect(entityCount, 'data store entity count').toBeGreaterThan(100);

    const modelCount = await storeState<number>(page, 'state.models.size');
    expect(modelCount, 'exactly one model registered').toBe(1);

    // ── 2. Click-to-select drives the real pick pass ─────────────────
    // GPU-dependent: the pick pass renders ID buffers on the device.
    if (GPU_STRICT) {
      const box = await canvas.boundingBox();
      expect(box, 'canvas bounding box').not.toBeNull();

      // After auto-fit the model covers the viewport centre; probe a few
      // spots so a background pixel at dead-centre doesn't flake the test.
      const probes: Array<[number, number]> = [
        [0.5, 0.55],
        [0.5, 0.4],
        [0.45, 0.6],
        [0.6, 0.5],
        [0.4, 0.45],
      ];
      let selected: unknown = null;
      for (const [fx, fy] of probes) {
        await canvas.click({
          position: { x: box!.width * fx, y: box!.height * fy },
        });
        await page.waitForTimeout(300);
        selected = await storeState(page, 'state.selectedEntity');
        if (selected) break;
      }
      expect(selected, 'clicking the model selects an entity').not.toBeNull();

      // Single-pick drives the renderer-highlight channel via the global-id
      // scalar (selectedEntityId); the plural set is multi-select only
      // (Viewport.tsx pick handler).
      const highlightId = await storeState<number | null>(page, 'state.selectedEntityId');
      expect(
        highlightId,
        'renderer-highlight channel (selectedEntityId) follows the pick',
      ).not.toBeNull();

      // Escape clears the selection.
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      const cleared = await storeState(page, 'state.selectedEntity');
      expect(cleared, 'Escape clears selection').toBeNull();
    } else {
      console.log('[e2e] E2E_GPU_STRICT=0 — skipping pick-pass checks (software WebGPU)');
    }

    // ── 3. Section plane: slider move auto-enables and keeps rendering ─
    // Regression #243 at the integration level: moving the position must
    // auto-enable clipping. The cut is on screen only inside the Section tool (#4910).
    await storeAction(page, "state.setActiveTool('section'); state.setSectionPlanePosition(1.5)");
    await page.waitForTimeout(300);
    const section = await storeState<{ enabled: boolean; position: number }>(
      page,
      '({ enabled: state.sectionPlane.enabled, position: state.sectionPlane.position })',
    );
    expect(section.enabled, 'setting section position auto-enables the plane').toBe(true);

    // The renderer must survive the clip state without dying: page still
    // responsive, canvas still painted, no crash overlay.
    await page.waitForTimeout(500);
    const stillAlive = await page.evaluate(() => document.querySelector('canvas') !== null);
    expect(stillAlive, 'canvas survives section-plane toggle').toBe(true);

    if (GPU_STRICT) {
      // The canvas surviving in the DOM isn't enough — verify the clipped
      // scene still PAINTS (a frame-loop stall or blanked output after
      // enabling the clip would pass the DOM check).
      const clippedShot = await canvas.screenshot();
      const w = clippedShot.readUInt32BE(16);
      const h = clippedShot.readUInt32BE(20);
      const clippedDensity = clippedShot.byteLength / (w * h);
      expect(
        clippedDensity,
        `post-clip screenshot density ${clippedDensity.toFixed(4)} B/px — renderer blanked after section enable?`,
      ).toBeGreaterThan(0.01);
    }

    await storeAction(page, 'state.setSectionPlaneEnabled(false)');

    // ── 4. No uncaught page errors during the whole flow ─────────────
    const relevantErrors = GPU_STRICT
      ? pageErrors
      : pageErrors.filter(
          (e) =>
            !/popErrorScope|GPUDevice|GPUAdapter|device.*lost|createBuffer/i.test(e),
        );
    expect(
      relevantErrors,
      `uncaught page errors during the flow:\n${relevantErrors.join('\n')}`,
    ).toEqual([]);
  });

  test('page reports no uncaught errors on a clean load', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    // The geometry-stream stall watchdog surfaces as a console.error, not a
    // pageerror — catch it explicitly. A healthy load must never trip it
    // (worker liveness heartbeats + bounded batches keep events flowing).
    const stallErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /Geometry stream stalled/.test(msg.text())) {
        stallErrors.push(msg.text());
      }
    });

    const viewer = new ViewerBenchmarkPage(page);
    await viewer.setup({ until: 'file-input' });
    await viewer.loadFile(join(process.cwd(), FIXTURE));
    await waitForMeshCount(() => viewer.getConsoleLogs(), page, 120000);
    await page.waitForTimeout(2000); // let post-load work (metadata, spatial) settle

    expect(stallErrors, `stream watchdog fired:\n${stallErrors.join('\n')}`).toEqual([]);

    // Under software WebGPU (CI) the device itself is unstable — losing
    // it mid-upload throws device-class errors that say nothing about
    // our code. Filter those when not strict; everything else still fails.
    const relevant = GPU_STRICT
      ? errors
      : errors.filter(
          (e) =>
            !/popErrorScope|GPUDevice|GPUAdapter|device.*lost|createBuffer/i.test(e),
        );
    expect(relevant, `uncaught page errors:\n${relevant.join('\n')}`).toEqual([]);
  });

  // #5607: axe-core over the empty screen and the loaded model, against a
  // committed baseline of known violations (see ./axe-baseline.ts). Both
  // states are scanned before asserting so one failure reports both.
  test('axe finds no accessibility violations beyond the committed baseline', async ({ page }) => {
    const viewer = new ViewerBenchmarkPage(page);
    await viewer.setup({ until: 'file-input' });
    // The first-visit privacy notice comes a few seconds after the start and is part of the empty
    // screen. Scan once it has faded in: half-faded text has too little contrast.
    const notice = page.locator('[data-toast-seq]').first();
    await expect(notice).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => notice.evaluate((toast) => toast.getAnimations().length)).toBe(0);
    const empty = await checkAxeBaseline(page, 'empty');

    await viewer.loadFile(join(process.cwd(), FIXTURE));
    await waitForMeshCount(() => viewer.getConsoleLogs(), page, 120000);
    await page.waitForTimeout(2000); // same settle as the clean-load test above
    const loaded = await checkAxeBaseline(page, 'loaded');

    const failures = [empty.failure, loaded.failure].filter((f): f is string => f !== null);
    expect(failures, failures.join('\n\n')).toEqual([]);
  });
});

/** Hold the real production chunk until the assertion on its pending state has run. */
async function holdViewerChunk(page: Page, source: string) {
  const manifest = JSON.parse(readFileSync(join(process.cwd(), 'apps/viewer/dist/.vite/manifest.json'), 'utf8')) as
    Record<string, { file: string; isDynamicEntry?: boolean }>;
  const chunk = manifest[source];
  if (!chunk?.isDynamicEntry) throw new Error(`No dynamic viewer entry in the build manifest for ${source}`);
  const pattern = `**/${chunk.file}`;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(pattern, async (route) => {
    await held;
    await route.continue();
  });
  return { pattern, release };
}

async function loadArchitectureSample(page: Page) {
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return state?.models.size === 1 && !state.loading && !state.geometryStreamingActive
      && [...state.models.values()].every((model) => (model.geometryResult?.meshes.length ?? 0) > 0);
  }, undefined, { timeout: 120_000 });
}

test('#13016 closes a child window before the pop-out portal loads', async ({ page }) => {
  const chunk = await holdViewerChunk(page, 'src/components/viewer/dock/PanelWindowHost.tsx');
  try {
    await loadArchitectureSample(page);
    await page.evaluate(() => {
      const state = globalThis.__ifc_lite_viewer_store__.getState();
      state.showWorkspacePanel('properties');
      state.setSidebarActivePanel('properties');
      Object.defineProperty(window, 'documentPictureInPicture', { value: undefined, configurable: true });
    });
    await page.getByRole('button', { name: 'Sidebar options', exact: true }).click();
    const requested = page.waitForRequest(chunk.pattern);
    const opened = page.waitForEvent('popup');
    await page.getByRole('menuitem', { name: 'Pop out to another screen', exact: true }).click();
    const popup = await opened;
    await requested;
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
    await expect.poll(() => popup.isClosed()).toBe(true);
  } finally {
    chunk.release();
  }
});

async function requestWallMenu(page: Page, selectWall = false) {
  return page.evaluate((select) => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    const [modelId, model] = [...state.models][0];
    const entities = model.ifcDataStore!.entities;
    const wall = [...entities.expressId].find((id) => entities.getTypeName(id) === 'IfcWall');
    if (wall === undefined) throw new Error('Architecture sample has no IfcWall');
    const globalId = state.toGlobalId(modelId, wall);
    if (select) state.setSelectedEntityId(globalId);
    state.openContextMenu(globalId, 320, 240);
    return globalId;
  }, selectWall);
}

test('#13016 cancels a pending context menu on resize and preserves menu scrolling', async ({ page }) => {
  const chunk = await holdViewerChunk(page, 'src/components/viewer/EntityContextMenu.tsx');
  try {
    await loadArchitectureSample(page);
    const requested = page.waitForRequest(chunk.pattern);
    await requestWallMenu(page);
    await requested;
    await page.setViewportSize({ width: 1200, height: 750 });
    await expect.poll(() => page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().contextMenu.isOpen)).toBe(false);
  } finally {
    chunk.release();
  }

  await requestWallMenu(page);
  const menu = page.getByRole('menu', { name: 'Entity actions' });
  await expect(menu).toBeVisible();
  await menu.dispatchEvent('wheel', { deltaY: 10 });
  await expect(menu).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 })));
  await expect(menu).toBeHidden();
});

test('#13016 consumes Escape while the context menu downloads', async ({ page }) => {
  const chunk = await holdViewerChunk(page, 'src/components/viewer/EntityContextMenu.tsx');
  const menu = page.getByRole('menu', { name: 'Entity actions' });
  let wallId: number;
  try {
    await loadArchitectureSample(page);
    const requested = page.waitForRequest(chunk.pattern);
    wallId = await requestWallMenu(page, true);
    await requested;
    await page.keyboard.press('Escape');
    const state = await page.evaluate(() => {
      const current = globalThis.__ifc_lite_viewer_store__.getState();
      return { open: current.contextMenu.isOpen, selected: current.selectedEntityId };
    });
    expect(state).toEqual({ open: false, selected: wallId });
  } finally {
    chunk.release();
  }
  await requestWallMenu(page);
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  expect(await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().selectedEntityId)).toBe(wallId);
});

test('#13016 consumes Escape while advanced search downloads', async ({ page }) => {
  const chunk = await holdViewerChunk(page, 'src/components/viewer/SearchModal.tsx');
  const dialog = page.getByRole('dialog', { name: 'Advanced Search' });
  const shortcut = 'ControlOrMeta+Shift+F';
  const searchState = () => page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    return { open: state.searchModalOpen, selected: state.selectedEntityId };
  });
  let selectedId: number;
  try {
    await loadArchitectureSample(page);
    selectedId = await page.evaluate(() => {
      const state = globalThis.__ifc_lite_viewer_store__.getState();
      const [modelId, model] = [...state.models][0];
      const id = state.toGlobalId(modelId, model.geometryResult!.meshes[0].expressId);
      state.setSelectedEntityId(id);
      return id;
    });
    await page.locator('canvas[data-viewport="main"]').focus();
    const requested = page.waitForRequest(chunk.pattern);
    await page.keyboard.press(shortcut);
    await requested;
    expect(await searchState()).toEqual({ open: true, selected: selectedId });
    await page.keyboard.press('Escape');
    expect(await searchState()).toEqual({ open: false, selected: selectedId });
  } finally {
    chunk.release();
  }

  await expect(dialog).toBeHidden();
  await page.keyboard.press(shortcut);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Advanced search query' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await searchState()).toEqual({ open: false, selected: selectedId });
});

test('#13016 shows one HUD status while the globe downloads', async ({ page }) => {
  const chunk = await holdViewerChunk(page, 'src/components/viewer/CesiumOverlay.tsx');
  try {
    await loadArchitectureSample(page);
    const requested = page.waitForRequest(chunk.pattern);
    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setCesiumEnabled(true));
    await requested;
    const loading = page.getByRole('status').filter({ hasText: 'Loading 3D context...' });
    await expect(loading).toHaveCount(1);
    await expect(loading).toBeVisible();
    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setCesiumEnabled(false));
    await expect(loading).toHaveCount(0);
  } finally {
    chunk.release();
  }
});

test('#13016 reports an unavailable inline IFCx point cloud on the active viewport', async ({ page }) => {
  const scan = {
    header: { ifcxVersion: 'ifcx_alpha' },
    imports: [],
    schemas: {},
    data: [{ path: 'scan', attributes: {
      'bsi::ifc::class': { code: 'IfcGeographicElement', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcGeographicElement' },
      'points::array': { positions: [[0, 1, 2], [3, 4, 5]] },
    } }],
  };
  // Warm normal IFCx ingestion and the mesh renderer before faulting newly
  // requested feature JS. The production bundler can rename those chunks.
  await page.goto('/?model=/samples/hello-wall.ifcx');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return !state?.loading && [...(state?.models.values() ?? [])]
      .some((model) => (model.geometryResult?.meshes.length ?? 0) > 0);
  }, undefined, { timeout: 120_000 });
  // Keep the app open to observe the error after its automatic reload
  // allowance has already been spent on this deployment.
  await page.evaluate(() => sessionStorage.setItem('ifclite:chunk-skew-reload-ts', String(Date.now())));
  await page.route(/\/assets\/[^/]+\.js$/, (route) => route.abort());
  await page.locator('#file-input-add').setInputFiles({
    name: 'inline-scan.ifcx',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(scan)),
  });
  await expect(page.getByText('Could not display the inline IFCx point cloud.', { exact: true })).toBeVisible();
  // Adding IFCx composes the scan into the open base layer under its original name.
  await expect.poll(() => page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    return [...state.models.values()].some((model) =>
      model.geometryResult?.pointClouds?.some((asset) => asset.chunk.pointCount === 2));
  })).toBe(true);
  await expect(page.locator('[data-viewport] canvas').first()).toBeVisible();
});
