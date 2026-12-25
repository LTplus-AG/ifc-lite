/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for the GPU-write reduction pipeline (streaming probe hold, GPU-side
 * flat/instanced compute expansion, StreamAssembly GPU index rebase, GPU
 * instanced RTE deltas, and KeyedInstancing GPU prefix copy).
 *
 * Uses only public/existing renderer entry points so the revert oracle can
 * execute this suite directly against `main`.
 */

import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { encodeExpandFlatIndices } from './gpu-topology-dict.js';
import { Renderer } from './index.js';
import { Scene } from './scene.js';
import { decodeSceneSnapshot, encodeSceneSnapshot, type SceneSnapshot } from './scene-snapshot.js';
import { createSceneBatch } from './scene-batch-upload.js';
import { uploadInstancedTemplate, type InstanceUploadHost } from './scene-instance-upload.js';
import { StreamAssembly } from './scene-stream-assembly.js';
import {
  createInstancedRteDeltaStream,
  extendInstancedRteDeltas,
  invalidateInstancedRteDeltas,
  uploadInstancedRteDeltas,
} from './instanced-rte.js';
import { mergeGeometry } from './scene-geometry.js';
import { quantizeInterleaved } from './quantize.js';
import type { RenderPipeline } from './pipeline.js';
import type { BatchedMesh } from './types.js';

(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 0x0001, MAP_WRITE: 0x0002, COPY_SRC: 0x0004, COPY_DST: 0x0008,
  INDEX: 0x0010, VERTEX: 0x0020, UNIFORM: 0x0040, STORAGE: 0x0080,
  INDIRECT: 0x0100, QUERY_RESOLVE: 0x0200,
};

interface MockBuffer {
  label: string;
  size: number;
  usage: number;
  destroyed: boolean;
  destroy(): void;
}

function createComputeMockDevice() {
  const writes: Array<{ label: string; bytes: number; offset: number; data: Uint8Array; buffer: MockBuffer }> = [];
  const copies: Array<{ src: MockBuffer; srcOffset: number; dst: MockBuffer; dstOffset: number; size: number }> = [];
  const dispatches: Array<{ pass: string; wx: number; wy: number; buffers: MockBuffer[] }> = [];
  const buffers: MockBuffer[] = [];
  let submits = 0;

  const device = {
    limits: {
      maxBufferSize: 256 * 1024 * 1024,
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      minUniformBufferOffsetAlignment: 256,
    },
    createBuffer(desc: GPUBufferDescriptor): GPUBuffer {
      const buf: MockBuffer = {
        label: desc.label ?? '',
        size: desc.size,
        usage: desc.usage,
        destroyed: false,
        destroy() { buf.destroyed = true; },
      };
      buffers.push(buf);
      return buf as unknown as GPUBuffer;
    },
    createShaderModule: (desc: { label?: string; code: string }) => ({ label: desc.label ?? '', code: desc.code }),
    createBindGroupLayout: (desc: { label?: string }) => ({ label: desc.label ?? '' }),
    createPipelineLayout: () => ({}),
    createComputePipeline: (desc: { label?: string }) => ({ label: desc.label ?? '', getBindGroupLayout: () => ({}) }),
    createBindGroup: (desc: GPUBindGroupDescriptor) => ({
      buffers: Array.from(desc.entries, (e) => (e.resource as GPUBufferBinding).buffer as unknown as MockBuffer),
    }),
    createCommandEncoder: () => ({
      copyBufferToBuffer(src: GPUBuffer, srcOffset: number, dst: GPUBuffer, dstOffset: number, size: number) {
        copies.push({ src: src as unknown as MockBuffer, srcOffset, dst: dst as unknown as MockBuffer, dstOffset, size });
      },
      beginComputePass(desc?: { label?: string }) {
        const label = desc?.label ?? '';
        let boundBuffers: MockBuffer[] = [];
        return {
          setPipeline() {},
          setBindGroup(_idx: number, bg: { buffers?: MockBuffer[] }) { boundBuffers = bg?.buffers ?? []; },
          dispatchWorkgroups(wx: number, wy = 1) { dispatches.push({ pass: label, wx, wy, buffers: boundBuffers }); },
          end() {},
        };
      },
      finish() { return {}; },
    }),
    queue: {
      writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBufferView | ArrayBuffer, dataOff = 0, size?: number) {
        const b = buffer as unknown as MockBuffer;
        const raw = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset + dataOff, size ?? (data.byteLength - dataOff))
          : new Uint8Array(data, dataOff, size ?? (data.byteLength - dataOff));
        writes.push({ label: b.label, bytes: raw.byteLength, offset, data: new Uint8Array(raw), buffer: b });
      },
      submit() { submits++; },
    },
  } as unknown as GPUDevice;

  const totalBytes = () => writes.reduce((s, w) => s + w.bytes, 0);
  const resetCounters = () => { writes.length = 0; copies.length = 0; dispatches.length = 0; submits = 0; };
  return { device, writes, copies, dispatches, buffers, getSubmits: () => submits, totalBytes, resetCounters };
}

const fakePipeline = {
  getUniformBufferSize: () => 256,
  getBindGroupLayout: () => ({} as GPUBindGroupLayout),
} as unknown as RenderPipeline;

const GREY: [number, number, number, number] = [0.7, 0.7, 0.7, 1];

function makeBox(expressId: number, tx: number, ty = 0, tz = 0): MeshData {
  // 24-vertex unit cube (6 faces * 4 verts, 36 indices)
  const basePos = [
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0,
    0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0,
    0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1,
    1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1,
    0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0,
  ];
  const norms = [
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
  ];
  const idx = [
    0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11, 12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19, 20, 21, 22, 20, 22, 23,
  ];
  const positions = new Float32Array(basePos.length);
  for (let i = 0; i < basePos.length; i += 3) {
    positions[i] = basePos[i] + tx;
    positions[i + 1] = basePos[i + 1] + ty;
    positions[i + 2] = basePos[i + 2] + tz;
  }
  return {
    expressId, modelIndex: 0, color: GREY,
    positions, normals: new Float32Array(norms), indices: new Uint32Array(idx),
  };
}

function makeInstancedShard(templateCount: number, occsPerTemplate: number, mirrored = false, templateKey?: string): DecodedInstancedShard {
  const box = makeBox(1, 0, 0, 0);
  const templates = [];
  const instances = [];
  const templateKeys: string[] = [];
  let nextEid = 1000;
  for (let t = 0; t < templateCount; t++) {
    templates.push({
      origin: [0, 0, 0] as [number, number, number],
      positions: new Float32Array(box.positions),
      normals: new Float32Array(box.normals),
      indices: new Uint32Array(box.indices),
    });
    if (templateKey) templateKeys.push(templateKey);
    for (let o = 0; o < occsPerTemplate; o++) {
      const m = new Float32Array([
        mirrored ? -1 : 1, 0, 0, t * 5 + o * 2,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]);
      instances.push({
        templateIndex: t,
        entityId: nextEid++,
        transform: m,
        color: [0.5, 0.6, 0.7, 1] as [number, number, number, number],
      });
    }
  }
  return {
    templates,
    instances,
    ...(templateKey ? { templateKeys } : {}),
  } as unknown as DecodedInstancedShard;
}

