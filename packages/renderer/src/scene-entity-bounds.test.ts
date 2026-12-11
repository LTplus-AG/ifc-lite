/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';

const entityId = 17;

function piece(overrides: Partial<MeshData>): MeshData {
  return {
    expressId: entityId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
    ...overrides,
  };
}

function translation(x: number, y: number, z: number): number[] {
  return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
}

// Run real shard packing and Scene registration with in-memory WebGPU buffers.
(globalThis as Record<string, unknown>).GPUBufferUsage = {
  COPY_DST: 8, INDEX: 16, VERTEX: 32, STORAGE: 128,
};
const device = {
  limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
  createBuffer({ size }: GPUBufferDescriptor) {
    const backing = new ArrayBuffer(size);
    return { size, getMappedRange: () => backing, unmap() {}, destroy() {} };
  },
  queue: { writeBuffer() {} },
} as unknown as GPUDevice;

function shard(): DecodedInstancedShard {
  const { indices, normals, positions } = piece({});
  return {
    templates: [
      { indices, normals, positions, origin: [0, 0, 0] },
      { indices, normals, positions: new Float32Array([-2, 0, -4, 2, 0, -1, 0, 3, -1]), origin: [0, 0, 0] },
    ],
    instances: [
      { templateIndex: 0, entityId: 11, transform: new Float32Array(translation(1, 2, 3)), color: [1, 1, 1, 1] },
      { templateIndex: 0, entityId, transform: new Float32Array(translation(10, 20, 30)), color: [1, 1, 1, 1] },
      { templateIndex: 1, entityId, transform: new Float32Array(translation(40, 50, 60)), color: [1, 1, 1, 1] },
    ],
    carriesItemIds: false,
  };
}

describe('Scene entity local bounds and placement (#1474)', () => {
  it('unions all flat pieces with local bounds, including pieces added after a query', () => {
    const scene = new Scene();
    scene.addMeshData(piece({})); // Older cached geometry may omit local bounds.
    assert.equal(scene.getEntityLocalBounds(entityId), null);
    scene.addMeshData(piece({ localBounds: { min: [-1, 0, -2], max: [1, 2, 0] } }));
    assert.deepEqual(scene.getEntityLocalBounds(entityId), { min: [-1, 0, -2], max: [1, 2, 0] });
    scene.addMeshData(piece({ localBounds: { min: [0, -3, 1], max: [4, 1, 5] } }));
    assert.deepEqual(scene.getEntityLocalBounds(entityId), { min: [-1, -3, -2], max: [4, 2, 5] });
  });

  it('returns a copy of the first flat placement at its original precision', () => {
    const scene = new Scene();
    const placement = translation(100_000.0001, 2, 3);
    scene.addMeshData(piece({}));
    scene.addMeshData(piece({ localToWorld: placement }));
    const result = scene.getEntityTransform(entityId);
    assert.deepEqual(result, new Float64Array(placement));
    assert.ok(result);
    result[3] = 0;
    assert.equal(placement[3], 100_000.0001);
  });

  it('unions each instanced template in object space and reads the first placement in row-major order', () => {
    const scene = new Scene();
    scene.addInstancedShard(device, shard(), 0);
    assert.deepEqual(scene.getEntityLocalBounds(entityId), { min: [-2, 0, -4], max: [2, 3, 0] });
    // Shard placements are IFC Z-up. Scene returns the packed Y-up placement.
    assert.deepEqual(scene.getEntityTransform(entityId), new Float64Array([
      1, 0, 0, 10,
      0, 0, 1, 30,
      0, -1, 0, -20,
      0, 0, 0, 1,
    ]));
  });

  it('gives flat pieces priority even when they have no captured bounds or placement', () => {
    const scene = new Scene();
    scene.addInstancedShard(device, shard(), 0);
    scene.addMeshData(piece({}));
    assert.equal(scene.getEntityLocalBounds(entityId), null);
    assert.equal(scene.getEntityTransform(entityId), null);
  });
});
