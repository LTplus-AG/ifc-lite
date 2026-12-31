/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import type { CompactPayload } from '@ifc-lite/geometry/compact';
import { COMPACT_PAGE_DEPS } from './compact-page-deps.js';
import { CompactGeometryStore } from './compact-store.js';
import { RenderPipeline } from './pipeline.js';
import { timingDevice } from './test/frame-timing-device.js';

Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 },
});

interface BufferState { data: Uint8Array; size: number; usage: number; destroyed: number }

function createCompactGpuHarness(failCreateAt?: number, failWriteAt?: number) {
  const base = timingDevice();
  const baseCreateBuffer = base.device.createBuffer.bind(base.device);
  const bufferStates = new Map<GPUBuffer, BufferState>();
  const createdBuffers: BufferState[] = [];
  const writeSources: Array<ArrayBufferView | ArrayBuffer> = [];
  let createCalls = 0, writeCalls = 0, encoders = 0, submits = 0, copies = 0;

  const device = Object.assign(base.device, {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer(descriptor: GPUBufferDescriptor): GPUBuffer {
      createCalls++;
      if (failCreateAt !== undefined && createCalls === failCreateAt) throw new Error(`createBuffer failed at #${createCalls}`);
      const size = Number(descriptor.size);
      const state: BufferState = { data: new Uint8Array(size), size, usage: descriptor.usage, destroyed: 0 };
      const buf = Object.assign(baseCreateBuffer({ size: Math.min(size, 4), usage: descriptor.usage }), {
        size, usage: descriptor.usage, label: descriptor.label ?? '', destroy() { state.destroyed++; },
      });
      bufferStates.set(buf, state);
      createdBuffers.push(state);
      return buf;
    },
    createCommandEncoder(): GPUCommandEncoder {
      encoders++;
      const ops: Array<() => void> = [];
      return Object.assign(base.encoder(), {
        copyBufferToBuffer(src: GPUBuffer, srcOffset: number, dst: GPUBuffer, dstOffset: number, size: number) {
          copies++;
          ops.push(() => { bufferStates.get(dst)!.data.set(bufferStates.get(src)!.data.subarray(srcOffset, srcOffset + size), dstOffset); });
        },
        finish() { return ops; },
      });
    },
    queue: Object.assign(base.device.queue, {
      writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBufferView | ArrayBuffer, dataOffset = 0, size?: number) {
        writeCalls++;
        if (failWriteAt !== undefined && writeCalls === failWriteAt) throw new Error(`writeBuffer failed at #${writeCalls}`);
        writeSources.push(data);
        const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
        const width = 'BYTES_PER_ELEMENT' in view && typeof view.BYTES_PER_ELEMENT === 'number' ? view.BYTES_PER_ELEMENT : 1;
        const from = view.byteOffset + dataOffset * width;
        const length = size === undefined ? view.byteLength - dataOffset * width : size * width;
        bufferStates.get(buffer)!.data.set(new Uint8Array(view.buffer, from, length), offset);
      },
      submit(commands: Iterable<unknown>) {
        submits++;
        for (const cmd of commands) if (Array.isArray(cmd)) for (const op of cmd) if (typeof op === 'function') op();
      },
    }),
  });

  const store = new CompactGeometryStore({ ...COMPACT_PAGE_DEPS, createBatchUniform: () => ({}) });
  return {
    device, store, createdBuffers, writeSources,
    bytesOf: (buffer: GPUBuffer): Uint8Array => bufferStates.get(buffer)!.data,
    stateOf: (buffer: GPUBuffer): BufferState => bufferStates.get(buffer)!,
    get encoders() { return encoders; },
    get submits() { return submits; },
    get copies() { return copies; },
    resetCounters() { encoders = 0; submits = 0; copies = 0; writeSources.length = 0; },
  };
}

