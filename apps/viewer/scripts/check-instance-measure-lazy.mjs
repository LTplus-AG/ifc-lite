#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: load code that few files or sessions need loads on demand, never at viewer startup:
 *
 * - what an alignment measures on repeated parts (`src/lib/geo/instance-measure.ts`, #14862). Only aligning a second
 *   model asks for it, and its one static import from `@ifc-lite/renderer/core` put eight of the renderer's own
 *   modules, about 10 KB, into the boot chunk.
 * - the admission and loading of Gaussian captures (`gaussianAdmission.ts`, `gaussianLoad.ts`), about 20 KB that no
 *   IFC file reaches. `gaussianCandidate.ts` stays in the startup and says which files need the rest.
 * - the alignment of models in different map systems (`federationAlignCrossCrs.ts`), about 5 KB.
 *
 * No file in the startup graph may carry any of it, and some other chunk must, or the check would pass vacuously. Runs
 * at the tail of the viewer's `build` script, like check-structural-writes-lazy.
 */

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { checkLazyOnly } from './startup-chunks.mjs';

/** Text only that part carries: a warning, a refusal or a progress phase. The colour table comes with `instanced-render.ts`, which has no text of its own. */
export const INSTANCE_MEASURE_GROUPS = [
  { name: 'instance measuring', signatures: ['Alignment skipped an unreadable instanced shard'] },
  { name: 'renderer instance record', signatures: ['colour overrides exceed the device'] },
  { name: 'Gaussian admission', signatures: ['Gaussian capture exceeds the scene splat limit.'] },
  { name: 'Gaussian load', signatures: ['Uploading Gaussian capture'] },
  { name: 'Gaussian glTF', signatures: ['GPU-instanced splat nodes are not supported.'] },
  { name: 'alignment across map systems', signatures: ['Cross-CRS alignment refused'] },
];

const REMEDY = 'Load instance-measure.ts, gaussianAdmission.ts, gaussianLoad.ts and federationAlignCrossCrs.ts with import() only, '
  + "and import nothing but types from the renderer's instance modules (instance-frame, instanced-render) in modules that startup loads.";

export function checkInstanceMeasureLazy(directory) {
  return checkLazyOnly(directory, INSTANCE_MEASURE_GROUPS, REMEDY, 'Was the text it is recognised by reworded?');
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const { eager, lazy } = await checkInstanceMeasureLazy(directory);
  console.log(`load code on demand: ${eager.length} startup chunks free of it; lazy chunks carrying it: ${lazy.join(', ')}`);
}
