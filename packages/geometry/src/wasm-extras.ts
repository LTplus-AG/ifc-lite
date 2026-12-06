/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as wasmNs from '@ifc-lite/wasm';
import { readNodeWasmBytes } from './node-wasm-bytes.js';
import { notifyIfWasmAssetUnavailable } from './wasm-asset-error.js';
import { initWasmWithRetry } from './wasm-init-retry.js';

/**
 * Load and initialize `@ifc-lite/wasm/extras` if the active wasm module splits
 * secondary exporters/tools out of the cold-start core binary.
 *
 * Under Node.js (including Node 20.0+ without `require(esm)`), reads
 * `@ifc-lite/wasm/extras_bg.wasm` from disk and passes the bytes directly.
 * Retries transient fetch failures and notifies the host on missing/stale
 * post-deploy hashed WASM assets.
 */
export async function ensureWasmExtras(input?: unknown): Promise<void> {
  const initExtras = 'initExtras' in wasmNs
    ? (wasmNs as { initExtras?: (arg?: unknown) => Promise<void> }).initExtras
    : undefined;
  if (typeof initExtras !== 'function') return;
  const initArg = input !== undefined ? input : await readNodeWasmBytes('@ifc-lite/wasm/extras_bg.wasm');
  const arg =
    initArg === undefined
      ? undefined
      : typeof initArg === 'object' && initArg !== null && 'module_or_path' in initArg
        ? initArg
        : { module_or_path: initArg };
  try {
    await initWasmWithRetry(
      async () => {
        await initExtras(arg);
      },
      { label: 'wasm-extras' },
    );
  } catch (err) {
    notifyIfWasmAssetUnavailable(err);
    throw err;
  }
}
