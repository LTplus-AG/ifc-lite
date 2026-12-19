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

function makeDevice(): GPUDevice {
  return {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
    createBindGroupLayout: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
    queue: { submit() {}, writeBuffer() {} },
  } as unknown as GPUDevice;
}

function makePipeline(): RenderPipeline {
  return {
    getUniformBufferSize: () => 256,
    getBindGroupLayout: () => ({}),
    getUniformBuffer: () => ({}),
    getEntityColorTable: () => undefined,
  } as unknown as RenderPipeline;
}

function makeMesh(expressId: number, color: [number, number, number, number], modelIndex = 0): MeshData {
  return {
    expressId,
    modelIndex,
    positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color,
  };
}

describe('Scene ephemeral finish, CPU release, color updates, and batch creation', () => {
  it('moves recoloured meshes to a new bucket and dispatches rebuildPendingBatches polymorphically', () => {
    let rebuildCalls = 0;
    class TrackingScene extends Scene {
      override rebuildPendingBatches(device: GPUDevice, pipeline: RenderPipeline): void {
        rebuildCalls += 1;
        super.rebuildPendingBatches(device, pipeline);
      }
    }

    const scene = new TrackingScene();
    const device = makeDevice();
    const pipeline = makePipeline();
    const red: [number, number, number, number] = [1, 0, 0, 1];
    const blue: [number, number, number, number] = [0, 0, 1, 1];
    const mesh = makeMesh(42, red);
    scene.appendToBatches([mesh], device, pipeline);

    const storedBefore = scene.getMeshData(42)!;
    const oldBucketKey = scene.meshDataBucket.get(storedBefore)?.key;
    assert.ok(oldBucketKey);

    rebuildCalls = 0;
    scene.updateMeshColors(new Map([[42, blue]]), device, pipeline);
    assert.equal(rebuildCalls, 1);
    const storedAfter = scene.getMeshData(42)!;
    assert.deepEqual(storedAfter.color, blue);
    const newBucketKey = scene.meshDataBucket.get(storedAfter)?.key;
    assert.ok(newBucketKey && newBucketKey !== oldBucketKey);
    assert.equal(scene.dirtyBuckets.has(oldBucketKey), true);
    assert.equal(scene.dirtyBuckets.has(newBucketKey), true);
    const destBatch = scene.getBatchedMeshes().find((batch) => batch.colorKey === newBucketKey);
    assert.ok(destBatch, 'rebuilt destination batch must be published in batchedMeshes');
    assert.deepEqual([...destBatch.color], [0, 0, 1, 1]);
    assert.equal(destBatch.expressIds.includes(42), true);
    assert.equal(
      scene.getBatchedMeshes().some((batch) => batch.colorKey === oldBucketKey),
      false,
      'emptied old bucket must not stay published in batchedMeshes',
    );
  });

  it('releases CPU geometry, caches AABBs, notifies eviction listeners, and guards pending work', () => {
    const scene = new Scene();
    const device = makeDevice();
    const pipeline = makePipeline();
    scene.appendToBatches([makeMesh(11, [0.4, 0.5, 0.6, 1])], device, pipeline);

    // Guard: pending batches block release.
    scene.pendingBatchKeys.add('in-flight');
    scene.releaseGeometryData();
    assert.equal(scene.isGeometryDataReleased(), false);
    scene.pendingBatchKeys.clear();

    // Guard: active retained streaming fragments also block release even when pendingBatchKeys is empty.
    scene.appendToBatches([makeMesh(12, [0.7, 0.2, 0.2, 1])], device, pipeline, true);
    assert.equal(scene.pendingBatchKeys.size, 0);
    assert.equal(scene.streamingFragments.length > 0, true);
    scene.releaseGeometryData();
    assert.equal(scene.isGeometryDataReleased(), false);
    assert.ok(scene.getMeshData(12), 'fragment CPU mesh must remain intact while streaming fragments are active');
    scene.finalizeStreaming(device, pipeline);
    assert.equal(scene.streamingFragments.length, 0);

    let notified = 0;
    scene.hostEvictionListeners.add(() => { notified += 1; });
    scene.releaseGeometryData();

    assert.equal(scene.isGeometryDataReleased(), true);
    assert.equal(notified, 1);
    assert.equal(scene.meshDataMap.size, 0);
    const box = scene.boundingBoxes.get(11);
    assert.ok(box);
    assert.deepEqual(box.max, { x: 2, y: 3, z: 0 });
    assert.ok(scene.boundingBoxes.get(12));
  });

  it('handles ephemeral streaming finish both when empty and when fragments exist', () => {
    const scene = new Scene();
    scene.ephemeralStreamingMode = true;
    scene.finishEphemeralStreaming();
    assert.equal(scene.ephemeralStreamingMode, false);
    assert.equal(scene.isGeometryDataReleased(), false);

    const device = makeDevice();
    const pipeline = makePipeline();
    const retainedMesh = makeMesh(77, [0.2, 0.8, 0.2, 1]);
    scene.addMeshData(retainedMesh);
    scene.setEphemeralStreamingMode(true);
    scene.appendToBatches([makeMesh(78, [0.2, 0.8, 0.2, 1])], device, pipeline, true);

    const batchesBefore = scene.getBatchedMeshes();
    assert.equal(batchesBefore.length, 1);
    const publishedBatch = batchesBefore[0];
    assert.equal(publishedBatch.id, 0);
    assert.equal(scene.nextBatchId, 1);
    assert.equal(scene.sharedFrameOrigins.has(0), true);
    assert.equal(scene.streamingFragments.length, 1);

    scene.finishEphemeralStreaming();
    assert.equal(scene.ephemeralStreamingMode, false);
    assert.equal(scene.isGeometryDataReleased(), true);
    assert.equal(scene.streamingFragments.length, 0);
    assert.equal(scene.getBatchedMeshes().length, 1);
    assert.equal(scene.getBatchedMeshes()[0], publishedBatch);
    assert.equal(scene.meshDataMap.size, 0);
    assert.ok(scene.boundingBoxes.get(77));
    assert.ok(scene.boundingBoxes.get(78));
  });
});
