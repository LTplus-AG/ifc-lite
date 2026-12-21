/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { contextSnapshotFromFootprintIntermediate, encodeContextSnapshotGlb, SiteContextFormatError, type FootprintMassingOptions } from '@ifc-lite/site-context';
import { extrudeContextMassing } from '@ifc-lite/tiles3d';
import { assertDistinctContextOutput, readBoundedContextFile, writeDistinctContextOutput } from './site-context-file.js';
import { printJson } from '../output.js';

/** Consume the durable server intermediate offline; never run another footprint decoder. */
export async function importFootprints(
  input: string,
  targetCrs: string,
  output: string,
  json: boolean,
  massingMode: FootprintMassingOptions['mode'] = 'planar',
): Promise<void> {
  await assertDistinctContextOutput(input, output);
  const bytes = await readBoundedContextFile(input, 64 * 1024 * 1024, '--import-footprints');
  let document: unknown;
  try { document = JSON.parse(bytes.toString('utf8')); }
  catch (error) { throw new SiteContextFormatError(`Invalid footprint intermediate JSON: ${error instanceof Error ? error.message : String(error)}`); }
  const id = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const massing: FootprintMassingOptions | undefined =
    massingMode !== 'planar' ? { mode: massingMode, extrude: extrudeContextMassing } : undefined;
  const snapshot = await contextSnapshotFromFootprintIntermediate(document, { id, name: input }, targetCrs, massing);
  const glb = await encodeContextSnapshotGlb(snapshot);
  await writeDistinctContextOutput(input, output, glb);
  const warnings = snapshot.layers.flatMap(layer => layer.issues.map(issue => issue.message));
  const report = { input, output, format: 'FootprintPreview', formatVersion: 2, massing: massingMode, frame: snapshot.frame,
    objects: snapshot.layers.reduce((sum, layer) => sum + layer.features.length, 0), bytes: glb.byteLength, warnings };
  if (json) printJson(report);
  else process.stdout.write(`Imported ${report.objects} footprints (${massingMode}) into ${output}\n${warnings.map(warning => `  warning: ${warning}`).join('\n')}\n`);
}
