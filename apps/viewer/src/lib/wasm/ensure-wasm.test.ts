/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileSharedWasmModule } from '@ifc-lite/geometry';
import { ensureWasm } from './ensure-wasm.js';

const WASM_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', '..', '..', 'packages', 'wasm', 'pkg', 'ifc-lite_bg.wasm',
);

describe('ensureWasm shared module reuse', () => {
  it('clears the cached promise after a failed init and reuses the shared module on retry', async (t) => {
    if (!existsSync(WASM_PATH)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const wasmBytes = readFileSync(WASM_PATH);
    const originalFetch = globalThis.fetch;
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    let failFetch = true;
    let fetchCalls = 0;

    globalThis.fetch = (async () => {
      fetchCalls++;
      if (failFetch) throw new TypeError('network down');
      return new Response(wasmBytes, { headers: { 'Content-Type': 'application/wasm' } });
    }) as typeof fetch;
    Object.defineProperty(globalThis, 'location', {
      value: { protocol: 'https:', href: 'https://viewer.test/' },
      configurable: true,
      writable: true,
    });
    t.after(() => {
      globalThis.fetch = originalFetch;
      if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation);
      else Reflect.deleteProperty(globalThis, 'location');
    });

    // First attempt fails and must clear `ready` so a retry can succeed.
    await assert.rejects(() => ensureWasm());

    // Populate the shared module memo (as boot prewarm or worker pool does).
    failFetch = false;
    fetchCalls = 0;
    const shared = await compileSharedWasmModule();
    assert.ok(shared instanceof WebAssembly.Module);
    assert.equal(fetchCalls, 1);

    // Retry of ensureWasm() must reuse the shared module with zero additional fetch calls.
    await ensureWasm();
    assert.equal(fetchCalls, 1, 'ensureWasm must reuse the shared WebAssembly.Module without re-fetching');

    // Subsequent calls return the cached ready promise without extra fetches.
    await ensureWasm();
    assert.equal(fetchCalls, 1);
  });
});
