/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const viewerRequire = createRequire(new URL('../../../apps/viewer/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(viewerRequire.resolve('vite')));
const args = process.argv.slice(2);
const corpus = args.find(arg => !arg.startsWith('--'));
const measure = args.includes('--timestamps');
const software = args.includes('--software');
const port = Number(process.env.PLAYWRIGHT_PORT ?? 5411);
const server = await createServer({
  configFile: false, server: { host: '127.0.0.1', port, strictPort: true, hmr: false },
  appType: 'custom',
});
server.middlewares.use((req, res, next) => {
  if (req.url !== '/') return next();
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><title>GPU tessellation oracle</title>');
});

const referenceBox = {
  model: 'analytic box', modelSize: 3,
  item: {
    type: 'ParametricExtrusion', entity_id: 1, kind: 0,
    params: [2, 2], depth: 2, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    cpu: { bbox_min: [-1, -1, 0], bbox_max: [1, 1, 2], signed_volume: 8,
      open_edges: 0, non_manifold_edges: 0, outward_normal_ratio: 1,
      vertex_count: 24, triangle_count: 12, cpu_eval_ns: 0 },
  },
};

let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    ...(process.env.GPU_CHROME ? { executablePath: process.env.GPU_CHROME } : {}),
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
      ...(software ? ['--use-vulkan=swiftshader', '--use-angle=swiftshader', '--disable-vulkan-surface'] : [])],
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}`);
  const adapter = await page.evaluate(async ({ measure, software }) => {
    const { createOracle } = await import('/tests/benchmark/gpu-tessellation/corpus-browser.ts');
    globalThis.oracle = await createOracle(measure);
    if (measure && (software || globalThis.oracle.adapter.fallback)) {
      throw new Error('Timing requires a hardware adapter and exclusive benchmark admission');
    }
    return globalThis.oracle.adapter;
  }, { measure, software });
  const shaders = await page.evaluate(() => globalThis.oracle.checkShaders());
  const check = rows => page.evaluate(input => globalThis.oracle.check(input), rows);
  const smoke = await check([referenceBox]);
  if (smoke.verdicts[0]?.reasons.length || smoke.verdicts.length !== 1) {
    throw new Error('Analytic box failed: ' + JSON.stringify(smoke.verdicts));
  }

  const classes = {};
  const failures = [];
  const models = new Set();
  const batch = async (rows) => {
    const { verdicts, batches } = await check(rows);
    if (verdicts.length !== rows.length) throw new Error('A captured item went unclassified');
    for (const row of verdicts) {
      models.add(row.model);
      const stats = classes[row.className] ??= {
        captured: 0, passed: 0, cpuNs: 0, gpuMs: 0, timedBatches: 0, packAndSubmitMs: 0, readbackMs: 0,
      };
      stats.captured++;
      stats.cpuNs += row.cpuNs;
      if (!row.reasons.length) stats.passed++;
      else if (failures.length < 50) failures.push(row);
    }
    if (!measure) return;
    for (const result of batches) {
      const stats = classes[result.className];
      stats.packAndSubmitMs += result.packAndSubmitMs;
      stats.readbackMs += result.readbackMs;
      if (result.gpuMs !== null) {
        stats.gpuMs += result.gpuMs;
        stats.timedBatches++;
      }
    }
  }

  if (corpus) {
    let rows = [];
    for await (const line of createInterface({ input: createReadStream(corpus), crlfDelay: Infinity })) {
      if (!line) continue;
      const row = JSON.parse(line);
      if (rows.length && (rows.length >= 256 || row.model !== rows[0].model)) {
        await batch(rows);
        rows = [];
      }
      rows.push(row);
    }
    if (rows.length) await batch(rows);
    if (!models.size) throw new Error('Capture contains no mesh references');
  }
  console.log(JSON.stringify({ adapter, shaderModules: shaders, analyticBox: 'passed',
    timed: measure, modelsWithCapturedItems: models.size, classes, failures }, null, 2));
  if (Object.values(classes).some(stats => stats.passed !== stats.captured)) process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
