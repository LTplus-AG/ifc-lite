/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_GPU_TESSELLATION_OPTIONS,
  GPU_VERTEX_WORDS,
  IDENTITY_3X4,
  PARAMETRIC_EXTRUSION_STRIDE_WORDS,
  ParametricProfileKind,
  checkMeshEquivalence,
  collectSpanEntityBounds,
  extrusionArbitraryMedWgsl,
  extrusionArbitrarySmallWgsl,
  extrusionArbitraryTinyWgsl,
  extrusionArbitraryWgsl,
  extrusionFastWgsl,
  extrusionParametricWgsl,
  ifcZUpToViewerYUp,
  measurePackedGpuMesh,
  meshPlacementWgsl,
  packArbitraryExtrusions,
  packMeshPlacements,
  packParametricExtrusions,
  packRevolvedSolids,
  packSurfaceCurveSweeps,
  packSweptDisks,
  parametricExtrusionBudget,
  revolvedWgsl,
  surfaceCurveSweepWgsl,
  sweptDiskWgsl,
  type Affine3x4,
} from './gpu-tessellation/index.js';
import { ensureRingWinding2d, sanitizeRing2d, writeAffine } from './gpu-tessellation/pack-helpers.js';
import { Scene } from './scene.js';
import type { BatchedMesh } from './types.js';

function makeBoxPackedMesh(
  hx: number, hy: number, depth: number,
  entityId = 42,
  opts?: { dropLastTri?: boolean; flipNormals?: boolean },
): { vf: Float32Array; idx: Uint32Array } {
  const c: [number, number][] = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]];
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
    const j = (i + 1) % 4;
    const vb = verts.length / GPU_VERTEX_WORDS;
    const [nx, ny] = sideN[i]!;
    pushV(c[i]![0], c[i]![1], 0, nx, ny, 0);
    pushV(c[j]![0], c[j]![1], 0, nx, ny, 0);
    pushV(c[j]![0], c[j]![1], depth, nx, ny, 0);
    pushV(c[i]![0], c[i]![1], depth, nx, ny, 0);
    idx.push(vb, vb + 1, vb + 2, vb, vb + 2, vb + 3);
  }
  if (opts?.dropLastTri) idx.length -= 3;
  return { vf: new Float32Array(verts), idx: new Uint32Array(idx) };
}

