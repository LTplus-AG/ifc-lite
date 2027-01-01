/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as wasmNs from '@ifc-lite/wasm';

let inFlight: Promise<boolean> | null = null;
let loaded = false;

/** True once the optional raster decoder is loaded or compiled directly into the engine. */
export function isOptionalBlobRasterDecoderLoaded(): boolean {
  if (loaded) return true;
  if ('ENGINE_BINARY_URL' in wasmNs && wasmNs.ENGINE_BINARY_URL !== null) {
    loaded = true;
    return true;
  }
  return false;
}

/**
 * Lazily load the optional `@ifc-lite/wasm/extras` bundle so embedded
 * `IfcBlobTexture` PNG/JPEG payloads decode with the same Rust decoder.
 *
 * Unlike `ensureWasmExtras()`, a missing/offline/CSP-blocked extras bundle
 * never throws or dispatches `WASM_ASSET_UNAVAILABLE_EVENT`: the model still
 * opens with identical geometry and a clear warning.
 */
export function ensureOptionalBlobRasterDecoder(): Promise<boolean> {
  if (isOptionalBlobRasterDecoderLoaded()) return Promise.resolve(true);
  const initExtras = 'initExtras' in wasmNs
    ? (wasmNs as { initExtras?: () => Promise<void> }).initExtras
    : undefined;
  if (typeof initExtras !== 'function') return Promise.resolve(false);
  if (inFlight) return inFlight;

  const pending = initExtras().then(
    () => {
      loaded = true;
      return true;
    },
    (err: unknown) => {
      console.warn(
        '[ifc-lite] Embedded IfcBlobTexture decoder could not be loaded; continuing without embedded raster textures:',
        err,
      );
      return false;
    },
  ).finally(() => {
    if (inFlight === pending) inFlight = null;
  });
  inFlight = pending;
  return pending;
}
