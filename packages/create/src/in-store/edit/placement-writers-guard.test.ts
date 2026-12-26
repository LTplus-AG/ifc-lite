/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structural ownership guard (#15403): enumerates every module under
 * `packages/create/src/in-store/edit/` and `apps/viewer/src/store/slices/`
 * that calls `setPositionalAttribute(` so no placement/axis writer (existing
 * or newly added) can silently bypass `ensureOwnedPlacement` / `ensureOwnedRecord`.
 */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// @source-text-assertion-ok structural absence guard scanning all writer modules (#15403)
const hasCall = (source: string, token: string): boolean => source.indexOf(token) >= 0;

/** Non-placement relation/metadata/helper modules permitted to call `setPositionalAttribute(`. */
const KNOWN_NON_PLACEMENT_EDIT_MODULES = new Set([
  'placement-ownership.ts',
  'record-ownership.ts',
  'metadata-clone.ts',
  'metadata-clone-whole.ts',
  'space-boundaries.ts',
  'space-contents.ts',
  'space-memberships.ts',
  'split-guid.ts',
  'split-memberships.ts',
]);

/** Non-placement viewer slice helpers permitted to call `setPositionalAttribute(`. */
const KNOWN_NON_PLACEMENT_VIEWER_SLICES = new Set([
  'mutation-history-apply.ts',
  'mutation-modelling-records.ts',
  'mutation-positional-batch.ts',
  'storeyPlacement.ts',
]);

it('every positional writer in edit modules and viewer slices routes placement writes through ownership (#15403)', async () => {
  const editDir = resolve(process.cwd(), 'src/in-store/edit');
  const editFiles = (await readdir(editDir))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort();
  const checkedOwnedWriters: string[] = [];
  for (const file of editFiles) {
    const text = await readFile(resolve(editDir, file), 'utf8');
    if (!hasCall(text, 'setPositionalAttribute(')) continue;
    if (KNOWN_NON_PLACEMENT_EDIT_MODULES.has(file)) continue;
    const owns = hasCall(text, 'ensureOwnedPlacement') || hasCall(text, 'ensureOwnedRecord');
    expect(owns, `${file} writes positional attributes without copy-on-write ownership`).toBe(true);
    checkedOwnedWriters.push(file);
  }
  expect(checkedOwnedWriters).toEqual([
    'placement-core.ts',
    'placement-rotate.ts',
    'wall-axis-edit.ts',
    'wall-edit.ts',
  ]);

  const viewerSlices = resolve(process.cwd(), '../../apps/viewer/src/store/slices');
  if (existsSync(viewerSlices)) {
    const sliceFiles = (await readdir(viewerSlices))
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .sort();
    for (const file of sliceFiles) {
      if (KNOWN_NON_PLACEMENT_VIEWER_SLICES.has(file)) continue;
      const text = await readFile(resolve(viewerSlices, file), 'utf8');
      expect(
        hasCall(text, 'setPositionalAttribute('),
        `${file} must not write positional attributes directly; route through @ifc-lite/create ownership helpers`,
      ).toBe(false);
    }
  }
});
