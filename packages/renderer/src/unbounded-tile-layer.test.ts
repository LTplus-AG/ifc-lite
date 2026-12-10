/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  UNBOUNDED_INSTANCE_STRIDE,
  UnboundedTileLayer,
  type UnboundedTilePayload,
} from './unbounded/index.js';
import {
  isPointClipped,
  packUnboundedClipUniforms,
  UNBOUNDED_UNIFORM_BYTES,
  UNBOUNDED_UNIFORM_FLOATS,
  UNBOUNDED_UNIFORM_STRIDE,
  VIS_FLAG_HIDDEN,
  VIS_FLAG_SELECTED,
} from './unbounded/unbounded-clip.js';
import { GPU_PAGE_BYTES, UnboundedGpuPagePool } from './unbounded/unbounded-gpu-pool.js';
import type { RelativeToEyeFrame, RelativeToEyeSnapshot } from './relative-to-eye.js';

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
g.GPUMapMode ??= { READ: 1, WRITE: 2 };

interface FakeBuffer extends GPUBuffer {
  readonly label: string;
  readonly bytes: Uint8Array;
  destroyed: boolean;
  writes: Array<{ offset: number; byteLength: number }>;
}

interface FakeRenderPassRecord {
  colorAttachments: ReadonlyArray<{ view: unknown; resolveTarget?: unknown; loadOp: string; storeOp: string }>;
  pipelines: string[];
  vertexBuffers: Array<{ slot: number; buffer: FakeBuffer; offset: number; size: number }>;
  draws: Array<{ indexCount: number; instanceCount: number }>;
  ended: boolean;
}

function createFakeGpuDevice(opts?: {
  maxBufferSize?: number;
  deferredWorkDone?: boolean;
  onMapAsync?: () => Promise<void>;
}) {
  const buffers: FakeBuffer[] = [];
  const passes: FakeRenderPassRecord[] = [];
  const bindGroupLayouts: Array<{ label?: string; entries: GPUBindGroupLayoutEntry[] }> = [];
  const listeners = new Map<string, Set<EventListener>>();
  const workResolvers: Array<() => void> = [];
  let pickReadbackId = 0;

  const makeBuffer = (desc: GPUBufferDescriptor): FakeBuffer => {
    const bytes = new Uint8Array(desc.size);
    let mapped = false;
    const buf: FakeBuffer = {
      label: desc.label ?? '',
      size: desc.size,
      usage: desc.usage,
      mapState: 'unmapped',
      bytes,
      destroyed: false,
      writes: [],
      destroy() { buf.destroyed = true; },
      async mapAsync() {
        if (opts?.onMapAsync) await opts.onMapAsync();
        mapped = true;
        if (buf.label === 'unbounded-pick-readback') {
          const u32 = new Uint32Array(bytes.buffer);
          u32.fill(0);
          u32[2 * 64 + 2] = pickReadbackId >>> 0;
        }
      },
      getMappedRange(offset = 0, size = desc.size - offset) {
        if (!mapped) throw new Error('buffer not mapped');
        return bytes.buffer.slice(offset, offset + size);
      },
      unmap() { mapped = false; },
    } as unknown as FakeBuffer;
    buffers.push(buf);
    return buf;
  };

  const device = {
    limits: { maxBufferSize: opts?.maxBufferSize ?? 256 * 1024 * 1024 },
    createBuffer: makeBuffer,
    createTexture(desc: GPUTextureDescriptor) {
      return {
        label: desc.label ?? '',
        destroyed: false,
        createView() { return { label: desc.label ?? 'view' }; },
        destroy() { this.destroyed = true; },
      };
    },
    createShaderModule(desc: GPUShaderModuleDescriptor) { return { label: desc.label ?? '', code: desc.code }; },
    createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
      const entries = [...desc.entries];
      bindGroupLayouts.push({ label: desc.label, entries });
      return { label: desc.label ?? '', entries };
    },
    createPipelineLayout(desc: GPUPipelineLayoutDescriptor) { return { label: desc.label ?? '' }; },
    createRenderPipeline(desc: GPURenderPipelineDescriptor) { return { label: desc.label ?? '' }; },
    createBindGroup(desc: GPUBindGroupDescriptor) { return { label: desc.label ?? '', entries: desc.entries }; },
    createCommandEncoder() {
      return {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          const rec: FakeRenderPassRecord = {
            colorAttachments: [...desc.colorAttachments].map((c) => ({
              view: c?.view,
              resolveTarget: c?.resolveTarget,
              loadOp: c?.loadOp ?? '',
              storeOp: c?.storeOp ?? '',
            })),
            pipelines: [],
            vertexBuffers: [],
            draws: [],
            ended: false,
          };
          passes.push(rec);
          return {
            setPipeline(p: { label?: string }) { rec.pipelines.push(p.label ?? ''); },
            setBindGroup() {},
            setVertexBuffer(slot: number, buffer: FakeBuffer, offset = 0, size = buffer.size - offset) {
              rec.vertexBuffers.push({ slot, buffer, offset, size });
            },
            setIndexBuffer() {},
            drawIndexed(indexCount: number, instanceCount = 1) {
              rec.draws.push({ indexCount, instanceCount });
            },
            end() { rec.ended = true; },
          };
        },
        copyTextureToBuffer() {},
        finish() { return {}; },
      };
    },
    queue: {
      writeBuffer(buffer: FakeBuffer, bufferOffset: number, data: ArrayBufferView | ArrayBuffer, dataOffset = 0, size?: number) {
        const src = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? (data.byteLength - dataOffset))
          : new Uint8Array(data, dataOffset, size ?? (data.byteLength - dataOffset));
        buffer.bytes.set(src, bufferOffset);
        buffer.writes.push({ offset: bufferOffset, byteLength: src.byteLength });
      },
      submit() {},
      onSubmittedWorkDone() {
        if (!opts?.deferredWorkDone) return Promise.resolve();
        return new Promise<void>((res) => { workResolvers.push(res); });
      },
    },
    addEventListener(type: string, fn: EventListener) {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
  } as unknown as GPUDevice;

  return {
    device,
    buffers,
    passes,
    bindGroupLayouts,
    listeners,
    flushWorkDone() {
      const copy = workResolvers.splice(0, workResolvers.length);
      for (const fn of copy) fn();
    },
    setPickReadbackId(id: number) { pickReadbackId = id >>> 0; },
  };
}

