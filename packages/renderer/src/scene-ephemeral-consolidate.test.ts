/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #15080: replaying released geometry across many slices
 * must consolidate fragments by bucket on the GPU instead of leaving one batch
 * per slice per bucket (which caused ~4x draw-call inflation after Exploded).
 *
 * Imports only pre-existing origin/main modules for revert-oracle validity.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import { replayReleasedGeometry } from './released-geometry-replay-lazy.js';
import { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import { MESH_UNIFORM_BYTES } from './mesh-rte-uniforms.js';
import type { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUMapMode ??= { READ: 1, WRITE: 2 };
(globalThis as Record<string, unknown>).GPUTextureUsage ??= { COPY_SRC: 4, COPY_DST: 8, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

interface MockBuffer {
  id: number;
  label?: string;
  size: number;
  usage: number;
  destroyed: boolean;
  data: Uint8Array;
  destroy(): void;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
}

interface CopyOp {
  src: MockBuffer;
  srcOffset: number;
  dst: MockBuffer;
  dstOffset: number;
  size: number;
}

interface RebaseDispatch {
  paramsOffset: number;
  paramsBuf: MockBuffer;
  srcBuf: MockBuffer;
  dstBuf: MockBuffer;
}

interface HarnessOptions {
  compute?: boolean;
  maxBufferSize?: number;
  maxStorageBufferBindingSize?: number;
  failOnBufferCreate?: (callIndex: number, desc: { size: number; usage?: number; label?: string }) => boolean;
}

function makeHarness(options: HarnessOptions = {}) {
  const compute = options.compute ?? true;
  const maxBufferSize = options.maxBufferSize ?? 256 * 1024 * 1024;
  const maxStorageBufferBindingSize = options.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  let nextBufId = 1;
  let createCalls = 0;
  const buffers: MockBuffer[] = [];
  const copies: CopyOp[] = [];
  const dispatches: RebaseDispatch[] = [];
  let submits = 0;

  const queue = {
    writeBuffer(buf: MockBuffer, offset: number, data: ArrayBufferView | ArrayBuffer, dataOffset = 0, size?: number) {
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? (data.byteLength - dataOffset))
        : new Uint8Array(data, dataOffset, size ?? (data.byteLength - dataOffset));
      buf.data.set(bytes, offset);
    },
    writeTexture() { /* no-op */ },
    copyExternalImageToTexture() { /* no-op */ },
    submit() { submits++; },
    onSubmittedWorkDone: () => Promise.resolve(),
  };

  const lost = new Promise<void>(() => { /* never lost */ });
  const device = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      if (!compute && (prop === 'createComputePipeline' || prop === 'createShaderModule')) return undefined;
      switch (prop) {
        case 'lost': return lost;
        case 'limits': return {
          maxTextureDimension2D: 8192,
          maxBufferSize,
          maxStorageBufferBindingSize,
          minUniformBufferOffsetAlignment: 256,
        };
        case 'queue': return queue;
        case 'popErrorScope': return () => Promise.resolve(null);
        case 'createCommandEncoder': return () => {
          const pendingCopies: CopyOp[] = [];
          const pendingDispatches: RebaseDispatch[] = [];
          return {
            copyBufferToBuffer(src: MockBuffer, srcOffset: number, dst: MockBuffer, dstOffset: number, size: number) {
              pendingCopies.push({ src, srcOffset, dst, dstOffset, size });
            },
            beginRenderPass: () => new Proxy({}, { get: () => () => undefined }),
            beginComputePass: () => {
              let boundEntries: Array<{ binding: number; resource: { buffer: MockBuffer } }> = [];
              let dynamicOffsets: number[] = [];
              return {
                setPipeline() { /* no-op */ },
                setBindGroup(_slot: number, bg: { entries?: Array<{ binding: number; resource: { buffer: MockBuffer } }> }, offsets?: number[]) {
                  boundEntries = bg.entries ?? [];
                  dynamicOffsets = offsets ?? [0];
                },
                dispatchWorkgroups() {
                  const p = boundEntries.find((e) => e.binding === 0)?.resource.buffer;
                  const s = boundEntries.find((e) => e.binding === 1)?.resource.buffer;
                  const d = boundEntries.find((e) => e.binding === 2)?.resource.buffer;
                  if (p && s && d) {
                    pendingDispatches.push({ paramsOffset: dynamicOffsets[0] ?? 0, paramsBuf: p, srcBuf: s, dstBuf: d });
                  }
                },
                end() { /* no-op */ },
              };
            },
            finish() {
              for (const op of pendingCopies) {
                op.dst.data.set(op.src.data.subarray(op.srcOffset, op.srcOffset + op.size), op.dstOffset);
                copies.push(op);
              }
              for (const disp of pendingDispatches) {
                const words = new Uint32Array(disp.paramsBuf.data.buffer, disp.paramsBuf.data.byteOffset + disp.paramsOffset, 4);
                const dstOffset = words[0]!;
                const count = words[1]!;
                const baseVertex = words[2]!;
                const srcU32 = new Uint32Array(disp.srcBuf.data.buffer, disp.srcBuf.data.byteOffset, Math.floor(disp.srcBuf.size / 4));
                const dstU32 = new Uint32Array(disp.dstBuf.data.buffer, disp.dstBuf.data.byteOffset, Math.floor(disp.dstBuf.size / 4));
                for (let i = 0; i < count; i++) dstU32[dstOffset + i] = srcU32[i]! + baseVertex;
                dispatches.push(disp);
              }
              return {};
            },
          };
        };
        case 'createBuffer': return (desc: { size: number; usage?: number; label?: string }) => {
          createCalls++;
          if (options.failOnBufferCreate?.(createCalls, desc)) {
            throw new Error(`simulated createBuffer failure #${createCalls}`);
          }
          const buf: MockBuffer = {
            id: nextBufId++,
            label: desc.label,
            size: desc.size,
            usage: desc.usage ?? 0,
            destroyed: false,
            data: new Uint8Array(Math.max(4, desc.size)),
            destroy() { buf.destroyed = true; },
            getMappedRange: () => buf.data.buffer,
            unmap() { /* no-op */ },
          };
          buffers.push(buf);
          return buf;
        };
        case 'createBindGroup': return (desc: { entries?: Array<{ binding: number; resource: { buffer: MockBuffer } }> }) => ({
          entries: desc.entries ?? [],
        });
        case 'createBindGroupLayout': return () => ({});
        case 'createPipelineLayout': return () => ({});
        case 'createTexture': return (desc: { size: { width: number; height: number } }) => ({
          width: desc.size.width,
          height: desc.size.height,
          createView: () => ({}),
          destroy() { /* no-op */ },
        });
        case 'createSampler': return () => ({});
        case 'createShaderModule': return () => ({});
        case 'createRenderPipelineAsync': return () => Promise.resolve({ getBindGroupLayout: () => ({}) });
        case 'createComputePipeline':
        case 'createRenderPipeline': return () => ({ getBindGroupLayout: () => ({}) });
        default: return () => undefined;
      }
    },
  });

  const canvas = {
    width: 256,
    height: 256,
    getBoundingClientRect: () => ({ width: 256, height: 256 }),
  } as unknown as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  const wrapper = renderer['device'] as unknown as Record<string, unknown>;
  wrapper['device'] = device;
  wrapper['context'] = { configure() { /* no-op */ }, getCurrentTexture: () => ({ createView: () => ({}) }) };
  wrapper['canvas'] = canvas;
  wrapper['contextConfigured'] = true;
  wrapper['lastWidth'] = 256;
  wrapper['lastHeight'] = 256;

  const visibility = new OpaqueVisibilityPass(device as unknown as GPUDevice, 1);
  const pipelineMock = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      switch (prop) {
        case 'visibility': return visibility;
        case 'needsResize': return () => false;
        case 'getSampleCount': return () => 1;
        case 'getMultisampleTextureView': return () => null;
        case 'getUniformBufferSize': return () => MESH_UNIFORM_BYTES;
        case 'getPipeline': return () => ({ label: 'default', getBindGroupLayout: () => ({}) });
        case 'opaquePipeline': return () => ({ label: 'opaque' });
        case 'getTransparentPipeline': return () => ({ label: 'transparent' });
        case 'getQuantizedPipelineVariant':
        case 'getGhostPipeline':
        case 'getSelectionPipeline':
        case 'getTexturedSelectionPipeline':
        case 'getBatchSelectionPipeline': return () => null;
        default: return () => ({});
      }
    },
  });
  Reflect.set(renderer, 'pipeline', pipelineMock);

  return {
    renderer,
    scene: renderer['scene'] as Scene,
    device: device as unknown as GPUDevice,
    pipeline: renderer.getPipeline()!,
    buffers,
    copies,
    dispatches,
    get submits() { return submits; },
    adapter: {
      getScene: () => renderer.getScene(),
      getGPUDevice: () => device as unknown as GPUDevice,
      getPipeline: () => renderer.getPipeline()!,
      requestRender: () => renderer.requestRender(),
    },
  };
}

