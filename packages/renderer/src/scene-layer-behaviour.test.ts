/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behaviour of `Scene` that crosses its base layers (#13378) and that no other
 * test asserts: a helper module reaches the scene's state through a layer's
 * bridge, or one layer's method depends on another's. Each case fails when that
 * hookup drops a call or returns the wrong state.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import { Scene } from './scene.js';
import type { BatchedMesh } from './types.js';

Object.assign(globalThis, {
  GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 },
});

const GREY: [number, number, number, number] = [0.5, 0.5, 0.5, 1];

function gpuBuffer(size: number): GPUBuffer {
  const data = new ArrayBuffer(size);
  return { size, getMappedRange: () => data, unmap() {}, destroy() {} } as GPUBuffer;
}

const stub: Partial<GPUDevice> = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 } as GPUSupportedLimits,
  createBuffer: ({ size }: GPUBufferDescriptor) => gpuBuffer(size),
  createBindGroup: () => ({}) as GPUBindGroup,
  queue: { writeBuffer: () => undefined } as Partial<GPUQueue> as GPUQueue,
};
const device = stub as GPUDevice;
const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as RenderPipeline;

function triangle(expressId: number, x = 0): MeshData {
  return {
    expressId, origin: [x, 0, 0], color: GREY,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

/** A scene with two occurrences (41, 42) of one template in model 3. */
function instancedScene(): Scene {
  const shard: DecodedInstancedShard = {
    carriesItemIds: false,
    templates: [{ positions: triangle(1).positions, normals: triangle(1).normals, indices: triangle(1).indices, origin: [0, 0, 0] }],
    instances: [41, 42].map((entityId, x) => ({
      templateIndex: 0, entityId, color: GREY, transform: new Float32Array([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    })),
  };
  const scene = new Scene();
  scene.addInstancedShard(device, shard, 3);
  return scene;
}

describe('Scene behaviour across its base layers (#13378)', () => {
  it('stops drawing with the discarding shader once the model holding a deleted occurrence is gone', () => {
    const scene = instancedScene();
    assert.equal(scene.instancedMayDiscard(), false);
    scene.removeMeshesForEntity(41);
    assert.equal(scene.instancedMayDiscard(), true, 'the deleted occurrence is still in the buffer, flagged hidden');
    scene.removeInstancedTemplatesForModel(3);
    assert.equal(scene.instancedMayDiscard(), false, 'its slot went with the model');
  });

  it('changes the instanced-entity revision when an occurrence is deleted', () => {
    const scene = instancedScene();
    const before = scene.getInstancedEntityRevision();
    scene.removeMeshesForEntity(41);
    assert.notEqual(scene.getInstancedEntityRevision(), before, 'cached ids and snap markers are compared by this revision');
  });

  it('moves the shared frame of a model with the model', () => {
    const scene = new Scene();
    scene.appendToBatches([triangle(1, 5)], device, pipeline);
    const before = scene.getSharedFrameOrigin(0);
    assert.ok(before);
    assert.equal(scene.setModelTranslation(0, [100, 20, -3]), true);
    assert.deepEqual(scene.getSharedFrameOrigin(0), [before[0] + 100, before[1] + 20, before[2] - 3]);
  });

  it('changes the pick revision when a GPU-tessellated entity is deleted', () => {
    const scene = new Scene();
    const batch: Partial<BatchedMesh> = {
      id: 0, colorKey: 'gpu', color: GREY, indexCount: 36, expressIds: [7],
      vertexBuffer: gpuBuffer(64), indexBuffer: gpuBuffer(64), bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    };
    scene.addGpuTessellatedBatch(batch as BatchedMesh);
    const before = scene.getPickGeometryRevision();
    assert.equal(scene.removeMeshesForEntity(7), true);
    assert.equal(scene.hasGpuTessellatedBatches(), false);
    assert.notEqual(scene.getPickGeometryRevision(), before, 'a pick could now hit something else');
  });

  it('does not read the visible ids again while the visibility epoch holds', () => {
    const scene = new Scene();
    scene.appendToBatches([triangle(1), triangle(2)], device, pipeline);
    const { id, colorKey } = scene.getBatchedMeshes()[0];
    let reads = 0;
    const visible = new (class extends Set<number> {
      [Symbol.iterator]() { reads++; return super[Symbol.iterator](); }
    })([1]);
    const partial = (epoch: number) => scene.getOrCreatePartialBatch(`slot-${id}`, colorKey, visible, device, pipeline, epoch);
    const first = partial(10);
    assert.ok(first);
    assert.ok(reads > 0, 'building the partial batch reads the ids');
    reads = 0;
    assert.equal(partial(10), first);
    assert.equal(reads, 0, 'the same epoch returns the cached batch without sorting the ids');
    assert.equal(partial(11), first, 'a new epoch with the same ids keeps the batch');
    assert.ok(reads > 0, 'after comparing the ids');
  });

  it('changes the colour-override generation when the flat geometry is cleared', () => {
    const scene = new Scene();
    scene.setColorOverrides(new Map([[1, [1, 0, 0, 1]]]), device, pipeline);
    const before = scene.getColorOverrideGeneration();
    scene.clearFlatGeometry();
    assert.equal(scene.getColorOverrides(), null);
    assert.notEqual(scene.getColorOverrideGeneration(), before, 'the overrides are gone, so what was cached for them is stale');
  });
});
