/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { prepareExamples } from './published-examples.mjs';
import { model } from './published-models.mjs';
import { checkControls, verify } from './published-oracle.mjs';

export { prepareExamples };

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
  try {
    await page.route('**/model.ifc', route => route.fulfill({ body: fixture.ifc }));
    await Promise.race([exception, (async () => {
      await page.goto(url + '?' + example, { waitUntil: 'commit' });
      await page.waitForFunction(() => window.receipt);
    })()]);
    assert.deepEqual(errors, []);
    assert.ok(wasm, 'No successful WASM response');
    const geometryWorkers = workers.filter(w => w.includes('geometry.worker')).length;
    if (fixture.name === 'doors' && example !== 'streaming') {
      assert.ok(geometryWorkers > 0, 'No geometry worker');
    }
    const receipt = await page.evaluate(() => window.receipt);
    assert.ok(receipt.shift, 'No complete geometry event');
    if (fixture.name !== 'tiny') assert.ok(receipt.types.includes(13), 'Missing type in input stream');
    const unfiltered = [...fixture.expected, ...fixture.volumes];
    if (example === 'original') return checkControls(unfiltered, receipt);
    // The streaming recipe explicitly excludes even orphan types. The
    // whole-model recipes keep them when the entire file is a catalogue.
    const expected = example === 'streaming' ? unfiltered.filter(p => !p.type) : fixture.expected;
    verify(expected, receipt.parts, receipt.shift);
    if (fixture.name === 'doors') {
      assert.ok(receipt.origins > 0, 'Did not exercise a mesh origin');
      assert.ok(receipt.shift[0] > 100000, 'Did not exercise a distant scene origin');
    }
    return { passed: true, example, model: fixture.name, parts: receipt.parts.length, geometryWorkers };
  } catch (error) {
    throw new Error(`${example}/${fixture.name}: ${error.message} ${errors.join(' ')}`, { cause: error });
  } finally {
    await page.close();
  }
}

export async function runExamples(url, examples) {
  const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu'];
  if (process.platform === 'linux') args.push('--enable-features=Vulkan', '--use-vulkan=swiftshader',
    '--use-angle=swiftshader', '--disable-vulkan-surface');
  const chrome = ['/opt/google/chrome/chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    .find(path => existsSync(path));
  const browser = await chromium.launch({ args, executablePath: chrome });
  try {
    const cases = [];
    const doors = model('doors');
    const controls = await runPage(browser, url, 'original', doors);
    for (const fixture of [doors, model('tiny'), model('catalogue')]) {
      for (const name of examples) {
        if (name !== 'original') cases.push(await runPage(browser, url, name, fixture));
      }
    }
    return { chromium: browser.version(), controls, cases };
  } finally {
    await browser.close();
  }
}