function makeCompactMeshes(specs: readonly { expressId: number; key: string; vertexCount: number; indexCount: number }[]) {
  let totalVerts = 0, totalIndices = 0;
  for (const s of specs) { totalVerts += s.vertexCount; totalIndices += s.indexCount; }
  const records = new Uint8Array(totalVerts * 12), indices = new Uint16Array(totalIndices);
  const table = new Uint32Array(specs.length * 7), windows = new Float64Array(specs.length * 3);
  const bounds = new Float64Array(specs.length * 6), cells = new Int32Array(specs.length * 3);
  const payload: CompactPayload = { records, indices, table, windows, bounds, cells };
  const meshes: MeshData[] = [];
  const keyByMesh = new Map<MeshData, string>();
  let vCursor = 0, iCursor = 0;
  for (let row = 0; row < specs.length; row++) {
    const s = specs[row]!;
    table.set([row, vCursor, s.vertexCount, iCursor, s.indexCount, 10, s.vertexCount], row * 7);
    bounds.set([row, 0, 0, row + 1, 1, 1], row * 6);
    for (let v = 0; v < s.vertexCount; v++) {
      const off = (vCursor + v) * 12;
      records[off] = (s.expressId + v) & 0xff; records[off + 1] = (row + 1) & 0xff; records[off + 8] = s.expressId & 0xff;
    }
    for (let i = 0; i < s.indexCount; i++) indices[iCursor + i] = i % s.vertexCount;
    const mesh: MeshData = {
      expressId: s.expressId, modelIndex: 0, color: [0.5, 0.5, 0.5, 1],
      positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), compact: { row, payload },
    };
    meshes.push(mesh); keyByMesh.set(mesh, s.key);
    vCursor += s.vertexCount; iCursor += s.indexCount;
  }
  return { payload, meshes, keyByMesh };
}

