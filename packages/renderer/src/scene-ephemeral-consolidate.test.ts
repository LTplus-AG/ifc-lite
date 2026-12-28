/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #15080: replaying released geometry across many slices
 * must consolidate compatible fragments per bucket on the GPU in bounded-VRAM
 * waves instead of leaving one fragment per slice per bucket.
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
import { batchEntityIdAnchor } from './entity-color-table.js';
import { canFilterOnGpu, classifyBatch } from './batch-visibility.js';
import type { BatchedMesh } from './types.js';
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
  data: Uint8Array<ArrayBuffer>;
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
  onPopErrorScope?: (kind: string, popIndex: number) => Promise<GPUError | null>;
}

function makeHarness(options: HarnessOptions = {}) {
  const compute = options.compute ?? true;
  const maxBufferSize = options.maxBufferSize ?? 256 * 1024 * 1024;
  const maxStorageBufferBindingSize = options.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  let nextBufId = 1;
  let createCalls = 0;
  let popCalls = 0;
  let liveGeomBytes = 0;
  let peakGeomBytes = 0;
  const scopeStack: string[] = [];
  const buffers: MockBuffer[] = [];
  const copies: CopyOp[] = [];
  const dispatches: RebaseDispatch[] = [];
  let submits = 0;

  const isGeomBuf = (usage: number) => ((usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0);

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
        case 'pushErrorScope': return (kind: string) => { scopeStack.push(kind); };
        case 'popErrorScope': return () => {
          const kind = scopeStack.pop() ?? 'unknown';
          popCalls++;
          return options.onPopErrorScope ? options.onPopErrorScope(kind, popCalls) : Promise.resolve(null);
        };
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
          const usage = desc.usage ?? 0;
          const size = Math.max(4, desc.size);
          if (isGeomBuf(usage)) {
            liveGeomBytes += size;
            if (liveGeomBytes > peakGeomBytes) peakGeomBytes = liveGeomBytes;
          }
          const buf: MockBuffer = {
            id: nextBufId++,
            label: desc.label,
            size: desc.size,
            usage,
            destroyed: false,
            data: new Uint8Array(size),
            destroy() {
              if (!buf.destroyed && isGeomBuf(usage)) liveGeomBytes -= size;
              buf.destroyed = true;
            },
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
    get liveGeomBytes() { return liveGeomBytes; },
    get peakGeomBytes() { return peakGeomBytes; },
    get unmatchedScopes() { return scopeStack.length; },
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
  it('matches normal finalized batch count, decodes exact vertices/indices, and supports hide and pick', async () => {
    const slices = makeMultiSliceModel(12, 8); // 96 meshes across 12 slices, 4 colours x 2 spatial cells = 8 buckets

    const normal = makeHarness();
    normal.scene.setSpatialChunking({ cellSize: 32 });
    for (const slice of slices) normal.scene.appendToBatches([...slice], normal.device, normal.pipeline, true);
    await normal.scene.finalizeStreamingAsync(normal.device, normal.pipeline);
    const expectedBatches = normal.scene.getBatchedMeshes().length;
    const expectedIndices = normal.scene.getBatchedMeshes().reduce((sum, b) => sum + b.indexCount, 0);
    assert.equal(expectedBatches, 8);

    const replayed = makeHarness();
    replayed.scene.setSpatialChunking({ cellSize: 32 });
    const result = await replayReleasedGeometry(replayed.adapter, asBatches(slices));

    assert.deepEqual(result, { status: 'complete', batches: 12, meshes: 96 });
    assert.equal(replayed.scene.isGeometryDataReleased(), true);
    assert.equal(replayed.unmatchedScopes, 0);
    const batches = replayed.scene.getBatchedMeshes();
    assert.equal(batches.length, expectedBatches, `expected ${expectedBatches} batches, got ${batches.length}`);
    assert.equal(batches.reduce((sum, b) => sum + b.indexCount, 0), expectedIndices);
    assert.ok(replayed.copies.length > 0 && replayed.dispatches.length > 0);

    // Verify decoded f32 vertex positions, entity-id lanes, and rebased u32 indices.
    const meshById = new Map(slices.flat().map((m) => [m.expressId, m]));
    for (const batch of batches) {
      assert.equal(batch.expressIds.length, 12);
      assert.ok(batchEntityIdAnchor(batch) !== null, 'consolidated batch must have a valid entity-id anchor');
      const vb = batch.vertexBuffer as unknown as MockBuffer;
      const ib = batch.indexBuffer as unknown as MockBuffer;
      assert.equal(vb.destroyed, false);
      assert.equal(ib.destroyed, false);
      const floats = new Float32Array(vb.data.buffer, vb.data.byteOffset, batch.expressIds.length * 3 * 7);
      const u32s = new Uint32Array(vb.data.buffer, vb.data.byteOffset, batch.expressIds.length * 3 * 7);
      const origin = batch.origin!;
      for (let m = 0; m < batch.expressIds.length; m++) {
        const id = batch.expressIds[m]!;
        const mesh = meshById.get(id)!;
        const baseFloat = m * 3 * 7;
        assert.ok(Math.abs((floats[baseFloat]! + origin[0]) - mesh.positions[0]!) < 1e-4, `vertex X for entity ${id}`);
        assert.ok(Math.abs((floats[baseFloat + 1]! + origin[1]) - mesh.positions[1]!) < 1e-4, `vertex Y for entity ${id}`);
        assert.ok(Math.abs((floats[baseFloat + 2]! + origin[2]) - mesh.positions[2]!) < 1e-4, `vertex Z for entity ${id}`);
        assert.equal(u32s[baseFloat + 6]! & 0x00ffffff, id & 0x00ffffff, `entity-id lane for entity ${id}`);
      }
      const indices = new Uint32Array(ib.data.buffer, ib.data.byteOffset, batch.indexCount);
      for (let i = 0; i < batch.indexCount; i++) assert.equal(indices[i], i);
      assert.ok(batch.bounds !== undefined);
    }

    // Real hide classification, GPU visibility filter eligibility, and raycast picking on the consolidated released scene.
    const targetBatch = batches[0]!;
    const hiddenId = targetBatch.expressIds[0]!;
    const cls = classifyBatch(targetBatch, new Set([hiddenId]), null);
    assert.equal(typeof cls, 'object', 'hiding one entity in a consolidated batch must classify as partial');
    assert.ok(cls !== 'all' && cls !== 'none' && cls.visibleIds.size === 11);
    assert.equal(canFilterOnGpu(targetBatch, true), true, 'consolidated batch must pass GPU hide filtering');

    const pickedMesh = meshById.get(hiddenId)!;
    const hit = replayed.scene.raycast(
      { x: pickedMesh.positions[0]! + 0.25, y: pickedMesh.positions[1]! + 0.25, z: pickedMesh.positions[2]! + 5 },
      { x: 0, y: 0, z: -1 },
    );
    assert.ok(hit !== null, 'released raycast should hit consolidated replayed entity bounds');

    // Zero retained CPU geometry.
    let cpuBytes = 0;
    replayed.scene.visitCpuGeometry((_owner, array) => { cpuBytes += array.byteLength; });
    assert.equal(cpuBytes, 0);
  });

  it('stays consolidated across repeated Exploded on/off replays and frees retired fragments', async () => {
    const h = makeHarness();
    const r1 = await replayReleasedGeometry(h.adapter, asBatches(makeMultiSliceModel(8, 4, 10)));
    assert.equal(r1.status, 'complete');
    assert.equal(h.scene.getBatchedMeshes().length, 4);

    const liveBufs = new Set<MockBuffer>();
    for (const b of h.scene.getBatchedMeshes()) {
      liveBufs.add(b.vertexBuffer as unknown as MockBuffer);
      liveBufs.add(b.indexBuffer as unknown as MockBuffer);
    }
    for (const b of liveBufs) assert.equal(b.destroyed, false);
    const retired = h.buffers.filter((b) => !liveBufs.has(b) && ((b.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0));
    assert.ok(retired.length >= 28 * 2);
    for (const b of retired) assert.equal(b.destroyed, true);

    h.scene.clearFlatGeometry();
    const r2 = await replayReleasedGeometry(h.adapter, asBatches(makeMultiSliceModel(8, 4, 0)));
    assert.equal(r2.status, 'complete');
    assert.equal(h.scene.getBatchedMeshes().length, 4);
  });

  it('preserves quantized encoding, laneIds, finish, arenaCopySource, and separates incompatible models/frames', async () => {
    const h = makeHarness();
    h.scene.setQuantizedBatches(true);
    h.scene.setDrawStreamArena(true);

    // Preexisting resident batch must survive untouched.
    h.scene.appendToBatches([triangleMesh(999, [0.9, 0.9, 0.9, 1], [0, 0, 0], { modelIndex: 2 })], h.device, h.pipeline, false);
    const preexisting = h.scene.getBatchedMeshes()[0]!;

    const smallFarMesh = (expressId: number, xOffset: number): MeshData => ({
      expressId,
      modelIndex: 0,
      origin: [500_000, 0, 0],
      positions: new Float32Array([xOffset, 0, 0, xOffset + 0.01, 0, 0, xOffset, 0.01, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      color: PALETTE[0]!,
      material: { metallic: 0.5, roughness: 0.4 },
    });

    const slices: MeshData[][] = [
      [
        triangleMesh(1, PALETTE[0]!, [0, 0, 0], { modelIndex: 0, material: { metallic: 0.5, roughness: 0.4 }, entityIds: new Uint32Array([1, 101, 102]) }),
        triangleMesh(10, PALETTE[0]!, [0, 0, 0], { modelIndex: 1, material: { metallic: 0.5, roughness: 0.4 } }),
      ],
      [
        triangleMesh(2, PALETTE[0]!, [2, 0, 0], { modelIndex: 0, material: { metallic: 0.5, roughness: 0.4 }, entityIds: new Uint32Array([2, 102, 103]) }),
        triangleMesh(11, PALETTE[0]!, [2, 0, 0], { modelIndex: 1, material: { metallic: 0.5, roughness: 0.4 } }),
      ],
      // 1 cm triangle at 500 km fails originPreservesTriangleTopology at [0,0,0] (f32 ULP 0.03125 m), forcing a distinct frame.
      [smallFarMesh(20, 0)],
      [smallFarMesh(21, 0.5)],
    ];
    const result = await replayReleasedGeometry(h.adapter, asBatches(slices));
    assert.equal(result.status, 'complete');

    const batches = h.scene.getBatchedMeshes();
    // Preexisting (model 2) + model 0 local + model 1 local + model 0 far frame = 4 batches (not 1 + 6 = 7).
    assert.equal(batches.length, 4);
    assert.equal(batches[0], preexisting);
    const m0Local = batches.find((b) => b.expressIds.includes(1))!;
    const m1Local = batches.find((b) => b.expressIds.includes(10))!;
    const m0Far = batches.find((b) => b.expressIds.includes(20))!;
    assert.deepEqual(m0Local.expressIds, [1, 2]);
    assert.deepEqual(m0Local.modelIndices, [0, 0]);
    assert.deepEqual(m0Local.laneIds, [101, 102, 103]);
    assert.deepEqual(m0Local.finish, { metallic: 0.5, roughness: 0.4 });
    assert.deepEqual(m0Local.origin, [0, 0, 0]);
    assert.ok(m0Local.quantized !== undefined);
    assert.equal((m0Local.vertexBuffer.usage & GPUBufferUsage.COPY_SRC) !== 0, true);
    assert.equal((m0Local.indexBuffer.usage & GPUBufferUsage.COPY_SRC) !== 0, true);
    assert.deepEqual(m1Local.expressIds, [10, 11]);
    assert.deepEqual(m1Local.modelIndices, [1, 1]);
    assert.deepEqual(m0Far.expressIds, [20, 21]);
    assert.ok(m0Far.origin !== undefined && Math.abs(m0Far.origin[0] - 500_000) < 1);
    assert.notEqual(m0Local, m1Local);
    assert.notEqual(m0Local, m0Far);
  });

  it('splits fragments when combined primary and secondary laneIds span >= 2^24 so GPU hiding stays valid', async () => {
    const h = makeHarness();
    // Both primaries (3 and 1) live on page 0, so colorKey matches, and each fragment alone has a valid anchor:
    //   frag 1: {3, 16777217} -> span 16777214 < 2^24 (anchor 3)
    //   frag 2: {1}           -> span 0        < 2^24 (anchor 1)
    // Merging them produces {1, 3, 16777217} -> span 16777216 === 2^24 -> entityIdAnchor === null!
    const slices: MeshData[][] = [
      [triangleMesh(3, PALETTE[0]!, [0, 0, 0], { entityIds: new Uint32Array([3, 3, 16_777_217]) })],
      [triangleMesh(1, PALETTE[0]!, [2, 0, 0])],
      [triangleMesh(2, PALETTE[0]!, [4, 0, 0])],
    ];
    const result = await replayReleasedGeometry(h.adapter, asBatches(slices));
    assert.equal(result.status, 'complete');

    const batches = h.scene.getBatchedMeshes();
    assert.equal(batches.length, 2, 'frag {3, 2^24+1} must not merge with {1}, while {1} and {2} still merge');
    for (const batch of batches) {
      assert.ok(batchEntityIdAnchor(batch) !== null, `batch [${batch.expressIds.join(',')}] must retain a valid entityIdAnchor`);
      assert.equal(canFilterOnGpu(batch, true), true, `batch [${batch.expressIds.join(',')}] must stay GPU-hide-filterable`);
    }
    assert.deepEqual(batches[0]!.expressIds, [3]);
    assert.deepEqual(batches[1]!.expressIds, [1, 2]);
    // Hiding entity 1 leaves batch 0 ('all' visible) and batch 1 (partial with 2 visible, GPU-filterable).
    assert.equal(classifyBatch(batches[0]!, new Set([1]), null), 'all');
    const hidden1 = classifyBatch(batches[1]!, new Set([1]), null);
    assert.ok(hidden1 !== 'all' && hidden1 !== 'none' && hidden1.visibleIds.has(2) && !hidden1.visibleIds.has(1));
  });

  it('keeps original fragments intact when WebGPU reports an async out-of-memory error via popErrorScope', async () => {
    const h = makeHarness({
      onPopErrorScope: (kind) => Promise.resolve(
        kind === 'out-of-memory' ? ({ message: 'simulated WebGPU OOM' } as GPUError) : null,
      ),
    });
    const slices = makeMultiSliceModel(4, 2); // 8 fragments across 2 buckets
    const result = await replayReleasedGeometry(h.adapter, asBatches(slices));

    assert.deepEqual(result, { status: 'complete', batches: 4, meshes: 8 });
    assert.equal(h.scene.isGeometryDataReleased(), true);
    assert.equal(h.unmatchedScopes, 0);
    // Originals survived intact instead of being destroyed behind invalid OOM targets.
    const batches = h.scene.getBatchedMeshes();
    assert.equal(batches.length, 8);
    assert.equal(batches.reduce((sum, b) => sum + b.indexCount, 0), 8 * 3);
    for (const b of batches) {
      assert.equal((b.vertexBuffer as unknown as MockBuffer).destroyed, false);
      assert.equal((b.indexBuffer as unknown as MockBuffer).destroyed, false);
    }
    // Every rejected candidate buffer (and transient param buffer) was destroyed.
    const live = new Set<MockBuffer>(batches.flatMap((b) => [b.vertexBuffer as unknown as MockBuffer, b.indexBuffer as unknown as MockBuffer]));
    for (const b of h.buffers) {
      if (!live.has(b) && ((b.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0 || b.label === 'index-rebase-params')) {
        assert.equal(b.destroyed, true, `OOM candidate buffer #${b.id} must be destroyed`);
      }
    }
  });

  it('degrades gracefully to unmerged fragments and cleans up state when consolidation throws synchronously', async () => {
    let armThrow = false;
    let indexAllocations = 0;
    const h = makeHarness({
      failOnBufferCreate: (_n, desc) => {
        if (!armThrow) return false;
        if (((desc.usage ?? 0) & GPUBufferUsage.INDEX) !== 0) {
          indexAllocations++;
          if (indexAllocations === 2) return true;
        }
        return false;
      },
    });
    const slices = makeMultiSliceModel(4, 2);
    async function* stream(): AsyncIterable<readonly MeshData[]> {
      for (const slice of slices) yield slice;
      armThrow = true;
    }

    const result = await replayReleasedGeometry(h.adapter, stream());
    assert.deepEqual(result, { status: 'complete', batches: 4, meshes: 8 });
    assert.equal(indexAllocations, 2);
    assert.equal(h.unmatchedScopes, 0);
    assert.equal(h.scene.isGeometryDataReleased(), true);
    assert.equal(h.scene.isEphemeralStreaming(), false);
    assert.equal(h.scene.buckets.size, 0, 'failed consolidation must still clear ephemeral routing buckets');
    const batches = h.scene.getBatchedMeshes();
    assert.equal(batches.length, 8, 'unmerged original fragments remain live on consolidation throw');
    const live = new Set<MockBuffer>(batches.flatMap((b) => [b.vertexBuffer as unknown as MockBuffer, b.indexBuffer as unknown as MockBuffer]));
    for (const b of live) assert.equal(b.destroyed, false);
    for (const b of h.buffers) {
      if (!live.has(b) && ((b.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0 || b.label === 'index-rebase-params')) {
        assert.equal(b.destroyed, true, `rolled-back candidate buffer #${b.id} must be destroyed`);
      }
    }
  });

  it('tracks exact source->replacement ownership so cancellation destroys consolidated batches but preserves unrelated concurrent batches', async () => {
    const h = makeHarness();
    const foreignVBuf = h.device.createBuffer({ size: 28 * 3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const foreignIBuf = h.device.createBuffer({ size: 12, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    const foreign: BatchedMesh = {
      id: 9999,
      colorKey: 'foreign',
      vertexBuffer: foreignVBuf,
      indexBuffer: foreignIBuf,
      indexCount: 3,
      color: [1, 1, 1, 1],
      expressIds: [9999],
    };

    let current = true;
    const origFinish = h.scene.finishEphemeralStreaming.bind(h.scene);
    h.scene.finishEphemeralStreaming = () => {
      // Consolidation has already swapped the 8 fragments for 2 consolidated batches.
      assert.equal(h.scene.getBatchedMeshes().length, 2);
      // An unrelated batch arrives in the same epoch right before the replay is superseded.
      h.scene.batchedMeshes.push(foreign);
      current = false;
      origFinish();
    };

    const result = await replayReleasedGeometry(
      h.adapter,
      asBatches(makeMultiSliceModel(4, 2)),
      { isCurrent: () => current },
    );
    assert.equal(result.status, 'superseded');
    assert.deepEqual(h.scene.getBatchedMeshes(), [foreign], 'foreign batch must survive rollback untouched while consolidated batches roll back');
    assert.equal((foreignVBuf as unknown as MockBuffer).destroyed, false);
    assert.equal((foreignIBuf as unknown as MockBuffer).destroyed, false);

    // Every replay fragment and consolidated replacement buffer was destroyed.
    for (const b of h.buffers) {
      if (b === (foreignVBuf as unknown as MockBuffer) || b === (foreignIBuf as unknown as MockBuffer)) continue;
      if ((b.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)) !== 0) {
        assert.equal(b.destroyed, true, `replay buffer #${b.id} must be destroyed on rollback`);
      }
    }
  });

  it('refreshes consolidated origin and bounds when a model translates while popErrorScope is pending', async () => {
    let releaseScope!: () => void;
    let scopePaused!: () => void;
    const paused = new Promise<void>((resolve) => { scopePaused = resolve; });
    const h = makeHarness({
      onPopErrorScope: (_kind, popIndex) => {
        if (popIndex !== 1) return Promise.resolve(null);
        scopePaused();
        return new Promise<GPUError | null>((resolve) => { releaseScope = () => resolve(null); });
      },
    });
    const slices: MeshData[][] = [
      [triangleMesh(1, PALETTE[0]!, [0, 0, 0])],
      [triangleMesh(2, PALETTE[0]!, [4, 0, 0])],
    ];
    const replayPromise = replayReleasedGeometry(h.adapter, asBatches(slices));
    const settled = await Promise.race([
      paused.then(() => 'paused' as const),
      replayPromise.then(() => 'finished-without-scope' as const),
    ]);
    assert.equal(settled, 'paused', 'consolidation must open an error scope before finishing');

    // Move model 0 while consolidation awaits WebGPU error scopes.
    assert.equal(h.scene.setModelTranslation(0, [10, 20, 30]), true);
    releaseScope();
    const result = await replayPromise;
    assert.equal(result.status, 'complete');

    const batches = h.scene.getBatchedMeshes();
    assert.equal(batches.length, 1);
    const merged = batches[0]!;
    assert.deepEqual(merged.origin, [10, 20, 30], 'consolidated batch must reflect live post-move origin');
    assert.deepEqual(merged.bounds?.min, [10, 20, 30], 'consolidated batch must reflect live post-move min bounds');
    assert.deepEqual(merged.bounds?.max, [15, 21, 30], 'consolidated batch must reflect live post-move max bounds');

    // Entity bounds, scene framing bounds, and released-geometry picking must also reflect the post-move position.
    assert.deepEqual(h.scene.getEntityBoundingBox(1), { min: { x: 10, y: 20, z: 30 }, max: { x: 11, y: 21, z: 30 } });
    assert.deepEqual(h.scene.getEntityBoundingBox(2), { min: { x: 14, y: 20, z: 30 }, max: { x: 15, y: 21, z: 30 } });
    assert.deepEqual(h.scene.getBounds(), { min: { x: 10, y: 20, z: 30 }, max: { x: 15, y: 21, z: 30 } });
    assert.equal(h.scene.raycast({ x: 10.25, y: 20.25, z: 35 }, { x: 0, y: 0, z: -1 })?.expressId, 1, 'picking must hit at the moved position');
    assert.equal(h.scene.raycast({ x: 0.25, y: 0.25, z: 5 }, { x: 0, y: 0, z: -1 }), null, 'old position must no longer pick');

    // Moving back to [0, 0, 0] proves registerDrawable and releasedEntities both stored exact base placements with no baked-in error.
    assert.equal(h.scene.setModelTranslation(0, [0, 0, 0]), true);
    assert.deepEqual(merged.origin, [0, 0, 0]);
    assert.deepEqual(merged.bounds?.min, [0, 0, 0]);
    assert.deepEqual(merged.bounds?.max, [5, 1, 0]);
    assert.deepEqual(h.scene.getEntityBoundingBox(1), { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } });
    assert.equal(h.scene.raycast({ x: 0.25, y: 0.25, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 1);
  });

  it('enforces the 16 MiB V+I wave budget even within a single colour and leaves oversized singletons unmerged', async () => {
    const bigMesh = (id: number, vc: number, color: [number, number, number, number]): MeshData => {
      const positions = new Float32Array(vc * 3);
      positions[3] = 1; positions[7] = 1;
      const normals = new Float32Array(vc * 3);
      normals[2] = 1; normals[5] = 1; normals[8] = 1;
      const indices = new Uint32Array(vc);
      indices[1] = 1; indices[2] = 2;
      return { expressId: id, positions, normals, indices, color };
    };

    // Case 1: four 170k-vertex slices (5.44 MB each = 21.76 MB total > 16 MiB) of ONE colour.
    // Must cap each merged plan at <= 16 MiB (first 3 slices = 16.32 MB merged, 4th stays separate -> 2 batches, peak <= final + 16 MiB).
    const h = makeHarness();
    const singleColorSlices: MeshData[][] = [
      [bigMesh(1, 170_000, PALETTE[0]!)],
      [bigMesh(2, 170_000, PALETTE[0]!)],
      [bigMesh(3, 170_000, PALETTE[0]!)],
      [bigMesh(4, 170_000, PALETTE[0]!)],
    ];
    const r1 = await replayReleasedGeometry(h.adapter, asBatches(singleColorSlices));
    assert.equal(r1.status, 'complete');
    const batches = h.scene.getBatchedMeshes();
    assert.equal(batches.length, 2, 'four 5.44 MB slices of one colour must split at 16 MiB (3 merged + 1)');
    assert.equal(batches.reduce((sum, b) => sum + b.indexCount, 0), 4 * 170_000);
    for (const b of batches) {
      const bytes = (b.vertexBuffer as unknown as MockBuffer).size + (b.indexBuffer as unknown as MockBuffer).size;
      assert.ok(bytes <= 16 * 1024 * 1024, `batch ${b.id} (${bytes} B) must not exceed 16 MiB`);
    }
    assert.ok(
      h.peakGeomBytes <= h.liveGeomBytes + 16 * 1024 * 1024,
      `peak VRAM (${h.peakGeomBytes}) must stay within final (${h.liveGeomBytes}) + 16 MiB`,
    );

    // Case 2: two 2-slice buckets totalling > 16 MiB submit in 2 bounded waves.
    const h2 = makeHarness();
    const twoBucketSlices: MeshData[][] = [
      [bigMesh(1, 170_000, PALETTE[0]!), bigMesh(2, 170_000, PALETTE[1]!)],
      [bigMesh(3, 170_000, PALETTE[0]!), bigMesh(4, 170_000, PALETTE[1]!)],
    ];
    const r2 = await replayReleasedGeometry(h2.adapter, asBatches(twoBucketSlices));
    assert.equal(r2.status, 'complete');
    assert.equal(h2.scene.getBatchedMeshes().length, 2);
    assert.equal(h2.submits, 2, '2 buckets totalling ~21.8 MiB (> 16 MiB wave budget) must submit in 2 waves');
    assert.ok(h2.peakGeomBytes <= h2.liveGeomBytes + 16 * 1024 * 1024);

    // Case 3: an oversized singleton fragment (> 16 MiB, four 170k-vertex meshes in one slice = 21.76 MB)
    // stays unmerged alongside another fragment of the same colour.
    const h3 = makeHarness();
    const oversizedSlices: MeshData[][] = [
      [
        bigMesh(1, 170_000, PALETTE[0]!),
        bigMesh(2, 170_000, PALETTE[0]!),
        bigMesh(3, 170_000, PALETTE[0]!),
        bigMesh(4, 170_000, PALETTE[0]!),
      ],
      [triangleMesh(5, PALETTE[0]!, [2, 0, 0])],
    ];
    const r3 = await replayReleasedGeometry(h3.adapter, asBatches(oversizedSlices));
    assert.equal(r3.status, 'complete');
    assert.equal(h3.scene.getBatchedMeshes().length, 2);
    assert.equal(h3.submits, 0, 'oversized singleton must stay unmerged without GPU copy');
  });

  it('gates extra COPY_SRC/STORAGE buffer flags strictly to consolidatable replays', async () => {
    // 1. Ordinary no-codec retained streaming: indexBuffer must NOT carry STORAGE.
    const retained = makeHarness();
    retained.scene.appendToBatches([triangleMesh(1, PALETTE[0]!)], retained.device, retained.pipeline, true);
    const retainedFrag = retained.scene.getBatchedMeshes()[0]!;
    assert.equal((retainedFrag.indexBuffer.usage & GPUBufferUsage.STORAGE) !== 0, false, 'retained no-codec fragment index must not set STORAGE');

    // 2. Non-consolidatable huge-file ephemeral mode (default consolidate=false): neither COPY_SRC nor STORAGE added.
    const huge = makeHarness();
    huge.scene.setEphemeralStreamingMode(true);
    huge.scene.appendToBatches([triangleMesh(1, PALETTE[0]!)], huge.device, huge.pipeline, true);
    huge.scene.appendToBatches([triangleMesh(2, PALETTE[0]!)], huge.device, huge.pipeline, true);
    const hugeFrag = huge.scene.getBatchedMeshes()[0]!;
    assert.equal((hugeFrag.vertexBuffer.usage & GPUBufferUsage.COPY_SRC) !== 0, false, 'huge-file ephemeral vertex must not set COPY_SRC');
    assert.equal((hugeFrag.indexBuffer.usage & GPUBufferUsage.STORAGE) !== 0, false, 'huge-file ephemeral index must not set STORAGE');
    await huge.scene.finalizeStreamingAsync(huge.device, huge.pipeline);
    assert.equal(huge.scene.getBatchedMeshes().length, 2, 'non-consolidatable ephemeral bypasses consolidation');
  });

  it('splits consolidated chunks cleanly when index bytes hit maxStorageBufferBindingSize', async () => {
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
    assert.equal(batches.length, 2);
    assert.deepEqual(batches.map((b) => b.indexCount), [6, 6]);
  });

  it('falls back gracefully without throwing when the device lacks GPU compute', async () => {
    const h = makeHarness({ compute: false });
    const result = await replayReleasedGeometry(h.adapter, asBatches(makeMultiSliceModel(4, 2)));
    assert.deepEqual(result, { status: 'complete', batches: 4, meshes: 8 });
    assert.equal(h.scene.isGeometryDataReleased(), true);
    assert.equal(h.scene.getBatchedMeshes().reduce((sum, b) => sum + b.indexCount, 0), 8 * 3);
  });
});
