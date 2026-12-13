// SPDX-License-Identifier: MPL-2.0
import { chromium } from '@playwright/test';
import { createServer } from '../../apps/viewer/node_modules/vite/dist/node/index.js';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
const dir = resolve(process.argv[2]);
mkdirSync(resolve(dir, 'frames'), { recursive: true });
const server = await createServer({
  root: resolve('apps/viewer'),
  server: { host: '127.0.0.1', port: 46180, strictPort: true, open: false },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 930 } });
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => console.error(e.message.slice(0, 220)));
  await page.goto('http://127.0.0.1:46180/', { waitUntil: 'domcontentloaded' });
  await page.locator('#file-input-open').setInputFiles(resolve(dir, 'cases/1500-left.ifcx'));
  await page.evaluate(async () => {
    window.productStore = (await import('/src/store/index.ts')).useViewerStore;
  });
  await page.waitForFunction(() => {
    const s = window.productStore.getState();
    return !s.loading && s.models.size === 1 && !!s.cameraCallbacks.getViewpoint?.();
  });
  const view = await page.evaluate(() => window.productStore.getState().cameraCallbacks.getViewpoint());
  console.log(view);
  const canvas = page.locator('canvas').first();
  const route = [
    [1.9, 1.3, -5],
    [2.5, 0.5, -3],
    [2.9, 0.3, -1.4],
    [2.8, 0.3, -1.2],
    [2.7, 0.3, -1],
    [2.6, 0.3, -0.8],
    [2.5, 0.3, -0.6],
    [0.24, 0.08, -1.35],
    [0.22, 0.08, -1.3],
    [0.2, 0.08, -1.25],
    [0.18, 0.08, -1.2],
    [0.16, 0.08, -1.15],
    [0.14, 0.08, -1.1],
    [0, 0, 0.7],
    [1.2, 0.5, 3],
  ];
  // Sample continuous passes along the facade and across the handle plate.
  // Leave the original fifteen reference views first for comparison.
  for (const [start, end] of [[2, 6], [7, 12]]) {
    for (let step = 0; step < 24; step++) {
      route.push(route[start].map((v, axis) => v + (route[end][axis] - v) * step / 23));
    }
  }
  for (const [i, offset] of route.entries()) {
    await page.evaluate(
      ({ view, offset }) => {
        const target = { x: view.target.x + 0.65, y: view.target.y + 0.1, z: view.target.z };
        const position = { x: target.x + offset[0], y: target.y + offset[1], z: target.z + offset[2] };
        window.productStore
          .getState()
          .cameraCallbacks.applyViewpoint(
            {
              ...view,
              target,
              position,
              up: { x: 0, y: 1, z: 0 },
              fov: Math.PI / 4,
              projectionMode: 'perspective',
            },
            false,
          );
        window.productFramesRemaining = 6;
      },
      { view, offset },
    );
    // Playwright enforces the deadline even if the renderer stops scheduling frames.
    await page.waitForFunction(() => --window.productFramesRemaining < 0, undefined, {
      polling: 'raf',
      timeout: 10000,
    });
    await canvas.screenshot({ path: resolve(dir, 'frames/' + String(i).padStart(2, '0') + '.png') });
  }
  console.log('Captured', route.length);
} finally {
  await browser?.close();
  await server.close();
}
