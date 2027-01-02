/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join, resolve } from 'node:path';
import { planRevertedWorkspaceDeps } from './revert-oracle-workspace-graph.mjs';

test('#15819: reverting generated WASM declarations leaves the runtime intact, but wrapper edits require a rebuild', () => {
  const root = resolve(import.meta.dirname, '../..');
  const plans = [{ dir: join(root, 'apps/viewer') }];
  const rebuilds = (...revertedPaths) =>
    planRevertedWorkspaceDeps({ root, plans, revertedPaths }).ordered.map(pkg => pkg.name);
  const generated = ['packages/wasm/pkg/ifc-lite.d.ts', 'packages/wasm/pkg-retained/ifc-lite.d.ts'];

  assert.deepEqual(rebuilds(...generated), []);
  for (const wrapper of ['retained.d.ts', 'retained.js']) {
    assert.ok(rebuilds(...generated, `packages/wasm/${wrapper}`).includes('@ifc-lite/wasm'), wrapper);
  }
});
