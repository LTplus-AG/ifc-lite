/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { BATCH_CONSTANTS } from './constants.js';
import { INSTANCE_FLAGS_OFFSET, INSTANCE_FLAG_HIDDEN, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import type { RenderPipeline } from './pipeline.js';
import { registerGpuBatchSpanMeta } from './scene-gpu-batches.js';
import { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };

function makeMesh(expressId: number, positions: number[], extra: Partial<MeshData> = {}): MeshData {
  return {
    expressId, positions: new Float32Array(positions),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1], ...extra,
  };
}

function makeMockDevice() {
  const buffers = new WeakMap<GPUBuffer, ArrayBuffer>();
  const device = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: (desc: GPUBufferDescriptor) => {
      const data = new ArrayBuffer(desc.size);
      const buffer = { size: desc.size, getMappedRange: () => data, unmap() {}, destroy() {} } as unknown as GPUBuffer;
      buffers.set(buffer, data);
      return buffer;
    },
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: (buffer: GPUBuffer, offset: number, data: ArrayBufferView | ArrayBuffer) => {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        new Uint8Array(buffers.get(buffer)!, offset, bytes.byteLength).set(bytes);
      },
    },
  } as unknown as GPUDevice;
  const pipeline = { getUniformBufferSize: () => 512, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
  return { device, pipeline, buffers };
}

