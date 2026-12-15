/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { statSync, writeFileSync } from 'node:fs';

// Only the browser transport is replaced. The CLI, benchmark page, tracing
// setup, metrics parser and readiness polling execute their production code.
function page(attached) {
  const init = [];
  const handlers = [];
  let url = '';
  let file;
  const fault = process.env.COLD_AB_CDP_FAULT;
  const adapter = fault === 'software'
    ? { vendor: 'google', architecture: 'swiftshader' } : { vendor: 'nvidia', architecture: 'blackwell' };
  globalThis.__ifc_lite_render_stats__ = () => ({ adapter });
  globalThis.document = { querySelector: () => ({ width: 100, height: 100, files: file ? [file] : [] }) };
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { gpu: { requestAdapter: async () => {
      assert.equal(globalThis.__COLD_AB_UPLOADED, true, 'adapter diagnostics must follow the load clock (#7032)');
      return { info: attached ? { ...adapter, isFallbackAdapter: false } : { architecture: 'test-transport' } };
    } } },
  });
  return {
    on: (event, handler) => { if (event === 'console') handlers.push(handler); },
    addInitScript: async (fn, arg) => { init.push([fn, arg]); },
    url: () => url,
    goto: async (target) => {
      url = fault === 'origin' ? 'http://wrong.invalid/' : target;
      if (attached && fault !== 'index') await (await fetch(target)).text();
      delete globalThis.__IFC_LITE_PERF_TRACE;
      delete globalThis.__IFC_LITE_LOAD_TRACE__;
      globalThis.__COLD_AB_UPLOADED = false;
      for (const [fn, arg] of init) fn(arg);
      assert.equal(globalThis.__IFC_LITE_PERF_TRACE, 1, 'CLI must enable tracing before viewer boot (#7032)');
    },
    waitForSelector: async () => {},
    waitForLoadState: async () => {},
    waitForTimeout: async () => { await new Promise(resolve => setTimeout(resolve, 1)); },
    evaluate: async (fn, arg) => fn(arg),
    screenshot: async ({ path }) => { writeFileSync(path, 'test transport'); },
    setFile,
    locator: () => ({ first: () => ({ setInputFiles: setFile }) }),
  };

  async function setFile(path) {
    if (attached) {
      assert.match(path, /^\//, 'CDP fixture path must be absolute');
      file = {
        size: statSync(path).size,
        slice: () => ({ arrayBuffer: async () => {
          if (fault === 'unreadable') throw new Error('fixture unreadable');
          return new ArrayBuffer(1);
        } }),
      };
    }
    await new Promise(resolve => setTimeout(resolve, 5));
    globalThis.__COLD_AB_UPLOADED = true;
    const names = ['parser.complete', 'geometry.streamComplete'];
    if (process.env.COLD_AB_FINALIZE !== 'missing') names.push('scene.finalize');
    const snapshot = {
      loadId: 'readiness-regression', attrs: {}, start: 0, end: 1,
      spans: names.map(name => ({ name, thread: 'main', start: 0, end: 1 })),
    };
    globalThis.__IFC_LITE_LOAD_TRACE__ = { latest: () => snapshot };
    // A completed load and allocated canvas alone must never pass a cold
    // sample whose renderer has not finalized, the original #7032 defect.
    for (const handler of handlers) handler({ text: () => '[ifc-lite] model.ifc (1.0MB) → 10 meshes, 100 verts in 0.1s' });
  }
}

function browser(attached) {
  return {
    version: () => 'test-transport',
    newContext: async () => ({
      newPage: async () => page(attached),
      newCDPSession: async (target) => ({
        async send(method, params) {
          if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
          if (method === 'DOM.querySelector') return { nodeId: 2 };
          if (method === 'DOM.setFileInputFiles') return target.setFile(params.files[0]);
          throw new Error('Browser command line unavailable');
        },
      }),
      close: async () => {
        if (attached && process.env.COLD_AB_CDP_FAULT === 'cleanup') throw new Error('test context close failed');
      },
    }),
    close: async () => {},
  };
}

export const chromium = {
  executablePath: () => '/test/browser-transport',
  launch: async () => browser(false),
  connectOverCDP: async () => browser(true),
};
