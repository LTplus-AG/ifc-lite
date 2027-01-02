/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureWasm } from './ensure-wasm.js';

const WASM_URL = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const WASM_PATH = fileURLToPath(WASM_URL);

// Minimal valid WebAssembly binary importing `./ifc-lite_bg.js.__missing_import () -> ()`.
// Compiles cleanly with WebAssembly.compile, then throws WebAssembly.LinkError on instantiate
// (the real failure mode when a cached/boot-prewarmed .wasm mismatches the JS glue).
const INCOMPATIBLE_IMPORT_WASM = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x02, 0x25, 0x01,
  0x10, ...Array.from('./ifc-lite_bg.js', (c) => c.charCodeAt(0)),
  0x10, ...Array.from('__missing_import', (c) => c.charCodeAt(0)),
  0x00, 0x00,
]);

describe('ensureWasm link-failure retry', () => {
  it('falls back to fresh init after a cached boot module link failure without reload and preserves concurrent callers', async (t) => {
    if (!existsSync(WASM_PATH)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const goodWasmBytes = readFileSync(WASM_PATH);
    const incompatibleModule = await WebAssembly.compile(INCOMPATIBLE_IMPORT_WASM);
    const originalFetch = globalThis.fetch;
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const globals = globalThis as Record<string, unknown>;
    const prevBoot = globals.__ifcLiteWasmBoot;
    let fetchCalls = 0;

    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response(goodWasmBytes, { headers: { 'Content-Type': 'application/wasm' } });
    }) as typeof fetch;
    Object.defineProperty(globalThis, 'location', {
      value: { protocol: 'https:', href: 'https://viewer.test/' },
      configurable: true,
      writable: true,
    });
    globals.__ifcLiteWasmBoot = {
      url: WASM_URL.href,
      promise: Promise.resolve(incompatibleModule),
    };
    t.after(() => {
      globalThis.fetch = originalFetch;
      if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation);
      else Reflect.deleteProperty(globalThis, 'location');
      if (prevBoot === undefined) Reflect.deleteProperty(globals, '__ifcLiteWasmBoot');
      else globals.__ifcLiteWasmBoot = prevBoot;
    });

    // Attempt 1: concurrent callers share the in-flight promise and reject with LinkError
    // from the cached boot module without hitting fetch.
    const firstA = ensureWasm();
    const firstB = ensureWasm();
    assert.equal(firstA, firstB, 'concurrent callers must share the in-flight promise');
    await Promise.all([
      assert.rejects(firstA, WebAssembly.LinkError),
      assert.rejects(firstB, WebAssembly.LinkError),
    ]);
    assert.equal(fetchCalls, 0, 'first attempt adopted the incompatible boot module');

    // Attempt 2 (no reload; __ifcLiteWasmBoot still holds the failed module):
    // concurrent callers share the retry promise, skip the failed cached module,
    // and succeed via fresh init() fetching the good bytes once.
    const retryA = ensureWasm();
    const retryB = ensureWasm();
    assert.equal(retryA, retryB, 'concurrent retry callers must share the retry promise');
    await Promise.all([retryA, retryB]);
    assert.equal(fetchCalls, 1, 'fresh init fetched good bytes once without re-adopting failed module');

    // Attempt 3: cached resolved promise, zero extra fetches.
    await ensureWasm();
    assert.equal(fetchCalls, 1);
  });
});
