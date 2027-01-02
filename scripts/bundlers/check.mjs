/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #16104. Run after the packed browser job so all imports come from the same
// installed tarballs. Use Vite's real dev optimizer, with a cold cache per case.
import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { model } from '../consumer/published-models.mjs';
import { verify } from '../consumer/published-oracle.mjs';

const root = process.argv[2];
const installed = createRequire(join(root, 'package.json'));
const fixture = model('doors');
const exclude = ['@ifc-lite/geometry', '@ifc-lite/wasm'];
const advice = " Add these settings to defineConfig in vite.config.ts and restart Vite:\n" +
  "  optimizeDeps: { exclude: ['@ifc-lite/geometry', '@ifc-lite/wasm'] },\n" +
  "  worker: { format: 'es' },";
copyFileSync(new URL('./entry.mjs', import.meta.url), join(root, 'main.ts'));
writeFileSync(join(root, 'index.html'), `<!-- index.html -->
<!doctype html>
<canvas id="viewer" style="width: 800px; height: 600px"></canvas>
<script type="module" src="/main.ts"></script>
`);

async function load(browser, url, mode = '', missing = false) {
  const page = await browser.newPage();
  const wasm = [];
  let workers = 0;
  page.on('worker', worker => { if (worker.url().includes('geometry.worker')) workers++; });
  page.on('response', response => {
    if (response.headers()['content-type'] === 'application/wasm' && response.ok()) wasm.push(response.url());
  });
  try {
    await page.route('**/model.ifc', route => route.fulfill({ body: fixture.ifc }));
    if (missing) {
      await page.route('**/ifc-lite_bg.wasm', route => route.fulfill({ status: 404, body: 'Not Found' }));
    }
    await page.goto(url + 'index.html?' + mode, { waitUntil: 'commit' });
    await page.waitForFunction(() => window.receipt, null, { timeout: 60000 });
    const receipt = await page.evaluate(() => window.receipt);
    if (receipt.error) return receipt;
    assert.ok(workers > 0 && wasm.length > 0, 'Expected geometry workers and a WASM response');
    if (mode) {
      assert.deepEqual(wasm.map(path => new URL(path).searchParams.get('provided')), [mode]);
      assert.deepEqual(receipt.ids.sort(), fixture.expected.map(part => part.id).sort());
    } else {
      verify(fixture.expected, receipt.parts, receipt.shift);
      assert.ok(receipt.drawCalls > 0, 'No frame submitted');
    }
    return receipt;
  } finally {
    await page.close();
  }
}

async function check(browser, name, config = {}, failure) {
  const { createServer } = await import(pathToFileURL(installed.resolve(name)).href);
  const server = await createServer({ root, configFile: false, logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 }, ...config });
  try {
    await server.listen();
    const url = server.resolvedUrls.local[0];
    const receipt = await load(browser, url);
    if (failure) {
      assert.equal(receipt.error, failure.message + advice);
      assert.match(receipt.cause, failure.cause);
      assert.equal(receipt.reloads, 0, 'A dev optimizer failure is not a stale deployment');
      if (!config.optimizeDeps) {
        const absent = await load(browser, url, '', true);
        assert.match(absent.error, /^failed to fetch Wasm: 404 /i);
        assert.doesNotMatch(absent.error, /vite\.config/);
      }
    } else {
      assert.ifError(receipt.error);
      if (name === 'vite7' && config.optimizeDeps?.exclude?.includes('@ifc-lite/wasm')) {
        for (const mode of ['url', 'bytes']) assert.ifError((await load(browser, url, mode)).error);
      }
    }
  } finally {
    await server.close();
  }
}

const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu'];
if (process.platform === 'linux') args.push('--enable-features=Vulkan', '--use-vulkan=swiftshader',
  '--use-angle=swiftshader', '--disable-vulkan-surface');
const browser = await chromium.launch({ channel: 'chrome', args });
try {
  await check(browser, 'vite7', {}, {
    message: 'Vite’s dependency cache did not serve a valid ifc-lite_bg.wasm file.', cause: /magic word/i,
  });
  await check(browser, 'vite7', { optimizeDeps: { exclude: ['@ifc-lite/wasm'] } }, {
    message: 'The geometry worker script failed to load from Vite’s dependency cache.',
    cause: /worker script failed to load/,
  });
  await check(browser, 'vite7', { optimizeDeps: { exclude: ['@ifc-lite/geometry'] }, worker: { format: 'es' } });
  await check(browser, 'vite7', { optimizeDeps: { exclude }, worker: { format: 'es' } });
  await check(browser, 'vite');
} finally {
  await browser.close();
}
