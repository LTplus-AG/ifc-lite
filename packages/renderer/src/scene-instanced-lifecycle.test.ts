/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { preloadGpuCodecRuntime } from './gpu-codec-loader.js';
import { INSTANCE_COLOR_OFFSET, INSTANCE_FLAG_SELECTED, INSTANCE_FLAGS_OFFSET, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import { Scene } from './scene.js';
import type { TexturedMesh } from './textured-drawable.js';
import type { Mesh } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

interface FakeBuffer {
  size: number;
  destroyed: number;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

function makeFakeBuffer(size = 64): FakeBuffer {
  const backing = new ArrayBuffer(size);
  return {
    size,
    destroyed: 0,
    getMappedRange: () => backing,
    unmap() {},
    destroy() { this.destroyed++; },
  };
}

function fakeDevice(): { device: GPUDevice; created: FakeBuffer[]; writes: number } {
  const created: FakeBuffer[] = [];
  const state = { writes: 0 };
  const device = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: (desc: { size: number }) => {
      const buf = makeFakeBuffer(desc.size);
      created.push(buf);
      return buf;
    },
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: (buffer: FakeBuffer, offset: number, data: ArrayBufferView) => {
        state.writes++;
        new Uint8Array(buffer.getMappedRange(), offset, data.byteLength)
          .set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      },
    },
  };
  return {
    device: device as unknown as GPUDevice,
    created,
    get writes() { return state.writes; },
  };
}

function fakePipeline() {
  return {
    getUniformBufferSize: () => 256,
    getBindGroupLayout: () => ({}),
  };
}

function rowMajorTranslation(x: number, y: number, z: number): Float32Array {
  return new Float32Array([
    1, 0, 0, x,
    0, 1, 0, y,
    0, 0, 1, z,
    0, 0, 0, 1,
  ]);
}

function makeShard(entries: Array<{ entityId: number; x: number; y?: number; z?: number }>): DecodedInstancedShard {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = new Uint32Array([0, 1, 2]);
  return {
    templates: [{ positions, normals, indices, origin: [0, 0, 0] }],
    instances: entries.map(({ entityId, x, y = 0, z = 0 }) => ({
      templateIndex: 0,
      entityId,
      color: [0.5, 0.5, 0.5, 1] as [number, number, number, number],
      transform: rowMajorTranslation(x, y, z),
    })),
    carriesItemIds: false,
  };
}

function makeFlatMeshData(expressId: number, x: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.4, 0.5, 0.6, 1],
    ifcType: 'IfcWall',
  };
}

function makeMockMesh(expressId: number): { mesh: Mesh; vb: FakeBuffer; ib: FakeBuffer } {
  const vb = makeFakeBuffer(32);
  const ib = makeFakeBuffer(16);
  const mesh: Mesh = {
    expressId,
    vertexBuffer: vb as unknown as GPUBuffer,
    indexBuffer: ib as unknown as GPUBuffer,
    indexCount: 3,
    transform: { m: new Float32Array(16) },
    color: [0.4, 0.5, 0.6, 1],
  };
  return { mesh, vb, ib };
}

function makeMockTexturedMesh(expressId: number): {
  tm: TexturedMesh;
  vb: FakeBuffer;
  ib: FakeBuffer;
  ub: FakeBuffer;
  textureDestroyed: () => number;
} {
  const vb = makeFakeBuffer(32);
  const ib = makeFakeBuffer(16);
  const ub = makeFakeBuffer(64);
  let texDestroyed = 0;
  const tm: TexturedMesh = {
    expressId,
    vertexBuffer: vb as unknown as GPUBuffer,
    indexBuffer: ib as unknown as GPUBuffer,
    indexCount: 3,
    uniformBuffer: ub as unknown as GPUBuffer,
    texture: { destroy() { texDestroyed++; } } as unknown as GPUTexture,
    sampler: {} as GPUSampler,
    bindGroup: {} as GPUBindGroup,
    color: [1, 1, 1, 1],
    origin: [0, 0, 0],
  };
  return { tm, vb, ib, ub, textureDestroyed: () => texDestroyed };
}

