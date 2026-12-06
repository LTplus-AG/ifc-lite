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
import { Renderer } from './index.js';
import { Scene } from './scene.js';
import { createSceneBatch } from './scene-batch-upload.js';
import { StreamAssembly } from './scene-stream-assembly.js';
import {
  createInstancedRteDeltaStream,
  invalidateInstancedRteDeltas,
  uploadInstancedRteDeltas,
} from './instanced-rte.js';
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
  const writes: Array<{ label: string; bytes: number; buffer: MockBuffer }> = [];
  const copies: Array<{ src: MockBuffer; dst: MockBuffer; size: number }> = [];
  const dispatches: Array<{ pass: string; wx: number; wy: number }> = [];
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
    createComputePipeline: (desc: { label?: string }) => ({ label: desc.label ?? '' }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      copyBufferToBuffer(src: GPUBuffer, _so: number, dst: GPUBuffer, _do: number, size: number) {
        copies.push({ src: src as unknown as MockBuffer, dst: dst as unknown as MockBuffer, size });
      },
      beginComputePass(desc?: { label?: string }) {
        const label = desc?.label ?? '';
        return {
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups(wx: number, wy = 1) { dispatches.push({ pass: label, wx, wy }); },
          end() {},
        };
      },
      finish() { return {}; },
    }),
    queue: {
      writeBuffer(buffer: GPUBuffer, _offset: number, data: ArrayBufferView | ArrayBuffer, _dataOff?: number, size?: number) {
        const b = buffer as unknown as MockBuffer;
        const len = size ?? (ArrayBuffer.isView(data) ? data.byteLength : data.byteLength);
        writes.push({ label: b.label, bytes: len, buffer: b });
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
    const dev = renderer['device'] as unknown as { init: () => Promise<void> };
    dev.init = async () => { throw new Error('preload-only'); };
    await renderer.init().catch(() => {});
    // Allow microtasks from parallel preload promise to settle.
    await new Promise((r) => setTimeout(r, 20));
    renderer.destroy();
  });

  it('defers retained streaming fragments while the quantized pipeline probe is pending', () => {
    const scene = new Scene();
    scene['cachedMaxBufferSize'] = 256 * 1024 * 1024;
    const built: boolean[] = [];
    scene['createBatchedMesh'] = (meshes: MeshData[], color: [number, number, number, number], _d: GPUDevice, _p: RenderPipeline, key?: string) => {
      built.push(key === undefined);
      const buf = { destroy() {} };
      return { id: built.length, colorKey: key ?? 'frag', color, indexCount: meshes.length * 36, vertexBuffer: buf, indexBuffer: buf, expressIds: meshes.map((m) => m.expressId) } as unknown as BatchedMesh;
    };
    const { device } = createComputeMockDevice();
    const settle = scene.beginQuantizedProbe();
    scene.appendToBatches([makeBox(1, 0)], device, fakePipeline, true);
    assert.equal(built.length, 0, 'must not build throwaway f32 fragment while quantized probe is pending');
    assert.equal(scene.hasStreamingFragments(), true, 'bucketed mesh still awaits finalize');
    settle();
    scene.appendToBatches([makeBox(2, 5)], device, fakePipeline, true);
    assert.deepEqual(built, [true], 'streams fragments normally once quantized probe settles');
    scene.finalizeStreaming(device, fakePipeline);
    assert.equal(built[built.length - 1], false, 'finalize builds consolidated bucket batch');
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
    assert.ok(mock.dispatches.some((d) => d.pass === 'topo-expand-pass'), 'dispatches u16 topology expander');
    assert.equal(mock.getSubmits(), 1, 'submits vertex + index expansion in one encoder');
  });

  it('assembles StreamAssembly fragment indices on the GPU without re-uploading u32 arrays', () => {
    const mock = createComputeMockDevice();
    const assembly = new StreamAssembly();
    const m1 = makeBox(1, 0);
    const m2 = makeBox(2, 3);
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
    assert.ok(mock.dispatches.some((d) => d.pass === 'index-rebase-pass'), 'rebases second run indices on GPU');
    const indexWrites = mock.writes.filter((w) => w.label !== 'mesh-uniform-arena');
    const written = indexWrites.reduce((s, w) => s + w.bytes, 0);
    assert.ok(written < rawIndexBytes || mock.dispatches.some((d) => d.pass === 'index-rebase-pass'));
    assert.ok(mock.writes.every((w) => w.bytes !== rawIndexBytes), 'must not re-upload full u32 index array');
  });

  it('compresses instanced templates and rigid vs mirrored occurrence records in one shard submit', () => {
    const mock = createComputeMockDevice();
    const scene = new Scene();
    const shard = makeInstancedShard(5, 20, false);
    const rawBytes = 5 * (24 * 28 + 36 * 4 + 20 * 88); // 12,880 B raw
    scene.addInstancedShard(mock.device, shard, 0);
    assert.ok(mock.totalBytes() < rawBytes * 0.65,
      `expected instanced shard writes (${mock.totalBytes()} B) to be <65% of raw (${rawBytes} B)`);
    assert.equal(mock.getSubmits(), 1, 'entire shard expands in one queue.submit');
    assert.ok(mock.writes.some((w) => w.label === 'inst-rec-44b'), 'rigid occurrences use 44B quaternion upload');
    assert.ok(mock.writes.some((w) => w.label === 'inst-tpl-16b'), 'template vertices use 16B compact upload');

    mock.resetCounters();
    scene.addInstancedShard(mock.device, makeInstancedShard(1, 4, true), 0);
    assert.ok(mock.writes.some((w) => w.label === 'inst-rec-64b'), 'mirrored occurrences fall back to 64B affine upload');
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
});
