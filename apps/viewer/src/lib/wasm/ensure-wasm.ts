/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init from '@ifc-lite/wasm';
import { compileSharedWasmModule, ensureWasmExtras } from '@ifc-lite/geometry';

let ready: Promise<void> | null = null;
const failedSharedModules = new WeakSet<WebAssembly.Module>();
let extrasReady: Promise<void> | null = null;
let extrasLoaded = false;

/** Initialise the core module once per realm, with a retry after a failed load. */
export function ensureWasm(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      // Reuse the session's shared compiled WebAssembly.Module (boot prewarm /
      // worker pool) in browser realms instead of re-fetching and re-compiling.
      // Never re-adopt a cached/boot module that already failed to link in this
      // realm so the next attempt can run a fresh wasm-bindgen init().
      // Node/file realms skip fetch(file://) and use wasm-bindgen's own init().
      const shared = typeof location !== 'undefined' && location.protocol !== 'file:'
        ? await compileSharedWasmModule()
        : null;
      const module = shared && !failedSharedModules.has(shared) ? shared : null;
      try {
        await (module ? init({ module_or_path: module }) : init());
      } catch (error) {
        // Track the failed module locally rather than evicting the shared memo:
        // pool workers fall back independently if structured-clone/linking fails.
        if (module) failedSharedModules.add(module);
        throw error;
      }
    })().catch((error) => {
      ready = null;
      throw error;
    });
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