describe('gpu-tessellation packers, precision, equivalence, and scene integration', () => {
  it('defaults gpuTessellation flag to false with cpu-on-demand export', () => {
    assert.equal(DEFAULT_GPU_TESSELLATION_OPTIONS.enabled, false);
    assert.equal(DEFAULT_GPU_TESSELLATION_OPTIONS.exportStrategy, 'cpu-on-demand');
    assert.equal(DEFAULT_GPU_TESSELLATION_OPTIONS.verifyEquivalence, false);
  });

  it('budgets all 14 parametric profile kinds and routes invalid inputs to fallback', () => {
    const validSamples: [ParametricProfileKind, number[]][] = [
      [ParametricProfileKind.Rectangle, [2, 3]],
      [ParametricProfileKind.RectangleHollow, [2, 3, 0.2, 0.05, 0.1, 4]],
      [ParametricProfileKind.RoundedRectangle, [2, 3, 0.2, 4]],
      [ParametricProfileKind.Circle, [1.5, 36]],
      [ParametricProfileKind.CircleHollow, [1.5, 0.2, 36]],
      [ParametricProfileKind.Ellipse, [2, 1, 36]],
      [ParametricProfileKind.IShape, [0.3, 0.5, 0.02, 0.03, 0.01, 4]],
      [ParametricProfileKind.AsymmetricIShape, [0.3, 0.5, 0.02, 0.03, 0.2, 0.025]],
      [ParametricProfileKind.LShape, [0.2, 0.15, 0.02, 0.01, 0.005, 4]],
      [ParametricProfileKind.UShape, [0.3, 0.12, 0.02, 0.025, 0.01, 0.005, 4]],
      [ParametricProfileKind.TShape, [0.3, 0.2, 0.02, 0.025, 0.01, 0.005, 0.005, 4]],
      [ParametricProfileKind.CShape, [0.3, 0.12, 0.01, 0.03]],
      [ParametricProfileKind.ZShape, [0.3, 0.1, 0.01, 0.015]],
      [ParametricProfileKind.Trapezium, [2, 1, 1.5, 0.3]],
    ];
    for (const [kind, params] of validSamples) {
      const b = parametricExtrusionBudget(kind, params);
      assert.ok(b && b.verts > 0 && b.indices > 0, `expected valid budget for kind ${kind}`);
    }
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.CircleHollow, [1.0, 1.2, 36]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Rectangle, [0, 2]), null);

    const packed = packParametricExtrusions([
      { entityId: 10, kind: ParametricProfileKind.IShape, params: [0.3, 0.5, 0.02, 0.03, 0, 4], depth: 4, transform: IDENTITY_3X4 },
      { entityId: 11, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 12, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: -1, transform: IDENTITY_3X4 },
    ]);
    assert.equal(packed.count, 2);
    assert.equal(packed.fastCount, 1);
    assert.deepEqual(packed.fallbackIndices, [2]);
    assert.equal(packed.spans[0]!.entityId, 11); // fast tier packed before complex tier
    assert.equal(packed.spans[1]!.entityId, 10);
    assert.equal(packed.descriptors.byteLength, 2 * PARAMETRIC_EXTRUSION_STRIDE_WORDS * 4);
  });

  it('preserves double-single translation precision (tHi + tLo) at large world coordinates', () => {
    const tx = 176.42638890715298;
    const m: Affine3x4 = [-0.001, 0, 0, tx, 0, -0.001, 0, 223.461127475294, 0, 0, 0.001, 2.3543262042738404];
    const buf = new Float32Array(16);
    writeAffine(buf, 0, m);
    const reconstructed = Math.fround((-0.005 + buf[12]!) + buf[3]!);
    const exact = Math.fround(tx - 0.005);
    assert.equal(reconstructed, exact);
  });

  it('sanitizes closing/duplicate/collinear vertices and normalizes arbitrary ring winding', () => {
    const raw = [0, 0, 5, 0, 10, 0, 10, 0, 10, 4, 0, 4, 0, 0];
    const clean = sanitizeRing2d(raw);
    assert.equal(clean.length, 8); // 4 unique non-collinear corners
    const cw = [0, 0, 0, 4, 10, 4, 10, 0];
    const ccw = ensureRingWinding2d([...cw], true);
    let area2 = 0;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      area2 += ccw[i * 2]! * ccw[j * 2 + 1]! - ccw[j * 2]! * ccw[i * 2 + 1]!;
    }
    assert.ok(area2 > 0);

    const packed = packArbitraryExtrusions([
      { entityId: 1, outer: raw, depth: 2, transform: IDENTITY_3X4 },
      { entityId: 2, outer: [0, 0, 10, 0, 10, 10, 0, 10], holes: [[2, 2, 8, 2, 8, 8, 2, 8]], depth: 2, transform: IDENTITY_3X4 },
      { entityId: 3, outer: [0, 0, 1, 0], depth: 2, transform: IDENTITY_3X4 }, // < 3 verts -> fallback
    ]);
    assert.equal(packed.count, 2);
    assert.equal(packed.tinyCount, 1);
    assert.equal(packed.medCount, 2);
    assert.deepEqual(packed.fallbackIndices, [2]);
  });

  it('packs swept disks, revolved solids, surface sweeps, and mesh placements cleanly', () => {
    const sd = packSweptDisks([{
      entityId: 20, points: [0, 0, 0, 0, 0, 5, 5, 0, 5], radius: 0.2, innerRadius: 0.1, segments: 12, transform: IDENTITY_3X4,
    }]);
    assert.equal(sd.count, 1);
    assert.equal(sd.fallbackIndices.length, 0);

    const rev = packRevolvedSolids([{
      entityId: 21, outer: [1, 0, 2, 0, 2, 1, 1, 1],
      axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI, fullCircle: false, segments: 12, transform: IDENTITY_3X4,
    }]);
    assert.equal(rev.count, 1);

    const sw = packSurfaceCurveSweeps([{
      entityId: 22, outer: [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5],
      points: [0, 0, 0, 5, 0, 0, 10, 2, 0], rollMode: 'projected', rollVector: [0, 0, 1], transform: IDENTITY_3X4,
    }]);
    assert.equal(sw.count, 1);

    const pl = packMeshPlacements([
      { entityId: 100, srcVertexOffset: 0, srcVertexCount: 24, srcIndexOffset: 0, srcIndexCount: 36, transform: IDENTITY_3X4 },
      { entityId: 101, srcVertexOffset: 0, srcVertexCount: 24, srcIndexOffset: 0, srcIndexCount: 36, transform: ifcZUpToViewerYUp(IDENTITY_3X4) },
    ]);
    assert.equal(pl.count, 2);
    assert.equal(pl.totalVertices, 48);
    assert.equal(pl.totalIndices, 72);
  });

  it('verifies mesh equivalence and catches bbox, volume, watertightness, and normal defects', () => {
    const { vf, idx } = makeBoxPackedMesh(1, 2, 3);
    const m = measurePackedGpuMesh(vf, idx, 0, idx.length);
    assert.deepEqual(m.bboxMin, [-1, -2, 0]);
    assert.deepEqual(m.bboxMax, [1, 2, 3]);
    assert.ok(Math.abs(m.signedVolume - 24) < 1e-6);
    assert.equal(m.openEdges, 0);
    assert.equal(m.nonManifoldEdges, 0);
    assert.equal(m.outwardNormalRatio, 1);

    const cpuRef = { bboxMin: [-1, -2, 0] as [number, number, number], bboxMax: [1, 2, 3] as [number, number, number], signedVolume: 24, openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: 24, triangleCount: 12 };
    assert.equal(checkMeshEquivalence(m, cpuRef, 10).passed, true);

    const leaky = makeBoxPackedMesh(1, 2, 3, 42, { dropLastTri: true });
    const leakyReport = checkMeshEquivalence(measurePackedGpuMesh(leaky.vf, leaky.idx, 0, leaky.idx.length), cpuRef, 10);
    assert.equal(leakyReport.passed, false);
    assert.equal(leakyReport.watertightOk, false);

    const inverted = makeBoxPackedMesh(1, 2, 3, 42, { flipNormals: true });
    const invReport = checkMeshEquivalence(measurePackedGpuMesh(inverted.vf, inverted.idx, 0, inverted.idx.length), cpuRef, 10);
    assert.equal(invReport.passed, false);
    assert.equal(invReport.normalOrientationOk, false);
  });

  it('registers GPU-tessellated BatchedMesh into Scene without clobbering and cleans up on clear()', () => {
    const scene = new Scene();
    let vDestroyed = 0, iDestroyed = 0;
    const fakeBatch = {
      id: 999,
      colorKey: 'gpu-tess',
      vertexBuffer: { destroy: () => { vDestroyed++; } } as unknown as GPUBuffer,
      indexBuffer: { destroy: () => { iDestroyed++; } } as unknown as GPUBuffer,
      indexCount: 36,
      color: [0.7, 0.7, 0.7, 1],
      expressIds: [42],
      bounds: { min: [-1, -2, 0], max: [1, 2, 3] },
    } as BatchedMesh;
    const entityBounds = collectSpanEntityBounds([
      { entityId: 42, boundsMin: [-1, -2, 0], boundsMax: [1, 2, 3] },
    ]);
    scene.addGpuTessellatedBatch(fakeBatch, entityBounds);
    assert.equal(scene.getBatchedMeshes().length, 1);
    assert.equal(scene.getBatchedMeshes()[0]!.id, 999);
    scene.clear();
    assert.equal(scene.getBatchedMeshes().length, 0);
    assert.equal(vDestroyed, 1);
    assert.equal(iDestroyed, 1);
  });

  it('exports all non-empty WGSL compute shader sources', () => {
    for (const src of [
      extrusionFastWgsl, extrusionParametricWgsl, extrusionArbitraryTinyWgsl,
      extrusionArbitrarySmallWgsl, extrusionArbitraryMedWgsl, extrusionArbitraryWgsl,
      sweptDiskWgsl, revolvedWgsl, surfaceCurveSweepWgsl, meshPlacementWgsl,
    ]) {
      assert.ok(src.includes('@compute'));
    }
  });
});
