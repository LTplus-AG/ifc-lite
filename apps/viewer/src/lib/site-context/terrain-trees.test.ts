/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a tree point falls on the terrain's triangles. The overlay, the panel and the lifecycle are
 * covered in `components/viewer/TerrainRoads.test.tsx`; exact places on an edge need this module's own input.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PlanPoint, StreetscapeLayer } from './streetscape-plan';
import { layTreesOnTerrain } from './terrain-trees';

/** Two triangles that share the diagonal from (-13, 40) to (30, -31), 5 m up. */
const quad = {
  positions: Float32Array.of(-13, 5, -31, -13, 5, 40, 30, 5, -31, 30, 5, 40),
  indices: Uint32Array.of(0, 1, 2, 1, 3, 2),
};

/** Lays one tree at each place; the scene's metres are given directly as the plan's coordinates. */
async function lay(places: PlanPoint[]) {
  const layer: StreetscapeLayer = {
    kind: 'tree', status: 'received', reasons: [], attribution: [],
    features: places.map((coordinates, i) => ({ id: String(i), geometry: { type: 'Point', coordinates } })),
  };
  return layTreesOnTerrain(layer, [-90, -90, 90, 90], [quad], {
    toViewer: ([x, z]) => [x, z], pause: async () => {},
  });
}

test('a tree on the diagonal two triangles share is placed, not reported as a gap', async () => {
  // On these three, rounding puts the point a hair outside both triangles.
  const places: PlanPoint[] = [-12.914, -12.5485, -11.667].map(x => [x, 40 - (x + 13) * 71 / 43]);
  const { counts, origin, localVertices } = await lay(places);
  assert.deepEqual([counts.drawn, counts.gaps], [3, 0]);
  assert.ok(Math.abs(origin[1] - 5) < 1e-9, `the trunk starts on the surface, not at ${origin[1]}`);
  assert.ok([...localVertices].every(Number.isFinite));
});

test('the edge tolerance does not reach past the terrain’s outline', async () => {
  const { counts } = await lay([[30, 0], [30.001, 0]]);
  assert.deepEqual([counts.drawn, counts.gaps], [1, 1]);
});
