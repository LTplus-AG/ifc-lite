/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MathUtils } from './math.js';
import { lineMeetsBox } from './pick-lane-route.js';
import { prepareRayDirInv, raycastTriangles, type BoundingBox, type RaycastPiece } from './scene-raycaster.js';

describe('scene-raycaster and pick-lane-route hot-path parity', () => {
  it('raycastTriangles uses scalar Moller-Trumbore without MathUtils Vec3 allocations and preserves exact hit semantics', () => {
    const pieceA: RaycastPiece = {
      positions: new Float32Array([
        0, 0, 0,
        2, 0, 0,
        0, 2, 0,
      ]),
      indices: new Uint32Array([0, 1, 2]),
      origin: [100, 200, 300],
      modelIndex: 2,
      geometryItemId: 77,
    };
    const pieceB: RaycastPiece = {
      positions: new Float32Array([
        0, 0, -1,
        2, 0, -1,
        0, 2, -1,
        0, 0, 0.5,
        2, 0, 0.5,
        0, 2, 0.5,
      ]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
      entityIds: new Uint32Array([999, 999, 999, 12, 12, 12]),
      origin: [100, 200, 300],
      modelIndex: 3,
    };

    const map = new Map<number, RaycastPiece[]>([
      [11, [pieceA]],
      [12, [pieceB]],
    ]);
    const bbox: BoundingBox = {
      min: { x: 100, y: 200, z: 298 },
      max: { x: 102, y: 202, z: 301 },
    };
    const origin = { x: 100.25, y: 200.25, z: 305 };
    const dir = { x: 0, y: 0, z: -1 };
    const { rayDirInv, rayDirSign } = prepareRayDirInv(dir);

    let vec3AllocCalls = 0;
    const origSubtract = MathUtils.subtract;
    const origCross = MathUtils.cross;
    MathUtils.subtract = (...args) => { vec3AllocCalls++; return origSubtract(...args); };
    MathUtils.cross = (...args) => { vec3AllocCalls++; return origCross(...args); };
    try {
      // Piece B's owned triangle sits at z=300.5 (distance 4.5), nearer than Piece A at z=300 (distance 5.0).
      const hitB = raycastTriangles(origin, dir, rayDirInv, rayDirSign, map, () => bbox);
      assert.deepEqual(hitB, { expressId: 12, distance: 4.5, modelIndex: 3, geometryItemId: undefined });

      // Clipping away z > 300.25 falls through to Piece A at z=300 (distance 5.0).
      const hitA = raycastTriangles(
        origin, dir, rayDirInv, rayDirSign, map, () => bbox, undefined, null,
        { sectionPlane: { normal: [0, 0, 1], distance: 300.25, flipped: false } },
      );
      assert.deepEqual(hitA, { expressId: 11, distance: 5.0, modelIndex: 2, geometryItemId: 77 });
    } finally {
      MathUtils.subtract = origSubtract;
      MathUtils.cross = origCross;
    }
    assert.equal(vec3AllocCalls, 0, 'raycastTriangles must not allocate Vec3 intermediates via MathUtils');
  });

  it('lineMeetsBox handles axis-aligned rays, padding, and misses identically', () => {
    const box = { min: [0, 0, 0], max: [1, 2, 3] };
    assert.equal(lineMeetsBox({ origin: { x: 0.5, y: 10, z: 1.5 }, direction: { x: 0, y: -1, z: 0 } }, box), true);
    assert.equal(lineMeetsBox({ origin: { x: 1.0005, y: 10, z: 1.5 }, direction: { x: 0, y: -1, z: 0 } }, box), true);
    assert.equal(lineMeetsBox({ origin: { x: 1.01, y: 10, z: 1.5 }, direction: { x: 0, y: -1, z: 0 } }, box), false);
    assert.equal(lineMeetsBox({ origin: { x: -5, y: -5, z: -5 }, direction: { x: 1, y: 1, z: 1 } }, box), true);
    assert.equal(lineMeetsBox({ origin: { x: -5, y: 5, z: -5 }, direction: { x: 1, y: 0, z: 0 } }, box), false);
  });
});
