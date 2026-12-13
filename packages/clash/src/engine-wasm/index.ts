/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WASM-backed clash engine (`@ifc-lite/clash/wasm`).
 *
 * Behind a subpath so `@ifc-lite/wasm` never enters the core import graph. The
 * engine reuses the shared orchestrator with a `WasmKernel`, so its results are
 * identical to the TS engine's (the differential test pins this).
 */

import initWasm, * as wasmNs from '@ifc-lite/wasm';
import type { InitInput } from '@ifc-lite/wasm';
import { createLifetime } from '@ifc-lite/wasm-lifecycle';
import { runClash } from '../engine-ts/orchestrator.js';
import type { ClashEngine } from '../engine-ts/index.js';
import type { ClashElement, ClashResult, ClashRule, ClashSettings } from '../types.js';
import { WasmKernel } from './wasm-kernel.js';

/**
 * One instantiation per realm: concurrent calls share it, a failed one is
 * retried by the next call (a transient load error must not break the WASM
 * backend for the whole process), a successful one is kept.
 */
const wasmModule = createLifetime<void, [input?: InitInput, extrasInput?: InitInput]>({
  start: async (_attempt, input, extrasInput) => {
    await (input === undefined ? initWasm() : initWasm({ module_or_path: input }));
    const initExtras = 'initExtras' in wasmNs
      ? (wasmNs as { initExtras?: (arg?: unknown) => Promise<void> }).initExtras
      : undefined;
    if (typeof initExtras === 'function') {
      await (extrasInput === undefined ? initExtras() : initExtras({ module_or_path: extrasInput }));
    }
  },
});

/**
 * Initialize the WASM module once (idempotent). In a browser, call with no
 * arguments — wasm-bindgen resolves both `.wasm` files via `import.meta.url`.
 * In Node (or any non-bundler host), pass the core `.wasm` bytes/URL as `input`
 * and optionally the `pkg-extras` `.wasm` bytes/URL as `extrasInput`.
 */
export function initClashWasm(input?: InitInput, extrasInput?: InitInput): Promise<void> {
  return wasmModule.init(input, extrasInput);
}

export class WasmClashEngine implements ClashEngine {
  async run(
    elements: ClashElement[],
    rules: ClashRule[],
    settings: ClashSettings = {},
  ): Promise<ClashResult> {
    await initClashWasm();
    const worker = new wasmNs.ClashChunkWorker(48 * 1024 * 1024);
    const kernel = new WasmKernel(worker);
    try {
      return await runClash(elements, rules, settings, kernel);
    } finally {
      kernel.dispose();
    }
  }
}

export { WasmKernel } from './wasm-kernel.js';
