/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Camera } from './camera.js';
import { extrusionFastWgsl } from './gpu-tessellation/extrusion-fast.wgsl.js';
import {
  DEFAULT_GPU_TESSELLATION_OPTIONS, GPU_VERTEX_WORDS, GpuTessellator, IDENTITY_3X4,
  ParametricProfileKind, checkMeshEquivalence, classifyGpuEquivalence, collectSpanEntityBounds,
  createGpuTessellatedBatchedMesh, dispatchGpuMeshPlacement, ifcZUpToViewerYUp, isFastAnalyticKind,
  measurePackedGpuMesh, packMeshPlacements, packParametricExtrusions, parametricExtrusionBudget,
  readbackBatchAsMeshData, type CpuReferenceMetrics, type GpuDispatchHandle,
} from './gpu-tessellation/index.js';
import { MESH_PLACEMENT_STRIDE_WORDS, meshPlacementWgsl } from './gpu-tessellation/mesh-placement.wgsl.js';
import { writeAffine } from './gpu-tessellation/pack-extrusions.js';
import { PARAMETRIC_EXTRUSION_STRIDE_WORDS } from './gpu-tessellation/types.js';
import type { Picker } from './picker.js';
import type { RenderPipeline } from './pipeline.js';
import { PickingManager } from './picking-manager.js';
import { Renderer } from './renderer.js';
import { Scene } from './scene.js';
import type { BatchedMesh } from './types.js';

function makeBoxPackedMesh(
  hx: number, hy: number, depth: number, entityId = 42,
  opts?: { dropLastTri?: boolean; flipNormals?: boolean; flipWinding?: boolean; addNonManifoldTri?: boolean; shiftX?: number },
): { vf: Float32Array; idx: Uint32Array } {
  const dx = opts?.shiftX ?? 0;
  const c: [number, number][] = [[-hx + dx, -hy], [hx + dx, -hy], [hx + dx, hy], [-hx + dx, hy]];
  const verts: number[] = [];
  const pushV = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    const s = opts?.flipNormals ? -1 : 1, f32 = new Float32Array([x, y, z, nx * s, ny * s, nz * s, 0]);
    new Uint32Array(f32.buffer)[6] = entityId;
    for (let i = 0; i < GPU_VERTEX_WORDS; i++) verts.push(f32[i]!);
  };
  for (const [x, y] of c) pushV(x, y, 0, 0, 0, -1);
  for (const [x, y] of c) pushV(x, y, depth, 0, 0, 1);
  const idx: number[] = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7], sideN: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, vb = verts.length / GPU_VERTEX_WORDS, [nx, ny] = sideN[i]!;
    pushV(c[i]![0], c[i]![1], 0, nx, ny, 0); pushV(c[j]![0], c[j]![1], 0, nx, ny, 0);
    pushV(c[j]![0], c[j]![1], depth, nx, ny, 0); pushV(c[i]![0], c[i]![1], depth, nx, ny, 0);
    idx.push(vb, vb + 1, vb + 2, vb, vb + 2, vb + 3);
  }
  if (opts?.dropLastTri) idx.length -= 3;
  if (opts?.addNonManifoldTri) { const extra = verts.length / GPU_VERTEX_WORDS; pushV(0, 0, depth * 2, 0, 0, 1); idx.push(4, 5, extra); }
  if (opts?.flipWinding) for (let i = 0; i + 2 < idx.length; i += 3) { const t = idx[i + 1]!; idx[i + 1] = idx[i + 2]!; idx[i + 2] = t; }
  return { vf: new Float32Array(verts), idx: new Uint32Array(idx) };
}

const BOX_CPU_REF: CpuReferenceMetrics = {
  bboxMin: [-1, -2, 0], bboxMax: [1, 2, 3], signedVolume: 24,
  openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: 24, triangleCount: 12,
};

