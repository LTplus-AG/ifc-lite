#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: what an export makes of the pending edits loads with the export, never at viewer startup (#14805). The badge
 * counts pending changes from the start on (`lib/export/model-changes.ts`), and an import of the files' side there
 * pulls the IFCX georeferencing of `@ifc-lite/export` into the boot bundle that `bundle/viewer-eager-js-bytes` gates.
 *
 * Runs at the tail of the viewer's `build` script, like check-structural-writes-lazy.
 */

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { checkLazyOnly } from './startup-chunks.mjs';

/** Text only these modules carry, as the minifier writes it. If that changes, the check fails as vacuous. */
const GROUPS = [
  { name: 'lib/export/changed-artifacts.ts', signatures: ['georefWritten:'] },
  { name: 'resolveIfc5Georeference', signatures: ['reason:`recordEdits`'] },
];

const REMEDY = 'Startup may import lib/export/model-changes.ts and lib/geo/georef-changes.ts, but not changed-artifacts.ts or '
  + 'georef-in-file.ts: find the static import that pulls them in.';

export const checkExportGeorefLazy = (directory) => checkLazyOnly(directory, GROUPS, REMEDY, 'Was the text of a signature changed?');

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const { eager, lazy } = await checkExportGeorefLazy(directory);
  console.log(`export georeferencing lazy: ${eager.length} startup chunks free of it; lazy chunks carrying it: ${lazy.join(', ')}`);
}
