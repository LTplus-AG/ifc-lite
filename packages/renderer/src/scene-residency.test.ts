/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import type { ColdGeometryProvider } from './residency.js';
import { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
};

function makeMesh(expressId: number, color: [number, number, number, number], x = 0): MeshData {
  return {
    expressId,
    positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color,
  };
}

function makeMockGpu() {
  let destroyed = 0;
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size }: GPUBufferDescriptor) => {
      const data = new ArrayBuffer(size);
      return {
        size,
        getMappedRange: () => data,
        unmap() {},
        destroy() { destroyed++; },
      } as unknown as GPUBuffer;
    },
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
  const pipeline = { getUniformBufferSize: () => 512, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
  return { device, pipeline, destroyedCount: () => destroyed };
}

describe('Scene GPU and host residency extraction (#13378)', () => {
  it('validates GPU and host residency budgets and rejects non-positive/non-finite values', () => {
    const scene = new Scene();
    assert.equal(scene.getGpuResidencyBudget(), null);
    scene.setGpuResidencyBudget(0);
    scene.setGpuResidencyBudget(-100);
    scene.setGpuResidencyBudget(Number.NaN);
    assert.equal(scene.getGpuResidencyBudget(), null);

    scene.setGpuResidencyBudget(4096);
    assert.equal(scene.getGpuResidencyBudget(), 4096);
    scene.setGpuResidencyBudget(null);
    assert.equal(scene.getGpuResidencyBudget(), null);

    // Invalid host budgets must be ignored without throwing or altering the existing budget.
    scene.setHostResidencyBudget(0);
    scene.setHostResidencyBudget(-1);
    scene.setHostResidencyBudget(Number.POSITIVE_INFINITY);
    assert.equal(scene['hostBudgetBytes'], null);
    scene.setHostResidencyBudget(1024);
    assert.equal(scene['hostBudgetBytes'], 1024);
    scene.setHostResidencyBudget(-5);
    assert.equal(scene['hostBudgetBytes'], 1024);
    scene.setHostResidencyBudget(null);
    assert.equal(scene['hostBudgetBytes'], null);
  });

  it('evicts stale batches under GPU budget while protecting batches drawn this frame, then restores on request', () => {
    const { device, pipeline, destroyedCount } = makeMockGpu();
    const scene = new Scene();
    const red = makeMesh(1, [1, 0, 0, 1], 0);
    const blue = makeMesh(2, [0, 0, 1, 1], 5);
    scene.appendToBatches([red, blue], device, pipeline);

    const batches = scene.getBatchedMeshes();
    assert.equal(batches.length, 2);
    const [bRed, bBlue] = batches;

    // Advance past MIN_EVICTION_AGE_FRAMES (30) so undrawn batches are eligible while the batch drawn this frame stays resident.
    scene.setGpuResidencyBudget(1);
    for (let i = 0; i < 35; i++) scene.beginResidencyFrame();
    scene.recordBatchDrawn(bRed);
    scene.enforceGpuBudget();

    assert.notEqual(bRed.gpuResident, false, 'batch drawn this frame must stay resident');
    assert.equal(bBlue.gpuResident, false, 'undrawn batch must be evicted');
    assert.ok(destroyedCount() > 0, 'evicted batch GPU resources must be destroyed');

    assert.equal(scene.hasResidencyRestoreWork(), false);
    scene.requestBatchResidency(bBlue);
    assert.equal(scene.hasResidencyRestoreWork(), true);
    assert.equal(scene.processResidencyRestores(device, pipeline, 50), 1);
    assert.equal(scene.hasResidencyRestoreWork(), false);

    const restoredBlue = scene.buckets.get(bBlue.colorKey)?.batchedMesh;
    assert.ok(restoredBlue);
    assert.notEqual(restoredBlue.gpuResident, false);

    // Live reads of streamingFragments / geometryReleased block eviction even after earlier enforcement.
    for (let i = 0; i < 35; i++) scene.beginResidencyFrame();
    scene.streamingFragments = [restoredBlue];
    scene.enforceGpuBudget();
    assert.notEqual(restoredBlue.gpuResident, false, 'in-flight streamingFragments must pause eviction');
    scene.streamingFragments = [];
    scene.geometryReleased = true;
    scene.enforceGpuBudget();
    assert.notEqual(restoredBlue.gpuResident, false, 'geometryReleased must pause eviction');
  });

  it('demotes evicted pristine warm buckets to cold under host budget, skips dirty buckets, and restores on drainColdTier', async () => {
    const { device, pipeline } = makeMockGpu();
    const scene = new Scene();
    const cleanMesh = makeMesh(10, [0.2, 0.8, 0.2, 1], 0);
    const dirtyMesh = makeMesh(11, [0.8, 0.2, 0.2, 1], 20);
    scene.appendToBatches([cleanMesh, dirtyMesh], device, pipeline);

    // Dirty the second bucket via translate so cold eviction must leave it warm.
    assert.equal(scene.translateMeshesForEntity(11, [1, 0, 0]), true);
    scene.rebuildPendingBatches(device, pipeline);

    // Evict both from GPU first so both are warm eviction candidates.
    scene.setGpuResidencyBudget(1);
    for (let i = 0; i < 35; i++) scene.beginResidencyFrame();
    scene.enforceGpuBudget();
    assert.equal(scene.getBatchedMeshes().every((b) => b.gpuResident === false), true);

    let providerCalls = 0;
    const provider: ColdGeometryProvider = {
      async loadMeshesInBounds() {
        providerCalls++;
        return [makeMesh(10, [0.2, 0.8, 0.2, 1], 0)];
      },
    };
    scene.setColdGeometryProvider(provider);
    // Deterministically await dynamic loading of scene-cold-residency while no buckets are cold yet.
    await scene.drainColdTier();
    scene.setHostResidencyBudget(1);
    scene.enforceGpuBudget();

    const cleanKey = scene.getBatchedMeshes().find((b) => b.expressIds.includes(10))!.colorKey;
    const dirtyKey = scene.getBatchedMeshes().find((b) => b.expressIds.includes(11))!.colorKey;
    assert.equal(scene.coldBuckets.has(cleanKey), true, 'pristine GPU-evicted bucket must demote to cold');
    assert.equal(scene.coldBuckets.has(dirtyKey), false, 'dirty bucket must never be cold-evicted');
    assert.equal(scene.buckets.get(cleanKey)!.meshData.length, 0);

    await scene.drainColdTier();
    assert.ok(providerCalls >= 1);
    assert.equal(scene.coldBuckets.has(cleanKey), false, 'drainColdTier must restore cold bucket back to warm');
    assert.equal(scene.buckets.get(cleanKey)!.meshData.length, 1);
  });
});
