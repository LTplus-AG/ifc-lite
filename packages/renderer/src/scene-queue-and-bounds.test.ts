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

function makeMesh(expressId: number, xOffset: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([xOffset, 0, 0, xOffset + 2, 0, 0, xOffset, 4, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.5, 0.5, 0.5, 1],
    localBounds: { min: [0, 0, 0], max: [2, 4, 0] },
    localToWorld: [1, 0, 0, xOffset, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  };
}

describe('Scene streaming queue, fragment creation, and entity bounds/transforms', () => {
  it('queues, flushes into streaming fragments, and preserves polymorphic appendToBatches dispatch', () => {
    let appendCalls = 0;
    class TrackingScene extends Scene {
      override appendToBatches(
        meshDataArray: MeshData[],
        device: GPUDevice,
        pipeline: RenderPipeline,
        isStreaming?: boolean,
        skipQueue?: boolean,
      ): void {
        appendCalls += 1;
        super.appendToBatches(meshDataArray, device, pipeline, isStreaming, skipQueue);
      }
    }

    const scene = new TrackingScene();
    const device = makeDevice();
    const pipeline = makePipeline();
    scene.queueMeshes([makeMesh(10, 0), makeMesh(20, 10)]);
    assert.equal(scene.hasQueuedMeshes(), true);

    const drained = scene.flushPending(device, pipeline, 50);
    assert.equal(drained, true);
    assert.equal(appendCalls > 0, true);
    assert.equal(scene.hasQueuedMeshes(), false);
    assert.equal(scene.hasStreamingFragments(), true);
    assert.ok(scene.getBatchedMeshes().length > 0);
  });

  it('#14141 notifies observers before upload and forgets uploaded counts on removal', async () => {
    const scene = new Scene();
    let changes = 0;
    const unsubscribe = scene.onGeometryChange(() => { changes++; });
    scene.queueMeshes([makeMesh(10, 0)]);
    await Promise.resolve();
    unsubscribe();
    assert.equal(changes, 1, 'source counts are available before the first frame');
    assert.equal(scene.getTriangleCounts()?.get(10), 1);

    scene.flushPending(makeDevice(), makePipeline(), 50);
    assert.equal(scene.removeMeshesForEntity(10), true);
    assert.equal(scene.getTriangleCounts()?.has(10), false, 'uploaded triangles are no longer pending');
  });

  it('#14141 invalidates picking when ephemeral streaming fragments arrive', () => {
    const scene = new Scene();
    // Retaining CPU meshes would independently invalidate the pick cache.
    scene.setEphemeralStreamingMode(true);
    scene.queueMeshes([makeMesh(10, 0)]);
    const beforeUpload = scene.getPickGeometryRevision();
    scene.flushPending(makeDevice(), makePipeline(), 50);
    assert.ok(scene.hasStreamingFragments());
    assert.ok(scene.getPickGeometryRevision() > beforeUpload, 'new fragments invalidate cached picks');
  });

  it('computes scene bounds, entity bounding boxes, local bounds, transforms, and expressIds before and after release', () => {
    const scene = new Scene();
    const device = makeDevice();
    const pipeline = makePipeline();
    scene.appendToBatches([makeMesh(10, 0), makeMesh(20, 10)], device, pipeline);

    const bounds = scene.getBounds();
    assert.ok(bounds);
    assert.deepEqual(bounds.min, { x: 0, y: 0, z: 0 });
    assert.deepEqual(bounds.max, { x: 12, y: 4, z: 0 });

    assert.deepEqual(scene.getAllMeshDataExpressIds().sort((a, b) => a - b), [10, 20]);
    assert.deepEqual(scene.getEntityBoundingBox(20)?.min, { x: 10, y: 0, z: 0 });
    assert.deepEqual(scene.getEntityLocalBounds(20), { min: [0, 0, 0], max: [2, 4, 0] });
    const tx = scene.getEntityTransform(20);
    assert.ok(tx instanceof Float64Array);
    assert.equal(tx[3], 10);

    // After release, getBounds and getAllMeshDataExpressIds fall back to cached boundingBoxes.
    scene.releaseGeometryData();
    assert.deepEqual(scene.getAllMeshDataExpressIds().sort((a, b) => a - b), [10, 20]);
    assert.deepEqual(scene.getBounds()?.max, { x: 12, y: 4, z: 0 });
  });
});