describe('GPU write reduction pipeline', () => {
  before(async () => {
    // Trigger Renderer.init() once (aborting at device.init) so any lazy GPU
    // codec runtime is preloaded through the real public entry point.
    const canvas = { width: 64, height: 64, getBoundingClientRect: () => ({ width: 64, height: 64 }) } as unknown as HTMLCanvasElement;
    const renderer = new Renderer(canvas);
    const dev = renderer['device'] as unknown as { init: () => Promise<void>; getMaxTextureDimension: () => number };
    dev.init = async () => {};
    dev.getMaxTextureDimension = () => { throw new Error('preload-only'); };
    await renderer.init().catch(() => {});
    renderer.destroy();
  });

  it('streams fragments immediately during quantized probe and finalizes all entities', () => {
    const scene = new Scene();
    scene['cachedMaxBufferSize'] = 256 * 1024 * 1024;
    const built: Array<{ isFragment: boolean; ids: number[] }> = [];
    scene['createBatchedMesh'] = (meshes: MeshData[], color: [number, number, number, number], _d: GPUDevice, _p: RenderPipeline, key?: string) => {
      const ids = meshes.map((m) => m.expressId);
      built.push({ isFragment: key === undefined, ids });
      const buf = { destroy() {} };
      return { id: built.length, colorKey: key ?? 'frag', color, indexCount: meshes.length * 36, vertexBuffer: buf, indexBuffer: buf, expressIds: ids } as unknown as BatchedMesh;
    };
    const { device } = createComputeMockDevice();
    const settle = scene.beginQuantizedProbe();
    scene.appendToBatches([makeBox(1, 0)], device, fakePipeline, true);
    assert.deepEqual(built, [{ isFragment: true, ids: [1] }], 'streams first fragment immediately without stalling on quantized probe');
    assert.deepEqual(
      scene.getBatchedMeshes().flatMap((b) => b.expressIds ?? []),
      [1],
      'first fragment is drawable in batchedMeshes before quantized probe settles',
    );
    settle();
    scene.appendToBatches([makeBox(2, 5)], device, fakePipeline, true);
    assert.deepEqual(built, [{ isFragment: true, ids: [1] }, { isFragment: true, ids: [2] }], 'streams later chunks normally');
    scene.finalizeStreaming(device, fakePipeline);
    assert.equal(built[built.length - 1]!.isFragment, false, 'finalize builds consolidated bucket batch');
    const finalIds = scene.getBatchedMeshes().flatMap((b) => b.expressIds ?? []).sort((a, b) => a - b);
    assert.deepEqual(finalIds, [1, 2], 'finalized draw list includes both entity 1 and entity 2 exactly once');
  });

  it('stages exact f32 lanes before expansion and releases packed uploads', () => {
    for (const copySource of [false, true]) {
      const mock = createComputeMockDevice();
      for (let round = 0; round < 2; round++) {
        const meshes = Array.from({ length: 12 }, (_, k) => {
          const mesh = makeBox(k + 1, 0);
          const scale = 1 + round * 12 + k;
          for (let i = 0; i < mesh.positions.length; i++) mesh.positions[i] *= scale;
          mesh.normals = new Float32Array(0);
          return mesh;
        });
        mock.resetCounters();
        createSceneBatch(meshes, GREY, mock.device, fakePipeline, {
          id: round + 1, colorKey: 'packed', origin: [0, 0, 0], quantized: 'off', lod: false, copySource,
        });
        const w = mock.writes.find((write) => write.label === 'vert-packed-words');
        assert.ok(w && w.buffer.destroyed);
        const words = new Uint32Array(w.data.buffer);
        const count = meshes.length * 24 * 4;
        assert.equal(words[0], count);
        assert.equal(words[1], copySource ? round * count : 0);
        assert.ok(words.length < count / 2);
        const decode = mock.dispatches.findIndex((d) => d.pass === 'vertex-unpack');
        assert.ok(decode >= 0 && decode < mock.dispatches.findIndex((d) => d.pass === 'vert-expand-f32-pass'));
        assert.equal(mock.dispatches[decode]!.buffers[1]!.label, copySource ? 'vert-dict-16b' : 'vert-raw-16b');
        // Reconstruct via a 64-bit window, independent of the shader's split reads.
        for (let i = 0; i < count; i++) {
          const lane = i % 4;
          const start = words[2 + 2 * lane]!;
          const size = words[3 + 2 * lane]!;
          const width = Math.ceil(Math.log2(size));
          const bit = (i >>> 2) * width;
          const pos = start + size + (bit >>> 5);
          const window = BigInt(words[pos] ?? 0) | (BigInt(words[pos + 1] ?? 0) << 32n);
          const index = Number((window >> BigInt(bit % 32)) & ((1n << BigInt(width)) - 1n));
          const mesh = meshes[Math.floor(i / 96)]!;
          const expected = lane === 3 ? 0xffffffff
            : new Uint32Array(mesh.positions.buffer)[((i >>> 2) % 24) * 3 + lane];
          assert.equal(words[start + index], expected);
        }
      }
    }
  });

  it('never reuses unconfirmed flat dictionary words after a failed upload (#14388)', async () => {
    for (const failure of ['validation', 'out-of-memory', 'internal', 'reject', 'throw']) {
      const mock = createComputeMockDevice();
      const stack: GPUErrorFilter[] = [];
      let fail = true;
      mock.device.pushErrorScope = kind => { stack.push(kind); };
      mock.device.popErrorScope = async () => {
        const kind = stack.pop();
        if (fail && failure === 'reject' && kind === 'validation') throw new Error('device lost');
        return fail && failure === kind ? { message: failure } : null;
      };
      const meshes = Array.from({ length: 12 }, (_, k) => {
        const mesh = makeBox(k + 1, 0);
        for (let i = 0; i < mesh.positions.length; i++) mesh.positions[i] *= k + 1;
        return mesh;
      });
      const upload = () => {
        mock.resetCounters();
        createSceneBatch(meshes, GREY, mock.device, fakePipeline, {
          id: 1, colorKey: 'retry', origin: [0, 0, 0], quantized: 'off', lod: false, copySource: true,
        });
        assert.equal(stack.length, 0);
        return mock.dispatches.find(d => d.pass === 'vertex-unpack')?.buffers[1];
      };
      if (failure === 'throw') {
        const submit = mock.device.queue.submit;
        mock.device.queue.submit = () => { throw new Error('submit failed'); };
        assert.throws(upload, /submit failed/);
        mock.device.queue.submit = submit;
      } else {
        const pool = upload();
        assert.equal(pool?.label, 'vert-dict-16b');
        assert.equal(upload(), pool, 'replay into the same pool before confirmation');
        const passes = mock.dispatches.map(d => d.pass);
        assert.equal(passes.filter(p => p === 'vertex-unpack').length, 1);
        assert.ok(passes.indexOf('vertex-unpack') < passes.indexOf('vert-expand-f32-pass'));
        assert.ok(!mock.writes.some(w => w.label === 'vert-packed-words'), 'no second CPU transfer');
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.ok(pool?.destroyed, failure);
      }
      fail = false;
      assert.equal(upload()?.label, 'vert-dict-16b', 'retry repopulates the pool');
      assert.equal(upload()?.label, 'vert-dict-16b', 'even a successful submit needs replay until confirmed');
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(upload(), undefined, 'confirmed words can be reused');
    }
  });

  it('restores confirmed prefixes while a rejected growth is pending (#14388)', async () => {
    const mock = createComputeMockDevice();
    let rejectGrowth = false;
    mock.device.pushErrorScope = () => {};
    mock.device.popErrorScope = async () => rejectGrowth ? { message: 'rejected growth' } : null;
    const upload = (mesh: MeshData) => {
      mock.resetCounters();
      createSceneBatch([mesh], GREY, mock.device, fakePipeline, {
        id: mesh.expressId, colorKey: 'grow', origin: [0, 0, 0], quantized: 'off', lod: false, copySource: true,
      });
    };
    const original = makeBox(1, 0);
    upload(original);
    await new Promise<void>(resolve => setImmediate(resolve));
    const large = makeBox(2, 0);
    large.positions = new Float32Array(24 * 3 * 700);
    large.normals = new Float32Array(large.positions.length);
    large.indices = new Uint32Array(36 * 8000);
    for (let i = 0; i < 700; i++) {
      large.positions.set(original.positions, i * 72);
      large.normals.set(original.normals, i * 72);
    }
    for (let i = 0; i < 8000; i++) large.indices.set(original.indices, i * 36);
    rejectGrowth = true;
    upload(large);
    const growth = mock.copies.slice();
    assert.deepEqual(growth.map(c => c.src.label), ['vert-dict-16b', 'topo-dict-packed']);
    rejectGrowth = false;
    upload(original);
    assert.equal(mock.copies.length, growth.length);
    growth.forEach(({ src, dst, size }, i) => {
      assert.ok(!src.destroyed);
      assert.equal(mock.copies[i]!.src, src);
      assert.equal(mock.copies[i]!.dst, dst);
      assert.equal(mock.copies[i]!.size, size);
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(growth.every(c => c.src.destroyed && c.dst.destroyed));
  });

  it('preserves every rebased index across 17,380 streamed meshes with mixed widths (#14388)', () => {
    const mock = createComputeMockDevice();
    const { device } = mock;
    const encoder = device.createCommandEncoder();
    const pool = new Uint8Array(256 * 1024);
    const box = makeBox(1, 0);
    // Twenty batches share the same 869 ordered topologies. Include odd triangle
    // counts, padding, the width boundary and the largest legal u16 index.
    const meshes = Array.from({ length: 869 }, (_, i) => {
      const max = i === 867 ? 256 : i === 868 ? 65535 : 255;
      const indices = new Uint32Array(39);
      indices.set(box.indices);
      indices.set([i & 255, i >>> 8, max], 36);
      return { ...box, expressId: i + 1, indices, positions: new Float32Array((max + 1) * 3) };
    });
    const order = Uint32Array.from(meshes, (_, i) => meshes.length - 1 - i);
    const total = meshes.length * 39;
    const dst = device.createBuffer({ size: total * 4, usage: GPUBufferUsage.STORAGE });
    for (let batch = 0; batch < 20; batch++) {
      const start = mock.writes.length;
      assert.ok(encodeExpandFlatIndices(device, encoder, meshes, total, dst, [], [], order));
      const writes = mock.writes.slice(start);
      const upload = writes.find(w => w.label === 'topo-dict-packed');
      if (batch === 0) {
        assert.ok(upload);
        assert.equal(upload.bytes, 867 * 40 + 2 * 80);
        pool.set(upload.data, upload.offset);
      } else assert.equal(upload, undefined, 'reuse earlier dictionary entries');
      const desc = writes.find(w => w.label === 'topo-expand-descs')!;
      const words = new Uint32Array(desc.data.buffer);
      const view = new DataView(pool.buffer);
      let base = meshes.reduce((sum, mesh) => sum + mesh.positions.length / 3, 0);
      for (const [i, m] of order.entries()) {
        const mesh = meshes[m]!;
        base -= mesh.positions.length / 3;
        const tag = words[4 * i]!;
        const offset = (tag & 0x7fffffff) * 4;
        assert.equal(words[4 * i + 1], (i + 1) * 39);
        assert.equal(words[4 * i + 2], i * 39);
        for (const [j, expected] of mesh.indices.entries()) {
          const local = tag >>> 31 ? view.getUint8(offset + j) : view.getUint16(offset + 2 * j, true);
          assert.equal(local + words[4 * i + 3]!, base + expected);
        }
      }
    }
    const metadata = 20 * (16 + 869 * 16);
    const previous = 869 * 80 + metadata;
    assert.equal(mock.totalBytes(), previous - 867 * 40);
    const tooWide = { ...box, indices: new Uint32Array(36).fill(65536) };
    assert.equal(encodeExpandFlatIndices(device, encoder, [tooWide], 36, dst, [], []), false);
    assert.equal(mock.totalBytes(), previous - 867 * 40);
  });

  it('compresses repeated flat batches far below raw vertex + index upload size', () => {
    const mock = createComputeMockDevice();
    const meshes = Array.from({ length: 40 }, (_, i) => makeBox(i + 1, i * 1.0, 0, 0));
    const rawQuantBytes = 40 * (24 * 12 + 36 * 4); // 17,280 bytes raw quantized + u32 indices
    const batch = createSceneBatch(meshes, GREY, mock.device, fakePipeline, {
      id: 1, colorKey: 'k', origin: [0, 0, 0], quantized: 'auto', lod: false,
    }, 'k');
    assert.ok(batch.quantized, 'batch stays quantized');
    assert.ok(mock.totalBytes() < rawQuantBytes * 0.25,
      `expected GPU writes (${mock.totalBytes()} B) to be <25% of raw (${rawQuantBytes} B)`);
    assert.ok(mock.dispatches.some((d) => d.pass === 'vert-expand-quant-pass'), 'dispatches quantized vertex expander');
    assert.ok(mock.dispatches.some((d) => d.pass === 'topo-expand-pass'), 'dispatches packed topology expander');
    assert.equal(mock.getSubmits(), 1, 'submits vertex + index expansion in one encoder');
  });

  it('assembles StreamAssembly fragment indices on the GPU without re-uploading u32 arrays', () => {
    const mock = createComputeMockDevice();
    const assembly = new StreamAssembly();
    const m1 = makeBox(1, 0);
    const m2 = makeBox(2, 3);
    // Give m2 a distinct valid triangle order so frag2's index payload differs from frag1's.
    const revIdx = new Uint32Array(m2.indices.length);
    for (let t = 0; t < m2.indices.length; t += 3) {
      const src = m2.indices.length - 3 - t;
      revIdx[t] = m2.indices[src]!; revIdx[t + 1] = m2.indices[src + 1]!; revIdx[t + 2] = m2.indices[src + 2]!;
    }
    m2.indices = revIdx;
    const lattice = assembly.latticeFor('b');
    const frag1 = createSceneBatch([m1], GREY, mock.device, fakePipeline, {
      id: 1, colorKey: 'f1', origin: [0, 0, 0], quantized: 'auto', lod: false, copySource: true, lattice,
    });
    const frag2 = createSceneBatch([m2], GREY, mock.device, fakePipeline, {
      id: 2, colorKey: 'f2', origin: [0, 0, 0], quantized: 'auto', lod: false, copySource: true, lattice,
    });
    assembly.record(frag1, [m1]);
    assembly.record(frag2, [m2]);
    assembly.beginFinalize([frag1, frag2]);
    mock.resetCounters();

    const assembled = assembly.assemble([m1, m2], GREY, mock.device, fakePipeline, {
      id: 3, colorKey: 'b', origin: [0, 0, 0], quantized: 'auto', lod: false,
    });
    assert.ok(assembled, 'fragments assemble cleanly');
    const rawIndexBytes = 2 * 36 * 4;
    assert.ok(mock.copies.length >= 3, 'copies both vertex runs and zero-base index run on GPU');
    const vtxCopies = mock.copies.filter((c) => c.dst === (assembled.vertexBuffer as unknown));
    assert.equal(vtxCopies.length, 2, 'copies both fragment vertex buffers into assembled vertexBuffer');
    assert.equal(vtxCopies[0]!.src, frag1.vertexBuffer as unknown, 'first vertex copy reads from frag1.vertexBuffer');
    assert.equal(vtxCopies[0]!.srcOffset, 0, 'first vertex copy starts at srcOffset 0');
    assert.equal(vtxCopies[0]!.dstOffset, 0, 'first vertex copy writes at dstOffset 0');
    assert.equal(vtxCopies[0]!.size, 24 * 12, 'first vertex copy transfers exact 288 bytes of frag1 vertices');
    assert.equal(vtxCopies[1]!.src, frag2.vertexBuffer as unknown, 'second vertex copy reads from frag2.vertexBuffer');
    assert.equal(vtxCopies[1]!.srcOffset, 0, 'second vertex copy starts at srcOffset 0');
    assert.equal(vtxCopies[1]!.dstOffset, 24 * 12, 'second vertex copy writes consecutively after frag1');
    assert.equal(vtxCopies[1]!.size, 24 * 12, 'second vertex copy transfers exact 288 bytes of frag2 vertices');
    const directIdxCopy = mock.copies.find((c) => c.src === (frag1.indexBuffer as unknown) && c.dst === (assembled.indexBuffer as unknown));
    assert.ok(directIdxCopy, 'copies frag1 zero-base indices directly into assembled indexBuffer');
    assert.equal(directIdxCopy.srcOffset, 0, 'direct index copy starts at srcOffset 0');
    assert.equal(directIdxCopy.dstOffset, 0, 'direct index copy writes at dstOffset 0');
    assert.equal(directIdxCopy.size, 36 * 4, 'direct index copy transfers exact 144 bytes of frag1 indices');
    const rebaseDispatch = mock.dispatches.find((d) => d.pass === 'index-rebase-pass');
    assert.ok(rebaseDispatch, 'rebases second run indices on GPU');
    assert.equal(rebaseDispatch.buffers[1], frag2.indexBuffer as unknown, 'rebase pass binds frag2 indexBuffer, not frag1');
    const indexWrites = mock.writes.filter((w) => w.label !== 'mesh-uniform-arena');
    const written = indexWrites.reduce((s, w) => s + w.bytes, 0);
    assert.ok(written < rawIndexBytes, `expected GPU rebase uploads (${written} B) < raw u32 indices (${rawIndexBytes} B)`);
    assert.ok(mock.writes.every((w) => w.bytes !== rawIndexBytes), 'must not re-upload full u32 index array');
    const paramW = mock.writes.find((w) => w.label === 'index-rebase-params');
    assert.ok(paramW, 'uploads index rebase parameter block');
    const params = new Uint32Array(paramW.data.buffer, paramW.data.byteOffset, 4);
    assert.equal(params[0], 36, 'second fragment writes starting at dstOffset 36');
    assert.equal(params[1], 36, 'second fragment rebases 36 indices');
    assert.equal(params[2], 24, 'second fragment adds baseVertex 24');
  });

  it('compresses instanced templates and axis-aligned vs affine occurrence records in one shard submit', async () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    const shard = makeInstancedShard(5, 20, false);
    const rawBytes = 5 * (24 * 28 + 36 * 4 + 20 * 88); // 12,880 B raw
    scene.addInstancedShard(mock.device, shard, 0);
    assert.ok(mock.totalBytes() < rawBytes * 0.55,
      `expected instanced shard writes (${mock.totalBytes()} B) to be <55% of raw (${rawBytes} B)`);
    assert.equal(mock.getSubmits(), 1, 'entire shard expands in one queue.submit');
    assert.ok(mock.writes.some((w) => w.label === 'inst-rec-40b'), 'axis-aligned occurrences use bit-exact 40B permutation upload');
    assert.ok(mock.writes.some((w) => w.label === 'inst-tpl-16b'), 'template vertices use 16B compact upload');
    const permWrite = mock.writes.find((w) => w.label === 'inst-rec-40b')!;
    const permF32 = new Float32Array(permWrite.data.buffer, permWrite.data.byteOffset, 10);
    assert.deepEqual(Array.from(permF32.slice(5, 9)), [Math.fround(0.5), Math.fround(0.6), Math.fround(0.7), 1], '40B perm preserves exact f32 RGBA bits (including 0.5)');

    // Arbitrary rotation + subtle scale (1 + 5e-7) must fall back to bit-exact 72B affine, never 40B.
    mock.resetCounters();
    const scaled = makeInstancedShard(1, 2, false);
    (scaled.instances[0]!.transform as Float32Array)[0] = Math.fround(1 + 5e-7);
    scene.addInstancedShard(mock.device, scaled, 0);
    const affineWrite = mock.writes.find((w) => w.label === 'inst-rec-72b');
    assert.ok(affineWrite, 'sub-1e-6 scale falls back to bit-exact 72B affine');
    assert.ok(!mock.writes.some((w) => w.label === 'inst-rec-40b'), 'does not quantize scaled matrix to axis-aligned code');
    const affineF32 = new Float32Array(affineWrite.data.buffer, affineWrite.data.byteOffset, 18);
    assert.deepEqual(Array.from(affineF32.slice(13, 17)), [Math.fround(0.5), Math.fround(0.6), Math.fround(0.7), 1], '72B affine preserves exact f32 RGBA bits (including 0.5)');

    // Negative zero (-0) in an off-axis entry must fall back to 72B affine so float bits stay exact.
    mock.resetCounters();
    const box = makeBox(1, 0, 0, 0);
    const negInstBuf = new ArrayBuffer(88);
    const nf = new Float32Array(negInstBuf);
    const nu = new Uint32Array(negInstBuf);
    nf.set([1, -0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    nu[16] = 777;
    nf.set([0.5, 0.6, 0.7, 1], 17);
    const { createStaticGpuBuffer } = await import('./gpu-static-upload.js');
    const batch = (await import('./gpu-codec-loader.js')).getGpuCodecFor(mock.device)?.inst(mock.device, createStaticGpuBuffer, createInstancedRteDeltaStream);
    uploadInstancedTemplate(
      scene as unknown as InstanceUploadHost,
      mock.device,
      {
        templateIndex: 0,
        positions: box.positions,
        normals: box.normals,
        indices: box.indices,
        origin: [0, 0, 0],
        instanceBuffer: negInstBuf,
        instanceCount: 1,
        entityIds: new Uint32Array([777]),
        canonicalAnchors: new Float64Array([0, 0, 0]),
        canonicalMatrixTranslations: new Float32Array([0, 0, 0]),
      },
      0,
      { selected: new Set(), overridden: new Set() },
      batch,
    );
    batch?.finish();
    assert.ok(mock.writes.some((w) => w.label === 'inst-rec-72b'), 'off-axis -0 falls back to bit-exact 72B affine');
    assert.ok(!mock.writes.some((w) => w.label === 'inst-rec-40b'), 'does not collapse -0 to +0 in 40B axis code');
  });

  it('scopes dictionary release on Scene.clear() strictly to that scene device', () => {
    const devA = createComputeMockDevice();
    const devB = createComputeMockDevice();
    const sceneA = new Scene();
    const sceneB = new Scene();
    sceneA.addInstancedShard(devA.device, makeInstancedShard(1, 4, false), 0);
    sceneB.addInstancedShard(devB.device, makeInstancedShard(1, 4, false), 0);
    const flat = Array.from({ length: 8 }, (_, i) => makeBox(i + 1, i, 0, 0));
    for (const dev of [devA, devB]) {
      createSceneBatch(flat, GREY, dev.device, fakePipeline, {
        id: 1, colorKey: 'k', origin: [0, 0, 0], quantized: 'auto', lod: false,
      }, 'k');
    }
    const topoA = devA.buffers.find((b) => b.label === 'topo-dict-packed');
    const topoB = devB.buffers.find((b) => b.label === 'topo-dict-packed');
    assert.ok(topoA && topoB, 'both devices allocate topology dictionaries');

    sceneA.clear();
    assert.equal(topoA.destroyed, true, 'clearing sceneA releases device A dictionary');
    assert.equal(topoB.destroyed, false, 'clearing sceneA must not destroy device B dictionary');
  });

  it('computes instanced RTE deltas on the GPU with one 32-byte camera write per move', () => {
    const mock = createComputeMockDevice();
    const templates = Array.from({ length: 10 }, () => {
      const anchors = new Float64Array(30);
      for (let i = 0; i < 10; i++) {
        anchors[i * 3] = 5_000_000.015625 + i;
        anchors[i * 3 + 1] = 0;
        anchors[i * 3 + 2] = 0;
      }
      return {
        instanceCount: 10,
        canonicalAnchors: anchors,
        rteDeltas: createInstancedRteDeltaStream(mock.device, 10),
      };
    });

    // First camera caches static anchors + 16B params and dispatches GPU compute.
    uploadInstancedRteDeltas(mock.device, templates, [5_000_000, 0, 0]);
    assert.ok(mock.writes.some((w) => w.label === 'inst-rte-anchors-24b'), 'preserves 5,000 km f64 residuals in 24B anchors');
    assert.ok(mock.dispatches.some((d) => d.pass === 'inst-rte-deltas-pass'), 'computes deltas via GPU compute pass');

    // Subsequent camera moves must upload ONLY ONE 32-byte camera uniform total!
    mock.resetCounters();
    uploadInstancedRteDeltas(mock.device, templates, [5_000_001, 2, -3]);
    assert.equal(mock.totalBytes(), 32, 'orbit camera move writes only 32 bytes for all 10 templates');
    assert.equal(mock.getSubmits(), 1, 'single compute submit for all dirty templates');

    // Invalidation frees cached anchor/param buffers cleanly.
    invalidateInstancedRteDeltas(templates[0]!.rteDeltas);
    mock.resetCounters();
    uploadInstancedRteDeltas(mock.device, [templates[0]!], [5_000_001, 2, -3]);
    assert.ok(mock.writes.some((w) => w.label === 'inst-rte-anchors-24b'), 're-uploads anchors after invalidation');
  });

  it('copies keyed instancing prefix on the GPU during grow instead of re-uploading via writeBuffer', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    // 10 + 10 > initial capacity 16 -> triggers KeyedInstancing.grow()
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 10, false, 'key-1'), 0);
    mock.resetCounters();
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 10, false, 'key-1'), 0);
    assert.ok(mock.copies.some((c) => c.size === 10 * 88), 'copies existing 10-instance prefix via copyBufferToBuffer');
    assert.ok(mock.writes.every((w) => w.bytes !== 10 * 88), 'does not re-upload prefix via writeBuffer');
  });

  it('reproduces quantizeInterleaved bit-for-bit across non-zero frame shift, dict hits, raw fallback, and zero normals', () => {
    const mock = createComputeMockDevice();
    const origin: [number, number, number] = [13.37, -7.123, 4.987];
    // Repeated boxes (dict hits) + a unique mesh with zero/missing normals (raw 8B fallback)
    const m1 = makeBox(11, 13.5, -7.0, 5.1);
    const m2 = makeBox(12, 16.25, -5.75, 5.1);
    const m2b = makeBox(14, 15.0, -6.5, 5.1);
    const m3 = makeBox(13, 18.111, -6.333, 5.444);
    m3.normals = new Float32Array(0);
    const meshes = [m1, m2, m2b, m3];

    const cpuMerged = mergeGeometry(meshes, origin);
    const cpuQuant = quantizeInterleaved(cpuMerged.vertexData, 7);
    assert.ok(cpuQuant, 'CPU quantization succeeds');

    const batch = createSceneBatch(meshes, GREY, mock.device, fakePipeline, {
      id: 9, colorKey: 'parity', origin, quantized: 'auto', lod: false,
    }, 'parity');
    assert.ok(batch.quantized, 'GPU batch is quantized');

    const dictW = mock.writes.find((w) => w.label === 'vert-dict-16b');
    const rawW = mock.writes.find((w) => w.label === 'vert-raw-8b');
    const descW = mock.writes.find((w) => w.label === 'vert-expand-descs');
    assert.ok(descW, 'uploads vertex expansion descriptors');

    // Simulate WGSL expand_quantized in exact IEEE-754 f32 arithmetic.
    const dictU32 = dictW ? new Uint32Array(dictW.data.buffer, dictW.data.byteOffset, dictW.bytes / 4) : new Uint32Array(0);
    const dictF32 = dictW ? new Float32Array(dictW.data.buffer, dictW.data.byteOffset, dictW.bytes / 4) : new Float32Array(0);
    const rawU32 = rawW ? new Uint32Array(rawW.data.buffer, rawW.data.byteOffset, rawW.bytes / 4) : new Uint32Array(0);
    const descU32 = new Uint32Array(descW.data.buffer, descW.data.byteOffset, descW.bytes / 4);
    const descF32 = new Float32Array(descW.data.buffer, descW.data.byteOffset, descW.bytes / 4);
    const totalVerts = cpuMerged.vertexData.length / 7;
    const gpuOut = new Uint32Array(totalVerts * 3);
    const descCount = descW.bytes / 32;
    const oct16ToOct8 = (packed: number): number => {
      if (packed === 0xffffffff) return (128 << 8) | 128;
      const ux = Math.fround((packed >>> 16) / 65535);
      const uy = Math.fround((packed & 65535) / 65535);
      const bx = Math.min(255, Math.max(0, Math.floor(Math.fround(Math.fround(ux * 255) + 0.5))));
      const by = Math.min(255, Math.max(0, Math.floor(Math.fround(Math.fround(uy * 255) + 0.5))));
      return (bx << 8) | by;
    };
    for (let d = 0; d < descCount; d++) {
      const o = d * 8;
      const srcOff = descU32[o]!, dstEnd = descU32[o + 1]!, dstOff = descU32[o + 2]!, lane = descU32[o + 3]!;
      const offX = descF32[o + 4]!, offY = descF32[o + 5]!, offZ = descF32[o + 6]!, mode = descU32[o + 7]! & 3;
      for (let i = dstOff; i < dstEnd; i++) {
        const local = i - dstOff, out = i * 3;
        if (mode === 1) {
          const r = (srcOff + local) * 2;
          gpuOut[out] = rawU32[r]!; gpuOut[out + 1] = rawU32[r + 1]!; gpuOut[out + 2] = lane;
        } else {
          const s = (srcOff + local) * 4;
          const qx = Math.min(65535, Math.max(0, Math.floor(Math.fround(Math.fround(Math.fround(dictF32[s]! + offX) * 1024) + 0.5))));
          const qy = Math.min(65535, Math.max(0, Math.floor(Math.fround(Math.fround(Math.fround(dictF32[s + 1]! + offY) * 1024) + 0.5))));
          const qz = Math.min(65535, Math.max(0, Math.floor(Math.fround(Math.fround(Math.fround(dictF32[s + 2]! + offZ) * 1024) + 0.5))));
          const oct8 = oct16ToOct8(dictU32[s + 3]!);
          gpuOut[out] = ((qy << 16) | qx) >>> 0;
          gpuOut[out + 1] = ((oct8 << 16) | qz) >>> 0;
          gpuOut[out + 2] = lane;
        }
      }
    }
    const patchParamW = mock.writes.find((w) => w.label === 'vert-patch-params');
    if (patchParamW) {
      const pp = new Uint32Array(patchParamW.data.buffer, patchParamW.data.byteOffset, 4);
      const patchCount = pp[0]!, patchOff = pp[3]!;
      for (let p = 0; p < patchCount; p++) gpuOut[rawU32[patchOff + p * 2]!] = rawU32[patchOff + p * 2 + 1]!;
    }
    const cpuOut = new Uint32Array(cpuQuant.vertexData);
    assert.deepEqual(gpuOut, cpuOut, 'GPU-expanded 12B vertices must be bit-identical to quantizeInterleaved');
  });

  it('patches f32 tie-to-even +0.5 quantization rounding boundaries to stay bit-identical to quantizeInterleaved', () => {
    const mock = createComputeMockDevice();
    const tieX = Math.fround((0.5 - 2 ** -25) / 1024);
    const halfX = Math.fround(0.5 / 1024);
    const b1 = makeBox(31, 0, 0, 0);
    const b2 = makeBox(32, 0, 2, 0);
    // Vertex 0 stays at x=0 (quantMin.x === 0); perturb vertices already at x=0 (v3, v6)
    // so every cube edge stays ~1 m (unaffected by the #12879 edge-distortion guard)
    // while v3 sits just below half-step and v6 sits at exact half-step.
    b1.positions[9] = tieX; b1.positions[18] = halfX;
    b2.positions[9] = tieX; b2.positions[18] = halfX;
    const meshes = [b1, b2];
    const cpuMerged = mergeGeometry(meshes, [0, 0, 0]);
    const cpuQuant = quantizeInterleaved(cpuMerged.vertexData, 7);
    assert.ok(cpuQuant, 'CPU quantization succeeds');

    const batch = createSceneBatch(meshes, GREY, mock.device, fakePipeline, {
      id: 11, colorKey: 'quant-tie', origin: [0, 0, 0], quantized: 'auto', lod: false,
    }, 'quant-tie');
    assert.ok(batch.quantized, 'batch stays quantized');

    const dictW = mock.writes.find((w) => w.label === 'vert-dict-16b');
    const rawW = mock.writes.find((w) => w.label === 'vert-raw-8b');
    const descW = mock.writes.find((w) => w.label === 'vert-expand-descs');
    const patchParamW = mock.writes.find((w) => w.label === 'vert-patch-params');
    assert.ok(dictW && rawW && descW && patchParamW, 'emits scalar patch for f32 +0.5 tie-to-even mismatch');

    const dictU32 = new Uint32Array(dictW.data.buffer, dictW.data.byteOffset, dictW.bytes / 4);
    const dictF32 = new Float32Array(dictW.data.buffer, dictW.data.byteOffset, dictW.bytes / 4);
    const rawU32 = new Uint32Array(rawW.data.buffer, rawW.data.byteOffset, rawW.bytes / 4);
    const descU32 = new Uint32Array(descW.data.buffer, descW.data.byteOffset, descW.bytes / 4);
    const descF32 = new Float32Array(descW.data.buffer, descW.data.byteOffset, descW.bytes / 4);
    const gpuOut = new Uint32Array((cpuMerged.vertexData.length / 7) * 3);
    const oct16ToOct8 = (packed: number): number => {
      if (packed === 0xffffffff) return (128 << 8) | 128;
      const ux = Math.fround((packed >>> 16) / 65535);
      const uy = Math.fround((packed & 65535) / 65535);
      const bx = Math.min(255, Math.max(0, Math.floor(Math.fround(Math.fround(ux * 255) + 0.5))));
      const by = Math.min(255, Math.max(0, Math.floor(Math.fround(Math.fround(uy * 255) + 0.5))));
      return (bx << 8) | by;
    };
    for (let d = 0; d < descW.bytes / 32; d++) {
      const o = d * 8;
      assert.equal(descU32[o + 7]! & 3, 0, 'half-step repeated boxes must use dictionary mode 0, not raw mode 1');
      const srcOff = descU32[o]!, dstEnd = descU32[o + 1]!, dstOff = descU32[o + 2]!, lane = descU32[o + 3]!;
      const offX = descF32[o + 4]!, offY = descF32[o + 5]!, offZ = descF32[o + 6]!;
      for (let i = dstOff; i < dstEnd; i++) {
        const s = (srcOff + (i - dstOff)) * 4, out = i * 3;
        const qx = Math.min(65535, Math.max(0, Math.floor(Math.fround(Math.fround(Math.fround(dictF32[s]! + offX) * 1024) + 0.5))));
        const qy = Math.min(65535, Math.max(0, Math.floor(Math.fround(Math.fround(Math.fround(dictF32[s + 1]! + offY) * 1024) + 0.5))));
        const qz = Math.min(65535, Math.max(0, Math.floor(Math.fround(Math.fround(Math.fround(dictF32[s + 2]! + offZ) * 1024) + 0.5))));
        gpuOut[out] = ((qy << 16) | qx) >>> 0;
        gpuOut[out + 1] = ((oct16ToOct8(dictU32[s + 3]!) << 16) | qz) >>> 0;
        gpuOut[out + 2] = lane;
      }
    }
    const pp = new Uint32Array(patchParamW.data.buffer, patchParamW.data.byteOffset, 4);
    assert.ok(pp[0]! >= 2, `expected at least 2 scalar patches (1 per box), got ${pp[0]}`);
    for (let p = 0; p < pp[0]!; p++) gpuOut[rawU32[pp[3]! + p * 2]!] = rawU32[pp[3]! + p * 2 + 1]!;
    assert.deepEqual(gpuOut, new Uint32Array(cpuQuant.vertexData), 'patched tie-to-even vertices match quantizeInterleaved bit-for-bit');
  });

  it('reproduces mergeGeometry f32 positions bit-for-bit across translated copies via ULP deltas and scalar patches', () => {
    const mock = createComputeMockDevice();
    const origin: [number, number, number] = [13.37, -7.123, 4.987];
    // 10 translated copies with slight non-power-of-two float shifts (forces ULP deltas & patches!)
    const meshes = Array.from({ length: 10 }, (_, k) => makeBox(50 + k, 13.5 + k * 0.317, -7.0 + k * 0.123, 5.1 - k * 0.271));
    // Add one tiny 2e-5 pertubation on copy 3 vertex 1 to exercise ULP delta + near-zero patch
    meshes[3]!.positions[3] = meshes[3]!.positions[3]! + 2e-5;
    const cpuMerged = mergeGeometry(meshes, origin);
    const cpuU32 = new Uint32Array(cpuMerged.vertexData.buffer, cpuMerged.vertexData.byteOffset, cpuMerged.vertexData.length);

    createSceneBatch(meshes, GREY, mock.device, fakePipeline, {
      id: 10, colorKey: 'f32-exact', origin, quantized: 'off', lod: false,
    }, 'f32-exact');

    const dictW = mock.writes.find((w) => w.label === 'vert-dict-16b');
    const rawW = mock.writes.find((w) => w.label === 'vert-raw-16b');
    const descW = mock.writes.find((w) => w.label === 'vert-expand-descs');
    assert.ok(dictW && descW, 'uses f32 dictionary expansion');
    const rawCpuBytes = meshes.length * 24 * 16;
    assert.ok(mock.totalBytes() < rawCpuBytes * 0.65, `expected compressed f32 writes (${mock.totalBytes()} B) < 65% of compact raw (${rawCpuBytes} B)`);

    // Simulate WGSL expand_f32 + patch_words in exact IEEE-754 f32 arithmetic.
    const dictF32 = new Float32Array(dictW.data.buffer, dictW.data.byteOffset, dictW.bytes / 4);
    const rawU32 = rawW ? new Uint32Array(rawW.data.buffer, rawW.data.byteOffset, rawW.bytes / 4) : new Uint32Array(0);
    const descU32 = new Uint32Array(descW.data.buffer, descW.data.byteOffset, descW.bytes / 4);
    const descF32 = new Float32Array(descW.data.buffer, descW.data.byteOffset, descW.bytes / 4);
    const totalVerts = cpuMerged.vertexData.length / 7;
    const gpuOut = new Uint32Array(totalVerts * 7);
    const fBuf = new Float32Array(1), uBuf = new Uint32Array(fBuf.buffer);
    const applyUlp = (f: number, delta: number): number => {
      fBuf[0] = f;
      const u = uBuf[0]!;
      const ord = ((u & 0x80000000) !== 0 ? ~u : (u | 0x80000000)) >>> 0;
      const o2 = (ord + delta) >>> 0;
      return ((o2 & 0x80000000) !== 0 ? (o2 & 0x7fffffff) : ~o2) >>> 0;
    };
    const descCount = descW.bytes / 32;
    for (let d = 0; d < descCount; d++) {
      const o = d * 8;
      const srcOff = descU32[o]!, dstEnd = descU32[o + 1]!, dstOff = descU32[o + 2]!, lane = descU32[o + 3]!;
      const offX = descF32[o + 4]!, offY = descF32[o + 5]!, offZ = descF32[o + 6]!, md = descU32[o + 7]!;
      const mode = md & 3, deltaOff = md >>> 2;
      for (let i = dstOff; i < dstEnd; i++) {
        const local = i - dstOff, out = i * 7;
        if (mode === 1) {
          const r = (srcOff + local) * 4;
          gpuOut[out] = rawU32[r]!; gpuOut[out + 1] = rawU32[r + 1]!; gpuOut[out + 2] = rawU32[r + 2]!;
        } else {
          const s = (srcOff + local) * 4;
          const px = Math.fround(dictF32[s]! + offX), py = Math.fround(dictF32[s + 1]! + offY), pz = Math.fround(dictF32[s + 2]! + offZ);
          if (mode === 2) {
            const dw = rawU32[deltaOff + (local >> 1)]!;
            const p = (local & 1) !== 0 ? (dw >>> 16) : (dw & 0xffff);
            gpuOut[out] = applyUlp(px, (p & 31) - 15);
            gpuOut[out + 1] = applyUlp(py, ((p >>> 5) & 31) - 15);
            gpuOut[out + 2] = applyUlp(pz, ((p >>> 10) & 31) - 15);
          } else if (mode === 3) {
            const p = rawU32[deltaOff + local]!;
            gpuOut[out] = applyUlp(px, (p & 1023) - 511);
            gpuOut[out + 1] = applyUlp(py, ((p >>> 10) & 1023) - 511);
            gpuOut[out + 2] = applyUlp(pz, ((p >>> 20) & 1023) - 511);
          } else {
            fBuf[0] = px; gpuOut[out] = uBuf[0]!;
            fBuf[0] = py; gpuOut[out + 1] = uBuf[0]!;
            fBuf[0] = pz; gpuOut[out + 2] = uBuf[0]!;
          }
        }
        gpuOut[out + 6] = lane;
      }
    }
    const patchParamW = mock.writes.find((w) => w.label === 'vert-patch-params');
    if (patchParamW) {
      const pp = new Uint32Array(patchParamW.data.buffer, patchParamW.data.byteOffset, 4);
      const patchCount = pp[0]!, patchOff = pp[3]!;
      for (let p = 0; p < patchCount; p++) gpuOut[rawU32[patchOff + p * 2]!] = rawU32[patchOff + p * 2 + 1]!;
    }
    for (let v = 0; v < totalVerts; v++) {
      const b = v * 7;
      assert.equal(gpuOut[b], cpuU32[b], `vertex ${v} x bit-exact`);
      assert.equal(gpuOut[b + 1], cpuU32[b + 1], `vertex ${v} y bit-exact`);
      assert.equal(gpuOut[b + 2], cpuU32[b + 2], `vertex ${v} z bit-exact`);
      assert.equal(gpuOut[b + 6], cpuU32[b + 6], `vertex ${v} entityLane bit-exact`);
    }
  });

  it('preserves zero normals via sentinel on f32 batches', () => {
    const mock = createComputeMockDevice();
    const m = makeBox(21, 0);
    m.normals = new Float32Array(0);
    createSceneBatch([m], GREY, mock.device, fakePipeline, {
      id: 1, colorKey: 'f32-zero', origin: [0, 0, 0], quantized: 'off', lod: false,
    }, 'f32-zero');
    const rawF32 = mock.writes.find((w) => w.label === 'vert-raw-16b');
    assert.ok(rawF32, 'f32 batch uploads 16B compact vertices');
    const u32 = new Uint32Array(rawF32.data.buffer, rawF32.data.byteOffset, rawF32.bytes / 4);
    assert.equal(u32[3], 0xffffffff, 'missing normal encodes as zero-normal sentinel, not +Z');
  });

  it('compresses f32 uploads during capture and reopens the lossless CPU vertices (#13313)', async () => {
    const mock = createComputeMockDevice();
    const mesh = makeBox(21, 3);
    mesh.normals.set([0.36, -0.48, 0.8]); // A unit normal that oct16 cannot represent exactly.
    const scene = new Scene();
    const captured: SceneSnapshot[] = [];
    scene.captureNextFinalize(snapshot => captured.push(snapshot));
    scene.queueMeshes([mesh]);
    scene.flushPending(mock.device, fakePipeline, 0);
    await scene.finalizeStreamingAsync(mock.device, fakePipeline);

    assert.equal(captured.length, 1);
    const snapshot = decodeSceneSnapshot(await encodeSceneSnapshot(captured[0]!).arrayBuffer());
    assert.ok(snapshot);
    const [batch] = snapshot.batches;
    assert.ok(batch?.origin);
    const source = mergeGeometry([mesh], batch.origin);
    const bytes = new Uint8Array(source.vertexData.buffer, source.vertexData.byteOffset, source.vertexData.byteLength);
    assert.deepEqual(batch.vertexData, bytes, 'capture preserves the original normals and entity lanes');
    assert.deepEqual(batch.indices, source.indices);
    assert.ok(mock.dispatches.some(d => d.pass === 'vert-expand-f32-pass'), 'capture still uses oct16 expansion');
    assert.ok(!mock.writes.some(w => w.buffer.usage & GPUBufferUsage.VERTEX), 'no duplicate direct vertex upload');

    mock.resetCounters();
    const reopen = new Scene(undefined, () => true);
    const adoption = reopen.adoptSceneSnapshot(snapshot, mock.device, fakePipeline);
    assert.ok(adoption && reopen.commitDirectSnapshot(adoption));
    const [drawn] = reopen.getBatchedMeshes();
    assert.ok(drawn);
    assert.deepEqual(mock.writes.find(w => Object.is(w.buffer, drawn.vertexBuffer))?.data, bytes);
    assert.deepEqual(drawn.origin, batch.origin);
    assert.equal(drawn.indexCount, source.indices.length);
  });

  it('retires failed template buffers until after submit and rolls back keyed grow if submit fails', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    // Seed a keyed template with 16 occurrences (fills initial capacity = 16).
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 16, false, 'grow-key'), 0);
    const liveBefore = scene['instancedTemplates'][0]!;
    const origBuf = liveBefore.instanceBuffer as unknown as MockBuffer;
    assert.equal(liveBefore.instanceCount, 16);

    // Next shard grows 'grow-key' AND includes a plain template whose index buffer creation throws
    // AFTER its vertex buffer has already been bound to the shared encoder.
    mock.resetCounters();
    const origCreate = mock.device.createBuffer.bind(mock.device);
    const boundBeforeSubmit: MockBuffer[] = [];
    const origSubmit = mock.device.queue.submit.bind(mock.device.queue);
    let destroyedAtSubmit = false;
    let origDestroyedAtSubmit = false;
    mock.device.queue.submit = (cbs) => {
      for (const b of boundBeforeSubmit) if (b.destroyed) destroyedAtSubmit = true;
      if (origBuf.destroyed) origDestroyedAtSubmit = true;
      return origSubmit(cbs);
    };
    mock.device.createBuffer = (desc: GPUBufferDescriptor) => {
      if (desc.label === 'inst-tpl-ib') throw new Error('boom-plain-ib');
      const buf = origCreate(desc);
      if (desc.label === 'inst-tpl-vb') boundBeforeSubmit.push(buf as unknown as MockBuffer);
      return buf;
    };
    const mixed = makeInstancedShard(1, 2, false, 'grow-key');
    const plain = makeInstancedShard(1, 2, false);
    const combined = {
      templates: [...mixed.templates, ...plain.templates],
      instances: [...mixed.instances, ...plain.instances.map((inst) => ({ ...inst, templateIndex: 1, entityId: inst.entityId + 5000 }))],
      templateKeys: ['grow-key', ''],
    } as unknown as DecodedInstancedShard;
    assert.throws(() => scene.addInstancedShard(mock.device, combined, 0), /boom-plain-ib/);
    assert.equal(destroyedAtSubmit, false, 'must not destroy a buffer already bound in the shared batch encoder before submit');
    assert.equal(origDestroyedAtSubmit, false, 'must keep old keyed prefix buffer alive until abort submit completes');
    assert.equal(boundBeforeSubmit[0]?.destroyed, true, 'retired failed vertex buffer is destroyed after submit');
    assert.equal(origBuf.destroyed, true, 'committed grow destroys old backing after copy submit');

    // Now test submit failure during grow + plain template: old live backing stays alive,
    // no stale instancedEntityMap entries are published, and failed plain template is not exposed.
    mock.device.createBuffer = origCreate;
    const preFailBuf = liveBefore.instanceBuffer as unknown as MockBuffer;
    const preFailCount = liveBefore.instanceCount;
    const preFailTemplateLen = scene['instancedTemplates'].length;
    const preFailMapSize = scene['instancedEntityMap'].size;
    mock.device.queue.submit = () => { throw new Error('boom-submit'); };
    const failKeyed = makeInstancedShard(1, 20, false, 'grow-key');
    const failPlain = makeInstancedShard(1, 2, false);
    const failShard = {
      templates: [...failKeyed.templates, ...failPlain.templates],
      instances: [
        ...failKeyed.instances.map((inst, idx) => ({ ...inst, entityId: 90000 + idx })),
        ...failPlain.instances.map((inst, idx) => ({ ...inst, templateIndex: 1, entityId: 95000 + idx })),
      ],
      templateKeys: ['grow-key', ''],
    } as unknown as DecodedInstancedShard;
    assert.throws(() => scene.addInstancedShard(mock.device, failShard, 0), /boom-submit/);
    assert.equal(liveBefore.instanceBuffer as unknown, preFailBuf, 'restores original live instanceBuffer when grow submit fails');
    assert.equal(preFailBuf.destroyed, false, 'keeps original live instanceBuffer alive on submit failure');
    assert.equal(liveBefore.instanceCount, preFailCount, 'restores pre-grow instanceCount on submit failure');
    assert.equal(scene['instancedTemplates'].length, preFailTemplateLen, 'does not publish plain template when submit fails');
    assert.equal(scene['instancedEntityMap'].size, preFailMapSize, 'does not leak stale instancedEntityMap entries on submit failure');
    assert.equal(scene['instancedEntityMap'].has(90000), false, 'failed keyed grow append entity is absent from instancedEntityMap');
    assert.equal(scene['instancedEntityMap'].has(95000), false, 'failed plain template entity is absent from instancedEntityMap');
  });

  it('flushes already-registered templates in addInstancedShard when a later template throws', () => {
    const mock = createComputeMockDevice();
    const origCreate = mock.device.createBuffer.bind(mock.device);
    let tplVertCreates = 0;
    mock.device.createBuffer = (desc: GPUBufferDescriptor) => {
      if (desc.label === 'inst-tpl-vb' && ++tplVertCreates === 2) throw new Error('boom-template-2');
      return origCreate(desc);
    };
    const scene = new Scene();
    assert.throws(() => scene.addInstancedShard(mock.device, makeInstancedShard(2, 4, false), 0), /boom-template-2/);
    assert.equal(mock.getSubmits(), 1, 'flushes encoder so template 1 already in scene does not draw zeroed buffers');
  });

  it('does not double-submit or publish a partial template when a post-submit commit callback throws', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    const pool = scene['instancePool'] as unknown as { ensure: (d: GPUDevice) => unknown };
    const origEnsure = pool.ensure.bind(pool);
    let ensureCalls = 0;
    pool.ensure = (d: GPUDevice) => {
      if (++ensureCalls === 2) throw new Error('boom-commit-2');
      return origEnsure(d);
    };
    assert.throws(() => scene.addInstancedShard(mock.device, makeInstancedShard(2, 3, false), 0), /boom-commit-2/);
    assert.equal(mock.getSubmits(), 1, 'does not re-submit encoder inside abort() after finish() already submitted');
    assert.equal(scene['instancedTemplates'].length, 1, 'does not publish template 2 when pool.ensure throws');
    assert.equal(scene['instancedTemplateCpu'].length, 1, 'does not publish CPU state for failed template 2');
    // Verify template 1 entity has 1 occurrence and failed template 2 entity is absent.
    assert.equal(scene['instancedEntityMap'].get(1000)?.length, 1, 'template 1 entity registered exactly once');
    assert.equal(scene['instancedEntityMap'].has(1003), false, 'failed template 2 entity is never registered');
  });

  it('extends georeferenced keyed RTE anchor buffers in O(appended) without full re-upload', () => {
    const mock = createComputeMockDevice();
    const capacity = 16;
    const anchors = new Float64Array(capacity * 3);
    for (let i = 0; i < 10; i++) { anchors[i * 3] = 5_000_000.015625 + i; }
    const stream = createInstancedRteDeltaStream(mock.device, capacity);
    const tpl = { instanceCount: 6, canonicalAnchors: anchors.subarray(0, 18), rteDeltas: stream };

    uploadInstancedRteDeltas(mock.device, [tpl], [5_000_000, 0, 0]);
    const initialAnchorBufs = mock.buffers.filter((b) => b.label === 'inst-rte-anchors-24b').length;
    assert.equal(initialAnchorBufs, 1, 'allocates capacity-sized 24B anchor buffer once');

    mock.resetCounters();
    tpl.instanceCount = 10;
    tpl.canonicalAnchors = anchors.subarray(0, 30);
    extendInstancedRteDeltas(mock.device, stream, tpl.canonicalAnchors, 6, 4);
    assert.equal(mock.buffers.filter((b) => b.label === 'inst-rte-anchors-24b').length, initialAnchorBufs, 'reuses anchor buffer without reallocation');
    const tailWrite = mock.writes.find((w) => w.label === 'inst-rte-anchors-24b');
    assert.ok(tailWrite, 'writes appended anchor tail');
    assert.equal(tailWrite.offset, 6 * 24, 'writes at appended slot byte offset');
    assert.equal(tailWrite.bytes, 4 * 24, 'uploads only the 4 appended anchors, not all 10');
    const tailF32 = new Float32Array(tailWrite.data.buffer, tailWrite.data.byteOffset, 6);
    assert.equal(tailF32[0], 5_000_006, 'first appended anchor preserves high X');
    assert.equal(tailF32[3], 0.015625, 'first appended anchor preserves low X f64 residual');
  });

  it('skips GPU expanders and index rebase when metadata overhead exceeds raw static bytes', () => {
    const mock = createComputeMockDevice();
    const tri = (id: number, x: number): MeshData => ({
      expressId: id, modelIndex: 0, color: GREY,
      positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    });
    // Single 3-vertex / 3-index triangle: quantized raw = 36 B (< 96 B GPU), u32 indices = 12 B (< 40 B GPU).
    createSceneBatch([tri(1, 0)], GREY, mock.device, fakePipeline, {
      id: 1, colorKey: 'tiny', origin: [0, 0, 0], quantized: 'auto', lod: false,
    }, 'tiny');
    assert.ok(!mock.dispatches.some((d) => d.pass === 'vert-expand-quant-pass'), 'skips vertex expander when GPU payload >= static bytes');
    assert.ok(!mock.dispatches.some((d) => d.pass === 'topo-expand-pass'), 'skips topology expander when GPU payload >= raw u32 indices');

    // Tiny StreamAssembly (24 B total indices < 256 B aligned rebase uniform) falls back to direct CPU index upload.
    const assembly = new StreamAssembly();
    const t1 = tri(2, 0), t2 = tri(3, 5);
    const lattice = assembly.latticeFor('tiny-asm');
    const f1 = createSceneBatch([t1], GREY, mock.device, fakePipeline, { id: 2, colorKey: 'f1', origin: [0, 0, 0], quantized: 'auto', lod: false, copySource: true, lattice });
    const f2 = createSceneBatch([t2], GREY, mock.device, fakePipeline, { id: 3, colorKey: 'f2', origin: [0, 0, 0], quantized: 'auto', lod: false, copySource: true, lattice });
    assembly.record(f1, [t1]);
    assembly.record(f2, [t2]);
    assembly.beginFinalize([f1, f2]);
    mock.resetCounters();
    const assembled = assembly.assemble([t1, t2], GREY, mock.device, fakePipeline, { id: 4, colorKey: 'tiny-asm', origin: [0, 0, 0], quantized: 'auto', lod: false });
    assert.ok(assembled, 'tiny fragments still assemble');
    assert.ok(!mock.dispatches.some((d) => d.pass === 'index-rebase-pass'), 'skips index-rebase compute pass when uniform padding exceeds dstBytes');
    const idxWrites = mock.writes.filter((w) => w.buffer === (assembled.indexBuffer as unknown));
    assert.equal(idxWrites.length, 1, 'tiny assembly performs one direct CPU index upload');
    const idxWrite = idxWrites[0]!;
    assert.equal(idxWrite.offset, 0, 'tiny index upload starts at byte offset 0');
    assert.equal(idxWrite.bytes, 24, 'tiny index upload writes exact 24-byte length');
    assert.equal(idxWrite.data.byteLength, 24, 'tiny index payload has no trailing bytes');
    assert.deepEqual(
      Array.from(new Uint32Array(idxWrite.data.buffer, idxWrite.data.byteOffset, idxWrite.data.byteLength / 4)),
      [0, 1, 2, 3, 4, 5],
      'CPU fallback uploads rebased u32 indices for both fragments',
    );
  });

  it('preserves +0 bit pattern when mesh.origin is omitted at zero batch origin', () => {
    const mock = createComputeMockDevice();
    const m = makeBox(42, 0, 0, 0);
    // Vertex 0 is (0, 0, 1) with undefined mesh.origin; subtracting [0, 0, 0] must yield +0, not -0.
    createSceneBatch([m], GREY, mock.device, fakePipeline, {
      id: 1, colorKey: 'pos-zero', origin: [0, 0, 0], quantized: 'off', lod: false,
    }, 'pos-zero');
    const rawW = mock.writes.find((w) => w.label === 'vert-raw-16b');
    assert.ok(rawW, 'uploads 16B f32 vertex payload');
    const u32 = new Uint32Array(rawW.data.buffer, rawW.data.byteOffset, 4);
    assert.equal(u32[0], 0, 'x=0 keeps +0 bits (0x00000000), not -0 (0x80000000)');
    assert.equal(u32[1], 0, 'y=0 keeps +0 bits (0x00000000), not -0 (0x80000000)');
  });

  it('invalidates GPU RTE streams on validation error scope and sizes CPU fallback scratch to backing capacity', async () => {
    const mock = createComputeMockDevice();
    let nextValidationError: { message: string } | null = { message: 'simulated validation error' };
    (mock.device as unknown as { pushErrorScope: (f: string) => void; popErrorScope: () => Promise<{ message: string } | null> }).pushErrorScope = () => {};
    (mock.device as unknown as { popErrorScope: () => Promise<{ message: string } | null> }).popErrorScope = () => {
      const err = nextValidationError; nextValidationError = null; return Promise.resolve(err);
    };
    const capacity = 16;
    const anchors = new Float64Array(capacity * 3);
    for (let i = 0; i < 10; i++) anchors[i * 3] = 5_000_000 + i;
    const stream = createInstancedRteDeltaStream(mock.device, capacity);
    assert.equal(stream.scratch.length, capacity * 8, 'stream allocates CPU fallback scratch at backing capacity');
    const tpl = { instanceCount: 4, canonicalAnchors: anchors.subarray(0, 12), rteDeltas: stream };

    uploadInstancedRteDeltas(mock.device, [tpl], [5_000_000, 0, 0]);
    assert.equal(mock.dispatches.some((d) => d.pass === 'inst-rte-deltas-pass'), true, 'attempts GPU compute dispatch first');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(stream.camera, null, 'validation error invalidates cached camera so next frame recomputes');
    assert.equal(stream.gpu, undefined, 'validation error clears GPU stream cache');

    mock.resetCounters();
    uploadInstancedRteDeltas(mock.device, [tpl], [5_000_000, 0, 0]);
    assert.equal(mock.dispatches.length, 0, 'failed GPU RTE stream falls back cleanly to CPU writeBuffer');
    assert.ok(mock.writes.some((w) => w.buffer === (stream.buffer as unknown)), 'CPU fallback populates delta buffer');
    assert.equal(stream.scratch.length, capacity * 8, 'CPU fallback sizes scratch to backing capacity');
    const firstScratch = stream.scratch;
    tpl.instanceCount = 10;
    tpl.canonicalAnchors = anchors.subarray(0, 30);
    uploadInstancedRteDeltas(mock.device, [tpl], [5_000_001, 0, 0]);
    assert.equal(stream.scratch, firstScratch, 'grows instanceCount within backing capacity without reallocating scratch');
  });

  it('keeps keyed template instanceCount and canonicalAnchors intact if append upload throws', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 4, false, 'atomic-key'), 0);
    const tpl = scene['instancedTemplates'][0]!;
    const cpu = scene['instancedTemplateCpu'][0]!;
    assert.equal(tpl.instanceCount, 4);
    const origWrite = mock.device.queue.writeBuffer.bind(mock.device.queue);
    mock.device.queue.writeBuffer = () => { throw new Error('boom-append-write'); };
    assert.throws(() => scene.addInstancedShard(mock.device, makeInstancedShard(1, 2, false, 'atomic-key'), 0), /boom-append-write/);
    assert.equal(tpl.instanceCount, 4, 'failed keyed append does not advance live instanceCount');
    assert.equal(tpl.canonicalAnchors.length, 12, 'failed keyed append does not advance template.canonicalAnchors');
    assert.equal(cpu.canonicalAnchors.length, 12, 'failed keyed append does not advance cpu.canonicalAnchors');
    assert.equal(cpu.canonicalMatrixTranslations.length, 12, 'failed keyed append does not advance cpu.canonicalMatrixTranslations');
    mock.device.queue.writeBuffer = origWrite;
  });

  it('defers destroying replaced keyed backing until GPU error scopes confirm and rebuilds from CPU on OOM rejection', async () => {
    const mock = createComputeMockDevice();
    const pendingScopes: Array<(err: { message: string } | null) => void> = [];
    const pushedFilters: string[] = [];
    (mock.device as unknown as { pushErrorScope: (f: string) => void; popErrorScope: () => Promise<{ message: string } | null> }).pushErrorScope = (f) => {
      pushedFilters.push(f);
    };
    (mock.device as unknown as { popErrorScope: () => Promise<{ message: string } | null> }).popErrorScope = () =>
      new Promise<{ message: string } | null>((resolve) => { pendingScopes.push(resolve); });
    const flushScopes = async (valErr: { message: string } | null, oomErr: { message: string } | null) => {
      const popVal = pendingScopes.shift()!;
      const popOom = pendingScopes.shift()!;
      popVal(valErr); popOom(oomErr);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };

    const scene = new Scene();
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 16, false, 'oom-key'), 0);
    await flushScopes(null, null);
    const tpl = scene['instancedTemplates'][0]!;
    const origBuf = tpl.instanceBuffer as unknown as MockBuffer;
    const origRteBuf = tpl.rteDeltas.buffer as unknown as MockBuffer;
    assert.equal(tpl.instanceCount, 16);

    // Mixed shard grows 'oom-key' and includes a plain template; device reports OOM asynchronously via error scope.
    mock.resetCounters();
    const mixedKeyed = makeInstancedShard(1, 2, false, 'oom-key');
    const mixedPlain = makeInstancedShard(1, 2, false);
    const rejectedShard = {
      templates: [...mixedKeyed.templates, ...mixedPlain.templates],
      instances: [
        ...mixedKeyed.instances.map((inst, i) => ({ ...inst, entityId: 80000 + i })),
        ...mixedPlain.instances.map((inst, i) => ({ ...inst, templateIndex: 1, entityId: 85000 + i })),
      ],
      templateKeys: ['oom-key', ''],
    } as unknown as DecodedInstancedShard;
    scene.addInstancedShard(mock.device, rejectedShard, 0);
    assert.equal(mock.getSubmits(), 1, 'mixed shard uses one shared queue.submit');
    assert.equal(origBuf.destroyed, false, 'old keyed backing stays alive while GPU error scopes are pending');
    assert.equal(origRteBuf.destroyed, false, 'old keyed RTE buffer stays alive while GPU error scopes are pending');
    const replacementBuf = tpl.instanceBuffer as unknown as MockBuffer;
    assert.notEqual(replacementBuf, origBuf);
    const plainTpl = scene.getInstancedTemplates().find((t) => t !== tpl);
    assert.ok(plainTpl, 'plain template publishes synchronously before scopes settle');
    const plainVb = plainTpl.vertexBuffer as unknown as MockBuffer;
    const plainIb = plainTpl.indexBuffer as unknown as MockBuffer;
    const plainInst = plainTpl.instanceBuffer as unknown as MockBuffer;
    const plainRte = plainTpl.rteDeltas.buffer as unknown as MockBuffer;

    await flushScopes(null, { message: 'out-of-memory allocating plain template IB' });
    assert.equal(origBuf.destroyed && origRteBuf.destroyed, true, 'retires the superseded backing after scopes settle');
    assert.equal(replacementBuf.destroyed, true, 'discards the rejected replacement backing');
    assert.equal(plainVb.destroyed && plainIb.destroyed && plainInst.destroyed && plainRte.destroyed, true);
    assert.deepEqual(scene.getInstancedTemplates(), [tpl, plainTpl]);
    assert.equal(tpl.instanceCount, 18);
    for (const id of [80000, 80001, 85000, 85001]) {
      assert.equal(scene.isInstancedEntity(id), true);
    }
    const plainWrite = mock.writes.find((w) => w.buffer === plainTpl.instanceBuffer as unknown as MockBuffer);
    assert.ok(plainWrite && plainWrite.offset === 0 && plainWrite.bytes === 2 * 88);
    const plainRecords = new DataView(plainWrite.data.buffer, plainWrite.data.byteOffset, plainWrite.data.byteLength);
    assert.deepEqual([plainRecords.getUint32(64, true), plainRecords.getUint32(152, true)], [85000, 85001]);
    assert.deepEqual([plainRecords.getFloat32(48, true), plainRecords.getFloat32(136, true)], [0, 2]);
    const upload = mock.writes.find((w) => w.buffer === tpl.instanceBuffer as unknown as MockBuffer && w.offset === 0);
    assert.ok(upload && upload.bytes >= 18 * 88, 'uploads the complete CPU prefix');
    mock.resetCounters();
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 2, false, 'oom-key'), 0);
    assert.equal(mock.getSubmits(), 0, 'later shards use the static path on this device');
    assert.equal(tpl.instanceCount, 20);
    while (pendingScopes.length > 0) await flushScopes(null, null);
    assert.ok(pushedFilters.includes('out-of-memory') && pushedFilters.includes('validation'), 'pushes both OOM and validation error scopes');
  });

  it('protects replacement RTE caches from late validation errors and cleans up anchor buffer on initial write throw', async () => {
    const mock = createComputeMockDevice();
    const scopeResolvers: Array<(err: { message: string } | null) => void> = [];
    (mock.device as unknown as { pushErrorScope: (f: string) => void; popErrorScope: () => Promise<{ message: string } | null> }).pushErrorScope = () => {};
    (mock.device as unknown as { popErrorScope: () => Promise<{ message: string } | null> }).popErrorScope = () =>
      new Promise<{ message: string } | null>((resolve) => { scopeResolvers.push(resolve); });

    const anchors = new Float64Array([5_000_000, 0, 0, 5_000_001, 0, 0]);
    const stream = createInstancedRteDeltaStream(mock.device, 2);
    const tpl = { instanceCount: 2, canonicalAnchors: anchors, rteDeltas: stream };
    uploadInstancedRteDeltas(mock.device, [tpl], [5_000_000, 0, 0]);
    const firstCache = stream.gpu;
    assert.ok(firstCache, 'first upload installs GPU RTE cache');

    // Invalidate and install a replacement cache BEFORE the first submission's error scope settles.
    invalidateInstancedRteDeltas(stream);
    uploadInstancedRteDeltas(mock.device, [tpl], [5_000_000, 0, 0]);
    const replacementCache = stream.gpu;
    assert.ok(replacementCache && replacementCache !== firstCache, 'second upload installs replacement cache');

    // First submission settles late with a validation error — must not destroy or demote the replacement cache.
    scopeResolvers.shift()!({ message: 'late validation error from first cache' });
    scopeResolvers.shift()!(null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(stream.gpu, replacementCache, 'late error does not clear replacement cache');
    assert.equal((replacementCache.anchorBuffer as unknown as MockBuffer).destroyed, false, 'late error does not destroy replacement anchor buffer');

    // Subsequent camera move still uses GPU compute on the replacement cache.
    mock.resetCounters();
    uploadInstancedRteDeltas(mock.device, [tpl], [5_000_002, 0, 0]);
    assert.equal(mock.dispatches.some((d) => d.pass === 'inst-rte-deltas-pass'), true, 'replacement cache remains GPU-eligible');
    scopeResolvers.shift()!(null);
    await Promise.resolve();

    // Initial anchorBuffer writeBuffer throw must destroy the newly allocated anchorBuffer.
    const stream2 = createInstancedRteDeltaStream(mock.device, 2);
    const tpl2 = { instanceCount: 2, canonicalAnchors: anchors, rteDeltas: stream2 };
    const origCreate = mock.device.createBuffer.bind(mock.device);
    const origWrite = mock.device.queue.writeBuffer.bind(mock.device.queue);
    const createdAnchors: MockBuffer[] = [];
    mock.device.createBuffer = (desc: GPUBufferDescriptor) => {
      const b = origCreate(desc);
      if (desc.label?.startsWith('inst-rte-anchors')) createdAnchors.push(b as unknown as MockBuffer);
      return b;
    };
    mock.device.queue.writeBuffer = ((buf: GPUBuffer, off: number, data: BufferSource) => {
      if (createdAnchors.some((a) => (a as unknown) === buf)) throw new Error('boom-anchor-write');
      origWrite(buf, off, data);
    }) as GPUQueue['writeBuffer'];
    assert.throws(() => uploadInstancedRteDeltas(mock.device, [tpl2], [5_000_000, 0, 0]), /boom-anchor-write/);
    assert.equal(createdAnchors.length, 1);
    assert.equal(createdAnchors[0]!.destroyed, true, 'destroys anchorBuffer when its initial writeBuffer throws');
    mock.device.createBuffer = origCreate;
    mock.device.queue.writeBuffer = origWrite;
  });

  it('releases replacement backing on getEncoder throw and guards CPU keyed open', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 16, false, 'enc-key'), 0);
    const tpl = scene['instancedTemplates'][0]!;
    const origBuf = tpl.instanceBuffer as unknown as MockBuffer;
    const origCreate = mock.device.createBuffer.bind(mock.device);
    const origEnc = mock.device.createCommandEncoder.bind(mock.device);
    const createdDuringGrow: MockBuffer[] = [];
    mock.device.createBuffer = (desc: GPUBufferDescriptor) => {
      const b = origCreate(desc);
      createdDuringGrow.push(b as unknown as MockBuffer);
      return b;
    };
    mock.device.createCommandEncoder = () => { throw new Error('boom-get-encoder'); };
    assert.throws(() => scene.addInstancedShard(mock.device, makeInstancedShard(1, 2, false, 'enc-key'), 0), /boom-get-encoder/);
    assert.equal(origBuf.destroyed, false, 'old keyed backing stays alive if getEncoder throws during grow');
    assert.equal(tpl.instanceBuffer as unknown, origBuf, 'old slot remains intact after getEncoder throw');
    assert.ok(createdDuringGrow.length >= 2 && createdDuringGrow.every((b) => b.destroyed), 'destroys replacement instance and RTE buffers when getEncoder throws');
    mock.device.createBuffer = origCreate;
    mock.device.createCommandEncoder = origEnc;

    // Non-compute CPU keyed open destroys vertex buffer if index upload throws.
    const cpuCreated: MockBuffer[] = [];
    let cpuCreates = 0;
    const cpuDevice = {
      limits: { maxBufferSize: 256 * 1024 * 1024 },
      createBuffer(desc: GPUBufferDescriptor) {
        cpuCreates++;
        if (cpuCreates === 2) throw new Error('boom-cpu-ib');
        const b: MockBuffer = { label: desc.label ?? '', size: desc.size, usage: desc.usage, destroyed: false, destroy() { this.destroyed = true; } };
        cpuCreated.push(b);
        return b as unknown as GPUBuffer;
      },
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;
    const cpuScene = new Scene();
    assert.throws(() => cpuScene.addInstancedShard(cpuDevice, makeInstancedShard(1, 2, false, 'cpu-key'), 0), /boom-cpu-ib/);
    assert.equal(cpuCreated.length, 1);
    assert.equal(cpuCreated[0]!.destroyed, true, 'CPU keyed open destroys vertex buffer when index upload throws');
  });

  it('rebuilds rejected keyed opens and chained growth, and ignores stale rejection after reload (#12953)', async () => {
    const mock = createComputeMockDevice();
    const pendingScopes: Array<(err: { message: string } | null) => void> = [];
    (mock.device as unknown as { pushErrorScope: (f: string) => void; popErrorScope: () => Promise<{ message: string } | null> }).pushErrorScope = () => {};
    (mock.device as unknown as { popErrorScope: () => Promise<{ message: string } | null> }).popErrorScope = () =>
      new Promise<{ message: string } | null>((resolve) => { pendingScopes.push(resolve); });
    const flushNext = async (valErr: { message: string } | null, oomErr: { message: string } | null) => {
      const popVal = pendingScopes.shift()!;
      const popOom = pendingScopes.shift()!;
      popVal(valErr); popOom(oomErr);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };

    // 2. Clearing scene while an append is pending + reloading same entityId at same templateIndex must not lose the reloaded mapping.
    const scene2 = new Scene();
    scene2.addInstancedShard(mock.device, makeInstancedShard(1, 4, false, 'reload-key'), 0);
    await flushNext(null, null);
    const appendShard = makeInstancedShard(1, 2, false, 'reload-key');
    appendShard.instances[0]!.entityId = 90001;
    appendShard.instances[1]!.entityId = 90002;
    scene2.addInstancedShard(mock.device, appendShard, 0);
    scene2.clear();
    const reloaded = makeInstancedShard(1, 6, false, 'reload-key');
    reloaded.instances[4]!.entityId = 90001;
    reloaded.instances[5]!.entityId = 90002;
    scene2.addInstancedShard(mock.device, reloaded, 0);
    await flushNext(null, { message: 'stale-append-oom' });
    await flushNext(null, null);
    assert.equal(scene2.isInstancedEntity(90001), true, 'stale append rejection after clear/reload must not delete reloaded entity');
    assert.equal(scene2.isInstancedEntity(90002), true, 'all reloaded occurrences stay mapped');

    // 3a. Chained grows (A: B0->B1, B: B1->B2 before A settles): A rejects, B confirms -> B2 got CPU prefix, never copied unconfirmed B1.
    const scene3 = new Scene();
    scene3.addInstancedShard(mock.device, makeInstancedShard(1, 16, false, 'chain-key'), 0);
    await flushNext(null, null);
    const tpl3 = scene3.getInstancedTemplates()[0]!;
    const b0 = tpl3.instanceBuffer as unknown as MockBuffer;

    mock.resetCounters();
    const shardA = makeInstancedShard(1, 2, false, 'chain-key');
    shardA.instances.forEach((inst, i) => { inst.entityId = 91000 + i; });
    scene3.addInstancedShard(mock.device, shardA, 0);
    const b1 = tpl3.instanceBuffer as unknown as MockBuffer;
    assert.equal(mock.copies.some((c) => c.src === b0 && c.dst === b1), true, 'first grow GPU-copies confirmed B0 -> B1');

    mock.resetCounters();
    const shardB = makeInstancedShard(1, 20, false, 'chain-key');
    shardB.instances.forEach((inst, i) => { inst.entityId = 92000 + i; });
    scene3.addInstancedShard(mock.device, shardB, 0);
    const b2 = tpl3.instanceBuffer as unknown as MockBuffer;
    await flushNext(null, { message: 'shard-a-oom' });
    const rebuilt = tpl3.instanceBuffer as unknown as MockBuffer;
    assert.notEqual(rebuilt, b2);
    const recoveryWrite = mock.writes.find((w) => w.buffer === rebuilt && w.offset === 0 && w.bytes >= 38 * 88);
    assert.ok(recoveryWrite);
    const records = new DataView(recoveryWrite.data.buffer, recoveryWrite.data.byteOffset, recoveryWrite.data.byteLength);
    for (let i = 0; i < 38; i++) {
      const id = i < 16 ? 1000 + i : i < 18 ? 91000 + i - 16 : 92000 + i - 18;
      const shift = i < 16 ? i : i < 18 ? i - 16 : i - 18;
      assert.equal(records.getUint32(i * 88 + 64, true), id);
      assert.equal(records.getFloat32(i * 88 + 48, true), shift * 2);
    }
    await flushNext(null, { message: 'shard-b-oom' });
    await flushNext(null, null); // the static rebuild's scopes
    assert.equal(b0.destroyed && b1.destroyed && b2.destroyed, true);
    assert.equal(rebuilt.destroyed, false);
    assert.equal(tpl3.instanceBuffer as unknown, rebuilt);
    assert.equal(tpl3.instanceCount, 38);
    assert.equal(scene3.isInstancedEntity(91000) && scene3.isInstancedEntity(92000), true);
  });

  it('rebuilds a rejected keyed open without removing its occurrences (#12953)', async () => {
    const mock = createComputeMockDevice();
    mock.device.pushErrorScope = () => {};
    let scopes = 0;
    mock.device.popErrorScope = async () => scopes++ === 0 ? { message: 'oom-open' } : null;
    let frames = 0;
    const scene1 = new Scene(() => { frames++; });
    scene1.addInstancedShard(mock.device, makeInstancedShard(1, 4, false, 'open-oom'), 0);
    const openTpl = scene1.getInstancedTemplates()[0]!;
    const oldVb = openTpl.vertexBuffer as unknown as MockBuffer;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(oldVb.destroyed, true);
    const live = openTpl.vertexBuffer as unknown as MockBuffer;
    assert.notEqual(live, oldVb);
    assert.equal(live.destroyed, false);
    const upload = mock.writes.find((write) => write.buffer === live && write.offset === 0);
    assert.ok(upload);
    const source = makeBox(1, 0, 0, 0);
    assert.equal(upload.bytes, source.positions.length / 3 * 28);
    const vertex = new Float32Array(upload.data.buffer, upload.data.byteOffset, upload.bytes / 4);
    for (let i = 0; i < source.positions.length / 3; i++) {
      assert.deepEqual(vertex.slice(i * 7, i * 7 + 3), source.positions.slice(i * 3, i * 3 + 3));
    }
    assert.equal(frames, 1);
    assert.equal(scene1.getInstancedTemplates()[0], openTpl);
    assert.equal(scene1.isInstancedEntity(1000), true);
  });

  it('takes the released-scene recovery path if a pending shard fails after CPU release (#12953)', async () => {
    const mock = createComputeMockDevice();
    mock.device.pushErrorScope = () => {};
    mock.device.popErrorScope = async () => ({ message: 'oom after release' });
    let deviceLosses = 0;
    mock.device.destroy = () => { deviceLosses++; };
    const scene = new Scene();
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 4), 0);
    const template = scene.getInstancedTemplates()[0]!;
    const vertex = template.vertexBuffer;
    scene.releaseInstancedCpuGeometry();
    mock.resetCounters();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(deviceLosses, 1);
    assert.equal(template.vertexBuffer, vertex);
    assert.equal(mock.writes.length, 0, 'released source never produces empty replacement buffers');
    assert.deepEqual(scene.prepareDeviceRecovery(), { ok: false, reason: 'cpu-geometry-released' });
  });

  it('changes only the topology payload for equivalent instanced triangles (#14388)', () => {
    const upload = (wide: boolean) => {
      const mock = createComputeMockDevice();
      const shard = makeInstancedShard(1, 32);
      const template = shard.templates[0]!;
      // Duplicate vertex zero at 256, so both index streams address the same
      // positions and normals while only one requires a two-byte index.
      const duplicate = (src: Float32Array) => {
        const result = new Float32Array(257 * 3);
        result.set(src);
        result.set(src.subarray(0, 3), 256 * 3);
        return result;
      };
      const positions = duplicate(template.positions), normals = duplicate(template.normals);
      const indices = template.indices.map(i => wide && i === 0 ? 256 : i);
      new Scene().addInstancedShard(mock.device, {
        ...shard, templates: [{ ...template, positions, normals, indices }],
      }, 0);
      const input = mock.writes.find(w => w.label === 'topo-transient-packed')!;
      const desc = mock.writes.find(w => w.label === 'topo-expand-descs')!;
      const tag = new DataView(desc.data.buffer).getUint32(0, true);
      assert.equal(tag, wide ? 0 : 0x80000000);
      const data = new DataView(input.data.buffer);
      for (const [j, index] of indices.entries()) {
        assert.equal(wide ? data.getUint16(j * 2, true) : data.getUint8(j), index);
      }
      assert.equal(input.bytes, wide ? 72 : 36);
      const other = mock.writes.filter(w => w !== input && w !== desc);
      assert.ok(other.some(w => w.label === 'inst-rec-40b'));
      return other.map(({ label, offset, data }) => ({ label, offset, data }));
    };
    assert.deepEqual(upload(false), upload(true), 'same vertices, transforms, pick IDs, colors and uniforms');
  });

  it('isolates topology inputs across independently submitted instanced shards (#12953)', () => {
    const mock = createComputeMockDevice();
    mock.device.pushErrorScope = () => {};
    mock.device.popErrorScope = async () => null;
    const scene = new Scene();
    const first = makeInstancedShard(1, 1);
    const second = makeInstancedShard(1, 1);
    second.templates[0]!.indices.reverse();
    scene.addInstancedShard(mock.device, first, 0);
    scene.addInstancedShard(mock.device, second, 0);
    const inputs = mock.writes.filter((write) => write.label === 'topo-transient-packed');
    const expansions = mock.dispatches.filter((dispatch) => dispatch.pass === 'topo-expand-pass');
    assert.equal(inputs.length, 2);
    assert.equal(expansions.length, 2);
    assert.notEqual(inputs[0]!.buffer, inputs[1]!.buffer);
    assert.equal(mock.buffers.some((buffer) => buffer.label === 'topo-dict-packed'), false);
    for (const [i, shard] of [first, second].entries()) {
      const input = inputs[i]!;
      const indices = shard.templates[0]!.indices;
      const packed = new DataView(input.data.buffer, input.data.byteOffset, input.bytes);
      assert.equal(expansions[i]!.buffers[2], input.buffer);
      assert.equal(expansions[i]!.buffers[3], scene.getInstancedTemplates()[i]!.indexBuffer);
      for (let j = 0; j < indices.length; j++) assert.equal(packed.getUint8(j), indices[j]);
    }
  });

  it('unpacks repeated template vertices before expansion without another submission', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    const shard = makeInstancedShard(1, 1);
    const template = shard.templates[0]!;
    const positions = new Float32Array([...template.positions, ...template.positions, ...template.positions]);
    const normals = new Float32Array([...template.normals, ...template.normals, ...template.normals]);
    scene.addInstancedShard(mock.device, { ...shard, templates: [{ ...template, positions, normals }] }, 0);
    const input = mock.writes.find(write => write.label === 'vert-packed-words');
    assert.ok(input && input.bytes < positions.length / 3 * 16);
    const unpack = mock.dispatches.findIndex(d => d.pass === 'vertex-unpack');
    const expand = mock.dispatches.findIndex(d => d.pass === 'inst-tpl-16b');
    assert.ok(unpack >= 0 && expand > unpack);
    assert.equal(mock.dispatches[unpack]!.buffers[1], mock.dispatches[expand]!.buffers[1]);
    assert.equal(mock.getSubmits(), 1);
  });

  it('packs supplied template normals when trailing vertices have no normals (#12953)', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    const shard = makeInstancedShard(1, 1);
    const template = shard.templates[0]!;
    const vertexCount = template.positions.length / 3;
    const normals = new Float32Array((vertexCount - 1) * 3);
    for (let i = 2; i < normals.length; i += 3) normals[i] = 1;
    scene.addInstancedShard(mock.device, { ...shard, templates: [{ ...template, normals }] }, 0);
    const input = mock.writes.find((write) => write.label === 'inst-tpl-16b');
    assert.ok(input);
    const words = new Uint32Array(input.data.buffer, input.data.byteOffset, input.bytes / 4);
    for (let i = 0; i < vertexCount - 1; i++) assert.equal(words[i * 4 + 3], 0x80008000);
    assert.equal(words[vertexCount * 4 - 1], 0xffffffff);
  });

  it('uploads a tiny single-template index array directly when expansion costs more (#12953)', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    const shard = makeInstancedShard(1, 1);
    const indices = new Uint32Array([0, 1, 2]);
    scene.addInstancedShard(mock.device, { ...shard, templates: [{ ...shard.templates[0]!, indices }] }, 0);
    const buffer = scene.getInstancedTemplates()[0]!.indexBuffer;
    const upload = mock.writes.find((write) => write.buffer === buffer as unknown as MockBuffer);
    assert.ok(upload);
    assert.equal(upload.offset, 0);
    assert.deepEqual(upload.data, new Uint8Array(indices.buffer));
    assert.equal(mock.dispatches.some((dispatch) => dispatch.pass === 'topo-expand-pass'), false);
  });
});
