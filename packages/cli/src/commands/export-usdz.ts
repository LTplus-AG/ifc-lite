/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CLI handler for `ifc-lite export <file> --format usdz`.
 */

import { writeFile } from 'node:fs/promises';
import {
  exportUsdzFromIfc,
  normalizeUsdzArchiveResources,
  type UsdzExportOptions,
  type UsdzUnits,
  type UsdzUpAxis,
} from '@ifc-lite/export';
import { unwrapIfcZipWithResources, type IfcDataStore } from '@ifc-lite/parser';
import { resolveRetainedArchiveResources } from '../loader.js';
import { logger } from '../logger.js';
import { readModelInput } from '../model-input.js';
import { fatal, getFlag, hasFlag } from '../output.js';

export function parseUsdzCliOptions(args: string[]): UsdzExportOptions {
  const unitsRaw = getFlag(args, '--units');
  if (unitsRaw !== undefined && unitsRaw !== 'centimeters' && unitsRaw !== 'meters') {
    fatal(`Invalid --units "${unitsRaw}" for USDZ. Supported: centimeters, meters`);
  }
  const upRaw = getFlag(args, '--up-axis');
  if (upRaw !== undefined && upRaw !== 'Y' && upRaw !== 'Z') {
    fatal(`Invalid --up-axis "${upRaw}" for USDZ. Supported: Y, Z`);
  }
  return {
    units: unitsRaw as UsdzUnits | undefined,
    upAxis: upRaw as UsdzUpAxis | undefined,
    centerAtOrigin: !hasFlag(args, '--no-center'),
    includeTextures: !hasFlag(args, '--no-textures'),
  };
}

/** Export a phone-ready, uncompressed 64-byte-aligned `.usdz` archive. */
export async function exportUsdzCli(
  args: string[],
  filePath: string,
  store: IfcDataStore,
): Promise<void> {
  const outPath = getFlag(args, '--out');
  if (!outPath) fatal('--out <file.usdz> is required for USDZ export (binary output)');
  if (store.source.byteLength === 0) {
    fatal('USDZ export needs the source IFC bytes, which this store did not retain.');
  }

  const options = parseUsdzCliOptions(args);
  let resources: ReadonlyMap<string, Uint8Array> | undefined;
  const retained = await resolveRetainedArchiveResources(store);
  if (retained) {
    if (retained.incomplete) {
      logger.warn('Some sibling image resources in the .ifczip archive were omitted because they exceeded archive extraction limits.');
    }
    if (retained.resources.size > 0) resources = retained.resources;
  } else if (/\.ifczip$/i.test(filePath)) {
    const raw = await readModelInput(filePath);
    const exact = new Uint8Array(raw.bytes.byteLength);
    exact.set(raw.bytes);
    const unwrapped = await unwrapIfcZipWithResources(exact.buffer);
    if (unwrapped.resourcesIncomplete) {
      logger.warn('Some sibling image resources in the .ifczip archive were omitted because they exceeded archive extraction limits.');
    }
    const normalized = normalizeUsdzArchiveResources(unwrapped);
    if (normalized.size > 0) resources = normalized;
  }
  const bytes = store.source.materialize();
  const result = await exportUsdzFromIfc(bytes, resources ? { ...options, resources } : options);

  for (const warning of result.warnings) logger.warn(warning);
  await writeFile(outPath, result.bytes);
  process.stderr.write(
    `Wrote USDZ (${result.bytes.byteLength} bytes, upAxis=${result.upAxis}, metersPerUnit=${result.metersPerUnit}, ${result.textureCount} textures) to ${outPath}\n`,
  );
}
