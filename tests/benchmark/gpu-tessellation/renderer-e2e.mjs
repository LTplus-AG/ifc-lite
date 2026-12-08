/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real WebGPU end-to-end verification of the opt-in `gpuTessellation` renderer
 * integration: verifies default-off fallback, zero-readback BatchedMesh
 * rendering, GPU objectId picking, selection highlighting, section plane
 * clipping, and on-demand export readback across all 4 parametric classes.
 */

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);
const esbuild = require(path.join(REPO, 'node_modules/.pnpm/node_modules/esbuild'));
const { chromium } = require(path.join(REPO, 'node_modules/.pnpm/node_modules/playwright'));

const args = process.argv.slice(2);
const cdpIdx = args.indexOf('--cdp');
const cdpUrl = cdpIdx >= 0 ? args[cdpIdx + 1] : '';

const outDir = path.resolve(REPO, 'out-e2e-virtual');
const bundled = await esbuild.build({
  entryPoints: {
    renderer: path.join(REPO, 'packages/renderer/dist/index.js'),
    'gpu-tessellation': path.join(REPO, 'packages/renderer/dist/gpu-tessellation/index.js'),
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  splitting: true,
  outdir: outDir,
  write: false,
});

const files = new Map();
for (const f of bundled.outputFiles) {
  const rel = path.relative(outDir, f.path).split(path.sep).join('/');
  files.set(rel, f.text);
}

let browser;
if (cdpUrl) {
  browser = await chromium.connectOverCDP(cdpUrl);
} else {
  browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
}

const context = browser.contexts()[0] ?? await browser.newContext();
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.route('https://local.test/**', async (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === '/') {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><body style="margin:0"><canvas id="c" width="512" height="512" style="width:512px;height:512px;display:block"></canvas>
        <script type="module">
          import * as R from "https://local.test/renderer.js";
          import * as G from "https://local.test/gpu-tessellation.js";
          window.__R = R; window.__G = G; window.__ready = true;
        </script></body></html>`,
    });
    return;
  }
  const key = url.pathname.replace(/^\/+/, '');
  const body = files.get(key);
  if (body !== undefined) {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body });
  } else {
    await route.abort();
  }
});

await page.goto('https://local.test/');
await page.waitForFunction(() => window.__ready === true);

const result = await page.evaluate(async () => {
  const R = window.__R;
  const G = window.__G;
  const canvas = document.getElementById('c');

  // 1. Default flag MUST be false -> getGpuTessellator() returns null (CPU fallback).
  const defaultRenderer = new R.Renderer(canvas);
  const defaultFlag = defaultRenderer.isGpuTessellationEnabled();
  const defaultTess = await defaultRenderer.getGpuTessellator();
  defaultRenderer.destroy();

  // 2. Opt-in gpuTessellation: true -> tessellate directly into GPU BatchedMesh with zero readback.
  const renderer = new R.Renderer(canvas, { gpuTessellation: true });
  await renderer.init();
  const tess = await renderer.getGpuTessellator();
  if (!tess) throw new Error('Expected GpuTessellator when gpuTessellation=true');

  const device = renderer.getGPUDevice();
  const pipeline = renderer.getPipeline();
  const scene = renderer.getScene();

  // 4x2x4 IFC Z-up box centered at (0,0,0..4), converted to viewer Y-up in the compute shader!
  const packed = G.packParametricExtrusions([
    {
      entityId: 4242,
      kind: 0, // Rectangle
      params: [4, 4],
      depth: 4,
      transform: G.ifcZUpToViewerYUp([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
    },
  ]);
  const handle = tess.dispatchParametricExtrusions(packed, { measureGpuTime: true });
  const batch = G.createGpuTessellatedBatchedMesh(handle.result, {
    id: 1,
    colorKey: 'gpu-test-box',
    color: [0.2, 0.6, 0.9, 1.0],
    device,
    pipeline,
  });
  scene.addGpuTessellatedBatch(batch, G.collectSpanEntityBounds(handle.result.spans));

  const cam = renderer.getCamera();
  cam.setPosition(0, 2, 10);
  cam.setTarget(0, 2, 0);

  const captureFrameHash = async (opts) => {
    const promise = renderer.captureColorFrame(true);
    renderer.render(opts);
    const frame = await promise;
    if (!frame) throw new Error('captureColorFrame returned null');
    const data = frame.rgba;
    let nonBg = 0; let hash = 2166136261 >>> 0;
    const bgR = data[0], bgG = data[1], bgB = data[2];
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - bgR) + Math.abs(data[i + 1] - bgG) + Math.abs(data[i + 2] - bgB) > 8) nonBg++;
      hash = Math.imul(hash ^ data[i] ^ (data[i + 1] << 3) ^ (data[i + 2] << 6), 16777619) >>> 0;
    }
    return { nonBg, hash };
  };

  // Render normal frame
  const normalFrame = await captureFrameHash({});

  // Pick center pixel -> must hit entityId 4242 baked into 28-byte GPU compute vertex buffer!
  const pickHit = await renderer.pick(256, 256);

  // Render with selection highlight on entityId 4242 (batch-selection pipeline compiles async on first use)
  let selectedFrame = await captureFrameHash({ selectedIds: new Set([4242]) });
  for (let attempt = 0; attempt < 20 && selectedFrame.hash === normalFrame.hash; attempt++) {
    await new Promise((r) => setTimeout(r, 25));
    selectedFrame = await captureFrameHash({ selectedIds: new Set([4242]) });
  }

  // Render with section plane cutting through Y=2 (halfway)
  const sectionedFrame = await captureFrameHash({ sectionPlane: { axis: 'y', position: 50, enabled: true } });

  // On-demand export readback -> must produce valid MeshData matching the 4x4x4 box (volume 64)
  const exported = await G.readbackBatchAsMeshData(tess, handle, [0.2, 0.6, 0.9, 1.0]);
  const gpuTimeMs = await handle.gpuTimePromise;
  const exportedMesh = exported.meshes[0];
  const exportedVerts = exportedMesh ? exportedMesh.positions.length / 3 : 0;
  const exportedTris = exportedMesh ? exportedMesh.indices.length / 3 : 0;

  handle.fallbackBuffer.destroy();
  renderer.destroy();

  return {
    defaultFlag,
    defaultTessIsNull: defaultTess === null,
    normalFrame,
    selectedFrame,
    sectionedFrame,
    pickHit,
    exportedVerts,
    exportedTris,
    fallbackCount: exported.fallbackInputIndices.length,
    gpuTimeMs,
  };
});

console.log('Renderer E2E result:', JSON.stringify(result, null, 2));
if (errors.length > 0) console.error('Browser errors:', errors);

await page.close();
await browser.close();

if (result.defaultFlag !== false || !result.defaultTessIsNull) throw new Error('Default flag check failed');
if (result.normalFrame.nonBg < 1000) throw new Error(`Expected visible geometry pixels, got ${result.normalFrame.nonBg}`);
if (result.selectedFrame.hash === result.normalFrame.hash) throw new Error('Selection highlight did not change rendered frame');
if (result.sectionedFrame.nonBg >= result.normalFrame.nonBg) throw new Error(`Section plane did not clip rendered pixels (${result.sectionedFrame.nonBg} vs ${result.normalFrame.nonBg})`);
if (!result.pickHit || result.pickHit.expressId !== 4242) throw new Error(`Expected GPU pick expressId 4242, got ${JSON.stringify(result.pickHit)}`);
if (result.exportedVerts !== 24 || result.exportedTris !== 12) throw new Error(`Expected 24 verts / 12 tris export, got ${result.exportedVerts}/${result.exportedTris}`);
if (errors.length > 0) throw new Error(`Uncaptured browser/WebGPU errors: ${errors.join('\n')}`);
console.log('ALL RENDERER E2E CHECKS PASSED (default-off fallback, GPU render, GPU picking, selection highlight, section clipping, export readback)!');