describe('Scene instanced lifecycle and flat clear helpers', () => {
  it('shrinks shared entity bounds and frees only removed model templates on removeInstancedTemplatesForModel', () => {
    const scene = new Scene();
    const { device, created } = fakeDevice();

    scene.addInstancedShard(device, makeShard([{ entityId: 42, x: 0 }]), 0);
    const model0Count = created.length;
    scene.addInstancedShard(device, makeShard([
      { entityId: 42, x: 10 },
      { entityId: 43, x: 20 },
      { entityId: 44, x: 30 },
    ]), 1);
    const model1End = created.length;
    scene.appendToBatches([makeFlatMeshData(44, 2)], device, fakePipeline() as never);

    const beforeShared = scene.getInstancedEntityBounds(42);
    assert.ok(beforeShared);
    assert.equal(beforeShared.min.x, 0);
    assert.equal(beforeShared.max.x, 11);
    assert.equal(scene.isInstancedEntity(43), true);

    assert.equal(scene.removeInstancedTemplatesForModel(99), 0);
    assert.equal(scene.removeInstancedTemplatesForModel(1), 1);

    const afterShared = scene.getInstancedEntityBounds(42);
    assert.ok(afterShared);
    assert.equal(afterShared.min.x, 0);
    assert.equal(afterShared.max.x, 1);

    assert.equal(scene.isInstancedEntity(43), false);
    assert.equal(scene.getInstancedEntityBounds(43), null);
    assert.equal(scene.getMeshDataPieces(44)?.length, 1);
    assert.ok(scene['boundingBoxes'].has(44));
    assert.equal(scene['boundingBoxes'].has(43), false);

    for (let i = 0; i < model0Count; i++) {
      assert.equal(created[i].destroyed, 0);
    }
    for (let i = model0Count; i < model1End; i++) {
      assert.ok(created[i].destroyed > 0);
    }
  });

  it('applies late selection/overrides on addInstancedShard and supports queries, snapping, retention, and materialization', () => {
    const scene = new Scene();
    const fake = fakeDevice();

    scene.addInstancedShard(fake.device, makeShard([{ entityId: 100, x: 0 }]), 0);
    scene.setInstancedSelection(new Set([101]));
    scene.setInstancedColorOverrides(new Map([[101, [1, 0, 0, 0.5]]]));
    const writesBeforeLateShard = fake.writes;
    scene.addInstancedShard(fake.device, makeShard([{ entityId: 102, x: 2 }, { entityId: 101, x: 4 }]), 0);

    assert.ok(fake.writes > writesBeforeLateShard);
    const templates101 = scene.getInstancedTemplatesOf(101, 0);
    assert.equal(templates101.length, 1);
    assert.equal(scene.getInstancedTemplatesOf(101, 1).length, 0);

    const instanceView = new DataView((templates101[0].instanceBuffer as unknown as FakeBuffer).getMappedRange());
    const colorAt = (offset: number) => [0, 4, 8, 12].map((lane) =>
      instanceView.getFloat32(offset + INSTANCE_COLOR_OFFSET + lane, true));
    assert.equal(instanceView.getUint32(INSTANCE_FLAGS_OFFSET, true) & INSTANCE_FLAG_SELECTED, 0);
    assert.deepEqual(colorAt(0), [0.5, 0.5, 0.5, 1]);
    assert.equal(instanceView.getUint32(INSTANCE_STRIDE_BYTES + INSTANCE_FLAGS_OFFSET, true) & INSTANCE_FLAG_SELECTED, INSTANCE_FLAG_SELECTED);
    assert.deepEqual(colorAt(INSTANCE_STRIDE_BYTES), [1, 0, 0, 0.5]);

    const pieces = scene.getInstancedMeshDataPieces(101);
    assert.equal(pieces?.length, 1);
    assert.equal(scene.getInstancedMeshDataPieces(101, new Set([0])), undefined);

    const snapsVisible = Array.from(scene.snapOccurrences()).filter(Boolean);
    assert.equal(snapsVisible.length, 3);
    assert.ok(snapsVisible.some((s) => s?.expressId === 101));

    scene.setInstancedVisible(false);
    assert.equal(scene.getInstancedTemplatesOf(101, 0).length, 0);
    assert.equal(Array.from(scene.snapOccurrences()).length, 0);
    scene.setInstancedVisible(true);

    assert.throws(() => scene.retainInstancedOccurrence(101, 1), /resident instances owned by the specified model/);
    const lease = scene.retainInstancedOccurrence(101, 0);
    assert.ok(lease);
    assert.throws(
      () => scene.addInstancedShard(fake.device, makeShard([{ entityId: 101, x: 8 }]), 0),
      /Cannot append geometry to a retained appearance occurrence/,
    );
  });

  it('preserves instanced templates and recomputes their bounds across clearFlatGeometry, then destroys them on clear', () => {
    const scene = new Scene();
    const { device, created } = fakeDevice();

    scene.addInstancedShard(device, makeShard([{ entityId: 201, x: 5 }]), 0);
    const instancedBuffers = [...created];

    const { mesh, vb, ib } = makeMockMesh(200);
    scene.addMesh(mesh);
    scene.appendToBatches([makeFlatMeshData(200, 1)], device, fakePipeline() as never);
    const textured = makeMockTexturedMesh(202);
    scene['texturedMeshes'].push(textured.tm);

    scene.clearFlatGeometry();

    assert.equal(vb.destroyed, 1);
    assert.equal(ib.destroyed, 1);
    assert.equal(textured.vb.destroyed, 1);
    assert.equal(textured.ib.destroyed, 1);
    assert.equal(textured.ub.destroyed, 1);
    assert.equal(textured.textureDestroyed(), 1);
    assert.equal(scene.getMeshes().length, 0);
    assert.equal(scene.getTexturedMeshes().length, 0);
    assert.equal(scene.getMeshData(200), undefined);

    assert.equal(scene.isInstancedEntity(201), true);
    for (const buf of instancedBuffers) {
      assert.equal(buf.destroyed, 0);
    }
    const survivingBounds = scene.getInstancedEntityBounds(201);
    assert.ok(survivingBounds);
    assert.equal(survivingBounds.min.x, 5);
    assert.equal(survivingBounds.max.x, 6);

    const epochBeforeRebuild = scene['replayEpoch'];
    const rebuildMesh = makeMockMesh(203);
    scene.addMesh(rebuildMesh.mesh);
    scene.clearFlatGeometryForRebuild([], new Set([0]));
    assert.equal(rebuildMesh.vb.destroyed, 1);
    assert.equal(rebuildMesh.ib.destroyed, 1);
    assert.equal(scene['replayEpoch'], epochBeforeRebuild + 1);
    assert.equal(scene.isInstancedEntity(201), true);
    assert.equal(scene.getInstancedEntityBounds(201)?.min.x, 5);

    scene.clear();

    assert.equal(scene.isInstancedEntity(201), false);
    assert.equal(scene.getInstancedEntityCount(), 0);
    for (const buf of instancedBuffers) {
      assert.ok(buf.destroyed > 0);
    }
  });

  it('dispatches public lifecycle hooks polymorphically on Scene subclasses', () => {
    class TrackedScene extends Scene {
      readonly calls: string[] = [];

      override bumpPickGeometryRevision(): void {
        this.calls.push('bumpPickGeometryRevision');
        super.bumpPickGeometryRevision();
      }

      override refreshLiveInstancedTemplates(): void {
        this.calls.push('refreshLiveInstancedTemplates');
        super.refreshLiveInstancedTemplates();
      }

      override writeInstanceFlags(device: GPUDevice, eid: number, directOnly = false, tombstone = false): void {
        this.calls.push(`writeInstanceFlags:${eid}`);
        super.writeInstanceFlags(device, eid, directOnly, tombstone);
      }

      override releaseTexturedMeshTexture(tm: Pick<TexturedMesh, 'texture' | 'sharedTextureKey'>): void {
        this.calls.push('releaseTexturedMeshTexture');
        super.releaseTexturedMeshTexture(tm);
      }

      override dropAllPartialCaches(keepStandIns = false): void {
        this.calls.push('dropAllPartialCaches');
        super.dropAllPartialCaches(keepStandIns);
      }
    }

    const scene = new TrackedScene();
    const { device } = fakeDevice();

    scene.addInstancedShard(device, makeShard([{ entityId: 300, x: 0 }]), 0);
    scene.setInstancedSelection(new Set([301]));
    scene.addInstancedShard(device, makeShard([{ entityId: 301, x: 2 }]), 0);
    scene['texturedMeshes'].push(makeMockTexturedMesh(302).tm);
    const oldBucketMap = scene.meshDataBucket;
    scene.clearFlatGeometry();
    assert.notEqual(scene.meshDataBucket, oldBucketMap);
    assert.equal(scene.meshDataBucket.size, 0);
    assert.ok(scene.calls.includes('writeInstanceFlags:301'));
    assert.ok(scene.calls.includes('releaseTexturedMeshTexture'));
    assert.ok(scene.calls.includes('dropAllPartialCaches'));

    scene.calls.length = 0;
    scene.removeInstancedTemplatesForModel(0);
    assert.ok(scene.calls.includes('bumpPickGeometryRevision'));
    assert.ok(scene.calls.includes('refreshLiveInstancedTemplates'));
  });

  it('invokes requestRenderAfterInstanceRecovery with the Scene instance as this when deferred pool engagement settles', async () => {
    const codec = await preloadGpuCodecRuntime();
    assert.ok(codec);

    let receiverMatchesScene = false;
    let entityCountAtCallback = -1;
    const scene = new Scene(function (this: Scene) {
      receiverMatchesScene = this === scene;
      entityCountAtCallback = this.getInstancedEntityCount();
    });
    scene.setGpuInstancing(true, 2);

    const computeDevice = {
      limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
      createBuffer: (desc: { size: number }) => makeFakeBuffer(desc.size),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createBindGroup: () => ({}),
      pushErrorScope() {},
      popErrorScope: async () => null,
      createCommandEncoder: () => ({
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
        finish: () => ({}),
      }),
      queue: { submit() {}, writeBuffer() {} },
    } as unknown as GPUDevice;

    scene.addInstancedShard(computeDevice, makeShard([{ entityId: 401, x: 0 }]), 0);
    scene.addInstancedShard(computeDevice, makeShard([{ entityId: 402, x: 2 }]), 0);

    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(receiverMatchesScene, true);
    assert.equal(entityCountAtCallback, 2);
  });
});
