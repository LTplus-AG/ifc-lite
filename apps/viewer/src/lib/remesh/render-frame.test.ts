/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { FederatedModel } from '@/store/types';
import { applyLoadFrame } from './render-frame';

function mesh(positions: number[], origin?: [number, number, number]): MeshData {
  return {
    expressId: 7, positions: new Float32Array(positions), normals: new Float32Array(positions.length),
    indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], ...(origin ? { origin } : {}),
  };
}

const model = {
  idOffset: 100,
  geometryResult: { coordinateInfo: { originShift: { x: 1_000_000, y: 0, z: 0 } } },
} as unknown as FederatedModel;

describe('applyLoadFrame', () => {
  it('moves a re-meshed element in its origin, as the load does (#15633)', () => {
    const sliver = [0, 0, 0, 0.01, 0, 0, 0, 1, 0];
    const local = mesh(sliver, [1_000_010, 0, 0]);
    const absolute = mesh([1_000_010, 0, 0, 1_000_012, 0, 0, 1_000_010, 2, 0]);
    applyLoadFrame([local, absolute], model);
    assert.deepEqual([...local.positions], [...new Float32Array(sliver)]);
    assert.deepEqual(local.origin, [10, 0, 0]);
    assert.deepEqual([...absolute.positions], [10, 0, 0, 12, 0, 0, 10, 2, 0]);
    assert.equal(absolute.origin, undefined);
    assert.equal(local.expressId, 107);
  });
});
