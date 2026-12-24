/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

function makeDevice() {
  let destroyed = 0;
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() { destroyed += 1; } }),
    createBindGroupLayout: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
    queue: { submit() {}, writeBuffer() {} },
  } as unknown as GPUDevice;
  return { device, getDestroyed: () => destroyed };
}

function makePipeline(): RenderPipeline {
  return {
    getUniformBufferSize: () => 256,
    getBindGroupLayout: () => ({}),
    getUniformBuffer: () => ({}),
    getEntityColorTable: () => undefined,
  } as unknown as RenderPipeline;
}

function makeMesh(expressId: number, color: [number, number, number, number]): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color,
  };
}

describe('Scene partial batch partitioning, color overrides, and resident GPU bytes', () => {
  it('partitions, caches by epoch, invalidates old partial GPU buffers, and counts resident bytes', () => {
    const scene = new Scene();
    const { device, getDestroyed } = makeDevice();
    const pipeline = makePipeline();
    const grey: [number, number, number, number] = [0.5, 0.5, 0.5, 1];
    scene.appendToBatches([makeMesh(1, grey), makeMesh(2, grey)], device, pipeline);

    const sourceBatch = scene.getBatchedMeshes()[0];
    assert.ok(sourceBatch);
    assert.equal(scene.canPartitionBatch(sourceBatch), true);

    const bytesBeforePartial = scene.getResidentGpuBytes();
    const slot = `slot-${sourceBatch.id}`;
    const first = scene.getOrCreatePartialBatch(slot, sourceBatch.colorKey, new Set([1]), device, pipeline, 10);
    assert.ok(first);
    assert.equal(first.indexCount, 3);
    assert.deepEqual(first.expressIds, [1]);

    // Same epoch hits the sort-free cache fast path.
    const cached = scene.getOrCreatePartialBatch(slot, sourceBatch.colorKey, new Set([1]), device, pipeline, 10);
    assert.equal(cached, first);

    const bytesWithPartial = scene.getResidentGpuBytes();
    assert.ok(bytesWithPartial.batches > bytesBeforePartial.batches);
    scene.setExternalGpuBytesProvider(function (this: unknown) { return this === scene ? 512 : 0; });
    const bytesWithExternal = scene.getResidentGpuBytes();
    assert.equal(bytesWithExternal.total, bytesWithPartial.total + 512);

    // Changing visible subset invalidates and destroys the old partial batch.
    const destroyedBefore = getDestroyed();
    const second = scene.getOrCreatePartialBatch(slot, sourceBatch.colorKey, new Set([2]), device, pipeline, 11);
    assert.ok(second && second !== first);
    assert.deepEqual(second.expressIds, [2]);
    assert.ok(getDestroyed() > destroyedBefore);
  });

  it('holds the pieces of a subset in entity order, whatever order the elements arrived in (#14934)', () => {
    const grey: [number, number, number, number] = [0.5, 0.5, 0.5, 1];
    const { device } = makeDevice(), pipeline = makePipeline();
    const subsetOf = (ids: number[]) => {
      const scene = new Scene();
      scene.appendToBatches(ids.map((id) => makeMesh(id, grey)), device, pipeline);
      const batch = scene.getBatchedMeshes()[0]!;
      return scene.getOrCreatePartialBatch('slot', batch.colorKey, new Set(ids.filter((id) => id !== 9)), device, pipeline, 1)!.expressIds;
    };
    assert.deepEqual(subsetOf([5, 9, 3, 7]), [3, 5, 7]);
    assert.deepEqual(subsetOf([7, 3, 9, 5]), [3, 5, 7]);
  });

  it('clones caller override tuples, bumps generation, and clears override state', () => {
    const scene = new Scene();
    const { device } = makeDevice();
    const pipeline = makePipeline();
    const tuple: [number, number, number, number] = [1, 0, 0, 1];
    const gen0 = scene.getColorOverrideGeneration();

    scene.setColorOverrides(new Map([[99, tuple]]), device, pipeline);
    assert.equal(scene.getColorOverrideGeneration(), gen0 + 1);
    tuple[0] = 0; // mutating caller tuple must not affect retained override
    assert.deepEqual(scene.getColorOverrides()?.get(99), [1, 0, 0, 1]);

    scene.clearColorOverrides();
    assert.equal(scene.getColorOverrideGeneration(), gen0 + 2);
    assert.equal(scene.getColorOverrides(), null);
  });
});
