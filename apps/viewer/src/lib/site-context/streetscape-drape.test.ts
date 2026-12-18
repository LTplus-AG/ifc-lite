/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as drape from './streetscape-drape';

test('an at-grade outline is clipped at actual terrain edges and never crosses a NoData gap', () => {
  // Two sloped faces with a 4 m hole between them. The test segment intersects
  // both faces and crosses the hole, with its endpoints outside all terrain.
  const positions = Float32Array.from([0, 0, 0, 4, 4, 0, 0, 0, 4, 8, 8, 0, 12, 12, 0, 8, 8, 4]);
  const indices = Uint32Array.from([0, 1, 2, 3, 4, 5]);
  const output = drape.drapeTerrainLines([{ positions, indices }], [[[-1, 1], [13, 1]]]);
  assert.deepEqual(output.map(value => Math.round(value * 100)), [0, 2, 100, 300, 302, 100, 800, 802, 100, 1100, 1102, 100]);
});
