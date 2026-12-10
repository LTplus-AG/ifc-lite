/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { computeEntityLocalBounds, computeEntityTransform } from './scene-entity-bounds.js';

function makePiece(overrides: Partial<MeshData>): MeshData {
  return {
    expressId: 1,
    positions: new Float32Array(),
    normals: new Float32Array(),
    indices: new Uint32Array(),
    color: [1, 1, 1, 1],
    ...overrides,
  };
}

describe('scene-entity-bounds', () => {
  it('unions localBounds across flat mesh pieces', () => {
    const pieces = [
      makePiece({ localBounds: { min: [-1, 0, -2], max: [1, 2, 0] } }),
      makePiece({ localBounds: { min: [0, -3, 1], max: [4, 1, 5] } }),
      makePiece({}),
    ];
    assert.deepEqual(computeEntityLocalBounds(pieces, undefined, []), {
      min: [-1, -3, -2],
      max: [4, 2, 5],
    });
  });

  it('unions localMin/localMax across GPU-instanced templates', () => {
    const occurrences = [{ templateIndex: 0 }, { templateIndex: 1 }];
    const templates = [
      { localMin: [0, 0, 0] as [number, number, number], localMax: [2, 1, 1] as [number, number, number] },
      { localMin: [-1, 0, -2] as [number, number, number], localMax: [1, 3, 2] as [number, number, number] },
    ];
    assert.deepEqual(computeEntityLocalBounds(undefined, occurrences, templates), {
      min: [-1, 0, -2],
      max: [2, 3, 2],
    });
  });

  it('transposes column-major instanced 4x4 matrix to row-major Float64Array', () => {
    const buf = new ArrayBuffer(64);
    const dv = new DataView(buf);
    const colMajor = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      10, 20, 30, 1,
    ];
    colMajor.forEach((v, idx) => dv.setFloat32(idx * 4, v, true));
    const rowMajor = computeEntityTransform(undefined, [{ templateIndex: 0, byteOffset: 0 }], [{ instanceData: buf }]);
    assert.ok(rowMajor instanceof Float64Array);
    assert.deepEqual(Array.from(rowMajor), [
      1, 0, 0, 10,
      0, 1, 0, 20,
      0, 0, 1, 30,
      0, 0, 0, 1,
    ]);
  });
});
