/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Direct byte-backed export path for formats that consume raw validated STEP
 * bytes without needing a TypeScript `IfcDataStore` or `bim.query()` scan.
 *
 * Uses `@ifc-lite/parser/step-input` (the repo's single STEP validator plus a
 * scan of all records), so damaged files fail or warn with the same exit code
 * and messages as on the full parse path.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { logger } from '../logger.js';
import { fatal, getFlag } from '../output.js';
import type { validateRhinoArgs } from './export-3dm.js';

export const KNOWN_EXPORT_FORMATS = new Set([
  'csv', 'json', 'ifc', 'obj', 'gltf', 'glb', 'jsonld', 'step', 'ifcx', 'usd',
  '3dm', 'hbjson', 'dfjson', 'cityjson', 'cityjsonseq', 'geoparquet',
]);

export const WHOLE_MODEL_EXPORT_FORMATS = new Set([
  'ifcx', 'usd', 'hbjson', 'dfjson', 'cityjson', 'cityjsonseq', 'geoparquet',
]);

const RUST_DIRECT_FORMATS = new Set(['obj', 'gltf', 'glb', 'jsonld', 'ifcx', 'usd', 'step']);

/**
 * Read a model input and run the canonical STEP/IFCZIP validation + readable-
 * record guard without constructing a TypeScript columnar store.
 */
export async function loadValidatedStepBytes(filePath: string): Promise<Uint8Array> {
  const input = filePath.startsWith('oci://')
    ? await (await import('../model-input.js')).readModelInput(filePath)
    : { bytes: await readFile(filePath), label: filePath };
  const { validateStepModelBytes, IfcInputError } = await import('@ifc-lite/parser/step-input');
  // As in `loader.ts`: the parser's own console lines are debug detail, its
  // diagnostics say that records are missing and go to stderr (#7610).
  const origWarn = console.warn;
  console.warn = (...parts: unknown[]) => logger.debug(`parser: ${parts.map(String).join(' ')}`);
  try {
    return await validateStepModelBytes(input.bytes, input.label, (m) => {
      logger.warn(`Warning: ${input.label}: ${m}`);
    });
  } catch (err) {
    if (!(err instanceof IfcInputError)) throw err;
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  } finally {
    console.warn = origWarn;
  }
}

export interface DirectExportParams {
  args: string[];
  filePath: string;
  format: string;
  outPath: string | undefined;
  filterRequested: boolean;
  wholeModelFormat: boolean;
  rhinoArgs: ReturnType<typeof validateRhinoArgs> | undefined;
  geoParquetOut: string | undefined;
}

/**
 * Attempt to execute an export directly from validated STEP bytes.
 * Returns `true` when handled, or `false` when the caller must run the parsed
 * TypeScript model path (tabular/IFC formats or filtered isolating exports).
 */
export async function tryExportDirect(params: DirectExportParams): Promise<boolean> {
  const {
    args,
    filePath,
    format,
    outPath,
    filterRequested,
    wholeModelFormat,
    rhinoArgs,
    geoParquetOut,
  } = params;

  const canSkipParse = wholeModelFormat || !filterRequested;
  if (!canSkipParse) return false;

  if (RUST_DIRECT_FORMATS.has(format)) {
    const bytes = await loadValidatedStepBytes(filePath);
    if (filterRequested && wholeModelFormat) {
      process.stderr.write(`Note: --type/--storey/--where/--limit do not apply to ${format.toUpperCase()}; exporting the whole model.\n`);
    }
    const { exportRustFormatBytes } = await import('./export-rust-formats.js');
    await exportRustFormatBytes(format, args, bytes, undefined, false);
    return true;
  }

  if (format === 'cityjson' || format === 'cityjsonseq') {
    const bytes = await loadValidatedStepBytes(filePath);
    if (filterRequested) {
      process.stderr.write(`Note: --type/--storey/--where/--limit do not apply to ${format.toUpperCase()}; exporting the whole model.\n`);
    }
    const { exportCityJsonBytes } = await import('./export-cityjson.js');
    await exportCityJsonBytes(format, args, bytes);
    return true;
  }

  if (format === 'geoparquet') {
    const bytes = await loadValidatedStepBytes(filePath);
    if (filterRequested) {
      process.stderr.write(`Note: --type/--storey/--where/--limit do not apply to ${format.toUpperCase()}; exporting the whole model.\n`);
    }
    const { exportGeoParquetBytes } = await import('./export-geoparquet.js');
    await exportGeoParquetBytes(geoParquetOut!, bytes);
    return true;
  }

  if (format === '3dm') {
    const bytes = await loadValidatedStepBytes(filePath);
    const { export3dm } = await import('./export-3dm.js');
    await export3dm(bytes, rhinoArgs!, undefined);
    return true;
  }

  if (format === 'hbjson' || format === 'dfjson') {
    const bytes = await loadValidatedStepBytes(filePath);
    if (filterRequested) {
      process.stderr.write(`Note: --type/--storey/--where/--limit do not apply to ${format.toUpperCase()}; exporting the whole model.\n`);
    }
    const name = getFlag(args, '--name') ?? basename(filePath).replace(/\.(ifc|ifcx|ifczip)$/i, '');
    const { exportEnergyFormatBytes } = await import('./export-rust-formats.js');
    await exportEnergyFormatBytes(format, bytes, name, outPath);
    return true;
  }

  if (!KNOWN_EXPORT_FORMATS.has(format)) {
    await loadValidatedStepBytes(filePath);
    fatal(`Unknown format: ${format}. Supported: csv, json, ifc, obj, gltf, glb, jsonld, step, ifcx, usd, 3dm, hbjson, dfjson, cityjson, cityjsonseq, geoparquet`);
  }

  return false;
}
