/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { model } from './published-models.mjs';
import { checkControls, verify } from './published-oracle.mjs';

export { prepareExamples } from './published-examples.mjs';

function requireFrame(receipt) {
  assert.ok(receipt.drawCalls > 0, 'No submitted frame with draw calls after upload');
}

async function runPage(browser, url, example, fixture) {
  const page = await browser.newPage();
  const workers = [];
  const errors = [];
  let wasm = false;
  page.on('worker', w => workers.push(w.url()));
  page.on('response', response => {
    if (response.ok() && response.url().endsWith('.wasm')) wasm = true;
  });
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  const exception = new Promise((_, reject) => page.on('pageerror', reject));
  page.setDefaultTimeout(60000);
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Page timed out after 60s')), 60000);
  });
  try {
    await page.route('**/model.ifc', route => route.fulfill({ body: fixture.ifc }));
    if (example === 'quickstart') {
      const wasmBinary = readFileSync('node_modules/@ifc-lite/wasm/pkg/ifc-lite_bg.wasm');
      await page.route('**/ifc-lite_bg.wasm', route =>
        route.fulfill({ contentType: 'application/wasm', body: wasmBinary }));
    }
    const receipt = await Promise.race([exception, deadline, (async () => {
      await page.goto(url + '?' + example, { waitUntil: 'commit' });
      await page.waitForFunction(() => window.receipt);
      return page.evaluate(() => window.receipt);
    })()]);
    assert.deepEqual(errors, []);
    assert.ok(wasm, 'No successful WASM response');
    const geometryWorkers = workers.filter(w => w.includes('geometry.worker')).length;
    const uploadOnly = example === 'streaming';
    const streaming = uploadOnly || example === 'streamGuide' || example === 'mainThread';
    if (fixture.name === 'doors') {
      assert.equal(geometryWorkers > 0, example !== 'mainThread', `${geometryWorkers} geometry workers`);
    }
    assert.ok(receipt.shift, 'No complete geometry event');
    const types = fixture.name === 'doors' ? [[13, 1], [18, 2]] : fixture.name === 'catalogue' ? [[13, 1]] : [];
    assert.deepEqual(receipt.types.sort(([a], [b]) => a - b), types, 'Unexpected type stream');
    if (example === 'original') return checkControls(fixture, receipt);
    // Streaming intentionally excludes orphan types even for a pure library.
    const expected = streaming ? fixture.expected.filter(p => !p.type) : fixture.expected;
    verify(expected, receipt.parts, receipt.shift);
    if (example === 'blank') {
      assert.throws(() => requireFrame(receipt), /No submitted frame/);
      return;
    }
    // The geometry README stops at the parts. The guide draws a frame.
    if (expected.length && !uploadOnly) requireFrame(receipt);
    if (fixture.name === 'doors') {
      assert.ok(receipt.origins > 0, 'Did not exercise a mesh origin');
      assert.ok(receipt.shift[0] > 100000, 'Did not exercise a distant scene origin');
    }
    return { passed: true, example, model: fixture.name, parts: receipt.parts.length, drawCalls: receipt.drawCalls, geometryWorkers };
  } catch (error) {
    throw new Error(`${example}/${fixture.name}: ${error.message} ${errors.join(' ')}`, { cause: error });
  } finally {
    clearTimeout(timer);
    await page.close();
  }
}

export async function runExamples(url, examples) {
  const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu'];
  if (process.platform === 'linux') args.push('--enable-features=Vulkan', '--use-vulkan=swiftshader',
    '--use-angle=swiftshader', '--disable-vulkan-surface');
  // Match the viewer CI lane. Chrome's headless shell cannot reliably
  // allocate WebGPU buffers on software Vulkan.
  const browser = await chromium.launch({ args, channel: 'chrome' });
  try {
    const cases = [];
    const doors = model('doors');
    const controls = await runPage(browser, url, 'original', doors);
    const tiny = model('tiny');
    await runPage(browser, url, 'blank', tiny);
    // These filter placed geometry and reject type-only files.
    const placedOnly = new Set(['index', 'streaming', 'quickstart', 'renderer']);
    for (const fixture of [doors, tiny, model('catalogue')]) {
      for (const name of examples) {
        if (name === 'typeLibrary' && fixture.name !== 'catalogue') continue;
        if (fixture.name === 'catalogue' && placedOnly.has(name)) continue;
        cases.push(await runPage(browser, url, name, fixture));
      }
    }
    return { chromium: browser.version(), controls, cases };
  } finally {
    await browser.close();
  }
}