describe('gpu-tessellation slice: flags, packers, placement, equivalence, and scene integration', () => {
  it('keeps gpuTessellation default-off on options and Renderer with lazy zero-overhead toggle', async () => {
    assert.deepEqual(DEFAULT_GPU_TESSELLATION_OPTIONS, { enabled: false, exportStrategy: 'cpu-on-demand', verifyEquivalence: false });
    const canvas = { width: 256, height: 256, getBoundingClientRect: () => ({ width: 256, height: 256 }) } as unknown as HTMLCanvasElement;
    const r = new Renderer(canvas);
    assert.equal(r.isGpuTessellationEnabled(), false); assert.equal(await r.getGpuTessellator(), null);
    r.setGpuTessellationEnabled(true);
    assert.equal(r.isGpuTessellationEnabled(), true); assert.equal(await r.getGpuTessellator(), null);
    r.setGpuTessellationEnabled(false);
    assert.equal(r.isGpuTessellationEnabled(), false);
    assert.equal(new Renderer(canvas, { gpuTessellation: true }).isGpuTessellationEnabled(), true);
  });

  it('budgets fast analytic profiles, normalizes default segments, sorts by kind, and routes non-fast/invalid to CPU fallback', () => {
    const fastSamples: [ParametricProfileKind, number[]][] = [
      [ParametricProfileKind.Rectangle, [2, 3]], [ParametricProfileKind.Circle, [1.5]],
      [ParametricProfileKind.CircleHollow, [1.5, 0.2, 24]], [ParametricProfileKind.Ellipse, [2, 1, 0]], [ParametricProfileKind.Trapezium, [2, 1, 1.5, 0.3]],
    ];
    for (const [kind, params] of fastSamples) {
      assert.equal(isFastAnalyticKind(kind), true);
      const b = parametricExtrusionBudget(kind, params); assert.ok(b && b.verts > 0 && b.indices > 0);
    }
    assert.equal(isFastAnalyticKind(ParametricProfileKind.IShape), false);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.IShape, [0.3, 0.5, 0.02, 0.03]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.CircleHollow, [1.0, 1.2, 36]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.CircleHollow, [1.0, 1.0 - 1e-10, 36]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Circle, [1.0, -5]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Circle, [1.0, 0.4])?.segs, 36);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Rectangle, [1e-40, 2]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Rectangle, [0, 2]), null);
    const packed = packParametricExtrusions([
      { entityId: 10, kind: ParametricProfileKind.IShape, params: [0.3, 0.5, 0.02, 0.03], depth: 4, transform: IDENTITY_3X4 },
      { entityId: 11, kind: ParametricProfileKind.Circle, params: [1.5], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 12, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 13, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: -1, transform: IDENTITY_3X4 },
      { entityId: 14, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 2, transform: [NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
      { entityId: 15, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 2, transform: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
    ]);
    assert.equal(packed.count, 2); assert.deepEqual(packed.fallbackIndices, [0, 3, 4, 5]);
    assert.deepEqual(packed.spans.map((s) => s.entityId), [12, 11]);
    assert.equal(new Float32Array(packed.descriptors)[PARAMETRIC_EXTRUSION_STRIDE_WORDS + 9], 36);
  });

  it('preserves compensated double-single (tHi + tLo) translation precision at large world coordinates', () => {
    const tx = 176.42638890715298, buf = new Float32Array(16);
    writeAffine(buf, 0, [-0.001, 0, 0, tx, 0, -0.001, 0, 223.461127475294, 0, 0, 0.001, 2.3543262042738404]);
    assert.equal(Math.fround((-0.005 + buf[12]!) + buf[3]!), Math.fround(tx - 0.005));
  });

  it('hoists signed-cofactor 3x3 normal matrix and negative-det winding flip in packMeshPlacements', () => {
    const pl = packMeshPlacements([
      { entityId: 100, srcVertexOffset: 0, srcVertexCount: 24, srcIndexOffset: 0, srcIndexCount: 36, transform: [2, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30] },
      { entityId: 101, srcVertexOffset: 0, srcVertexCount: 24, srcIndexOffset: 0, srcIndexCount: 36, transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
      { entityId: 102, srcVertexOffset: 0, srcVertexCount: 12, srcIndexOffset: 0, srcIndexCount: 18, transform: ifcZUpToViewerYUp(IDENTITY_3X4) },
      { entityId: 103, srcVertexOffset: 0, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
    ]);
    assert.equal(pl.count, 4); assert.equal(pl.totalVertices, 63); assert.equal(pl.totalIndices, 93);
    const u = new Uint32Array(pl.descriptors), f = new Float32Array(pl.descriptors);
    const mulNorm = (i: number, n: [number, number, number]): [number, number, number] => {
      const b = i * MESH_PLACEMENT_STRIDE_WORDS + 24;
      const x = f[b]! * n[0] + f[b + 1]! * n[1] + f[b + 2]! * n[2], y = f[b + 4]! * n[0] + f[b + 5]! * n[1] + f[b + 6]! * n[2], z = f[b + 8]! * n[0] + f[b + 9]! * n[1] + f[b + 10]! * n[2];
      const len = Math.hypot(x, y, z);
      return len > 0 ? [(x / len) + 0, (y / len) + 0, (z / len) + 0] : [0, 0, 0];
    };
    assert.equal(u[7], 0); assert.ok(Math.abs(mulNorm(0, [Math.SQRT1_2, Math.SQRT1_2, 0])[0] * 2 + mulNorm(0, [Math.SQRT1_2, Math.SQRT1_2, 0])[1] * -1) < 1e-6);
    assert.equal(u[MESH_PLACEMENT_STRIDE_WORDS + 7], 1); assert.deepEqual(mulNorm(1, [1, 0, 0]), [-1, 0, 0]); assert.deepEqual(mulNorm(1, [0, 0, 1]), [0, 0, 1]);
    assert.equal(u[2 * MESH_PLACEMENT_STRIDE_WORDS + 7], 0); assert.deepEqual(mulNorm(2, [0, 0, 1]), [0, 1, 0]); assert.deepEqual(mulNorm(3, [1, 1, 1]), [0, 0, 0]);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: -1, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: IDENTITY_3X4 }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: 0, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: [NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }]), RangeError);
  });

  it('enforces strict mesh equivalence oracle and classifies every failure mode to cpu-fallback', () => {
    const ok = makeBoxPackedMesh(1, 2, 3), mOk = measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length, { offset: 0, count: 24 });
    assert.equal(classifyGpuEquivalence(mOk, BOX_CPU_REF, 10).route, 'gpu');
    const shifted = makeBoxPackedMesh(1, 2, 3, 42, { shiftX: 1e-3 });
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(shifted.vf, shifted.idx, 0, shifted.idx.length), BOX_CPU_REF, 10).route, 'cpu-fallback');
    assert.equal(checkMeshEquivalence({ ...mOk, signedVolume: 24.1 }, BOX_CPU_REF, 10).passed, false);
    const leaky = makeBoxPackedMesh(1, 2, 3, 42, { dropLastTri: true });
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(leaky.vf, leaky.idx, 0, leaky.idx.length), BOX_CPU_REF, 10).report.watertightOk, false);
    const nm = makeBoxPackedMesh(1, 2, 3, 42, { addNonManifoldTri: true });
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(nm.vf, nm.idx, 0, nm.idx.length), { ...BOX_CPU_REF, openEdges: 10 }, 10).report.watertightOk, false);
    const flippedN = makeBoxPackedMesh(1, 2, 3, 42, { flipNormals: true });
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(flippedN.vf, flippedN.idx, 0, flippedN.idx.length), BOX_CPU_REF, 10).report.normalOrientationOk, false);
    const invWind = makeBoxPackedMesh(1, 2, 3, 42, { flipWinding: true, flipNormals: true }), mInv = measurePackedGpuMesh(invWind.vf, invWind.idx, 0, invWind.idx.length);
    assert.ok(mInv.signedVolume < 0); assert.equal(checkMeshEquivalence(mInv, BOX_CPU_REF, 10).normalOrientationOk, false);
    assert.equal(checkMeshEquivalence(mOk, { ...BOX_CPU_REF, signedVolume: -24 }, 10).normalOrientationOk, false);
    assert.equal(checkMeshEquivalence(mInv, { ...BOX_CPU_REF, signedVolume: -24 }, 10).passed, true);
    assert.ok(measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length, { offset: 4, count: 20 }).invalidIndices > 0);
    assert.ok(measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length + 6).invalidIndices > 0);
    const nanVerts = new Float32Array(ok.vf); nanVerts[GPU_VERTEX_WORDS + 4] = Number.NaN;
    assert.equal(checkMeshEquivalence(measurePackedGpuMesh(nanVerts, ok.idx, 0, ok.idx.length), BOX_CPU_REF, 10).passed, false);
    assert.equal(checkMeshEquivalence(mOk, BOX_CPU_REF, Number.NaN).passed, false);
    assert.equal(checkMeshEquivalence({ ...mOk, signedVolume: Number.NaN }, BOX_CPU_REF, 10).passed, false);
    const flippedOneTri = new Uint32Array(ok.idx); const t = flippedOneTri[1]!; flippedOneTri[1] = flippedOneTri[2]!; flippedOneTri[2] = t;
    assert.ok(measurePackedGpuMesh(ok.vf, flippedOneTri, 0, flippedOneTri.length).nonManifoldEdges > 0);
  });

  it('filters degenerate/out-of-span padded tris and routes failed spans in readbackBatchAsMeshData', async () => {
    const box = makeBoxPackedMesh(1, 2, 3, 77), paddedVerts = new Float32Array(28 * GPU_VERTEX_WORDS);
    paddedVerts.set(box.vf, 4 * GPU_VERTEX_WORDS);
    const idxClean = new Uint32Array(box.idx.length + 3);
    for (let i = 0; i < box.idx.length; i++) idxClean[i] = box.idx[i]! + 4;
    idxClean.set([4, 4, 4], box.idx.length);
    const makeHandle = (idx: Uint32Array): GpuDispatchHandle => ({
      result: { vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, vertexCount: 28, indexCount: idx.length, gpuTimeMs: 0.25, destroy: () => {}, fallbackIndices: [99], spans: [
        { entityId: 77, inputIndex: 0, vertexOffset: 4, vertexCount: 24, indexOffset: 0, indexCount: idx.length, boundsMin: [-1, -2, 0], boundsMax: [1, 2, 3] },
        { entityId: 78, inputIndex: 1, vertexOffset: 0, vertexCount: 4, indexOffset: 0, indexCount: 0, boundsMin: [0, 0, 0], boundsMax: [0, 0, 0] },
      ] },
      fallbackBuffer: {} as GPUBuffer, gpuTimePromise: Promise.resolve(0.25),
    });
    const run = (idx: Uint32Array, cpuReferences?: CpuReferenceMetrics[], verts = paddedVerts) => readbackBatchAsMeshData(
      { readback: async () => ({ vertexBytes: verts.buffer, indices: idx, fallbackFlags: new Uint32Array([0, 1]), gpuTimeMs: 0.25 }) },
      makeHandle(idx), [0.8, 0.8, 0.8, 1], cpuReferences ? { cpuReferences, modelSize: 10 } : undefined,
    );
    const out = await run(idxClean, [BOX_CPU_REF]);
    assert.deepEqual(out.fallbackInputIndices, [99, 1]); assert.equal(out.meshes.length, 1);
    assert.equal(out.meshes[0]!.indices.length, box.idx.length); assert.equal(Math.max(...out.meshes[0]!.indices), 23);
    const idxUnderflow = new Uint32Array([...idxClean, 0, 4, 5]), outCorrupt = await run(idxUnderflow);
    assert.equal(outCorrupt.meshes.length, 0); assert.deepEqual(outCorrupt.fallbackInputIndices, [99, 0, 1]);
    assert.deepEqual((await run(idxUnderflow, [BOX_CPU_REF])).fallbackInputIndices, [99, 0, 1]);
    const nanBuf = new Float32Array(paddedVerts); nanBuf[4 * GPU_VERTEX_WORDS + 1] = Number.NaN;
    const outNan = await run(idxClean, undefined, nanBuf);
    assert.equal(outNan.meshes.length, 0); assert.deepEqual(outNan.fallbackInputIndices, [99, 0, 1]);
  });

  it('registers GPU batches into Scene, handles device recovery, preserves CPU+GPU AABBs, and routes PickingManager to lanes', async () => {
    const scene = new Scene(); assert.equal(scene.hasGpuTessellatedBatches(), false);
    scene.addMeshData({ expressId: 4242, positions: new Float32Array([-5, 0, 0, -4, 0, 0, -4, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    let vDestroyed = 0, iDestroyed = 0;
    const fakeBatch = { id: 999, colorKey: 'gpu-tess', vertexBuffer: { destroy: () => { vDestroyed++; } } as unknown as GPUBuffer, indexBuffer: { destroy: () => { iDestroyed++; } } as unknown as GPUBuffer, indexCount: 36, color: [0.7, 0.7, 0.7, 1], expressIds: [4242], bounds: { min: [-1, -2, 0], max: [1, 2, 3] } } as BatchedMesh;
    scene.addGpuTessellatedBatch(fakeBatch, collectSpanEntityBounds([{ entityId: 4242, boundsMin: [-1, -2, 0], boundsMax: [1, 2, 3] }]));
    assert.equal(scene.hasGpuTessellatedBatches(), true); assert.equal(scene.getBatchedMeshes().length, 1); assert.ok(scene.getAllMeshDataExpressIds().includes(4242));
    assert.deepEqual(scene.getEntityBoundingBox(4242), { min: { x: -5, y: -2, z: 0 }, max: { x: 1, y: 2, z: 3 } });
    assert.deepEqual(scene.prepareDeviceRecovery(), { ok: false, reason: 'cpu-geometry-released' });
    const camera = new Camera(); camera.setPosition(0, 0, 10); camera.setTarget(0, 0, 0);
    let sawLanes = false;
    const fakePicker = { canPickLanes: () => true, pick: async (...args: unknown[]) => { sawLanes = Boolean(args[11]); return { expressId: 4242 }; } } as unknown as Picker;
    const canvas = { width: 200, height: 200, getBoundingClientRect: () => ({ width: 200, height: 200 }) } as unknown as HTMLCanvasElement;
    const pm = new PickingManager(camera, scene, fakePicker, canvas, () => { throw new Error('unexpected CPU hydration'); });
    assert.equal((await pm.pick(100, 100))?.expressId, 4242); assert.equal(sawLanes, true);
    scene.releaseGeometryData(); assert.deepEqual(scene.getBounds(), { min: { x: -5, y: -2, z: 0 }, max: { x: 1, y: 2, z: 3 } });
    scene.discardGpuResourcesForRecovery(); assert.equal(scene.hasGpuTessellatedBatches(), false);
    assert.equal(vDestroyed, 1); assert.equal(iDestroyed, 1);
  });

  it('validates createGpuTessellatedBatchedMesh guards, origin offset, and GPU dispatch cleanup with mock GPUDevice', async () => {
    const usage = { STORAGE: 0x80, VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, COPY_DST: 0x08, COPY_SRC: 0x04, MAP_READ: 0x01, QUERY_RESOLVE: 0x200 };
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    const prevMap = (globalThis as { GPUMapMode?: unknown }).GPUMapMode;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = usage;
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      let liveBuffers = 0, liveQueries = 0;
      const makeBuf = (size: number, failMap = false): GPUBuffer => {
        liveBuffers++; let destroyed = false;
        return { size, destroy: () => { if (!destroyed) { destroyed = true; liveBuffers--; } }, mapAsync: async () => { if (failMap) throw new Error('device lost'); }, getMappedRange: () => new ArrayBuffer(size), unmap: () => {} } as unknown as GPUBuffer;
      };
      const makeDevice = (opts?: { failOnBuffer?: number; maxBind?: number; failTimestampMap?: boolean }): GPUDevice => {
        let created = 0;
        return {
          features: new Set(['timestamp-query']), limits: { maxStorageBufferBindingSize: opts?.maxBind ?? 128 * 1024 * 1024 },
          createBuffer: ({ size, usage: u }: { size: number; usage: number }) => { created++; if (opts?.failOnBuffer === created) throw new Error('simulated OOM'); return makeBuf(size, Boolean(opts?.failTimestampMap && (u & usage.MAP_READ))); },
          createQuerySet: () => { liveQueries++; let d = false; return { destroy: () => { if (!d) { d = true; liveQueries--; } } }; },
          createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}),
          createCommandEncoder: () => ({ beginComputePass: () => ({ setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {} }), resolveQuerySet: () => {}, copyBufferToBuffer: () => {}, finish: () => ({}) }),
          queue: { writeBuffer: () => {}, submit: () => {} },
        } as unknown as GPUDevice;
      };
      const dev = makeDevice({ failTimestampMap: true }), tess = new GpuTessellator(dev);
      const packed = packParametricExtrusions([{ entityId: 42, kind: ParametricProfileKind.Rectangle, params: [2, 2], depth: 4, transform: IDENTITY_3X4 }]);
      const handle = tess.dispatchParametricExtrusions(packed, { measureGpuTime: true });
      assert.equal(await handle.gpuTimePromise, null); assert.equal(liveQueries, 0);
      const fakePipe = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, spans: [], indexCount: 0 }, { id: 1, colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), RangeError);
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, spans: [handle.result.spans[0]!, { ...handle.result.spans[0]!, entityId: 0x02000001 }] }, { id: 1, colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), RangeError);
      const batch = createGpuTessellatedBatchedMesh(handle.result, { id: 5, colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe, origin: [10, 20, 30], fallbackBuffer: handle.fallbackBuffer });
      assert.deepEqual(batch.bounds, { min: [9, 19, 30], max: [11, 21, 34] });
      assert.deepEqual(collectSpanEntityBounds(handle.result.spans, [10, 20, 30]).get(42), { min: { x: 9, y: 19, z: 30 }, max: { x: 11, y: 21, z: 34 } });
      batch.vertexBuffer.destroy(); batch.indexBuffer.destroy(); batch.uniformSlot?.release();
      const liveBefore = liveBuffers;
      assert.throws(() => new GpuTessellator(makeDevice({ failOnBuffer: 4 })).dispatchParametricExtrusions(packed), /simulated OOM/);
      assert.equal(liveBuffers, liveBefore);
      const pl = packMeshPlacements([{ entityId: 7, srcVertexOffset: 0, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: IDENTITY_3X4 }]);
      assert.throws(() => dispatchGpuMeshPlacement(makeDevice({ maxBind: 16 }), new Float32Array(9), new Float32Array(9), new Uint32Array([0, 1, 2]), pl), RangeError);
      const plOut = dispatchGpuMeshPlacement(dev, new Float32Array(9), new Float32Array(9), new Uint32Array([0, 1, 2]), pl);
      assert.equal(await plOut.gpuTimePromise, null); plOut.destroy();
    } finally {
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('exports valid WGSL compute shaders with 24-bit entity mask and hoisted cofactor placement', () => {
    assert.ok(meshPlacementWgsl.includes('fn placeVertices') && meshPlacementWgsl.includes('fn placeTriangles'));
    assert.ok(meshPlacementWgsl.includes('0x00FFFFFFu') && extrusionFastWgsl.includes('@compute'));
  });
});
