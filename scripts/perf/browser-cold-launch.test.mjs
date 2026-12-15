/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as launcher from './browser-cold-launch.mjs';

const { coldAbBrowserArgs, DEFAULT_COLD_AB_GPU_ARGS } = launcher;

// The module exists on main. Assert capability inside each test so reverting
// the new exports produces failed assertions instead of a module-load error.
function operation(name) {
  assert.equal(typeof launcher[name], 'function', `launcher provides ${name}`);
  return launcher[name];
}

test('#13791 preserves local launch options and passes an attachment deadline', async () => {
  const openColdAbBrowser = operation('openColdAbBrowser');
  const calls = [];
  const browser = {};
  const chromium = {
    launch(options) { calls.push(['launch', options]); return browser; },
    connectOverCDP(...args) { calls.push(['attach', ...args]); return browser; },
  };
  const options = { headless: true, args: coldAbBrowserArgs({}) };
  assert.deepEqual(options.args, DEFAULT_COLD_AB_GPU_ARGS);
  assert.equal(await openColdAbBrowser(chromium, options, null, 100), browser);
  assert.equal(await openColdAbBrowser(chromium, options, 'http://browser.invalid:9222', 100), browser);
  assert.deepEqual(calls, [
    ['launch', options], ['attach', 'http://browser.invalid:9222', { timeout: 100, noDefaults: true }],
  ]);
  chromium.connectOverCDP = () => { throw new Error('private connection details'); };
  await assert.rejects(openColdAbBrowser(chromium, options, 'http://browser.invalid:9222', 100), {
    message: 'Could not attach to the Chromium CDP endpoint',
  });
});

test('#13791 creates fresh contexts without touching caller contexts', async () => {
  const openColdAbContext = operation('openColdAbContext');
  const existing = { close() { assert.fail('caller context closed'); } };
  let created = 0;
  const browser = {
    contexts() { return [existing]; },
    async newContext() { return { serial: ++created }; },
  };
  const race = async (promise) => promise;
  const close = () => assert.fail('successful setup closed its context');
  assert.deepEqual(await openColdAbContext(browser, 100, race, close), { serial: 1 });
  assert.deepEqual(await openColdAbContext(browser, 100, race, close), { serial: 2 });
  assert.deepEqual(browser.contexts(), [existing]);
});

test('#13791 cleans up a context that arrives after the setup deadline', async () => {
  const openColdAbContext = operation('openColdAbContext');
  let resolveContext;
  const late = {};
  const closed = [];
  const browser = { newContext: () => new Promise((resolve) => { resolveContext = resolve; }) };
  await assert.rejects(openColdAbContext(browser, 100,
    async () => { throw new Error('deadline'); },
    async (context) => { closed.push(context); },
  ), /deadline/);
  resolveContext(late);
  await Promise.resolve();
  assert.deepEqual(closed, [late]);
});

test('#13791 resolves a browser-visible origin independently of the listen port', () => {
  const coldAbViewerOrigin = operation('coldAbViewerOrigin');
  assert.equal(coldAbViewerOrigin(3000, null), 'http://localhost:3000');
  assert.equal(coldAbViewerOrigin(80, null), 'http://localhost');
  assert.equal(coldAbViewerOrigin(3000, 'http://viewer.invalid:80/'), 'http://viewer.invalid');
  assert.equal(coldAbViewerOrigin(3000, 'https://viewer.invalid:8443/'), 'https://viewer.invalid:8443');
  for (const input of ['file:///foo', 'https://viewer.invalid/dist', 'https://a:b@viewer.invalid', 'https://viewer.invalid/?a=1']) {
    assert.throws(() => coldAbViewerOrigin(3000, input), /HTTP\(S\) origin/);
  }
});

test('#13791 rejects software, unknown and mismatched renderer adapters', () => {
  const isHardwareColdAbAdapter = operation('isHardwareColdAbAdapter');
  const hardware = { vendor: 'nvidia', architecture: 'blackwell', fallback: false,
    renderer: { vendor: 'nvidia', architecture: 'blackwell' } };
  assert.equal(isHardwareColdAbAdapter(hardware), true);
  for (const candidate of [
    null, { ...hardware, fallback: null }, { ...hardware, fallback: true },
    { ...hardware, vendor: 'unknown', architecture: 'unknown', renderer: { vendor: 'unknown', architecture: 'unknown' } },
    { ...hardware, vendor: 'intel', architecture: ' ', renderer: { vendor: 'intel', architecture: ' ' } },
    { ...hardware, renderer: null }, { ...hardware, description: 'SwiftShader' },
    { ...hardware, renderer: { vendor: 'intel', architecture: 'gen-12' } },
  ]) assert.equal(isHardwareColdAbAdapter(candidate), false);
});

test('#13791 opens the staged fixture on the browser host through its file input', async () => {
  const setColdAbCdpFile = operation('setColdAbCdpFile');
  const calls = [];
  const session = {
    async send(method, params) {
      calls.push([method, params]);
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: 2 };
    },
  };
  const path = 'C:/fixtures/large.ifc';
  await setColdAbCdpFile(session, path);
  assert.deepEqual(calls, [
    ['DOM.getDocument', undefined],
    ['DOM.querySelector', { nodeId: 1, selector: 'input[type="file"]' }],
    ['DOM.setFileInputFiles', { nodeId: 2, files: [path] }],
  ]);
  await assert.rejects(setColdAbCdpFile({ send: async () => ({ root: { nodeId: 1 }, nodeId: 0 }) }, path), /unavailable/);
});

test('#13791 records GPU launch switches without including caller arguments or paths', async () => {
  const readColdAbGpuFlags = operation('readColdAbGpuFlags');
  const session = {
    async send(method) {
      assert.equal(method, 'Browser.getBrowserCommandLine');
      return { arguments: ['chrome', '--user-data-dir=/private/profile', '--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan,Other', '--use-vulkan', '--disable-gpu-vsync'] };
    },
  };
  assert.deepEqual(await readColdAbGpuFlags(session), ['--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan', '--use-vulkan', '--disable-gpu-vsync']);
  assert.equal(await readColdAbGpuFlags({ send: async () => { throw new Error('unsupported'); } }), null);
});