describe('CompactGeometryStore per-page append batching and single-submit growth', () => {
  it('coalesces interleaved vertex/index writes to one per page with zero mid-append grows', () => {
    const gpu = createCompactGpuHarness();
    const keys = ['wall-grey', 'slab-concrete', 'window-glass'];
    const specs = Array.from({ length: 120 }, (_, i) => ({ expressId: 1000 + i, key: keys[i % 3]!, vertexCount: 8, indexCount: 36 }));
    const { payload, meshes, keyByMesh } = makeCompactMeshes(specs);
    let nextId = 1;
    gpu.store.append(meshes, gpu.device, RenderPipeline.prototype, (m) => keyByMesh.get(m)!, () => nextId++);

    assert.equal(gpu.store.batches.length, 3);
    assert.equal(gpu.store.stats.vertexWrites, 3);
    assert.equal(gpu.store.stats.indexWrites, 3);
    assert.equal(gpu.store.stats.grows, 0);
    assert.equal(gpu.submits, 0);
    for (let p = 0; p < 3; p++) {
      const batch = gpu.store.batches[p]!;
      assert.deepEqual(batch.expressIds, specs.filter((_, i) => i % 3 === p).map((s) => s.expressId));
      assert.equal(batch.indexCount, 40 * 36);
      const vb = gpu.bytesOf(batch.vertexBuffer);
      const ib = new Uint16Array(gpu.bytesOf(batch.indexBuffer).buffer, 0, batch.indexCount);
      for (let k = 0; k < 40; k++) {
        const srcOff = (k * 3 + p) * 8 * 12;
        assert.deepEqual(vb.subarray(k * 8 * 12, (k + 1) * 8 * 12), payload.records.subarray(srcOff, srcOff + 8 * 12));
        for (let idx = 0; idx < 36; idx++) assert.equal(ib[k * 36 + idx], (idx % 8) + k * 8);
      }
    }
  });

  it('uses zero-copy payload slices for contiguous runs and splits cleanly past 65,536 vertices', () => {
    const gpu = createCompactGpuHarness();
    const { payload, meshes, keyByMesh } = makeCompactMeshes([
      { expressId: 1, key: 'k', vertexCount: 40_000, indexCount: 9 },
      { expressId: 2, key: 'k', vertexCount: 30_000, indexCount: 9 },
      { expressId: 3, key: 'k', vertexCount: 1_000, indexCount: 9 },
    ]);
    let nextId = 1;
    gpu.store.append(meshes, gpu.device, RenderPipeline.prototype, (m) => keyByMesh.get(m)!, () => nextId++);

    assert.equal(gpu.store.batches.length, 2);
    assert.deepEqual(gpu.store.batches[0]!.expressIds, [1]);
    assert.deepEqual(gpu.store.batches[1]!.expressIds, [2, 3]);
    assert.equal(gpu.store.stats.vertexWrites, 2);
    assert.equal(gpu.store.stats.indexWrites, 2);
    assert.equal(gpu.store.stats.grows, 0);
    assert.equal(gpu.writeSources.filter((src) => src === payload.records).length, 2);
    const ib2 = new Uint16Array(gpu.bytesOf(gpu.store.batches[1]!.indexBuffer).buffer, 0, 24);
    assert.deepEqual(Array.from(ib2.subarray(9, 12)), [0, 0, 0]);
    assert.equal(ib2[12], 30_000);
    assert.equal(ib2[20], 30_008);
    assert.deepEqual(Array.from(ib2.subarray(21, 24)), [30_000, 30_000, 30_000]);
  });

  it('batches all existing-page buffer growths into one command encoder submission and preserves prefixes', () => {
    const gpu = createCompactGpuHarness();
    const keys = ['k0', 'k1', 'k2', 'k3'];
    let nextId = 1;
    const seed = makeCompactMeshes(keys.map((key, i) => ({ expressId: i + 1, key, vertexCount: 8, indexCount: 36 })));
    gpu.store.append(seed.meshes, gpu.device, RenderPipeline.prototype, (m) => seed.keyByMesh.get(m)!, () => nextId++);
    gpu.resetCounters();

    const burst = makeCompactMeshes(Array.from({ length: 160 }, (_, i) => ({ expressId: 100 + i, key: keys[i % 4]!, vertexCount: 8, indexCount: 36 })));
    gpu.store.append(burst.meshes, gpu.device, RenderPipeline.prototype, (m) => burst.keyByMesh.get(m)!, () => nextId++);

    assert.equal(gpu.encoders, 1);
    assert.equal(gpu.submits, 1);
    assert.equal(gpu.copies, 8);
    assert.equal(gpu.store.stats.grows, 8);
    assert.equal(gpu.store.stats.vertexWrites, 8);
    assert.equal(gpu.store.stats.indexWrites, 8);
    for (let p = 0; p < 4; p++) {
      const batch = gpu.store.batches[p]!;
      assert.equal(batch.expressIds.length, 41);
      assert.deepEqual(gpu.bytesOf(batch.vertexBuffer).subarray(0, 8 * 12), seed.payload.records.subarray(p * 8 * 12, (p + 1) * 8 * 12));
      const ib = new Uint16Array(gpu.bytesOf(batch.indexBuffer).buffer, 0, 41 * 36);
      assert.equal(ib[0], 0); assert.equal(ib[36], 8); assert.equal(ib[40 * 36], 40 * 8);
    }
  });

  it('destroys staged replacement buffers and keeps prior pages intact if a growth allocation throws', () => {
    const gpu = createCompactGpuHarness(6);
    let nextId = 1;
    const seed = makeCompactMeshes([
      { expressId: 1, key: 'a', vertexCount: 8, indexCount: 36 },
      { expressId: 2, key: 'b', vertexCount: 8, indexCount: 36 },
    ]);
    gpu.store.append(seed.meshes, gpu.device, RenderPipeline.prototype, (m) => seed.keyByMesh.get(m)!, () => nextId++);
    const origVb0 = gpu.store.batches[0]!.vertexBuffer;
    const origIb0 = gpu.store.batches[0]!.indexBuffer;
    const origVb1 = gpu.store.batches[1]!.vertexBuffer;
    const origIb1 = gpu.store.batches[1]!.indexBuffer;
    const burst = makeCompactMeshes(Array.from({ length: 80 }, (_, i) => ({ expressId: 10 + i, key: i % 2 === 0 ? 'a' : 'b', vertexCount: 8, indexCount: 36 })));

    assert.throws(() => gpu.store.append(burst.meshes, gpu.device, RenderPipeline.prototype, (m) => burst.keyByMesh.get(m)!, () => nextId++), /createBuffer failed at #6/);
    assert.equal(gpu.store.batches[0]!.vertexBuffer, origVb0);
    assert.equal(gpu.store.batches[0]!.indexBuffer, origIb0);
    assert.equal(gpu.store.batches[1]!.vertexBuffer, origVb1);
    assert.equal(gpu.store.batches[1]!.indexBuffer, origIb1);
    assert.equal(gpu.stateOf(origVb0).destroyed, 0);
    assert.equal(gpu.createdBuffers[4]!.destroyed, 1);
    assert.equal(gpu.store.stats.meshes, 2);
  });

  it('rolls back staged grows and new pages atomically when a later writeBuffer throws', () => {
    // Seed writes 2 pages x 2 buffers = 4 writes; burst writes 2 grown pages (4 writes) + fails on write #9 (new page 'c').
    const gpu = createCompactGpuHarness(undefined, 9);
    let nextId = 1;
    const seed = makeCompactMeshes([
      { expressId: 1, key: 'a', vertexCount: 8, indexCount: 36 },
      { expressId: 2, key: 'b', vertexCount: 8, indexCount: 36 },
    ]);
    gpu.store.append(seed.meshes, gpu.device, RenderPipeline.prototype, (m) => seed.keyByMesh.get(m)!, () => nextId++);
    const origVbA = gpu.store.batches[0]!.vertexBuffer;
    const origIbA = gpu.store.batches[0]!.indexBuffer;
    const origVbB = gpu.store.batches[1]!.vertexBuffer;
    const origIbB = gpu.store.batches[1]!.indexBuffer;
    const statsBefore = { ...gpu.store.stats };
    const createdBefore = gpu.createdBuffers.length;

    const burst = makeCompactMeshes([
      ...Array.from({ length: 80 }, (_, i) => ({ expressId: 10 + i, key: i % 2 === 0 ? 'a' : 'b', vertexCount: 8, indexCount: 36 })),
      { expressId: 99, key: 'c', vertexCount: 8, indexCount: 36 },
    ]);
    assert.throws(() => gpu.store.append(burst.meshes, gpu.device, RenderPipeline.prototype, (m) => burst.keyByMesh.get(m)!, () => nextId++), /writeBuffer failed at #9/);

    assert.equal(gpu.store.batches.length, 2);
    assert.equal(gpu.store.batches[0]!.vertexBuffer, origVbA);
    assert.equal(gpu.store.batches[0]!.indexBuffer, origIbA);
    assert.equal(gpu.store.batches[1]!.vertexBuffer, origVbB);
    assert.equal(gpu.store.batches[1]!.indexBuffer, origIbB);
    assert.equal(gpu.stateOf(origVbA).destroyed, 0);
    assert.equal(gpu.stateOf(origIbA).destroyed, 0);
    assert.equal(gpu.stateOf(origVbB).destroyed, 0);
    assert.equal(gpu.stateOf(origIbB).destroyed, 0);
    assert.ok(gpu.createdBuffers.slice(createdBefore).every((b) => b.destroyed === 1), 'every staged replacement and new-page buffer must be destroyed');
    assert.deepEqual(gpu.store.stats, statsBefore);
  });

  it('rejects truncated vertex or index payloads before allocating or writing GPU buffers', () => {
    const gpu = createCompactGpuHarness();
    let nextId = 1;
    const vTrunc = makeCompactMeshes([{ expressId: 1, key: 'a', vertexCount: 8, indexCount: 36 }]);
    vTrunc.payload.records = new Uint8Array(48); // needs 96 bytes
    assert.throws(() => gpu.store.append(vTrunc.meshes, gpu.device, RenderPipeline.prototype, () => 'a', () => nextId++), /vertex payload truncated/);
    assert.equal(gpu.createdBuffers.length, 0);
    assert.equal(gpu.writeSources.length, 0);

    const iTrunc = makeCompactMeshes([{ expressId: 2, key: 'a', vertexCount: 8, indexCount: 36 }]);
    iTrunc.payload.indices = new Uint16Array(12); // needs 36 indices
    assert.throws(() => gpu.store.append(iTrunc.meshes, gpu.device, RenderPipeline.prototype, () => 'a', () => nextId++), /index payload truncated/);
    assert.equal(gpu.createdBuffers.length, 0);
    assert.equal(gpu.writeSources.length, 0);
  });
});
