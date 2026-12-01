/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC → GeoParquet 1.1: one row per entity with its plan footprint as WKB.
 * The writer is the BOS `Entities` table with its footprint columns
 * (`rust/export/src/parquet_bos_footprints.rs`), shipped in its own wasm
 * (`@ifc-lite/wasm/geoparquet`, Arrow + Parquet) that is fetched only when a
 * GeoParquet export runs, never with the default engine or the .3dm/CityJSON
 * export payload.
 */

import { initWasmWithRetry } from './wasm-init-retry.js';
import { readNodeWasmBytes } from './node-wasm-bytes.js';

type GeoParquetPayload = typeof import('@ifc-lite/wasm/geoparquet');
let engine: Promise<GeoParquetPayload> | null = null;

/** Import and initialize the GeoParquet wasm once. A failed load is not
 * cached, so a later export retries. */
function loadGeoParquetPayload(): Promise<GeoParquetPayload> {
  engine ??= (async () => {
    const module = await import('@ifc-lite/wasm/geoparquet');
    const bytes = await readNodeWasmBytes('@ifc-lite/wasm/geoparquet_bg.wasm');
    await initWasmWithRetry(async () => { await module.default(bytes ? { module_or_path: bytes } : undefined); }, { label: 'geoparquet-export' });
    return module;
  })();
  engine.catch(() => { engine = null; });
  return engine;
}

/** A finished GeoParquet export. */
export interface GeoParquetExport {
  /** The GeoParquet 1.1 file; `Footprint` (WKB) is the primary geometry column. */
  parquet: Uint8Array;
  /** `EPSG:<code>` when the footprints are in map coordinates, or `null` for IFC world metres. */
  crs: string | null;
  /** What the export could not do (e.g. why it is not georeferenced). */
  warnings: string[];
  /** Entities that carry a footprint. */
  elements: number;
  /** Footprints written as a convex hull because the mesh was too dense to outline. */
  approximated: number;
}

/**
 * Export `content` (raw IFC bytes) as GeoParquet. Unresolvable
 * georeferencing is not an error: the footprints are then in IFC world
 * metres, `crs` is `null` and `warnings` says why.
 */
export async function exportGeoParquet(content: Uint8Array): Promise<GeoParquetExport> {
  return (await loadGeoParquetPayload()).exportGeoParquet(content);
}