function triangleMesh(
  expressId: number,
  color: [number, number, number, number],
  offset: [number, number, number] = [0, 0, 0],
  extra: Partial<MeshData> = {},
): MeshData {
  const [ox, oy, oz] = offset;
  return {
    expressId,
    positions: new Float32Array([
      ox, oy, oz,
      ox + 1, oy, oz,
      ox, oy + 1, oz,
    ]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color,
    ...extra,
  };
}

async function* asBatches(slices: readonly MeshData[][]): AsyncIterable<readonly MeshData[]> {
  for (const slice of slices) yield slice;
}

const PALETTE: readonly [number, number, number, number][] = [
  [0.8, 0.2, 0.2, 1],
  [0.2, 0.8, 0.2, 1],
  [0.2, 0.2, 0.8, 1],
  [0.8, 0.8, 0.2, 1],
];

function makeMultiSliceModel(sliceCount: number, meshesPerSlice: number, yShift = 0): MeshData[][] {
  const slices: MeshData[][] = [];
  let id = 1;
  for (let s = 0; s < sliceCount; s++) {
    const slice: MeshData[] = [];
    for (let m = 0; m < meshesPerSlice; m++) {
      const color = PALETTE[m % PALETTE.length]!;
      // Two spatial cells (x=1 vs x=40 with cellSize=32) for every colour.
      const x = (Math.floor(m / PALETTE.length) % 2 === 0 ? 1 : 40) + (s % 4) * 0.25;
      slice.push(triangleMesh(id++, color, [x, yShift + (m % 3) * 0.5, s * 0.25]));
    }
    slices.push(slice);
  }
  return slices;
}

describe('Ephemeral streaming replay consolidates fragments into bucket batches (#15080)', () => {
  it('produces the same batch count and rebased GPU indices as a normal finalized load across many slices', async () => {
    const slices = makeMultiSliceModel(12, 8); // 96 meshes across 12 slices, 4 colours, 2 spatial cells (8 buckets)

    // Reference: ordinary retained streaming + finalizeStreamingAsync.
    const normal = makeHarness();
    normal.scene.setSpatialChunking({ cellSize: 32 });
    for (const slice of slices) {
      normal.scene.appendToBatches([...slice], normal.device, normal.pipeline, true);
    }
    await normal.scene.finalizeStreamingAsync(normal.device, normal.pipeline);
    const expectedBatches = normal.scene.getBatchedMeshes().length;
    const expectedIndices = normal.scene.getBatchedMeshes().reduce((sum, b) => sum + b.indexCount, 0);
    assert.equal(expectedBatches, 8, '4 colours across 2 spatial cells = 8 buckets');

    // Released replay of the exact same 12 slices: must consolidate to expectedBatches, not 12 * 8 = 96.
    const replayed = makeHarness();
    replayed.scene.setSpatialChunking({ cellSize: 32 });
    const result = await replayReleasedGeometry(replayed.adapter, asBatches(slices));

    assert.deepEqual(result, { status: 'complete', batches: 12, meshes: 96 });
    assert.equal(replayed.scene.isGeometryDataReleased(), true);
    const batches = replayed.scene.getBatchedMeshes();
    assert.equal(
      batches.length,
      expectedBatches,
      `expected ${expectedBatches} consolidated batches matching normal load, got ${batches.length}`,
    );
    assert.equal(
      batches.reduce((sum, b) => sum + b.indexCount, 0),
      expectedIndices,
      'consolidated batches must preserve every triangle',
    );
    assert.ok(replayed.copies.length > 0, 'vertex/index buffers should be assembled via GPU copies');
    assert.ok(replayed.dispatches.length > 0, 'subsequent fragment runs should be rebased via GPU compute');

    // Verify exact rebased index contents for each consolidated batch: 12 triangles -> indices 0..35.
    for (const batch of batches) {
      assert.equal(batch.expressIds.length, 12);
      const ib = batch.indexBuffer as unknown as MockBuffer;
      assert.equal(ib.destroyed, false);
      const indices = new Uint32Array(ib.data.buffer, ib.data.byteOffset, batch.indexCount);
      for (let i = 0; i < batch.indexCount; i++) {
        assert.equal(indices[i], i, `rebased index ${i} in batch ${batch.colorKey}`);
      }
      assert.ok(batch.bounds !== undefined, 'consolidated batch must preserve unioned world bounds');
    }

    // All entity bounds and zero retained CPU geometry.
    for (let id = 1; id <= 96; id++) {
      assert.ok(replayed.scene.getEntityBoundingBox(id) !== null, `missing bounds for entity ${id}`);
    }
    let cpuBytes = 0;
    replayed.scene.visitCpuGeometry((_owner, array) => { cpuBytes += array.byteLength; });
    assert.equal(cpuBytes, 0, 'released replay must retain zero CPU geometry bytes');
  });

  it('stays consolidated across repeated Exploded on/off replays and releases retired fragment buffers', async () => {
    const h = makeHarness();
    const explodedSlices = makeMultiSliceModel(8, 4, 10);
    const r1 = await replayReleasedGeometry(h.adapter, asBatches(explodedSlices));
    assert.equal(r1.status, 'complete');
    assert.equal(h.scene.getBatchedMeshes().length, 4);

    // Every buffer still live in batchedMeshes must be undestroyed; retired fragment buffers must be destroyed.
    const liveBufs = new Set<MockBuffer>();
    for (const b of h.scene.getBatchedMeshes()) {
      liveBufs.add(b.vertexBuffer as unknown as MockBuffer);
      liveBufs.add(b.indexBuffer as unknown as MockBuffer);
    }
    for (const b of liveBufs) assert.equal(b.destroyed, false);
    const retiredVertexOrIndex = h.buffers.filter(
      (b) => !liveBufs.has(b) && ((b.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0),
    );
    assert.ok(retiredVertexOrIndex.length >= 28 * 2, 'retired fragments must be destroyed');
    for (const b of retiredVertexOrIndex) assert.equal(b.destroyed, true);

    // Switch Exploded back off: clear flat geometry and replay again.
    h.scene.clearFlatGeometry();
    const backSlices = makeMultiSliceModel(8, 4, 0);
    const r2 = await replayReleasedGeometry(h.adapter, asBatches(backSlices));
    assert.equal(r2.status, 'complete');
    assert.equal(h.scene.getBatchedMeshes().length, 4);
  });

  it('preserves quantized encoding, laneIds, finish, modelIndices, arenaCopySource, and non-ephemeral batches', async () => {
    const h = makeHarness();
    h.scene.setQuantizedBatches(true);
    h.scene.setDrawStreamArena(true);

    // Existing resident batch (not part of the ephemeral replay) must survive untouched.
    h.scene.appendToBatches([triangleMesh(999, [0.9, 0.9, 0.9, 1], [0, 0, 0], { modelIndex: 2 })], h.device, h.pipeline, false);
    const preexisting = h.scene.getBatchedMeshes()[0]!;

    const slices: MeshData[][] = [
      [triangleMesh(1, PALETTE[0]!, [0, 0, 0], { modelIndex: 0, material: { metallic: 0.5, roughness: 0.4 }, entityIds: new Uint32Array([1, 101, 102]) })],
      [triangleMesh(2, PALETTE[0]!, [2, 0, 0], { modelIndex: 0, material: { metallic: 0.5, roughness: 0.4 }, entityIds: new Uint32Array([2, 102, 103]) })],
      [triangleMesh(3, PALETTE[0]!, [4, 0, 0], { modelIndex: 0, material: { metallic: 0.5, roughness: 0.4 } })],
    ];
    const result = await replayReleasedGeometry(h.adapter, asBatches(slices));
    assert.equal(result.status, 'complete');

    const batches = h.scene.getBatchedMeshes();
    assert.equal(batches.length, 2, 'preexisting batch + 1 consolidated quantized batch');
    assert.equal(batches[0], preexisting);
    const merged = batches[1]!;
    assert.ok(merged.quantized !== undefined, 'quantized fragments sharing a lattice must consolidate as quantized');
    assert.deepEqual(merged.expressIds, [1, 2, 3]);
    assert.deepEqual(merged.modelIndices, [0, 0, 0]);
    assert.deepEqual(merged.laneIds, [101, 102, 103]);
    assert.deepEqual(merged.finish, { metallic: 0.5, roughness: 0.4 });
    assert.equal((merged.vertexBuffer.usage & GPUBufferUsage.COPY_SRC) !== 0, true, 'arenaCopySource preserved on vertexBuffer');
    assert.equal((merged.indexBuffer.usage & GPUBufferUsage.COPY_SRC) !== 0, true, 'arenaCopySource preserved on indexBuffer');
    assert.ok(merged.bounds && merged.bounds.min[0] <= 0 && merged.bounds.max[0] >= 5);
  });

  it('rolls back consolidated batches when superseded during async finalize', async () => {
    const h = makeHarness();
    let current = true;
    const realFinalize = h.scene.finalizeStreamingAsync.bind(h.scene);
    h.scene.finalizeStreamingAsync = async (device, pipeline, budgetMs, trace) => {
      await realFinalize(device, pipeline, budgetMs, trace);
      // Supersede right before replayOwnPass finishes awaiting finalize.
      current = false;
    };

    const result = await replayReleasedGeometry(h.adapter, asBatches(makeMultiSliceModel(4, 2)), { isCurrent: () => current });
    assert.equal(result.status, 'superseded');
    assert.equal(h.scene.getBatchedMeshes().length, 0, 'superseded replay must destroy consolidated batches too');
    for (const b of h.buffers) {
      if ((b.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0) {
        assert.equal(b.destroyed, true, `buffer #${b.id} must be destroyed on rollback`);
      }
    }
  });

  it('rolls back cleanly without leaking buffers if GPU allocation throws during consolidation', async () => {
    let failNextConsolidate = false;
    let consolidatedIndexCreates = 0;
    const h = makeHarness({
      failOnBufferCreate: (_n, desc) => {
        if (!failNextConsolidate) return false;
        // Let group 0 allocate its vertex, index, transient param, and uniform buffers; fail on group 1's index buffer.
        if (((desc.usage ?? 0) & GPUBufferUsage.INDEX) !== 0) {
          consolidatedIndexCreates++;
          if (consolidatedIndexCreates === 2) return true;
        }
        return false;
      },
    });
    const slices = makeMultiSliceModel(4, 2);
    async function* armFailureBeforeFinalize(): AsyncIterable<readonly MeshData[]> {
      for (const slice of slices) yield slice;
      failNextConsolidate = true;
    }

    await assert.rejects(
      replayReleasedGeometry(h.adapter, armFailureBeforeFinalize()),
      /simulated createBuffer failure/,
    );
    assert.equal(consolidatedIndexCreates, 2);
    assert.equal(h.scene.getBatchedMeshes().length, 0);
    assert.equal(h.scene.isEphemeralStreaming(), false);
    for (const b of h.buffers) {
      if ((b.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0 || b.label === 'index-rebase-params') {
        assert.equal(b.destroyed, true, `buffer #${b.id} (${b.label ?? 'unnamed'}) must not leak when consolidation throws`);
      }
    }
  });

  it('splits consolidated chunks cleanly when index bytes hit maxStorageBufferBindingSize', async () => {
    // 3 indices per triangle = 12 bytes; maxStorage = 32 bytes fits at most 2 triangles (24 bytes) per consolidated batch.
    const h = makeHarness({ maxStorageBufferBindingSize: 32 });
    const slices: MeshData[][] = [
      [triangleMesh(1, PALETTE[0]!, [0, 0, 0])],
      [triangleMesh(2, PALETTE[0]!, [1, 0, 0])],
      [triangleMesh(3, PALETTE[0]!, [2, 0, 0])],
      [triangleMesh(4, PALETTE[0]!, [3, 0, 0])],
    ];
    const result = await replayReleasedGeometry(h.adapter, asBatches(slices));
    assert.deepEqual(result, { status: 'complete', batches: 4, meshes: 4 });
    const batches = h.scene.getBatchedMeshes();
    assert.equal(batches.length, 2, '4 fragments of 12 B indices under 32 B storage cap must split into 2 batches of 2');
    assert.deepEqual(batches.map((b) => b.indexCount), [6, 6]);
    for (const batch of batches) {
      const ib = batch.indexBuffer as unknown as MockBuffer;
      const indices = new Uint32Array(ib.data.buffer, ib.data.byteOffset, batch.indexCount);
      assert.deepEqual(Array.from(indices), [0, 1, 2, 3, 4, 5]);
    }
  });

  it('falls back gracefully without throwing when the device lacks GPU compute', async () => {
    const h = makeHarness({ compute: false });
    const slices = makeMultiSliceModel(4, 2);
    const result = await replayReleasedGeometry(h.adapter, asBatches(slices));
    assert.deepEqual(result, { status: 'complete', batches: 4, meshes: 8 });
    assert.equal(h.scene.isGeometryDataReleased(), true);
    assert.equal(h.scene.getBatchedMeshes().reduce((sum, b) => sum + b.indexCount, 0), 8 * 3);
  });
});
