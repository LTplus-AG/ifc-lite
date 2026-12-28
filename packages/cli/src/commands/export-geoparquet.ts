/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite export <file> --format geoparquet`: every entity with its plan
 * footprint as a GeoParquet 1.1 file, through the Rust writer in the separate
 * GeoParquet wasm (`@ifc-lite/wasm/geoparquet`).
 *
 * A whole-model format: the entity filters do not apply. Georeferencing that
 * cannot be resolved is a warning, and the footprints are then in IFC world
 * metres with no CRS. A model with no footprint at all (no placed render
 * geometry) is refused rather than written as a file of null geometries.
 */

import { exportGeoParquet as runGeoParquetExport } from '@ifc-lite/geometry';
import { getFlag, fatal, writeOutput } from '../output.js';
import type { IfcDataStore } from '@ifc-lite/parser';

/** The `--out` path, checked before the model loads: Parquet is binary, so
 * like GLB and 3DM it is never written to stdout. */
export function geoParquetOutPath(args: string[]): string {
  const out = getFlag(args, '--out');
  if (!out) fatal('--out is required for GeoParquet export (binary output)');
  return out;
}

export async function exportGeoParquetBytes(out: string, bytes: Uint8Array): Promise<void> {
  if (bytes.byteLength === 0) throw new Error('Export: the parsed model kept no source bytes');
  const result = await runGeoParquetExport(bytes);
  for (const warning of result.warnings) process.stderr.write(`Warning: ${warning}\n`);
  if (result.elements === 0) {
    fatal('GeoParquet export produced 0 footprints: no element has placed geometry with a plan outline (see any warnings above).');
  }
  await writeOutput(result.parquet, out);
  process.stderr.write(
    `GeoParquet: ${result.elements} footprint(s)` +
      (result.approximated > 0 ? ` (${result.approximated} convex hull)` : '') +
      `, ${result.crs ?? 'IFC world coordinates (no CRS)'}\n`,
  );
}

export async function exportGeoParquet(out: string, store: IfcDataStore): Promise<void> {
  if (store.source.byteLength === 0) throw new Error('Export: the parsed model kept no source bytes');
  await exportGeoParquetBytes(out, store.source.materialize());
}
