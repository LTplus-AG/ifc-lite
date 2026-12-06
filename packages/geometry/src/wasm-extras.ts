/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as wasmNs from '@ifc-lite/wasm';

/**
 * Load and initialize `@ifc-lite/wasm/extras` if the active wasm module splits
 * secondary exporters/tools out of the cold-start core binary.
 */
export async function ensureWasmExtras(): Promise<void> {
  const initExtras = (wasmNs as { initExtras?: () => Promise<void> }).initExtras;
  if (typeof initExtras === 'function') {
    await initExtras();
  }
}
