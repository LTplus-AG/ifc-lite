/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { LocalPlacement } from '@ifc-lite/collab';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat.js';
import { seedFixtureStore } from '@/test/collab-seed-fixture.js';
import { placeRoomSymbolic } from './room-symbolic-source.js';

it('turns the full polyline and moves its neighbour independently across an odd point boundary (#14913)', () => {
  const dataStore = seedFixtureStore();
  const flat = createEmptyFlatSymbolic();
  const original = [0, 0, 4, 0, 4, 2, 10, 10, 11, 10];
  flat.polyPoints = Float32Array.from(original);
  flat.polyStart = Uint32Array.of(0, 3, 5);
  flat.polyOwner = Uint32Array.of(1, 2);
  flat.polyWorldY = new Float32Array(2);
  const rest: LocalPlacement = { location: [0, 0, 0] };
  const placed = placeRoomSymbolic(flat, {
    dataStore, source: dataStore.source,
    seededIds: new Set([1, 2]),
    ownerIds: new Map([[1, 101], [2, 102]]),
    baselines: new Map([[1, rest], [2, rest]]),
    placements: new Map<number, LocalPlacement>([
      [1, { ...rest, refDirection: [0, 1, 0] }],
      [2, { location: [2, 3, 0] }],
    ]),
    structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
  });

  // No stored pivot. The third point puts the bounds centre at (2, 1).
  // In drawing axes +90° maps (x, y) to (y + 1, 3 - x) around that centre.
  assert.deepEqual([...placed.polyPoints], [1, 3, 1, -1, 3, -1, 12, 7, 13, 7]);
  assert.deepEqual([...placed.polyOwner], [101, 102]);
  assert.deepEqual([...placed.polyStart], [0, 3, 5]);
  assert.deepEqual([...flat.polyPoints], original);
});
