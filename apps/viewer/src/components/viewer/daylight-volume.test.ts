/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bakeDaylight } from './daylight-volume.js';

test('a closed red room blocks sky while an open roof admits it and bounces red onto the floor', () => {
  const positions = Float32Array.of(0,0,0, 4,0,0, 4,0,4, 0,0,4, 0,4,0, 4,4,0, 4,4,4, 0,4,4);
  const walls = [0,1,2, 0,2,3, 0,1,5, 0,5,4, 1,2,6, 1,6,5, 2,3,7, 2,7,6, 3,0,4, 3,4,7];
  function sample(closed: boolean) {
    const indices = Uint32Array.from(closed ? [...walls,4,5,6,4,6,7] : walls);
    const triangles = indices.length / 3;
    const grid = bakeDaylight({
      anchor: [5000000,0,0], bounds: { min: [0,0,0], max: [4,4,4] },
      signature: 'room', pieces: 1, skippedPieces: 0, triangles,
      groups: [{ id: 'red', positions, indices, normals: new Float32Array(24), triangles,
        bounds: null, material: { color: [1,0,0,1] } }],
    });
    assert.ok(grid);
    const margin = 2 * (4 / 92);
    assert.deepEqual(grid.origin, [5000000 - margin, -margin, -margin]);
    const i = 4 * (48 + 96 * 6 + 96 * 96 * 48);
    return grid.light.slice(i, i + 4);
  }
  assert.equal(sample(true)[3], 0);
  const [r,g,b,sky] = sample(false);
  assert.ok(sky > 0 && r > 0 && g === 0 && b === 0);
});

test('bakeDaylight returns undefined when triangles together exceed 24 million samples (#13687)', () => {
  // The unit cube diagonal spans 319 intervals, so each triangle costs 51,360 samples.
  const triangles = 500;
  const positions = Float32Array.of(0, 0, 0, 1, 1, 1, 1, 0, 0);
  const indices = Uint32Array.from({ length: triangles * 3 }, (_, i) => i % 3);
  const grid = bakeDaylight({
    anchor: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    signature: 'diagonal', pieces: 1, skippedPieces: 0, triangles,
    groups: [{ id: 'opaque', positions, indices, normals: new Float32Array(9), triangles,
      bounds: null, material: { color: [1, 1, 1, 1] } }],
  });
  assert.equal(grid, undefined);
});
