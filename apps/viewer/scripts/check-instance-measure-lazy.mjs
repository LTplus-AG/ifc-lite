#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: what an alignment measures on repeated parts (`src/lib/geo/instance-measure.ts`) loads on demand, never at
 * viewer startup (#14862). Only aligning a second model asks for it, and its one static import from
 * `@ifc-lite/renderer/core` put eight of the renderer's own modules, about 10 KB, into the boot chunk.
 *
 * No file in the startup graph may carry the measuring or the renderer's record code, and some other chunk must, or
 * the check would pass vacuously. Runs at the tail of the viewer's `build` script, like check-structural-writes-lazy.
 */

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { checkLazyOnly } from './startup-chunks.mjs';

/** Text of a warning each part logs. The colour table comes with `instanced-render.ts`, which has no text of its own. */
export const INSTANCE_MEASURE_GROUPS = [
  { name: 'instance measuring', signatures: ['Alignment skipped an unreadable instanced shard'] },
  { name: 'renderer instance record', signatures: ['colour overrides exceed the device'] },
];

const REMEDY = 'Load src/lib/geo/instance-measure.ts with import() only, and import nothing but types from the '
  + "renderer's instance modules (instance-frame, instanced-render) in modules that startup loads.";

export function checkInstanceMeasureLazy(directory) {
  return checkLazyOnly(directory, INSTANCE_MEASURE_GROUPS, REMEDY, 'Was the warning it logs reworded?');
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const { eager, lazy } = await checkInstanceMeasureLazy(directory);
  console.log(`instance measuring lazy: ${eager.length} startup chunks free of it; lazy chunks carrying it: ${lazy.join(', ')}`);
}
