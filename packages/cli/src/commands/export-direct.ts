/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite export` for the formats that take the STEP bytes as they are,
 * without a parse in TypeScript. Only for models such a parse would accept
 * without a word: any other model takes the parsed path, which reports what is
 * wrong with it.
 */

import { basename } from 'node:path';
import { getFlag } from '../output.js';
import { logger } from '../logger.js';
import type { ModelInput } from '../model-input.js';
import type { validateRhinoArgs } from './export-3dm.js';

export const WHOLE_MODEL_EXPORT_FORMATS: ReadonlySet<string> = new Set([
  'ifcx', 'usd', 'hbjson', 'dfjson', 'cityjson', 'cityjsonseq', 'geoparquet',
]);

const BYTE_FORMATS: ReadonlySet<string> = new Set([
  ...WHOLE_MODEL_EXPORT_FORMATS, 'obj', 'gltf', 'glb', 'jsonld', 'step', '3dm',
]);

/** Debug output includes what the parser says while it reads, so it needs the parser. */
export function exportsFromBytes(format: string): boolean {
  return BYTE_FORMATS.has(format) && logger.level() !== 'debug' && !process.env.IFC_DEBUG;
}

export interface DirectExport {
  args: string[];
  input: ModelInput;
  format: string;
  outPath: string | undefined;
  rhinoArgs: ReturnType<typeof validateRhinoArgs> | undefined;
  geoParquetOut: string | undefined;
  /** Printed before the export, once the input is accepted. */
  note: string | undefined;
}

/** Writes the export and returns `true`, or returns `false` when the model needs the parsed path. */
export async function exportDirect({ args, input, format, outPath, rhinoArgs, geoParquetOut, note }: DirectExport): Promise<boolean> {
  const { plainStepModelBytes } = await import('@ifc-lite/parser/step-input');
  const bytes = await plainStepModelBytes(input.bytes);
  if (bytes === undefined) return false;
  if (note) process.stderr.write(note);

  switch (format) {
    case 'cityjson':
    case 'cityjsonseq':
      await (await import('./export-cityjson.js')).exportCityJsonBytes(format, args, bytes);
      break;
    case 'geoparquet':
      await (await import('./export-geoparquet.js')).exportGeoParquetBytes(geoParquetOut!, bytes);
      break;
    case '3dm':
      await (await import('./export-3dm.js')).export3dm(bytes, rhinoArgs!, undefined);
      break;
    case 'hbjson':
    case 'dfjson': {
      const name = getFlag(args, '--name') ?? basename(input.label).replace(/\.(ifc|ifcx|ifczip)$/i, '');
      await (await import('./export-rust-formats.js')).exportEnergyFormatBytes(format, bytes, name, outPath);
      break;
    }
    default:
      await (await import('./export-rust-formats.js')).exportRustFormatBytes(format, args, bytes, undefined, false);
  }
  return true;
}