function addInstancedFixture(scene: Scene, device: GPUDevice, modelIndex = 1) {
  const shard: DecodedInstancedShard = {
    carriesItemIds: false,
    templates: [{
      positions: new Float32Array([-1, 0, -1, 1, 0, -1, 0, 0, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]), origin: [0, 0, 0],
    }],
    instances: [
      { templateIndex: 0, entityId: 41, color: [0.4, 0.5, 0.6, 1], transform: new Float32Array([1, 0, 0, 2, 0, 1, 0, 3, 0, 0, 1, 4, 0, 0, 0, 1]) },
      { templateIndex: 0, entityId: 42, color: [0.2, 0.7, 0.3, 1], transform: new Float32Array([1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
    ],
  };
  scene.addInstancedShard(device, shard, modelIndex);
}

describe('Scene entity removal and transform extraction (#13378)', () => {
  it('removes dedicated flat + textured meshes, decrements vertexBytes, evicts highlights, and skips shared meshes', () => {
    const { device, pipeline } = makeMockDevice();
    const scene = new Scene();
    const dedicated = makeMesh(10, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const sibling = makeMesh(11, [2, 0, 0, 3, 0, 0, 2, 1, 0]);
    const shared = makeMesh(12, [4, 0, 0, 5, 0, 0, 4, 1, 0], { entityIds: new Uint32Array([12, 13, 12]) });
    scene.appendToBatches([dedicated, sibling, shared], device, pipeline);
    const storedDedicated = scene.meshDataMap.get(10)![0]!;
    const storedShared = scene.meshDataMap.get(12)![0]!;
    const bucket = scene.meshDataBucket.get(storedDedicated)!;
    const bytesBefore = bucket.vertexBytes;
    const expectedDrop = 3 * BATCH_CONSTANTS.BYTES_PER_VERTEX;

    const destroyed: string[] = [];
    const tagBuf = (tag: string) => ({ destroy() { destroyed.push(tag); } }) as unknown as GPUBuffer;
    scene.meshes.push({
      expressId: 10, vertexBuffer: tagBuf('hl-v'), indexBuffer: tagBuf('hl-i'), indexCount: 3,
      color: [1, 1, 0, 1], uniformBuffer: tagBuf('hl-u'), bindGroup: {} as unknown as GPUBindGroup, transform: { m: new Float32Array(16) },
    });
    scene.texturedMeshes.push({
      expressId: 10, vertexBuffer: tagBuf('tex-v'), indexBuffer: tagBuf('tex-i'), uniformBuffer: tagBuf('tex-u'),
      indexCount: 3, color: [1, 1, 1, 1], texture: { destroy() { destroyed.push('tex-t'); } } as unknown as GPUTexture,
      sampler: {} as unknown as GPUSampler, bindGroup: {} as unknown as GPUBindGroup, origin: [0, 0, 0],
    });

    const revBefore = scene.getPickGeometryRevision();
    assert.equal(scene.removeMeshesForEntity(10), true);
    assert.equal(bucket.vertexBytes, Math.max(0, bytesBefore - expectedDrop));
    assert.equal(scene.meshDataMap.has(10), false);
    assert.equal(scene.pendingBatchKeys.has(bucket.key), true);
    assert.equal(scene.meshes.length, 0);
    assert.equal(scene.texturedMeshes.length, 0);
    assert.deepEqual(destroyed, ['tex-v', 'tex-i', 'tex-u', 'tex-t', 'hl-v', 'hl-i', 'hl-u']);
    assert.ok(scene.getPickGeometryRevision() > revBefore);

    assert.equal(scene.removeMeshesForEntity(12), false);
    assert.equal(scene.meshDataMap.has(12), false);
    assert.equal(bucket.meshData.includes(storedShared), true);
    assert.equal(scene.removeMeshesForEntities([11, 999]), 1);
    assert.equal(scene.meshDataMap.has(11), false);
  });

  it('reuses a full bucket after replacing one triangle at the split threshold (#14141)', () => {
    const { device, pipeline } = makeMockDevice();
    const scene = new Scene();
    scene.cachedMaxBufferSize = 6 * BATCH_CONSTANTS.BYTES_PER_VERTEX;
    const triangle = (id: number) => makeMesh(id, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    scene.appendToBatches([triangle(1), triangle(2)], device, pipeline);
    const bucket = scene.meshDataBucket.get(scene.meshDataMap.get(1)![0]!)!;
    assert.equal(bucket.vertexBytes, scene.cachedMaxBufferSize);

    assert.equal(scene.removeMeshesForEntity(1), true);
    assert.equal(bucket.vertexBytes, 84, 'one triangle remains at 28 bytes per vertex');
    scene.appendToBatches([triangle(3)], device, pipeline);
    assert.equal(scene.buckets.size, 1);
    assert.equal(scene.meshDataBucket.get(scene.meshDataMap.get(3)![0]!), bucket);
    assert.equal(bucket.vertexBytes, scene.cachedMaxBufferSize);
  });

  it('tombstones GPU-instanced entities on removeMeshesForEntity, records tombstonedTemplates, and releases selectedCount', () => {
    const { device, buffers } = makeMockDevice();
    const scene = new Scene();
    addInstancedFixture(scene, device, 1);
    assert.equal(scene.instancedMayDiscard(), false);
    scene.setInstancedSelection(new Set([41]));
    assert.equal(scene.getInstancedTemplates()[0]!.selectedCount, 1);

    const revBefore = scene.getPickGeometryRevision();
    assert.equal(scene.removeMeshesForEntity(41), true);
    assert.equal(scene.instancedEntityMap.has(41), false);
    assert.equal(scene.getInstancedTemplates()[0]!.selectedCount, 0);
    assert.equal(scene.instancedMayDiscard(), true, 'tombstonedTemplates must keep discard shader active (#10639)');
    assert.ok(scene.getPickGeometryRevision() > revBefore);

    const gpuView = new DataView(buffers.get(scene.getInstancedTemplates()[0]!.instanceBuffer)!);
    assert.equal(gpuView.getUint32(INSTANCE_FLAGS_OFFSET, true) & INSTANCE_FLAG_HIDDEN, INSTANCE_FLAG_HIDDEN);
    const cpuView = new DataView(scene.instancedTemplateCpu[0]!.instanceData);
    assert.equal(cpuView.getUint32(INSTANCE_FLAGS_OFFSET, true) & INSTANCE_FLAG_HIDDEN, INSTANCE_FLAG_HIDDEN);
  });

  it('translates dedicated flat meshes, migrates spatial-chunked buckets, and skips foreign-shared meshes', () => {
    const { device, pipeline } = makeMockDevice();
    const scene = new Scene();
    scene.setSpatialChunking({ cellSize: 10 });
    const single = makeMesh(20, [1, 0, 1, 2, 0, 1, 1, 1, 1], { entityIds: new Uint32Array([20, 20, 20]) });
    const shared = makeMesh(21, [1, 0, 1, 2, 0, 1, 1, 1, 1], { entityIds: new Uint32Array([21, 22, 21]) });
    scene.appendToBatches([single, shared], device, pipeline);
    const storedSingle = scene.meshDataMap.get(20)![0]!;
    const oldKey = scene.meshDataBucket.get(storedSingle)!.key;
    let hookCalls = 0;

    assert.equal(scene.translateMeshesForEntity(20, [0, 0, 0]), false);
    assert.equal(scene.translateMeshesForEntity(21, [5, 0, 0]), false);
    assert.equal(scene.translateMeshesForEntity(20, [25, 2, -1], () => { hookCalls++; }), true);
    assert.equal(hookCalls, 1);
    assert.deepEqual(Array.from(storedSingle.positions.subarray(0, 3)), [26, 2, 0]);

    const newBucket = scene.meshDataBucket.get(storedSingle)!;
    assert.notEqual(newBucket.key, oldKey);
    assert.equal(scene.buckets.has(oldKey), true);
    assert.equal(scene.pendingBatchKeys.has(oldKey), true);
    assert.equal(scene.pendingBatchKeys.has(newBucket.key), true);
    assert.equal(scene.translateMeshesForEntities(new Map([[20, [1, 0, 0]], [999, [1, 0, 0]]])), 1);
    assert.equal(storedSingle.positions[0], 27);
  });

  it('translates GPU-instanced occurrences in CPU + GPU buffers and recomputes world bounds', () => {
    const { device, buffers } = makeMockDevice();
    const scene = new Scene();
    addInstancedFixture(scene, device, 1);
    const gpuView = new DataView(buffers.get(scene.getInstancedTemplates()[0]!.instanceBuffer)!);
    const [tx0, ty0, tz0] = [gpuView.getFloat32(48, true), gpuView.getFloat32(52, true), gpuView.getFloat32(56, true)];
    const beforeBounds = scene.getEntityBoundingBox(41)!;
    assert.equal(scene.translateMeshesForEntity(41, [5, -2, 3]), true);
    assert.deepEqual([gpuView.getFloat32(48, true), gpuView.getFloat32(52, true), gpuView.getFloat32(56, true)], [tx0 + 5, ty0 - 2, tz0 + 3]);
    const cpuView = new DataView(scene.instancedTemplateCpu[0]!.instanceData);
    assert.deepEqual([cpuView.getFloat32(48, true), cpuView.getFloat32(52, true), cpuView.getFloat32(56, true)], [tx0 + 5, ty0 - 2, tz0 + 3]);
    const afterBounds = scene.getEntityBoundingBox(41)!;
    assert.deepEqual([afterBounds.min.x, afterBounds.min.y, afterBounds.max.z], [beforeBounds.min.x + 5, beforeBounds.min.y - 2, beforeBounds.max.z + 3]);
    assert.equal(gpuView.getFloat32(INSTANCE_STRIDE_BYTES + 48, true), 10);
    assert.equal(cpuView.getFloat32(INSTANCE_STRIDE_BYTES + 48, true), 10);
  });

  it('rotates flat meshes about +Y folding local origin into the pivot and rotates normals', () => {
    const scene = new Scene();
    const mesh = makeMesh(30, [2, 0, 0, 2, 1, 0, 3, 0, 0], { origin: [10, 0, 0], normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]) });
    scene.addMeshData(mesh);
    assert.equal(scene.rotateMeshesForEntity(30, 0, [10, 0, 0]), false);
    assert.equal(scene.rotateMeshesForEntity(30, Math.PI / 2, [10, 0, 0]), true);
    assert.ok(Math.abs(mesh.positions[0] - 0) < 1e-5 && Math.abs(mesh.positions[2] + 2) < 1e-5);
    assert.ok(Math.abs(mesh.normals[0] - 0) < 1e-5 && Math.abs(mesh.normals[2] + 1) < 1e-5);
    assert.equal(scene.rotateMeshesForEntities(new Map([[30, { angle: -Math.PI / 2, pivot: [10, 0, 0] }]])), 1);
    assert.ok(Math.abs(mesh.positions[0] - 2) < 1e-5 && Math.abs(mesh.positions[2] - 0) < 1e-5);
  });

  it('shifts bucket frameOrigin on setModelTranslation and updates model yaw on setModelRotation', () => {
    const { device, pipeline } = makeMockDevice();
    const scene = new Scene();
    scene.appendToBatches([makeMesh(50, [0, 0, 0, 1, 0, 0, 0, 1, 0], { modelIndex: 0 }), makeMesh(51, [0, 0, 0, 1, 0, 0, 0, 1, 0], { modelIndex: 1 })], device, pipeline);
    const b0 = scene.meshDataBucket.get(scene.meshDataMap.get(50)![0]!)!;
    const b1 = scene.meshDataBucket.get(scene.meshDataMap.get(51)![0]!)!;
    b0.frameOrigin = [1, 2, 3];
    b1.frameOrigin = [10, 20, 30];
    scene.setModelTranslation(1, [2 ** 54, 0, 0]);
    scene.setModelTranslation(1, [0, 0, 0]);
    assert.deepEqual(b1.frameOrigin, [10, 20, 30], '#14787 routing frame survives a large round trip');

    assert.equal(scene.setModelTranslation(1, [5, -1, 2]), true);
    assert.deepEqual(b1.frameOrigin, [15, 19, 32]);
    assert.deepEqual(b0.frameOrigin, [1, 2, 3]);
    assert.equal(scene.setModelTranslation(1, [5, -1, 2]), false);

    addInstancedFixture(scene, device, 1);
    assert.equal(scene.setModelRotation(1, 0.25, [1, 0, 2]), true);
    assert.deepEqual(scene.getModelRotation(1), { angle: 0.25, px: 1, pz: 2 });
    assert.equal(scene.setModelRotation(1, 0.25, [1, 0, 2]), false);
    assert.equal(scene.setModelRotation(1, 0, [1, 0, 2]), true);
    assert.equal(scene.getModelRotation(1), null);
  });

  it('reads live collections across compact.demote, bulk iterables, and clearFlatGeometry callbacks', () => {
    const { device, pipeline } = makeMockDevice();
    const scene = new Scene();
    const mesh = makeMesh(60, [0, 0, 0, 1, 0, 0, 0, 1, 0], { modelIndex: 0 });
    scene.compact = {
      demote: () => { scene.appendToBatches([mesh], device, pipeline); return true; },
      noteBucketWrite() {}, pagedModels: () => new Set<number>(), withPages: <T>(batches: T) => batches,
    } as unknown as Scene['compact'];
    assert.equal(scene.setModelTranslation(0, [10, 0, 0]), true);
    const [batch] = scene.getBatchedMeshes();
    assert.deepEqual(batch?.origin, [10, 0, 0]);
    assert.deepEqual([batch?.bounds?.min[0], batch?.bounds?.max[0]], [10, 11]);

    scene.compact = null;
    addInstancedFixture(scene, device, 1);
    assert.equal(scene.removeMeshesForEntities((function* () { scene.setInstancedSelection(new Set([41])); yield 41; })()), 1);
    assert.equal(scene.getInstancedTemplates()[0]!.selectedCount, 0);

    scene.appendToBatches([makeMesh(70, [0, 0, 0, 1, 0, 0, 0, 1, 0])], device, pipeline);
    let swapped = false;
    assert.equal(scene.translateMeshesForEntities(new Map([[70, [1, 0, 0]], [71, [10, 0, 0]]]), () => {
      if (swapped) return;
      swapped = true;
      scene.clearFlatGeometry();
      scene.appendToBatches([makeMesh(71, [2, 0, 0, 3, 0, 0, 2, 1, 0], { color: [0.1, 0.2, 0.9, 1] })], device, pipeline);
    }), 2);
    scene.rebuildPendingBatches(device, pipeline);
    assert.equal(scene.getBatchedMeshes()[0]?.bounds?.min[0], 22);

    // Late spatialChunking enable + replaced meshDataBucket + late instancedDevice stay live.
    const liveScene = new Scene();
    liveScene.appendToBatches([makeMesh(90, [1, 0, 1, 2, 0, 1, 1, 1, 1])], device, pipeline);
    assert.equal(liveScene.translateMeshesForEntity(90, [1, 0, 0]), true);
    liveScene.setSpatialChunking({ cellSize: 10 });
    const k0 = liveScene.meshDataBucket.get(liveScene.meshDataMap.get(90)![0]!)!.key;
    assert.equal(liveScene.translateMeshesForEntity(90, [25, 0, 0]), true);
    assert.notEqual(liveScene.meshDataBucket.get(liveScene.meshDataMap.get(90)![0]!)!.key, k0);
    liveScene.meshDataBucket = new Map();
    liveScene.pendingBatchKeys.clear();
    assert.equal(liveScene.removeMeshesForEntity(90), true);
    assert.equal(liveScene.pendingBatchKeys.size, 0, 'replaced meshDataBucket must not mark old bucket pending');
  });

  it('#14787 restores a rotated piece, normal and spatial bucket when the next write fails', () => {
    const scene = new Scene(), { device, pipeline } = makeMockDevice();
    scene.setSpatialChunking({ cellSize: 10 });
    const pieces = [1, 2].map(id => makeMesh(id, [22, 0, 1, 23, 0, 1, 22, 1, 1]));
    scene.appendToBatches(pieces, device, pipeline);
    const before = [...scene.buckets].map(([key, bucket]) => [key, bucket.vertexBytes, bucket.meshData.map(m => m.expressId)]);
    const updates = new Map(pieces.map(m => [m.expressId, { angle: Math.PI / 2, pivot: [0, 0, 0] as [number, number, number] }]));
    assert.throws(() => scene.rotateMeshesForEntities(updates, mesh => {
      if (mesh.expressId === 2) throw new RangeError('second write');
    }), /second write/);
    assert.deepEqual([...scene.buckets].map(([key, bucket]) => [key, bucket.vertexBytes, bucket.meshData.map(m => m.expressId)]), before);
    assert.equal(scene.rotateMeshesForEntities(updates), 2);
    for (const m of pieces) {
      assert.equal(m.positions[2], -22);
      assert.equal(m.normals[0], 1);
    }
  });

  it('#14787 submits additive GPU span edits only after every span is ready', () => {
    Object.assign(globalThis, { GPUShaderStage: { COMPUTE: 4 } });
    const scene = new Scene(), { device, pipeline } = makeMockDevice();
    let prepared = 0, submitted = 0, fail = true;
    Object.assign(device, {
      createShaderModule: () => ({}), createComputePipeline: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
      createCommandEncoder: () => ({
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        finish() { if (++prepared === 2 && fail) throw new RangeError('second span'); return {}; },
      }),
    });
    device.queue.submit = commands => { submitted += [...commands].length; };
    for (const id of [1, 2]) {
      scene.appendToBatches([makeMesh(id, [0, 0, 0, 1, 0, 0, 0, 1, 0])], device, pipeline);
      const batch = { ...scene.getBatchedMeshes()[0], expressIds: [id], modelIndices: [0] };
      registerGpuBatchSpanMeta(batch, device, new Map([[id, [{ vertexOffset: 0, vertexCount: 3, indexOffset: 0, indexCount: 3 }]]]), new Map());
      scene.addGpuTessellatedBatch(batch);
    }
    const moves = new Map<number, [number, number, number]>([[1, [7, 0, 0]], [2, [7, 0, 0]]]);
    assert.throws(() => scene.translateMeshesForEntities(moves), /second span/);
    assert.equal(submitted, 0);
    assert.equal(scene.getGpuTessellatedEntityBounds(1)?.min.x, 0);
    fail = false;
    assert.equal(scene.translateMeshesForEntities(moves), 2);
    assert.equal(submitted, 2);
    for (const id of moves.keys()) assert.equal(scene.getGpuTessellatedEntityBounds(id)?.min.x, 7);
  });

  it('preserves Scene subclass override polymorphism across bulk and single-entity dispatch', () => {
    const { device, pipeline } = makeMockDevice();
    const calls: string[] = [];
    class TrackedScene extends Scene {
      override removeMeshesForEntity(id: number): boolean { calls.push(`rm:${id}`); return super.removeMeshesForEntity(id); }
      override evictHighlightMeshes(id: number, h = false): void { calls.push(`ev:${id}`); super.evictHighlightMeshes(id, h); }
      override translateMeshesForEntity(id: number, d: [number, number, number], bw?: (m: MeshData) => void): boolean { calls.push(`tr:${id}`); return super.translateMeshesForEntity(id, d, bw); }
      override translateInstancedEntity(id: number, d: [number, number, number]): boolean { calls.push(`tri:${id}`); return super.translateInstancedEntity(id, d); }
      override rotateMeshesForEntity(id: number, a: number, p: [number, number, number], bw?: (m: MeshData) => void): boolean { calls.push(`rot:${id}`); return super.rotateMeshesForEntity(id, a, p, bw); }
    }
    const sub = new TrackedScene();
    sub.appendToBatches([makeMesh(80, [0, 0, 0, 1, 0, 0, 0, 1, 0])], device, pipeline);
    assert.equal(sub.translateMeshesForEntities(new Map([[80, [1, 0, 0]]])), 1);
    assert.equal(sub.rotateMeshesForEntities(new Map([[80, { angle: Math.PI / 2, pivot: [0, 0, 0] }]])), 1);
    assert.equal(sub.removeMeshesForEntities([80]), 1);
    assert.deepEqual(calls, ['tr:80', 'ev:80', 'tri:80', 'rot:80', 'ev:80', 'rm:80', 'ev:80']);
  });
});
