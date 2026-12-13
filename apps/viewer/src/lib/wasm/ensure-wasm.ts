/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init from '@ifc-lite/wasm';
import { ensureWasmExtras } from '@ifc-lite/geometry';

let ready: Promise<void> | null = null;
let extrasReady: Promise<void> | null = null;
let extrasLoaded = false;

/** Initialise the core module once per realm, with a retry after a failed load. */
export function ensureWasm(): Promise<void> {
  if (!ready) {
    ready = init().then(
      () => undefined,
      (error) => {
        ready = null;
        throw error;
      },
    );
  }
  return ready;
}

/** Initialise both modules for viewer features that call extras exports. */
export function ensureViewerWasmExtras(): Promise<void> {
  if (!extrasReady) {
    extrasReady = Promise.all([ensureWasm(), ensureWasmExtras()]).then(
      () => {
        extrasLoaded = true;
      },
      (error) => {
        extrasReady = null;
        throw error;
      },
    );
  }
  return extrasReady;
}

/** Whether both modules are ready for a synchronous extras caller. */
export function viewerWasmExtrasLoaded(): boolean {
  return extrasLoaded;
}
