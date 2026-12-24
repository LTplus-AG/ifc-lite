/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { atOneHeight, noteHeldLift } from '@/lib/held-lift';
import { publishStagedGeometry, stageGeometry, type AlignableGeometry } from './federationPreAlignment.js';

it('has a reader of the shapes start again when a re-alignment puts its lifted copies in place meanwhile (#14950)', async () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const mesh = (expressId: number): MeshData => ({ expressId, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0), normals: new Float32Array(9),
    indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1] });
  const geometry: AlignableGeometry = { meshes: [mesh(1), mesh(2)], totalTriangles: 2, totalVertices: 6,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false } };
  const staged = stageGeometry(geometry);
  for (const copy of staged.meshes) {
    copy.positions = copy.positions.map((value, i) => (i % 3 === 1 ? value + 4 : value + 10));
    noteHeldLift(copy.positions, 4);
  }
  let reads = 0;
  const xOfEach = await atOneHeight(geometry.meshes, async (meshes) => {
    const seen = [meshes[0].positions[0]];
    if (++reads === 1) publishStagedGeometry(geometry, staged);
    return [...seen, meshes[1].positions[0]];
  });
  assert.deepEqual([reads, xOfEach], [2, [10, 10]]);
  assert.equal(geometry.meshes[0].positions[1], 4, 'the model itself holds the lift');
});
