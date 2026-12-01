/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC → GeoParquet 1.1: one row per entity with its plan footprint as WKB.
 * The writer is the BOS `Entities` table with its footprint columns
 * (`rust/export/src/parquet_bos_footprints.rs`), shipped in the separate
 * export payload (`@ifc-lite/wasm/rhino`) like CityJSON.
 */

import { loadExportPayload } from './export-payload.js';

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
  const engine = await loadExportPayload();
  return engine.exportGeoParquet(content);
}
