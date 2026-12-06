/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Camera } from './camera.js';
import {
  DEFAULT_GPU_TESSELLATION_OPTIONS, GPU_VERTEX_WORDS, IDENTITY_3X4, MESH_PLACEMENT_STRIDE_WORDS,
  PARAMETRIC_EXTRUSION_STRIDE_WORDS, ParametricProfileKind, checkMeshEquivalence, classifyGpuEquivalence,
  collectSpanEntityBounds, extrusionFastWgsl, ifcZUpToViewerYUp, isFastAnalyticKind, measurePackedGpuMesh,
  meshPlacementWgsl, packMeshPlacements, packParametricExtrusions, parametricExtrusionBudget,
  readbackBatchAsMeshData, writeAffine, type CpuReferenceMetrics, type GpuDispatchHandle,
} from './gpu-tessellation/index.js';
import type { Picker } from './picker.js';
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
    const s = opts?.flipNormals ? -1 : 1;
    const f32 = new Float32Array([x, y, z, nx * s, ny * s, nz * s, 0]);
    new Uint32Array(f32.buffer)[6] = entityId;
    for (let i = 0; i < GPU_VERTEX_WORDS; i++) verts.push(f32[i]!);
  };
  for (const [x, y] of c) pushV(x, y, 0, 0, 0, -1);
  for (const [x, y] of c) pushV(x, y, depth, 0, 0, 1);
  const idx: number[] = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
  const sideN: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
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
    assert.equal(r.isGpuTessellationEnabled(), false);
    assert.equal(await r.getGpuTessellator(), null);
    r.setGpuTessellationEnabled(true);
    assert.equal(r.isGpuTessellationEnabled(), true);
    assert.equal(await r.getGpuTessellator(), null); // uninitialized WebGPU device still returns null
    r.setGpuTessellationEnabled(false);
    assert.equal(r.isGpuTessellationEnabled(), false);
    assert.equal(new Renderer(canvas, { gpuTessellation: true }).isGpuTessellationEnabled(), true);
  });

  it('budgets fast analytic profiles, normalizes default segments, sorts by kind, and routes non-fast/invalid to CPU fallback', () => {
    const fastSamples: [ParametricProfileKind, number[]][] = [
      [ParametricProfileKind.Rectangle, [2, 3]], [ParametricProfileKind.Circle, [1.5]],
      [ParametricProfileKind.CircleHollow, [1.5, 0.2, 24]], [ParametricProfileKind.Ellipse, [2, 1, 0]],
      [ParametricProfileKind.Trapezium, [2, 1, 1.5, 0.3]],
    ];
    for (const [kind, params] of fastSamples) {
      assert.equal(isFastAnalyticKind(kind), true);
      const b = parametricExtrusionBudget(kind, params);
      assert.ok(b && b.verts > 0 && b.indices > 0);
    }
    assert.equal(isFastAnalyticKind(ParametricProfileKind.IShape), false);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.IShape, [0.3, 0.5, 0.02, 0.03]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.CircleHollow, [1.0, 1.2, 36]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Rectangle, [0, 2]), null);

    const packed = packParametricExtrusions([
      { entityId: 10, kind: ParametricProfileKind.IShape, params: [0.3, 0.5, 0.02, 0.03], depth: 4, transform: IDENTITY_3X4 },
      { entityId: 11, kind: ParametricProfileKind.Circle, params: [1.5], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 12, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 13, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: -1, transform: IDENTITY_3X4 },
      { entityId: 14, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 2, transform: [NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
    ]);
    assert.equal(packed.count, 2);
    assert.deepEqual(packed.fallbackIndices, [0, 3, 4]);
    assert.deepEqual(packed.spans.map((s) => s.entityId), [12, 11]); // Rectangle sorted before Circle
    assert.equal(new Float32Array(packed.descriptors)[PARAMETRIC_EXTRUSION_STRIDE_WORDS + 9], 36);
  });

  it('preserves compensated double-single (tHi + tLo) translation precision at large world coordinates', () => {
    const tx = 176.42638890715298;
    const buf = new Float32Array(16);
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
      const x = f[b]! * n[0] + f[b + 1]! * n[1] + f[b + 2]! * n[2];
      const y = f[b + 4]! * n[0] + f[b + 5]! * n[1] + f[b + 6]! * n[2];
      const z = f[b + 8]! * n[0] + f[b + 9]! * n[1] + f[b + 10]! * n[2];
      const len = Math.hypot(x, y, z);
      return len > 0 ? [(x / len) + 0, (y / len) + 0, (z / len) + 0] : [0, 0, 0];
    };
    assert.equal(u[7], 0);
    const sn = mulNorm(0, [Math.SQRT1_2, Math.SQRT1_2, 0]);
    assert.ok(Math.abs(sn[0] * 2 + sn[1] * -1) < 1e-6); // orthogonal to M*(1,-1,0)=(2,-1,0)
    assert.equal(u[MESH_PLACEMENT_STRIDE_WORDS + 7], 1); // mirror flip=1
    assert.deepEqual(mulNorm(1, [1, 0, 0]), [-1, 0, 0]);
    assert.deepEqual(mulNorm(1, [0, 0, 1]), [0, 0, 1]);
    assert.equal(u[2 * MESH_PLACEMENT_STRIDE_WORDS + 7], 0);
    assert.deepEqual(mulNorm(2, [0, 0, 1]), [0, 1, 0]);
    assert.deepEqual(mulNorm(3, [1, 1, 1]), [0, 0, 0]);
  });

  it('enforces strict mesh equivalence oracle and classifies every failure mode to cpu-fallback', () => {
    const ok = makeBoxPackedMesh(1, 2, 3);
    const mOk = measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length, { offset: 0, count: 24 });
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

    const invWind = makeBoxPackedMesh(1, 2, 3, 42, { flipWinding: true, flipNormals: true });
    const mInv = measurePackedGpuMesh(invWind.vf, invWind.idx, 0, invWind.idx.length);
    assert.ok(mInv.signedVolume < 0);
    assert.equal(checkMeshEquivalence(mInv, BOX_CPU_REF, 10).normalOrientationOk, false);
    assert.equal(checkMeshEquivalence(mOk, { ...BOX_CPU_REF, signedVolume: -24 }, 10).normalOrientationOk, false);
    assert.equal(checkMeshEquivalence(mInv, { ...BOX_CPU_REF, signedVolume: -24 }, 10).passed, true);

    assert.ok(measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length, { offset: 4, count: 20 }).invalidIndices > 0);
    const nanVerts = new Float32Array(ok.vf); nanVerts[GPU_VERTEX_WORDS + 4] = Number.NaN;
    assert.equal(checkMeshEquivalence(measurePackedGpuMesh(nanVerts, ok.idx, 0, ok.idx.length), BOX_CPU_REF, 10).passed, false);
  });

  it('filters degenerate/out-of-span padded tris and routes failed spans in readbackBatchAsMeshData', async () => {
    const box = makeBoxPackedMesh(1, 2, 3, 77);
    const paddedVerts = new Float32Array(28 * GPU_VERTEX_WORDS);
    paddedVerts.set(box.vf, 4 * GPU_VERTEX_WORDS);
    const idxClean = new Uint32Array(box.idx.length + 3);
    for (let i = 0; i < box.idx.length; i++) idxClean[i] = box.idx[i]! + 4;
    idxClean.set([4, 4, 4], box.idx.length);
    const makeHandle = (idx: Uint32Array): GpuDispatchHandle => ({
      result: {
        vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, vertexCount: 28, indexCount: idx.length, gpuTimeMs: 0.25, destroy: () => {}, fallbackIndices: [99],
        spans: [
          { entityId: 77, inputIndex: 0, vertexOffset: 4, vertexCount: 24, indexOffset: 0, indexCount: idx.length, boundsMin: [-1, -2, 0], boundsMax: [1, 2, 3] },
          { entityId: 78, inputIndex: 1, vertexOffset: 0, vertexCount: 4, indexOffset: 0, indexCount: 0, boundsMin: [0, 0, 0], boundsMax: [0, 0, 0] },
        ],
      },
      fallbackBuffer: {} as GPUBuffer, gpuTimePromise: Promise.resolve(0.25),
    });
    const run = (idx: Uint32Array, cpuReferences?: CpuReferenceMetrics[]) => readbackBatchAsMeshData(
      { readback: async () => ({ vertexBytes: paddedVerts.buffer, indices: idx, fallbackFlags: new Uint32Array([0, 1]), gpuTimeMs: 0.25 }) },
      makeHandle(idx), [0.8, 0.8, 0.8, 1], cpuReferences ? { cpuReferences, modelSize: 10 } : undefined,
    );
    const out = await run(idxClean, [BOX_CPU_REF]);
    assert.deepEqual(out.fallbackInputIndices, [99, 1]);
    assert.equal(out.meshes.length, 1);
    assert.equal(out.meshes[0]!.indices.length, box.idx.length);
    assert.equal(Math.max(...out.meshes[0]!.indices), 23);

    const idxUnderflow = new Uint32Array([...idxClean, 0, 4, 5]);
    assert.equal((await run(idxUnderflow)).meshes[0]!.indices.length, box.idx.length);
    assert.deepEqual((await run(idxUnderflow, [BOX_CPU_REF])).fallbackInputIndices, [99, 0, 1]);
  });

  it('registers GPU batches into Scene, unions bounds, routes PickingManager to lanes, and frees GPU buffers on clear()', async () => {
    const scene = new Scene();
    assert.equal(scene.hasGpuTessellatedBatches(), false);
    let vDestroyed = 0, iDestroyed = 0;
    const fakeBatch = {
      id: 999, colorKey: 'gpu-tess',
      vertexBuffer: { destroy: () => { vDestroyed++; } } as unknown as GPUBuffer,
      indexBuffer: { destroy: () => { iDestroyed++; } } as unknown as GPUBuffer,
      indexCount: 36, color: [0.7, 0.7, 0.7, 1], expressIds: [4242], bounds: { min: [-1, -2, 0], max: [1, 2, 3] },
    } as BatchedMesh;
    scene.addGpuTessellatedBatch(fakeBatch, collectSpanEntityBounds([{ entityId: 4242, boundsMin: [-1, -2, 0], boundsMax: [1, 2, 3] }]));
    assert.equal(scene.hasGpuTessellatedBatches(), true);
    assert.equal(scene.getBatchedMeshes().length, 1);
    assert.deepEqual(scene.getBounds(), { min: { x: -1, y: -2, z: 0 }, max: { x: 1, y: 2, z: 3 } });
    assert.deepEqual(scene.getEntityBoundingBox(4242), { min: { x: -1, y: -2, z: 0 }, max: { x: 1, y: 2, z: 3 } });

    const camera = new Camera(); camera.setPosition(0, 0, 10); camera.setTarget(0, 0, 0);
    let sawLanes = false;
    const fakePicker = { canPickLanes: () => true, pick: async (...args: unknown[]) => { sawLanes = Boolean(args[11]); return { expressId: 4242 }; } } as unknown as Picker;
    const canvas = { width: 200, height: 200, getBoundingClientRect: () => ({ width: 200, height: 200 }) } as unknown as HTMLCanvasElement;
    const pm = new PickingManager(camera, scene, fakePicker, canvas, () => { throw new Error('unexpected CPU hydration'); });
    assert.equal((await pm.pick(100, 100))?.expressId, 4242);
    assert.equal(sawLanes, true);

    scene.clear();
    assert.equal(scene.hasGpuTessellatedBatches(), false);
    assert.equal(scene.getBatchedMeshes().length, 0);
    assert.equal(vDestroyed, 1); assert.equal(iDestroyed, 1);
  });

  it('exports valid WGSL compute shaders with 24-bit entity mask and hoisted cofactor placement', () => {
    assert.ok(meshPlacementWgsl.includes('fn placeVertices') && meshPlacementWgsl.includes('fn placeTriangles'));
    assert.ok(meshPlacementWgsl.includes('0x00FFFFFFu') && extrusionFastWgsl.includes('@compute'));
  });
});
