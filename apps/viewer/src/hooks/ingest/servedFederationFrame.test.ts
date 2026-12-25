/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeInstancedShard, encodeInstancedShard, type CoordinateInfo, type GeometryResult } from '@ifc-lite/geometry';
import { joinFederationFrame } from './servedFederationFrame.js';

const at = (x: number): CoordinateInfo => {
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
  return { originShift: { x, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
};

test('a shard moved into the federation frame still says whether its templates are in their own order', () => {
  const shard = (ownOrder: boolean) => encodeInstancedShard(
    [{ positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: Uint32Array.from([0, 1, 2]), origin: [0, 0, 0], key: [3, 9] }],
    [{ templateIndex: 0, entityId: 1, color: [1, 1, 1, 1], transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
    { ownOrder });
  const slot = { meshes: [], totalTriangles: 1, totalVertices: 3, coordinateInfo: at(7) } satisfies GeometryResult;
  const [marked, unmarked] = joinFederationFrame(slot, [shard(true), shard(false)], at(2), 'slot').map((bytes) => decodeInstancedShard(bytes));
  assert.equal(marked.instances[0].transform[3], 5, 'the shard was moved');
  assert.equal(marked.ownOrder, true);
  assert.deepEqual(marked.templateKeys, ['3:9']);
  assert.equal(unmarked.ownOrder, undefined);
});
