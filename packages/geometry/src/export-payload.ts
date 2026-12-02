/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Internal (not a package export): loaders for the separate export wasm
 * payloads, none of which is part of the default engine. */

import { initWasmWithRetry } from './wasm-init-retry.js';
import { readNodeWasmBytes } from './node-wasm-bytes.js';

interface WasmPayload { default(init?: { module_or_path: BufferSource }): Promise<unknown> }

/** A loader that imports and initializes one payload on first call. `load`
 * keeps the `import()` specifier literal at the call site so bundlers split
 * it. A failed load is not cached, so a later export retries. */
function lazyPayload<T extends WasmPayload>(load: () => Promise<T>, wasmSpecifier: string, label: string): () => Promise<T> {
  let engine: Promise<T> | null = null;
  return () => {
    if (engine === null) {
      const pending = (async () => {
        const module = await load();
        const bytes = await readNodeWasmBytes(wasmSpecifier);
        await initWasmWithRetry(async () => { await module.default(bytes ? { module_or_path: bytes } : undefined); }, { label });
        return module;
      })();
      // Once per load, and only while it is still the cached one: a retry
      // started by an earlier rejection handler must not be dropped.
      pending.catch(() => { if (engine === pending) engine = null; });
      engine = pending;
    }
    return engine;
  };
}

/** `@ifc-lite/wasm/rhino`: the Rhino scene builder and the CityJSON writer,
 * fetched on the first .3dm or CityJSON export. */
export const loadExportPayload = lazyPayload(() => import('@ifc-lite/wasm/rhino'), '@ifc-lite/wasm/rhino_bg.wasm', 'rhino-export');

/** `@ifc-lite/wasm/geoparquet`: the GeoParquet writer (Arrow + Parquet),
 * fetched on the first GeoParquet export. */
export const loadGeoParquetPayload = lazyPayload(() => import('@ifc-lite/wasm/geoparquet'), '@ifc-lite/wasm/geoparquet_bg.wasm', 'geoparquet-export');
