/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CLI adapter for `--format radiance` (daylight simulation files).
 */

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  exportRadianceFromIfc,
  packRadianceBundle,
  type RadianceExportOptions,
  type RadianceSkyType,
} from '@ifc-lite/export';
import type { IfcDataStore } from '@ifc-lite/parser';
import { fatal, getFlag } from '../output.js';
import { logger } from '../logger.js';

function getRequiredFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  if (idx + 1 >= args.length) {
    fatal(`${flag} requires a value`);
  }
  return args[idx + 1];
}

function parseFiniteFlag(args: string[], flag: string): number | undefined {
  const raw = getRequiredFlag(args, flag);
  if (raw === undefined) return undefined;
  if (raw.trim() === '') {
    fatal(`${flag} requires a finite numeric value, got "${raw}"`);
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    fatal(`${flag} requires a finite numeric value, got "${raw}"`);
  }
  return parsed;
}

export function parseRadianceCliOptions(args: string[], fallbackName: string): RadianceExportOptions {
  const skyRaw = getRequiredFlag(args, '--sky');
  const validSkies = new Set<RadianceSkyType>(['cie-clear', 'cie-overcast', 'uniform']);
  if (skyRaw === 'cie-intermediate') {
    fatal('The CIE intermediate sky is not supported. Use cie-clear, cie-overcast, or uniform');
  }
  if (skyRaw !== undefined && !validSkies.has(skyRaw as RadianceSkyType)) {
    fatal(`Invalid --sky "${skyRaw}". Supported: cie-clear, cie-overcast, uniform`);
  }

  const horizontalIlluminance = parseFiniteFlag(args, '--horizontal-illuminance');
  if (skyRaw === 'uniform' && horizontalIlluminance === undefined) {
    fatal('--sky uniform requires --horizontal-illuminance <lux>');
  }

  return {
    name: getRequiredFlag(args, '--name') ?? fallbackName,
    latitude: parseFiniteFlag(args, '--latitude'),
    longitude: parseFiniteFlag(args, '--longitude'),
    elevation: parseFiniteFlag(args, '--elevation'),
    date: getRequiredFlag(args, '--date'),
    skyType: skyRaw as RadianceSkyType | undefined,
    turbidity: parseFiniteFlag(args, '--turbidity'),
    horizontalIlluminance,
    northAngle: parseFiniteFlag(args, '--north'),
    groundReflectance: parseFiniteFlag(args, '--ground-reflectance'),
    workplaneHeight: parseFiniteFlag(args, '--workplane-height'),
    gridSpacing: parseFiniteFlag(args, '--grid-spacing'),
    wallOffset: parseFiniteFlag(args, '--wall-offset'),
    defaultGlazingTransmittance: parseFiniteFlag(args, '--glazing-transmittance'),
  };
}

/** Export Radiance daylight simulation files to a directory or `.zip` bundle. */
export async function exportRadianceCli(
  args: string[],
  filePath: string,
  store: IfcDataStore,
): Promise<void> {
  const outPath = getFlag(args, '--out');
  if (!outPath) fatal('--out <dir|file.zip> is required for Radiance export');
  if (store.source.byteLength === 0) {
    fatal('Radiance export needs the source IFC bytes, which this store did not retain.');
  }

  const fallbackName = basename(filePath).replace(/\.(ifc|ifcx|ifczip)$/i, '');
  const options = parseRadianceCliOptions(args, fallbackName);
  const result = await store.source.withMaterializedAsync((bytes) => exportRadianceFromIfc(bytes, options));

  for (const warning of result.warnings) logger.warn(warning);

  if (/\.zip$/i.test(outPath)) {
    const zipBytes = packRadianceBundle(result);
    await writeFile(outPath, zipBytes);
    process.stderr.write(
      `Wrote Radiance bundle (${Object.keys(result.files).length} files, ${result.stats.spaceCount} space grids, ${result.stats.totalSensorPoints} sensors) to ${outPath}\n`,
    );
    return;
  }

  await mkdir(outPath, { recursive: true });
  // A filename cannot distinguish our old outputs from a user's own scene or edits.
  if ((await readdir(outPath)).length > 0) {
    throw new Error(`Radiance export requires a new or empty directory. Choose a different --out path: ${outPath}`);
  }
  for (const [relPath, content] of Object.entries(result.files)) {
    const target = join(outPath, relPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { flag: 'wx' });
  }
  process.stderr.write(
    `Wrote ${Object.keys(result.files).length} Radiance files (${result.stats.spaceCount} space grids, ${result.stats.totalSensorPoints} sensors) to ${outPath}\n`,
  );
}