function makeInstanceBytes(expressIds: number[]): Uint8Array {
  const buf = new ArrayBuffer(expressIds.length * UNBOUNDED_INSTANCE_STRIDE);
  const f32 = new Float32Array(buf);
  const dv = new DataView(buf);
  for (let i = 0; i < expressIds.length; i++) {
    const baseF = i * (UNBOUNDED_INSTANCE_STRIDE / 4);
    f32[baseF + 0] = 1;
    f32[baseF + 5] = 1;
    f32[baseF + 10] = 1;
    dv.setUint32(i * UNBOUNDED_INSTANCE_STRIDE + 48, 0xff4488cc, true);
    dv.setUint32(i * UNBOUNDED_INSTANCE_STRIDE + 52, expressIds[i]! >>> 0, true);
  }
  return new Uint8Array(buf);
}

function makeTilePayload(tileId: number, opts?: {
  productIds?: number[];
  instExpressIds?: number[];
  protoRepMapId?: number;
  protoHash?: [number, number];
  vertBytes?: number;
}): UnboundedTilePayload {
  const productIds = opts?.productIds ?? [tileId * 100 + 1, tileId * 100 + 2];
  const productColors = productIds.map((_, i) => (0xff112233 + i * 0x101010) >>> 0);
  const protoRepMapId = opts?.protoRepMapId ?? 47;
  const [hashLo, hashHi] = opts?.protoHash ?? [0x11223344, 0x55667788];
  const instIds = opts?.instExpressIds ?? [];
  return {
    tileId,
    originYup: [tileId * 10, 0, 0],
    boundsMin: [tileId * 10, 0, 0],
    boundsMax: [tileId * 10 + 5, 5, 5],
    opaquePages: [{
      vertices: new Uint8Array(opts?.vertBytes ?? 60),
      indices: Uint16Array.from([0, 1, 2]),
      vertexCount: 3,
    }],
    transparentPages: [],
    productIds: Uint32Array.from(productIds),
    productColors: Uint32Array.from(productColors),
    prototypes: instIds.length > 0 ? [{
      repMapId: protoRepMapId,
      hashLo,
      hashHi,
      vertices: new Uint8Array(48),
      indices: Uint32Array.from([0, 1, 2]),
      localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
    }] : [],
    instancedGroups: instIds.length > 0 ? [{
      repMapId: protoRepMapId,
      protoKey: protoRepMapId,
      hashLo,
      hashHi,
      instances: makeInstanceBytes(instIds),
    }] : [],
    flatTriangles: 1,
    instanceCount: instIds.length,
  };
}

function makeCameraFrame(eye: readonly [number, number, number]): RelativeToEyeFrame & RelativeToEyeSnapshot {
  const vp = new Float32Array(16);
  vp[0] = vp[5] = vp[10] = vp[15] = 1;
  return {
    getCameraWorld: () => [eye[0], eye[1], eye[2]],
    getViewProjection: () => ({ m: vp }),
  } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
}

describe('UnboundedTileLayer & @ifc-lite/renderer/unbounded', () => {
  it('UnboundedGpuPagePool enforces budget cap, 4 MiB chunked uploads, queue credits, and retiring page reuse', async () => {
    const fake = createFakeGpuDevice({ deferredWorkDone: true });
    const pool = new UnboundedGpuPagePool(fake.device, 2 * GPU_PAGE_BYTES, GPUBufferUsage.VERTEX, 'test-pool');

    const s1 = pool.allocate(GPU_PAGE_BYTES);
    const s2 = pool.allocate(GPU_PAGE_BYTES);
    assert.ok(s1 && s2);
    assert.equal(pool.capacityBytes, 2 * GPU_PAGE_BYTES);
    assert.equal(pool.allocate(16), null, 'allocation past hard budget cap must return null');

    // Upload past slice capacity must throw RangeError.
    assert.throws(() => pool.upload(s1, new Uint8Array(GPU_PAGE_BYTES + 8)), RangeError);

    // Odd-byte upload pads cleanly to 4 bytes and charges queue credit until onSubmittedWorkDone resolves.
    pool.upload(s1, new Uint8Array(10));
    assert.equal(pool.pendingUploadBytes, 12);
    assert.equal(pool.canAcceptUpload(32 * 1024 * 1024), false, '32 MiB credit cap applies while uploads are in flight');

    // Released slice stays retiring until GPU work completes (never overwritten mid-frame).
    pool.release(s1);
    assert.equal(pool.usedBytes, GPU_PAGE_BYTES);
    assert.equal(pool.allocate(16), null, 'retiring page must not be reused before onSubmittedWorkDone');

    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal(pool.pendingUploadBytes, 0);
    assert.equal(pool.canAcceptUpload(4 * 1024 * 1024), true);
    const reused = pool.allocate(16);
    assert.ok(reused, 'retired page becomes reusable after onSubmittedWorkDone');
    assert.equal(reused.startPage, s1.startPage);

    // >4 MiB upload splits into <= 4 MiB writeBuffer chunks.
    const bigPool = new UnboundedGpuPagePool(fake.device, 16 * 1024 * 1024, GPUBufferUsage.VERTEX, 'big-pool');
    const bigSlice = bigPool.allocate(9 * 1024 * 1024)!;
    const bigBuf = bigSlice.buffer as FakeBuffer;
    bigBuf.writes.length = 0;
    bigPool.upload(bigSlice, new Uint8Array(9 * 1024 * 1024));
    assert.equal(bigBuf.writes.length, 3, '9 MiB upload must split into 4 + 4 + 1 MiB chunks');
    assert.ok(bigBuf.writes.every((w) => w.byteLength <= 4 * 1024 * 1024));

    pool.destroy();
    bigPool.destroy();
  });

  it('packUnboundedClipUniforms preserves f64 RTE precision at 5,000 km for primary, extra planes, flipped planes, and clip box', () => {
    const f32 = new Float32Array(UNBOUNDED_UNIFORM_FLOATS);
    const u32 = new Uint32Array(f32.buffer);
    const cam: [number, number, number] = [5_000_005, 1_200_000, 0];

    const res = packUnboundedClipUniforms({
      sectionPlane: { normal: [1, 0, 0], distance: 5_000_006, flipped: false },
      extraPlanes: [
        { normal: [0, 1, 0], distance: 1_200_002, flipped: true },
        { normal: [0, 0, 1], distance: 10, flipped: false },
        { normal: [0, 0, -1], distance: 10, flipped: false },
        { normal: [0, 1, 0], distance: 1_200_010, flipped: false },
        // 6th plane exceeds 5-plane budget and is cleanly capped.
        { normal: [1, 0, 0], distance: -100, flipped: false },
      ],
      clipBox: { enabled: true, min: [5_000_000, 1_199_990, -10], max: [5_000_010, 1_200_020, 10] },
    }, cam, f32, u32);

    assert.equal(res.planeCount, 5);
    assert.equal(res.clipBoxEnabled, true);
    assert.equal(u32[24], 5);
    assert.equal(u32[26], 1);

    // Primary plane at x = 5_000_006 (eyeX = +1.0): +0.999 kept, +1.001 clipped (sub-mm precision at 5,000 km!).
    assert.equal(isPointClipped([0.999, 3, 0], f32, u32), false);
    assert.equal(isPointClipped([1.001, 3, 0], f32, u32), true);
    // Flipped extra plane at y = 1_200_002 (eyeY = +2.0): y < 2 clipped, y > 2 kept.
    assert.equal(isPointClipped([0.5, 1.999, 0], f32, u32), true);
    assert.equal(isPointClipped([0.5, 2.001, 0], f32, u32), false);
    // Clip box x in [-5, +5]: x = -5.01 clipped even though it passes all section planes.
    assert.equal(isPointClipped([-5.01, 3, 0], f32, u32), true);
  });

  it('deduplicates prototypes by 64-bit content hash, avoids colliding-repMapId overwrites, enforces proactive LRU eviction with GPU retirement, and resolves MSAA on empty frames', async () => {
    const fake = createFakeGpuDevice({ deferredWorkDone: true });
    // Each test tile uses 4 pages (opaque vb+ib + instanced ib+flags). A 10-page pool fits 2 tiles (8/10 = 80% high-water).
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 10 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    assert.equal(fake.listeners.get('uncapturederror')?.size, 1);

    // Empty frame with MSAA resolveTarget must still issue a 0-draw resolve pass.
    const emptyEnc = fake.device.createCommandEncoder();
    const emptyDraw = layer.encode({
      device: fake.device,
      encoder: emptyEnc,
      colorView: { label: 'msaa' } as unknown as GPUTextureView,
      resolveTarget: { label: 'resolve' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      colorFormat: 'bgra8unorm',
      depthFormat: 'depth32float',
      sampleCount: 4,
      width: 800,
      height: 600,
      frame: makeCameraFrame([0, 0, 10]),
      fovYRadians: 1.0,
      ortho: false,
      orthoHalfHeight: 10,
      selectedExpressId: null,
    });
    assert.equal(emptyDraw.drawCalls, 0);
    assert.equal(fake.passes.length, 1);
    assert.equal(fake.passes[0]?.colorAttachments[0]?.storeOp, 'discard');
    assert.equal(fake.passes[0]?.ended, true);

    // Two tiles sharing colliding file-local repMapId #47 with DIFFERENT content hashes must register 2 distinct prototypes.
    // Uploading t2 reaches 80% high-water (8/10 pages), proactively retiring oldest tile t1 for GPU work completion.
    const t1 = makeTilePayload(1, { instExpressIds: [1001], protoRepMapId: 47, protoHash: [0xaaa1, 0xbbb1] });
    const t2 = makeTilePayload(2, { instExpressIds: [2001], protoRepMapId: 47, protoHash: [0xccc2, 0xddd2] });
    assert.equal(layer.uploadTile(t1), true);
    assert.equal(layer.uploadTile(t2), true);
    assert.equal(layer.getStats().protoCount, 2, 'distinct content hashes sharing repMapId #47 must not collide');
    assert.equal(layer.hasPrototypeHash(0xaaa1, 0xbbb1), true);
    assert.equal(layer.hasPrototypeHash(0xccc2, 0xddd2), true);
    assert.deepEqual(Array.from(layer.getBuiltProtoHashes()), [0xaaa1, 0xbbb1, 0xccc2, 0xddd2]);
    assert.equal(layer.getStats().evictions, 1, '80% high-water proactively retires oldest tile t1');
    assert.equal(layer.hasTile(1), false);
    assert.equal(layer.hasTile(2), true);

    // Before onSubmittedWorkDone resolves, t1's 4 pages are still retiring (only 2 pages free):
    // a synchronous upload of t3 must cleanly return false without corrupting or evicting live tile t2.
    const t3 = makeTilePayload(3, { instExpressIds: [3001], protoRepMapId: 99, protoHash: [0xaaa1, 0xbbb1] });
    assert.equal(layer.uploadTile(t3), false, 'upload must fail cleanly while evicted pages await GPU completion');
    assert.equal(layer.hasTile(2), true, 'failed atomic upload must not evict live tile t2');

    // Once onSubmittedWorkDone resolves, retired pages return to the free-list and t3 uploads while reusing prototype 1.
    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal(layer.uploadTile(t3), true, 'upload succeeds cleanly once retired pages finish GPU work');
    assert.equal(layer.getStats().protoCount, 2, 'reusing content hash from tile 1 must not allocate a 3rd prototype');
    assert.ok(layer.getStats().evictions >= 2);
    assert.ok(layer.getStats().tilePoolAllocatedBytes <= 10 * GPU_PAGE_BYTES);

    // Mismatched productIds / productColors length throws RangeError without mutating resident state.
    const residentBefore = layer.getStats().residentTiles;
    assert.throws(() => layer.uploadTile({ ...makeTilePayload(4), productColors: Uint32Array.from([0xff000000]) }), RangeError);
    assert.equal(layer.getStats().residentTiles, residentBefore);

    layer.destroy();
    assert.equal(fake.listeners.get('uncapturederror')?.size, 0, 'destroy must detach uncapturederror listener');
  });

  it('patches flat & instanced hide/isolate/multi-select visibility without re-meshing and omits HLOD boxes during isolation', () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    layer.setHlodBoxes([
      { tileId: 99, min: [100, 0, 0], max: [110, 10, 10], rgba8: 0xff8899aa, sampleProductId: 9901 },
    ], [0, 0, 0]);
    assert.equal(layer.uploadTile(makeTilePayload(1, { productIds: [101, 102], instExpressIds: [201, 202] })), true);

    const runEncode = (opts: { hiddenIds?: Set<number>; isolatedIds?: Set<number> | null; selectedIds?: Set<number> }) => {
      const enc = fake.device.createCommandEncoder();
      return layer.encode({
        device: fake.device,
        encoder: enc,
        colorView: { label: 'color' } as unknown as GPUTextureView,
        depthView: { label: 'depth' } as unknown as GPUTextureView,
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 800,
        height: 600,
        frame: makeCameraFrame([0, 0, 20]),
        fovYRadians: 1.0,
        ortho: false,
        orthoHalfHeight: 10,
        selectedExpressId: null,
        ...opts,
      });
    };

    const prodBuf = fake.buffers.find((b) => b.label === 'unbounded-prod-1')!;
    const tileSlab = fake.buffers.find((b) => b.label === 'unbounded-tiles-slab-0')!;
    assert.ok(prodBuf && tileSlab);

    // 1. Hide #101 (flat) and #201 (instanced).
    const r1 = runEncode({ hiddenIds: new Set([101, 201]) });
    assert.equal(r1.drawCalls, 3, 'HLOD + flatOpaque + instanced');
    const prodU32 = new Uint32Array(prodBuf.bytes.buffer);
    assert.equal(prodU32[0], 101);
    assert.equal(prodU32[2], VIS_FLAG_HIDDEN, 'flat #101 must carry VIS_FLAG_HIDDEN');
    assert.equal(prodU32[4], 102);
    assert.equal(prodU32[6], 0, 'flat #102 remains visible');

    // Instanced draw must bind slot 2 (`instFlagsSlice`) carrying [VIS_FLAG_HIDDEN, 0].
    const pass1 = fake.passes.at(-1)!;
    const slot2Bind = pass1.vertexBuffers.find((vb) => vb.slot === 2);
    assert.ok(slot2Bind, 'instanced pipeline must bind slot 2 instFlags buffer');
    const instFlags1 = new Uint32Array(slot2Bind.buffer.bytes.buffer, slot2Bind.offset, 2);
    assert.deepEqual(Array.from(instFlags1), [VIS_FLAG_HIDDEN, 0]);

    // 2. Identical visibility set on next frame performs ZERO redundant productBuffer writes.
    const writesBefore = prodBuf.writes.length;
    runEncode({ hiddenIds: new Set([101, 201]) });
    assert.equal(prodBuf.writes.length, writesBefore, 'unchanged visibility sets must not rewrite GPU product buffer');

    // 3. Isolate #102 + #202 with multi-select: hides #101/#201, marks #102/#202 selected, and omits HLOD boxes.
    const r3 = runEncode({ isolatedIds: new Set([102, 202]), selectedIds: new Set([102, 202]) });
    assert.equal(r3.drawCalls, 2, 'HLOD box draw must be omitted during isolation');
    const prodU32After = new Uint32Array(prodBuf.bytes.buffer);
    assert.equal(prodU32After[2], VIS_FLAG_HIDDEN);
    assert.equal(prodU32After[6], VIS_FLAG_SELECTED);
    const instFlags3 = new Uint32Array(slot2Bind.buffer.bytes.buffer, slot2Bind.offset, 2);
    assert.deepEqual(Array.from(instFlags3), [VIS_FLAG_HIDDEN, VIS_FLAG_SELECTED]);

    // 4. Empty isolatedIds Set hides ALL entities (never treated as "no isolation").
    runEncode({ isolatedIds: new Set() });
    const prodU32Empty = new Uint32Array(prodBuf.bytes.buffer);
    assert.equal(prodU32Empty[2], VIS_FLAG_HIDDEN);
    assert.equal(prodU32Empty[6], VIS_FLAG_HIDDEN);

    // Every uniform bind-group layout must grant VERTEX | FRAGMENT visibility so fs_main can call isClipped().
    for (const bgl of fake.bindGroupLayouts) {
      const b0 = bgl.entries.find((e) => e.binding === 0);
      assert.ok(b0, `layout ${bgl.label} has binding 0`);
      assert.equal(b0.visibility, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, `layout ${bgl.label} must expose uniforms to fragment shader for clip discard`);
    }
    layer.destroy();
  });

  it('UnboundedTilePicker returns untagged 32-bit IDs (2^24, 2^30, 2^31, 0xFFFFFFFF), forwards clip uniforms, and rejects stale readbacks across tileEpoch', async () => {
    let midPickHook: (() => void) | null = null;
    const fake = createFakeGpuDevice({
      onMapAsync: async () => {
        midPickHook?.();
      },
    });
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    assert.equal(layer.uploadTile(makeTilePayload(1, { productIds: [0x0100_0000, 0xffff_ffff], instExpressIds: [0x4000_0000, 0x8000_0000] })), true);

    const snap = makeCameraFrame([0, 0, 20]);
    const clip = {
      sectionPlane: { normal: [0, 1, 0] as const, distance: 3, flipped: false },
      extraPlanes: null,
      clipBox: { enabled: true, min: [-10, -10, -10] as [number, number, number], max: [10, 10, 10] as [number, number, number] },
    };

    // Out-of-bounds clicks return null immediately.
    assert.equal(await layer.pick({ device: fake.device, x: -1, y: 10, width: 800, height: 600, snapshot: snap, clip }), null);
    assert.equal(await layer.pick({ device: fake.device, x: 800, y: 10, width: 800, height: 600, snapshot: snap, clip }), null);

    // Boundary 32-bit expressIds must roundtrip untagged without bit-30/31 corruption, and pick visibility options patch GPU buffers before picking.
    for (const id of [0x0100_0000, 0x4000_0000, 0x8000_0000, 0xffff_ffff]) {
      fake.setPickReadbackId(id);
      const hit = await layer.pick({
        device: fake.device, x: 400, y: 300, width: 800, height: 600, snapshot: snap, clip,
        hiddenIds: new Set([0x0100_0000]),
      });
      assert.deepEqual(hit, { expressId: id, modelIndex: 0 }, `untagged 32-bit pick must preserve 0x${id.toString(16)}`);
    }
    const pickProdBuf = fake.buffers.find((b) => b.label === 'unbounded-prod-1')!;
    assert.equal(new Uint32Array(pickProdBuf.bytes.buffer)[2], VIS_FLAG_HIDDEN, 'pick hiddenIds must patch product flags before readback');

    // Verify picker uniform buffer received active sectionPlane + clipBox AND instanced pick bound slot 2 instFlags.
    const pickUniformBuf = fake.buffers.find((b) => b.label === 'unbounded-pick-uniforms')!;
    assert.ok(pickUniformBuf);
    const slot1U32 = new Uint32Array(pickUniformBuf.bytes.buffer, UNBOUNDED_UNIFORM_STRIDE, UNBOUNDED_UNIFORM_BYTES / 4);
    assert.equal(slot1U32[24], 1, 'picker uniform must pack 1 active section plane');
    assert.equal(slot1U32[26], 1, 'picker uniform must pack active clipBox');
    const lastPickPass = fake.passes.at(-1)!;
    assert.ok(lastPickPass.vertexBuffers.some((vb) => vb.slot === 2), 'instanced pick pass must bind slot 2 instFlags');

    // Stale readback guard: if a tile is evicted while mapAsync is pending, pick returns null.
    fake.setPickReadbackId(0xffff_ffff);
    midPickHook = () => { layer.evictTile(1); };
    const staleHit = await layer.pick({ device: fake.device, x: 400, y: 300, width: 800, height: 600, snapshot: snap, clip });
    assert.equal(staleHit, null, 'pick readback invalidated by concurrent tileEpoch change must return null');

    layer.destroy();
  });
});
