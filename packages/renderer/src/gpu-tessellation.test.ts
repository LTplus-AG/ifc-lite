/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Camera } from './camera.js';
import { extrusionFastWgsl } from './gpu-tessellation/extrusion-fast.wgsl.js';
import * as gpuTess from './gpu-tessellation/index.js';
import {
  GPU_VERTEX_WORDS, GpuTessellator, IDENTITY_3X4, ParametricProfileKind,
  checkMeshEquivalence, classifyGpuEquivalence, collectSpanEntityBounds,
  createGpuTessellatedBatchedMesh, dispatchGpuMeshPlacement, ifcZUpToViewerYUp,
  isFastAnalyticKind, measurePackedGpuMesh, packMeshPlacements,
  packParametricExtrusions, parametricExtrusionBudget, readbackBatchAsMeshData,
  type Affine3x4, type CpuReferenceMetrics, type GpuDispatchHandle,
} from './gpu-tessellation/index.js';
import { MESH_PLACEMENT_STRIDE_WORDS, meshPlacementWgsl } from './gpu-tessellation/mesh-placement.wgsl.js';
import { writeAffine } from './gpu-tessellation/pack-extrusions.js';
import { PARAMETRIC_EXTRUSION_STRIDE_WORDS } from './gpu-tessellation/types.js';
import { refineLaneHit } from './pick-lane-route.js';
import type { Picker } from './picker.js';
import type { RenderPipeline } from './pipeline.js';
import { PickingManager } from './picking-manager.js';
import { Renderer } from './renderer.js';
import { Scene } from './scene.js';
import type { BatchedMesh } from './types.js';

function makeBoxPackedMesh(
  hx: number, hy: number, depth: number, entityId = 42,
  opts?: { dropLastTri?: boolean; dropTopCap?: boolean; flipNormals?: boolean; flipWinding?: boolean; addNonManifoldTri?: boolean; shiftX?: number },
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
  const idx: number[] = opts?.dropTopCap ? [0, 2, 1, 0, 3, 2] : [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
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

/** Headless Node descriptor-contract decoder: unpacks `packParametricExtrusions` binary descriptors into 28-byte vertices to verify descriptor layout, budgets, and equivalence metrics without a WebGPU device (actual WGSL execution is validated on WebGPU + naga). */
function evalPackedFastExtrusionsOnCpu(
  packed: ReturnType<typeof packParametricExtrusions>,
): { vf: Float32Array; idx: Uint32Array; fallbackFlags: Uint32Array } {
  const vf = new Float32Array(packed.totalVertices * GPU_VERTEX_WORDS);
  const vu = new Uint32Array(vf.buffer), idx = new Uint32Array(packed.totalIndices);
  const u = new Uint32Array(packed.descriptors), f = new Float32Array(packed.descriptors);
  const fallbackFlags = new Uint32Array(packed.count);
  const xPos = (o: number, x: number, y: number, z: number): [number, number, number] => [
    (f[o]! * x + f[o + 1]! * y + f[o + 2]! * z + f[o + 12]!) + f[o + 3]!,
    (f[o + 4]! * x + f[o + 5]! * y + f[o + 6]! * z + f[o + 13]!) + f[o + 7]!,
    (f[o + 8]! * x + f[o + 9]! * y + f[o + 10]! * z + f[o + 14]!) + f[o + 11]!,
  ];
  const xNorm = (o: number, nx: number, ny: number, nz: number): [number, number, number] => {
    const c00 = f[o + 5]! * f[o + 10]! - f[o + 6]! * f[o + 9]!, c01 = f[o + 6]! * f[o + 8]! - f[o + 4]! * f[o + 10]!, c02 = f[o + 4]! * f[o + 9]! - f[o + 5]! * f[o + 8]!;
    const c10 = f[o + 2]! * f[o + 9]! - f[o + 1]! * f[o + 10]!, c11 = f[o]! * f[o + 10]! - f[o + 2]! * f[o + 8]!, c12 = f[o + 1]! * f[o + 8]! - f[o]! * f[o + 9]!;
    const c20 = f[o + 1]! * f[o + 6]! - f[o + 2]! * f[o + 5]!, c21 = f[o + 2]! * f[o + 4]! - f[o]! * f[o + 6]!, c22 = f[o]! * f[o + 5]! - f[o + 1]! * f[o + 4]!;
    const det = f[o]! * c00 + f[o + 1]! * c01 + f[o + 2]! * c02;
    const s = det < 0 ? -1 : 1;
    const tx = (c00 * nx + c01 * ny + c02 * nz) * s, ty = (c10 * nx + c11 * ny + c12 * nz) * s, tz = (c20 * nx + c21 * ny + c22 * nz) * s;
    const len = Math.hypot(tx, ty, tz);
    return len > 1e-20 ? [tx / len, ty / len, tz / len] : [0, 0, 0];
  };
  const writeV = (vi: number, p: [number, number, number], n: [number, number, number], eid: number) => {
    const o = vi * GPU_VERTEX_WORDS;
    vf[o] = p[0]; vf[o + 1] = p[1]; vf[o + 2] = p[2]; vf[o + 3] = n[0]; vf[o + 4] = n[1]; vf[o + 5] = n[2]; vu[o + 6] = eid & 0x00FFFFFF;
  };
  const writeT = (io: number, a: number, b: number, c: number, flip: boolean) => { idx[io] = a; idx[io + 1] = flip ? c : b; idx[io + 2] = flip ? b : c; };
  for (let k = 0; k < packed.count; k++) {
    const b = k * PARAMETRIC_EXTRUSION_STRIDE_WORDS, kind = u[b]!, eid = u[b + 1]!, mO = b + 16;
    let vc = u[b + 2]!, ic = u[b + 3]!;
    const depth = f[b + 6]!, p0 = f[b + 8]!, p1 = f[b + 9]!, p2 = f[b + 10]!, p3 = f[b + 11]!;
    const det = f[mO]! * (f[mO + 5]! * f[mO + 10]! - f[mO + 6]! * f[mO + 9]!) - f[mO + 1]! * (f[mO + 4]! * f[mO + 10]! - f[mO + 6]! * f[mO + 8]!) + f[mO + 2]! * (f[mO + 4]! * f[mO + 9]! - f[mO + 5]! * f[mO + 8]!);
    const flip = det < 0, nBot = xNorm(mO, 0, 0, -1), nTop = xNorm(mO, 0, 0, 1);
    const quad = (q0: [number, number], q1: [number, number], n0: [number, number, number], n1: [number, number, number], fl: boolean) => {
      const vb = vc;
      writeV(vb, xPos(mO, q0[0], q0[1], 0), n0, eid); writeV(vb + 1, xPos(mO, q1[0], q1[1], 0), n1, eid);
      writeV(vb + 2, xPos(mO, q1[0], q1[1], depth), n1, eid); writeV(vb + 3, xPos(mO, q0[0], q0[1], depth), n0, eid);
      vc += 4; writeT(ic, vb, vb + 1, vb + 2, fl); writeT(ic + 3, vb, vb + 2, vb + 3, fl); ic += 6;
    };
    if (kind === 0 || kind === 13) {
      const pts: [number, number][] = kind === 0
        ? [[-p0 * 0.5, -p1 * 0.5], [p0 * 0.5, -p1 * 0.5], [p0 * 0.5, p1 * 0.5], [-p0 * 0.5, p1 * 0.5]]
        : (() => { const hy = p2 * 0.5, cx = (Math.min(0, p3) + Math.max(p0, p3 + p1)) * 0.5; return [[-cx, -hy], [p0 - cx, -hy], [p3 + p1 - cx, hy], [p3 - cx, hy]]; })();
      const botB = vc, topB = vc + 4;
      for (let i = 0; i < 4; i++) { writeV(botB + i, xPos(mO, pts[i]![0], pts[i]![1], 0), nBot, eid); writeV(topB + i, xPos(mO, pts[i]![0], pts[i]![1], depth), nTop, eid); }
      vc = topB + 4;
      writeT(ic, botB, botB + 2, botB + 1, flip); writeT(ic + 3, botB, botB + 3, botB + 2, flip);
      writeT(ic + 6, topB, topB + 1, topB + 2, flip); writeT(ic + 9, topB, topB + 2, topB + 3, flip); ic += 12;
      for (let i = 0; i < 4; i++) {
        const q0 = pts[i]!, q1 = pts[(i + 1) % 4]!, ex = q1[0] - q0[0], ey = q1[1] - q0[1], el = Math.max(Math.hypot(ex, ey), 1e-12);
        const sn = xNorm(mO, ey / el, -ex / el, 0); quad(q0, q1, sn, sn, flip);
      }
    } else if (kind === 3 || kind === 5) {
      const isEl = kind === 5, rx = p0, ry = isEl ? p1 : p0, n = Math.round(isEl ? p2 : p1), botB = vc, topB = vc + n;
      for (let i = 0; i < n; i++) { const a = Math.PI * 2 * i / n; writeV(botB + i, xPos(mO, rx * Math.cos(a), ry * Math.sin(a), 0), nBot, eid); writeV(topB + i, xPos(mO, rx * Math.cos(a), ry * Math.sin(a), depth), nTop, eid); }
      vc = topB + n;
      for (let i = 1; i + 1 < n; i++) { writeT(ic, botB, botB + i + 1, botB + i, flip); writeT(ic + 3, topB, topB + i, topB + i + 1, flip); ic += 6; }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, a0 = Math.PI * 2 * i / n, a1 = Math.PI * 2 * j / n;
        const q0: [number, number] = [rx * Math.cos(a0), ry * Math.sin(a0)], q1: [number, number] = [rx * Math.cos(a1), ry * Math.sin(a1)];
        const n0 = !isEl ? xNorm(mO, Math.cos(a0), Math.sin(a0), 0) : xNorm(mO, (q1[1] - q0[1]) / Math.hypot(q1[0] - q0[0], q1[1] - q0[1]), -(q1[0] - q0[0]) / Math.hypot(q1[0] - q0[0], q1[1] - q0[1]), 0);
        const n1 = !isEl ? xNorm(mO, Math.cos(a1), Math.sin(a1), 0) : n0;
        quad(q0, q1, n0, n1, flip);
      }
    } else if (kind === 4) {
      const rOut = p0, rIn = p0 - p1, n = Math.round(p2), bO = vc, bI = vc + n, tO = vc + 2 * n, tI = vc + 3 * n;
      for (let i = 0; i < n; i++) {
        const a = Math.PI * 2 * i / n, ca = Math.cos(a), sa = Math.sin(a);
        writeV(bO + i, xPos(mO, rOut * ca, rOut * sa, 0), nBot, eid); writeV(bI + i, xPos(mO, rIn * ca, rIn * sa, 0), nBot, eid);
        writeV(tO + i, xPos(mO, rOut * ca, rOut * sa, depth), nTop, eid); writeV(tI + i, xPos(mO, rIn * ca, rIn * sa, depth), nTop, eid);
      }
      vc = tI + n;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        writeT(ic, bO + i, bI + i, bO + j, flip); writeT(ic + 3, bO + j, bI + i, bI + j, flip);
        writeT(ic + 6, tO + i, tO + j, tI + i, flip); writeT(ic + 9, tO + j, tI + j, tI + i, flip); ic += 12;
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, a0 = Math.PI * 2 * i / n, a1 = Math.PI * 2 * j / n, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        quad([rOut * c0, rOut * s0], [rOut * c1, rOut * s1], xNorm(mO, c0, s0, 0), xNorm(mO, c1, s1, 0), flip);
        quad([rIn * c0, rIn * s0], [rIn * c1, rIn * s1], xNorm(mO, -c0, -s0, 0), xNorm(mO, -c1, -s1, 0), !flip);
      }
    }
    assert.equal(vc - u[b + 2]!, u[b + 4]!, 'exact vertex budget');
    assert.equal(ic - u[b + 3]!, u[b + 5]!, 'exact index budget');
  }
  return { vf, idx, fallbackFlags };
}

const BOX_CPU_REF: CpuReferenceMetrics = {
  bboxMin: [-1, -2, 0], bboxMax: [1, 2, 3], signedVolume: 24,
  openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: 24, triangleCount: 12,
};

describe('gpu-tessellation slice: flags, packers, placement, equivalence, and scene integration', () => {
  it('keeps gpuTessellation default-off on Renderer and gates getGpuTessellator on isReady()', async () => {
    const canvas = { width: 256, height: 256, getBoundingClientRect: () => ({ width: 256, height: 256 }) } as unknown as HTMLCanvasElement;
    const r = new Renderer(canvas);
    assert.equal(r.isGpuTessellationEnabled(), false); assert.equal(await r.getGpuTessellator(), null);
    r.setGpuTessellationEnabled(true);
    assert.equal(r.isGpuTessellationEnabled(), true); assert.equal(await r.getGpuTessellator(), null);
    // Even if underlying device looks initialized, retiring/unready state (ready === false) must return null.
    const dev = r['device'] as unknown as { isInitialized: () => boolean; getDevice: () => GPUDevice };
    dev.isInitialized = () => true; dev.getDevice = () => ({}) as GPUDevice;
    r['pipeline'] = {} as never; r['ready'] = false;
    assert.equal(await r.getGpuTessellator(), null);
    r['ready'] = true;
    assert.ok(await r.getGpuTessellator());
    r.setGpuTessellationEnabled(false);
    assert.equal(r.isGpuTessellationEnabled(), false);
    assert.equal(new Renderer(canvas, { gpuTessellation: true }).isGpuTessellationEnabled(), true);
  });

  it('budgets fast analytic profiles, guards f32 collapse/singular/overflow, pads non-exact bounds, and verifies packed descriptor contracts across all 5 kinds + mirror', () => {
    const mirror: Affine3x4 = [-1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0];
    const samples: { kind: ParametricProfileKind; params: number[]; depth: number; transform: Affine3x4; expectedVol: number; bboxMin: [number, number, number]; bboxMax: [number, number, number] }[] = [
      { kind: ParametricProfileKind.Rectangle, params: [2, 3], depth: 4, transform: IDENTITY_3X4, expectedVol: 24, bboxMin: [-1, -1.5, 0], bboxMax: [1, 1.5, 4] },
      { kind: ParametricProfileKind.Circle, params: [1.5, 48], depth: 3, transform: IDENTITY_3X4, expectedVol: 0.5 * 48 * 1.5 * 1.5 * Math.sin(Math.PI * 2 / 48) * 3, bboxMin: [-1.5, -1.5, 0], bboxMax: [1.5, 1.5, 3] },
      { kind: ParametricProfileKind.CircleHollow, params: [1.5, 0.3, 48], depth: 2, transform: IDENTITY_3X4, expectedVol: 0.5 * 48 * (1.5 * 1.5 - 1.2 * 1.2) * Math.sin(Math.PI * 2 / 48) * 2, bboxMin: [-1.5, -1.5, 0], bboxMax: [1.5, 1.5, 2] },
      { kind: ParametricProfileKind.Ellipse, params: [2, 1, 48], depth: 2.5, transform: IDENTITY_3X4, expectedVol: 0.5 * 48 * 2 * 1 * Math.sin(Math.PI * 2 / 48) * 2.5, bboxMin: [-2, -1, 0], bboxMax: [2, 1, 2.5] },
      { kind: ParametricProfileKind.Trapezium, params: [2, 1, 1.5, 0.3], depth: 2, transform: mirror, expectedVol: 0.5 * (2 + 1) * 1.5 * 2, bboxMin: [4, -0.75, 0], bboxMax: [6, 0.75, 2] },
    ];
    for (const s of samples) assert.equal(isFastAnalyticKind(s.kind), true);
    const packed = packParametricExtrusions([
      ...samples.map((s, i) => ({ entityId: 200 + i, ...s })),
      { entityId: 300, kind: 99 as ParametricProfileKind, params: [0.3, 0.5, 0.02, 0.03], depth: 4, transform: IDENTITY_3X4 },
      { entityId: 301, kind: ParametricProfileKind.Rectangle, params: [1e39, 2], depth: 2, transform: IDENTITY_3X4 },
      { entityId: 302, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 2, transform: [1e39, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
      { entityId: 303, kind: ParametricProfileKind.CircleHollow, params: [1.0, 1e-8, 36], depth: 2, transform: IDENTITY_3X4 },
      { entityId: 304, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 2, transform: [1, 1, 0, 0, 1, 1 + 2 ** -25, 0, 0, 0, 0, 1, 0] },
      { entityId: 305, kind: ParametricProfileKind.Rectangle, params: [1e-40, 2], depth: 2, transform: IDENTITY_3X4 },
      { entityId: 306, kind: ParametricProfileKind.Trapezium, params: [2, 1, 1, 16777216], depth: 2, transform: IDENTITY_3X4 },
      { entityId: 307, kind: ParametricProfileKind.Rectangle, params: [2, 2], depth: 1, transform: [-1e20, -1e20, 0, 0, 1e20, 1e20 + 1e13, 0, 0, 0, 0, 1, 0] },
      { entityId: 308, kind: ParametricProfileKind.Rectangle, params: [2, 2], depth: 1, transform: [1, 0, 0, 1e8, 0, 1, 0, 0, 0, 0, 1, 0] },
    ]);
    assert.equal(packed.count, samples.length); assert.equal(packed.fastCount, samples.length); assert.deepEqual(packed.fallbackIndices, [5, 6, 7, 8, 9, 10, 11, 12, 13]);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Circle, [1.0, 0.4])?.segs, 36);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Circle, [1.0, -5]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.CircleHollow, [1.0, 1e-8, 36]), null);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.Trapezium, [2, 1, 1, 16777216]), null);
    // Conservative bounds enclose f32 shader vertices at large translations AND cancellation in WGSL dot() while staying exact for simple integer endpoints.
    const farRect = packParametricExtrusions([{ entityId: 400, kind: ParametricProfileKind.Rectangle, params: [2.008, 2], depth: 1, transform: [1, 0, 0, 100000, 0, 1, 0, 0, 0, 0, 1, 0] }]);
    assert.ok(farRect.spans[0]!.boundsMax[0] >= 100001.0078125);
    // Cancellation case: corner (1, 1, 1) has dot([1e8, -1e8, 1], [1, 1, 1]) = 1 in left-to-right order or 0 in right-to-left order.
    const cancelRect = packParametricExtrusions([{ entityId: 401, kind: ParametricProfileKind.Rectangle, params: [2, 2], depth: 1, transform: [1e8, -1e8, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0] }]);
    assert.ok(cancelRect.spans[0]!.boundsMin[0] <= 0 && cancelRect.spans[0]!.boundsMax[0] >= 1);
    const evaluated = evalPackedFastExtrusionsOnCpu(packed);
    for (const sp of packed.spans) {
      const sample = samples[sp.inputIndex]!;
      const m = measurePackedGpuMesh(evaluated.vf, evaluated.idx, sp.indexOffset, sp.indexCount, { offset: sp.vertexOffset, count: sp.vertexCount });
      const ref: CpuReferenceMetrics = {
        bboxMin: sample.bboxMin, bboxMax: sample.bboxMax, signedVolume: sample.expectedVol,
        openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: sp.vertexCount, triangleCount: sp.indexCount / 3,
      };
      assert.equal(classifyGpuEquivalence(m, ref, 10).route, 'gpu');
      assert.equal(classifyGpuEquivalence({ ...m, bboxMin: [m.bboxMin[0] + 1, m.bboxMin[1], m.bboxMin[2]], bboxMax: [m.bboxMax[0] + 1, m.bboxMax[1], m.bboxMax[2]] }, ref, 10).route, 'cpu-fallback');
      assert.equal(m.openEdges, 0); assert.equal(m.nonManifoldEdges, 0); assert.equal(m.outwardNormalRatio, 1);
    }
  });

  it('preserves double-single translation, signed-cofactor placement normals, and u32/f32 guards', () => {
    const tx = 176.42638890715298, buf = new Float32Array(16);
    writeAffine(buf, 0, [-0.001, 0, 0, tx, 0, -0.001, 0, 223.461127475294, 0, 0, 0.001, 2.3543262042738404]);
    const disp = -0.004997;
    const withResidual = Math.fround(Math.fround(Math.fround(disp) + buf[12]!) + buf[3]!);
    const withoutResidual = Math.fround(Math.fround(disp) + buf[3]!);
    assert.equal(withResidual, Math.fround(tx + disp));
    assert.notEqual(withResidual, withoutResidual);
    const pl = packMeshPlacements([
      { entityId: 100, srcVertexOffset: 0, srcVertexCount: 24, srcIndexOffset: 0, srcIndexCount: 36, transform: [2, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30] },
      { entityId: 101, srcVertexOffset: 0, srcVertexCount: 24, srcIndexOffset: 0, srcIndexCount: 36, transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
      { entityId: 102, srcVertexOffset: 0, srcVertexCount: 12, srcIndexOffset: 0, srcIndexCount: 18, transform: ifcZUpToViewerYUp(IDENTITY_3X4) },
    ]);
    assert.equal(pl.count, 3); assert.equal(pl.totalVertices, 60); assert.equal(pl.totalIndices, 90);
    const u = new Uint32Array(pl.descriptors), f = new Float32Array(pl.descriptors);
    const mulNorm = (i: number, n: [number, number, number]): [number, number, number] => {
      const b = i * MESH_PLACEMENT_STRIDE_WORDS + 24;
      const x = f[b]! * n[0] + f[b + 1]! * n[1] + f[b + 2]! * n[2], y = f[b + 4]! * n[0] + f[b + 5]! * n[1] + f[b + 6]! * n[2], z = f[b + 8]! * n[0] + f[b + 9]! * n[1] + f[b + 10]! * n[2];
      const len = Math.hypot(x, y, z);
      return len > 0 ? [(x / len) + 0, (y / len) + 0, (z / len) + 0] : [0, 0, 0];
    };
    const n0 = mulNorm(0, [Math.SQRT1_2, Math.SQRT1_2, 0]);
    assert.equal(u[7], 0);
    assert.ok(Math.abs(n0[0] - 1 / Math.sqrt(5)) < 1e-6 && Math.abs(n0[1] - 2 / Math.sqrt(5)) < 1e-6 && Math.abs(n0[2]) < 1e-6);
    assert.equal(u[MESH_PLACEMENT_STRIDE_WORDS + 7], 1); assert.deepEqual(mulNorm(1, [1, 0, 0]), [-1, 0, 0]);
    assert.equal(u[2 * MESH_PLACEMENT_STRIDE_WORDS + 7], 0); assert.deepEqual(mulNorm(2, [0, 0, 1]), [0, 1, 0]);
    assert.throws(() => packMeshPlacements([{ entityId: 103, srcVertexOffset: 0, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 104, srcVertexOffset: 0, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: [1, 1, 0, 0, 1, 1 + 2 ** -25, 0, 0, 0, 0, 1, 0] }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: -1, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: IDENTITY_3X4 }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: 0x100000000, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: IDENTITY_3X4 }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: 0, srcVertexCount: 3, srcIndexOffset: 0x100000000, srcIndexCount: 3, transform: IDENTITY_3X4 }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: 0, srcVertexCount: 3, srcIndexOffset: 0, srcIndexCount: 3, transform: [1e39, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: 0, srcVertexCount: 0, srcIndexOffset: 0, srcIndexCount: 3, transform: IDENTITY_3X4 }]), RangeError);
    assert.throws(() => packMeshPlacements([{ entityId: 1, srcVertexOffset: 0, srcVertexCount: 4, srcIndexOffset: 0, srcIndexCount: 4, transform: IDENTITY_3X4 }]), RangeError);
  });

  it('enforces strict mesh equivalence oracle including micro-scale topology and rejects every failure mode to cpu-fallback', () => {
    const ok = makeBoxPackedMesh(1, 2, 3), mOk = measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length, { offset: 0, count: 24 });
    assert.equal(classifyGpuEquivalence(mOk, BOX_CPU_REF, 10).route, 'gpu');
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(makeBoxPackedMesh(1, 2, 3, 42, { shiftX: 1e-3 }).vf, ok.idx, 0, ok.idx.length), BOX_CPU_REF, 10).route, 'cpu-fallback');
    assert.equal(checkMeshEquivalence({ ...mOk, signedVolume: 24.1 }, BOX_CPU_REF, 10).passed, false);
    const leaky = makeBoxPackedMesh(1, 2, 3, 42, { dropLastTri: true });
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(leaky.vf, leaky.idx, 0, leaky.idx.length), BOX_CPU_REF, 10).report.watertightOk, false);
    // Micro-scale open cube (+/-2e-6) must NOT collapse under welding, and inverted micro-scale winding must fail signOk.
    const tinyOpen = makeBoxPackedMesh(2e-6, 2e-6, 4e-6, 42, { dropTopCap: true });
    const tinyClosed = makeBoxPackedMesh(2e-6, 2e-6, 4e-6, 42);
    const tinyInv = makeBoxPackedMesh(2e-6, 2e-6, 4e-6, 42, { flipWinding: true, flipNormals: true });
    const mTinyClosed = measurePackedGpuMesh(tinyClosed.vf, tinyClosed.idx, 0, tinyClosed.idx.length);
    const tinyRef: CpuReferenceMetrics = { bboxMin: [-2e-6, -2e-6, 0], bboxMax: [2e-6, 2e-6, 4e-6], signedVolume: 6.4e-17, openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: 24, triangleCount: 12 };
    assert.equal(classifyGpuEquivalence(mTinyClosed, tinyRef, 1).route, 'gpu');
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(tinyOpen.vf, tinyOpen.idx, 0, tinyOpen.idx.length), tinyRef, 1).route, 'cpu-fallback');
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(tinyInv.vf, tinyInv.idx, 0, tinyInv.idx.length), tinyRef, 1).report.normalOrientationOk, false);
    // 1e-7-unit rectangle extruded 1e-7 units has |u x v|^2 ~ 1e-28: scale-relative degeneracy check must keep all 12 triangles and accept matching mesh.
    const nanoPack = packParametricExtrusions([{ entityId: 42, kind: ParametricProfileKind.Rectangle, params: [1e-7, 1e-7], depth: 1e-7, transform: IDENTITY_3X4 }]);
    assert.equal(nanoPack.count, 1);
    const nanoEval = evalPackedFastExtrusionsOnCpu(nanoPack);
    const mNano = measurePackedGpuMesh(nanoEval.vf, nanoEval.idx, 0, nanoEval.idx.length);
    assert.equal(mNano.nonDegenerateTris, 12); assert.equal(mNano.openEdges, 0); assert.equal(mNano.nonManifoldEdges, 0);
    const nanoRef: CpuReferenceMetrics = { bboxMin: [-5e-8, -5e-8, 0], bboxMax: [5e-8, 5e-8, 1e-7], signedVolume: 1e-21, openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: 24, triangleCount: 12 };
    assert.equal(classifyGpuEquivalence(mNano, nanoRef, 1e-7).route, 'gpu');
    assert.equal(classifyGpuEquivalence({ ...mNano, signedVolume: -mNano.signedVolume }, nanoRef, 1e-7).report.normalOrientationOk, false);
    const nm = makeBoxPackedMesh(1, 2, 3, 42, { addNonManifoldTri: true }), nmM = measurePackedGpuMesh(nm.vf, nm.idx, 0, nm.idx.length);
    assert.ok(nmM.nonManifoldEdges > 0);
    assert.equal(classifyGpuEquivalence(nmM, { ...BOX_CPU_REF, openEdges: nmM.openEdges }, 10).report.watertightOk, false);
    const flippedN = makeBoxPackedMesh(1, 2, 3, 42, { flipNormals: true });
    assert.equal(classifyGpuEquivalence(measurePackedGpuMesh(flippedN.vf, flippedN.idx, 0, flippedN.idx.length), BOX_CPU_REF, 10).report.normalOrientationOk, false);
    const invWind = makeBoxPackedMesh(1, 2, 3, 42, { flipWinding: true, flipNormals: true }), mInv = measurePackedGpuMesh(invWind.vf, invWind.idx, 0, invWind.idx.length);
    assert.ok(mInv.signedVolume < 0); assert.equal(checkMeshEquivalence(mInv, BOX_CPU_REF, 10).normalOrientationOk, false);
    assert.equal(checkMeshEquivalence(mInv, { ...BOX_CPU_REF, signedVolume: -24 }, 10).passed, true);
    assert.ok(measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length, { offset: 4, count: 20 }).invalidIndices > 0);
    assert.ok(measurePackedGpuMesh(ok.vf, ok.idx, 0, ok.idx.length + 6).invalidIndices > 0);
    const oobDegen = new Uint32Array([...ok.idx, 999, 999, 999]);
    assert.ok(measurePackedGpuMesh(ok.vf, oobDegen, 0, oobDegen.length, { offset: 0, count: 24 }).invalidIndices > 0);
    assert.equal(checkMeshEquivalence(measurePackedGpuMesh(ok.vf, oobDegen, 0, oobDegen.length, { offset: 0, count: 24 }), BOX_CPU_REF, 10).passed, false);
    const nanVerts = new Float32Array(ok.vf); nanVerts[GPU_VERTEX_WORDS + 4] = Number.NaN;
    assert.equal(checkMeshEquivalence(measurePackedGpuMesh(nanVerts, ok.idx, 0, ok.idx.length), BOX_CPU_REF, 10).passed, false);
    assert.equal(checkMeshEquivalence(mOk, BOX_CPU_REF, Number.NaN).passed, false);
    assert.equal(checkMeshEquivalence(mOk, BOX_CPU_REF, 10, { bboxRelTol: Number.POSITIVE_INFINITY }).passed, false);
    assert.equal(checkMeshEquivalence(mOk, BOX_CPU_REF, 10, { volumeRelTol: Number.POSITIVE_INFINITY }).passed, false);
    const flippedOneTri = new Uint32Array(ok.idx); const t = flippedOneTri[1]!; flippedOneTri[1] = flippedOneTri[2]!; flippedOneTri[2] = t;
    assert.ok(measurePackedGpuMesh(ok.vf, flippedOneTri, 0, flippedOneTri.length).nonManifoldEdges > 0);
    // Non-empty GPU coplanar triangle pair whose normals/winding/watertightness/bbox/volume all pass must still fail ONLY on empty CPU reference (triangleCount === 0).
    const coplanarV = new Float32Array([
      0, 0, 0, 0, 0, 1, 0,  1e-5, 0, 0, 0, 0, 1, 0,  0, 1e-5, 0, 0, 0, 1, 0,
      0, 0, 0, 0, 0, -1, 0, 1e-5, 0, 0, 0, 0, -1, 0, 0, 1e-5, 0, 0, 0, -1, 0,
    ]);
    const coplanarM = measurePackedGpuMesh(coplanarV, new Uint32Array([0, 1, 2, 3, 5, 4]), 0, 6);
    assert.equal(coplanarM.nonDegenerateTris, 2);
    assert.equal(coplanarM.openEdges, 0); assert.equal(coplanarM.nonManifoldEdges, 0);
    assert.equal(coplanarM.signedVolume, 0); assert.equal(coplanarM.outwardNormalRatio, 1);
    const emptyRef: CpuReferenceMetrics = { bboxMin: [0, 0, 0], bboxMax: [0, 0, 0], signedVolume: 0, openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: 0, triangleCount: 0 };
    const emptyRes = classifyGpuEquivalence(coplanarM, emptyRef, 100);
    assert.equal(emptyRes.route, 'cpu-fallback');
    assert.equal(emptyRes.report.watertightOk, true); assert.equal(emptyRes.report.normalOrientationOk, true);
    assert.equal(emptyRes.report.reasons.length, 1);
    assert.match(emptyRes.report.reasons[0]!, /empty\/non-empty triangle mismatch/);
    // Dropping one triangle from an open zero-volume planar square leaves 3 open edges (< 4) and same bbox: must still fail watertightOk.
    const halfSquareV = new Float32Array([0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 0]);
    const halfSquareM = measurePackedGpuMesh(halfSquareV, new Uint32Array([0, 1, 2]), 0, 3);
    const fullSquareRef: CpuReferenceMetrics = { bboxMin: [0, 0, 0], bboxMax: [1, 1, 0], signedVolume: 0, openEdges: 4, nonManifoldEdges: 0, outwardNormalRatio: 1, vertexCount: 4, triangleCount: 2 };
    assert.equal(classifyGpuEquivalence(halfSquareM, fullSquareRef, 10).report.watertightOk, false);
    // Closed GPU box (openEdges=0, 12 tris) against closed box + distinct planar triangle (openEdges=3, 13 tris, same volume/bbox) must fail watertightOk.
    assert.equal(classifyGpuEquivalence(mOk, { ...BOX_CPU_REF, openEdges: 3, triangleCount: 13 }, 10).report.watertightOk, false);
  });

  it('handles origin passthrough, required modelSize, async/readback failures, and corrupt spans in readbackBatchAsMeshData', async () => {
    const box = makeBoxPackedMesh(1, 2, 3, 77), paddedVerts = new Float32Array(28 * GPU_VERTEX_WORDS);
    paddedVerts.set(box.vf, 4 * GPU_VERTEX_WORDS);
    const idxClean = new Uint32Array(box.idx.length + 3);
    for (let i = 0; i < box.idx.length; i++) idxClean[i] = box.idx[i]! + 4;
    idxClean.set([4, 4, 4], box.idx.length);
    const makeHandle = (idx: Uint32Array, ready: Promise<GPUError | null> = Promise.resolve(null)): GpuDispatchHandle => ({
      result: { vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, vertexCount: 28, indexCount: idx.length, gpuTimeMs: 0.25, destroy: () => {}, fallbackIndices: [99], spans: [
        { entityId: 77, inputIndex: 0, vertexOffset: 4, vertexCount: 24, indexOffset: 0, indexCount: idx.length, boundsMin: [-1, -2, 0], boundsMax: [1, 2, 3] },
        { entityId: 78, inputIndex: 1, vertexOffset: 0, vertexCount: 4, indexOffset: 0, indexCount: 0, boundsMin: [0, 0, 0], boundsMax: [0, 0, 0] },
      ] },
      fallbackBuffer: {} as GPUBuffer, gpuTimePromise: Promise.resolve(0.25), ready,
    });
    const run = (idx: Uint32Array, opts?: Parameters<typeof readbackBatchAsMeshData>[3], verts = paddedVerts, ready?: Promise<GPUError | null>) => readbackBatchAsMeshData(
      { readback: async () => ({ vertexBytes: verts.buffer, indices: idx, fallbackFlags: new Uint32Array([0, 1]), gpuTimeMs: 0.25 }) },
      makeHandle(idx, ready), [0.8, 0.8, 0.8, 1], opts,
    );
    await assert.rejects(() => run(idxClean, { cpuReferences: [BOX_CPU_REF] }), RangeError);
    const outMissingRef = await run(idxClean, { cpuReferences: [], modelSize: 10 });
    assert.equal(outMissingRef.meshes.length, 0); assert.deepEqual(outMissingRef.fallbackInputIndices, [99, 0, 1]);
    const out = await run(idxClean, { cpuReferences: [BOX_CPU_REF], modelSize: 10, origin: [10, 20, 30] });
    assert.deepEqual(out.fallbackInputIndices, [99, 1]); assert.equal(out.meshes.length, 1);
    assert.deepEqual(out.meshes[0]!.origin, [10, 20, 30]); assert.equal(Math.max(...out.meshes[0]!.indices), 23);
    const outOom = await run(idxClean, undefined, paddedVerts, Promise.resolve({ message: 'out of memory' } as GPUError));
    assert.equal(outOom.meshes.length, 0); assert.deepEqual(outOom.fallbackInputIndices, [99, 0, 1]);
    // Device loss during mapAsync after ready === null still falls back cleanly instead of throwing.
    const outReadbackErr = await readbackBatchAsMeshData(
      { readback: async () => { throw new Error('device lost during mapAsync'); } },
      makeHandle(idxClean), [0.8, 0.8, 0.8, 1],
    );
    assert.equal(outReadbackErr.meshes.length, 0); assert.deepEqual(outReadbackErr.fallbackInputIndices, [99, 0, 1]);
    const outZeroFlagEmpty = await readbackBatchAsMeshData(
      { readback: async () => ({ vertexBytes: paddedVerts.buffer, indices: idxClean, fallbackFlags: new Uint32Array([0, 0]), gpuTimeMs: 0.25 }) },
      makeHandle(idxClean), [0.8, 0.8, 0.8, 1],
    );
    assert.equal(outZeroFlagEmpty.meshes.length, 1); assert.deepEqual(outZeroFlagEmpty.fallbackInputIndices, [99, 1]);
    const outCorrupt = await run(new Uint32Array([...idxClean, 0, 4, 5]));
    assert.equal(outCorrupt.meshes.length, 0); assert.deepEqual(outCorrupt.fallbackInputIndices, [99, 0, 1]);
    const outOobDegen = await run(new Uint32Array([...idxClean, 999, 999, 999]));
    assert.equal(outOobDegen.meshes.length, 0); assert.deepEqual(outOobDegen.fallbackInputIndices, [99, 0, 1]);
    const nanBuf = new Float32Array(paddedVerts); nanBuf[4 * GPU_VERTEX_WORDS + 1] = Number.NaN;
    assert.equal((await run(idxClean, undefined, nanBuf)).meshes.length, 0);
  });

  it('registers Scene GPU batches with owned IDs, model translation, entity deletion, HLOD exclusion, lanes/CPU pick, and device-recovery omissions', async () => {
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = { STORAGE: 0x80, VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, COPY_DST: 0x08, COPY_SRC: 0x04 };
    try {
    const canvas = { width: 200, height: 200, getBoundingClientRect: () => ({ width: 200, height: 200 }) } as unknown as HTMLCanvasElement;
    const makeLostRenderer = () => {
      const r = new Renderer(canvas);
      r['deviceLost'] = true; r['deviceLostGeneration'] = r['initGeneration'];
      r['refreshPlacementBounds'] = () => {};
      r['teardown'] = () => { r['ready'] = false; r['pipeline'] = null; };
      r['initOnce'] = async () => {
        r['pipeline'] = {} as never;
        const dev = r['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
        dev.device = {} as GPUDevice; dev.context = {} as GPUCanvasContext;
      };
      return r;
    };
    const r = makeLostRenderer(), scene = r['scene'];
    assert.equal(scene.hasGpuTessellatedBatches(), false);
    scene.addMeshData({ expressId: 4242, positions: new Float32Array([-5, 0, 0, -4, 0, 0, -4, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    let vDestroyed = 0, iDestroyed = 0;
    const zeroWrites: { buf: GPUBuffer; offset: number; words: number; allZero: boolean }[] = [];
    const mockSpanDev = {
      createBuffer: ({ size }: { size: number }) => ({ size, destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: (buf: GPUBuffer, offset: number, data: ArrayBufferView) => {
          const u = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
          zeroWrites.push({ buf, offset, words: u.length, allZero: u.every((x) => x === 0) });
        },
      },
    } as unknown as GPUDevice;
    const mockSpanPipe = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
    const makeBatch = (id: number, eids: number[], modelIndex?: number): BatchedMesh => ({
      id, colorKey: 'gpu-tess', indexCount: 36 * eids.length, color: [0.7, 0.7, 0.7, 1], expressIds: [...eids],
      modelIndices: eids.map(() => modelIndex),
      vertexBuffer: { destroy: () => { vDestroyed++; } } as unknown as GPUBuffer,
      indexBuffer: { usage: 0x9c, destroy: () => { iDestroyed++; } } as unknown as GPUBuffer,
      bounds: { min: [-1, -2, 0], max: [1, 2, 3] },
    } as BatchedMesh);
    const makeSpannedBatch = (spans: { entityId: number; boundsMin: [number, number, number]; boundsMax: [number, number, number] }[], modelIndex?: number): BatchedMesh => {
      const vb = { destroy: () => { vDestroyed++; } } as unknown as GPUBuffer;
      const ib = { usage: 0x9c, destroy: () => { iDestroyed++; } } as unknown as GPUBuffer;
      return createGpuTessellatedBatchedMesh({
        vertexBuffer: vb, indexBuffer: ib, vertexCount: spans.length * 24, indexCount: spans.length * 36,
        spans: spans.map((sp, i) => ({ ...sp, inputIndex: i, vertexOffset: i * 24, vertexCount: 24, indexOffset: i * 36, indexCount: 36 })),
        fallbackIndices: [], gpuTimeMs: null, destroy: () => { vb.destroy(); ib.destroy(); },
      }, { colorKey: 'gpu-tess', color: [0.7, 0.7, 0.7, 1], device: mockSpanDev, pipeline: mockSpanPipe, modelIndex });
    };
    const b1 = makeBatch(0, [4242]), b2 = makeBatch(0, [9999]);
    // Raw span-less multi-entity and mixed-model GPU batches are rejected before adoption.
    assert.throws(() => scene.addGpuTessellatedBatch(makeBatch(0, [8801, 8802])), RangeError);
    assert.throws(() => scene.addGpuTessellatedBatch({ ...makeBatch(0, [8801, 8802]), modelIndices: [1, 2] }), RangeError);
    assert.throws(() => scene.addGpuTessellatedBatch({ ...makeBatch(0, [8801, 8802]), modelIndices: [undefined, 1] }), RangeError);
    const bMultiNoBounds = makeSpannedBatch([
      { entityId: 8801, boundsMin: [10, 0, 0], boundsMax: [12, 1, 1] },
      { entityId: 8802, boundsMin: [14, 0, 0], boundsMax: [16, 1, 1] },
      { entityId: 8803, boundsMin: [18, 0, 0], boundsMax: [20, 1, 1] },
    ]);
    scene.addGpuTessellatedBatch(b1, collectSpanEntityBounds([{ entityId: 4242, boundsMin: [-1, -2, 0], boundsMax: [1, 2, 3] }]));
    scene.addGpuTessellatedBatch(b2, collectSpanEntityBounds([{ entityId: 9999, boundsMin: [2, 0, 0], boundsMax: [3, 1, 1] }]));
    // Multi-entity batch from createGpuTessellatedBatchedMesh adopted WITHOUT optional entityBounds still registers every span's per-entity box for bounds, raycast, selectRect, and shared-batch deletion.
    scene.addGpuTessellatedBatch(bMultiNoBounds);
    assert.equal(scene.isGpuTessellatedBatch(b1), true);
    assert.deepEqual(scene.getEntityBoundingBox(8803), { min: { x: 18, y: 0, z: 0 }, max: { x: 20, y: 1, z: 1 } });
    assert.equal(scene.removeMeshesForEntities([8801]), 1);
    assert.deepEqual(bMultiNoBounds.bounds, { min: [14, 0, 0], max: [20, 1, 1] });
    assert.notEqual(b1.id, b2.id); assert.strictEqual(scene.getBatchedMeshes(), scene.getBatchedMeshes());
    // Adding CPU mesh data invalidates CPU `boundingBoxes` but must preserve dedicated GPU entity bounds.
    scene.addMeshData({ expressId: 4242, positions: new Float32Array([-6, 0, 0, -5, 0, 0, -5, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    assert.deepEqual(scene.getEntityBoundingBox(4242), { min: { x: -6, y: -2, z: 0 }, max: { x: 1, y: 2, z: 3 } });
    assert.ok(scene.getAllMeshDataExpressIds().includes(9999));
    // PickingManager routes to lanes and CPU fallback raycast hits GPU-only batches when canPickLanes() is false.
    const camera = new Camera(); camera.setPosition(0, 0, 10); camera.setTarget(0, 0, 0);
    let sawLanes = false;
    const pm = new PickingManager(camera, scene, { canPickLanes: () => true, pick: async (...a: unknown[]) => { sawLanes = Boolean(a[11]); return { expressId: 4242 }; } } as unknown as Picker, canvas, () => { throw new Error('unexpected CPU hydration'); });
    assert.equal((await pm.pick(100, 100))?.expressId, 4242); assert.equal(sawLanes, true);
    assert.equal(scene.raycast({ x: 2.5, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 9999);
    assert.equal(scene.raycast({ x: 19, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 8803);
    const camGpu = new Camera(); camGpu.setPosition(2.5, 0.5, 5); camGpu.setTarget(2.5, 0.5, 0);
    const pmGpuOnly = new PickingManager(camGpu, scene, { canPickLanes: () => false, pick: async () => null } as unknown as Picker, canvas, () => { throw new Error('unexpected CPU hydration'); });
    assert.equal((await pmGpuOnly.pick(100, 100))?.expressId, 9999);
    // Model translation moves registered GPU batches + bounds AND applies to batches added afterwards, and preserves modelIndex on raycast/pick fallback.
    const bModel7 = makeBatch(0, [7001], 7);
    scene.addGpuTessellatedBatch(bModel7, collectSpanEntityBounds([{ entityId: 7001, boundsMin: [0, 0, 0], boundsMax: [2, 2, 2] }]));
    assert.equal(scene.setModelTranslation(7, [100, 0, 0]), true);
    assert.deepEqual(bModel7.origin, [100, 0, 0]); assert.deepEqual(bModel7.bounds, { min: [99, -2, 0], max: [101, 2, 3] });
    assert.deepEqual(scene.getEntityBoundingBox(7001), { min: { x: 100, y: 0, z: 0 }, max: { x: 102, y: 2, z: 2 } });
    const rayHitM7 = scene.raycast({ x: 101, y: 1, z: 5 }, { x: 0, y: 0, z: -1 });
    assert.equal(rayHitM7?.expressId, 7001); assert.equal(rayHitM7?.modelIndex, 7);
    const camM7 = new Camera(); camM7.setPosition(101, 1, 5); camM7.setTarget(101, 1, 0);
    const pmM7 = new PickingManager(camM7, scene, { canPickLanes: () => false, pick: async () => null } as unknown as Picker, canvas, () => { throw new Error('unexpected CPU hydration'); });
    const pickM7 = await pmM7.pick(100, 100);
    assert.equal(pickM7?.expressId, 7001); assert.equal(pickM7?.modelIndex, 7);
    // Overlapping multi-model GPU entity preserves modelIndex ambiguity on tie (model 7 has active +100 X translation).
    scene.addGpuTessellatedBatch(makeBatch(0, [7009], 7), collectSpanEntityBounds([{ entityId: 7009, boundsMin: [-50, 0, 0], boundsMax: [-49, 1, 1] }]));
    scene.addGpuTessellatedBatch(makeBatch(0, [7009], 8), collectSpanEntityBounds([{ entityId: 7009, boundsMin: [50, 0, 0], boundsMax: [51, 1, 1] }]));
    const tieHit = scene.raycast({ x: 50.5, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 });
    assert.equal(tieHit?.expressId, 7009); assert.equal(tieHit?.modelIndex, undefined);
    // Two disjoint GPU batches for the SAME entity and model must NOT merge into a phantom raycast hit in the gap.
    scene.addGpuTessellatedBatch(makeBatch(0, [4205], 2), collectSpanEntityBounds([{ entityId: 4205, boundsMin: [0, 30, 0], boundsMax: [1, 31, 1] }]));
    scene.addGpuTessellatedBatch(makeBatch(0, [4205], 2), collectSpanEntityBounds([{ entityId: 4205, boundsMin: [10, 30, 0], boundsMax: [11, 31, 1] }]));
    assert.equal(scene.raycast({ x: 5, y: 30.5, z: 5 }, { x: 0, y: 0, z: -1 }), null);
    assert.equal(scene.raycast({ x: 0.5, y: 30.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 4205);
    assert.equal(scene.raycast({ x: 10.5, y: 30.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 4205);
    // Two disjoint spans for the SAME entity inside ONE batch must also NOT produce a phantom raycast hit in the gap (with or without explicit collectSpanEntityBounds).
    const twoSpanSameEntitySpans = [
      { entityId: 4206, boundsMin: [0, 50, 0] as [number, number, number], boundsMax: [1, 51, 1] as [number, number, number] },
      { entityId: 4206, boundsMin: [10, 50, 0] as [number, number, number], boundsMax: [11, 51, 1] as [number, number, number] },
    ];
    scene.addGpuTessellatedBatch(makeSpannedBatch(twoSpanSameEntitySpans, 2), collectSpanEntityBounds(twoSpanSameEntitySpans));
    assert.equal(scene.raycast({ x: 5, y: 50.5, z: 5 }, { x: 0, y: 0, z: -1 }), null);
    assert.equal(scene.raycast({ x: 0.5, y: 50.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 4206);
    assert.equal(scene.raycast({ x: 10.5, y: 50.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 4206);
    // Rectangle selection confined to the projected gap at x=5 must NOT select 4206, while covering x=0..1 selects it.
    const orthoGap = new Float32Array([1 / 6, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -5 / 6, -50.5, 0, 1]);
    assert.equal(scene.selectRect(95, 95, 105, 105, 200, 200, orthoGap).has(4206), false);
    assert.equal(scene.selectRect(0, 0, 40, 200, 200, 200, orthoGap).has(4206), true);
    // Two single-model GPU batches sharing expressId 4200 retain independent model bounds on translation.
    scene.addGpuTessellatedBatch(makeBatch(0, [4200], 0), collectSpanEntityBounds([{ entityId: 4200, boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] }]));
    scene.addGpuTessellatedBatch(makeBatch(0, [4200], 1), collectSpanEntityBounds([{ entityId: 4200, boundsMin: [10, 0, 0], boundsMax: [11, 1, 1] }]));
    assert.deepEqual(scene.getEntityBoundingBox(4200), { min: { x: 0, y: 0, z: 0 }, max: { x: 11, y: 1, z: 1 } });
    assert.equal(scene.setModelTranslation(0, [100, 0, 0]), true);
    assert.deepEqual(scene.getEntityBoundingBox(4200), { min: { x: 10, y: 0, z: 0 }, max: { x: 101, y: 1, z: 1 } });
    // refineLaneHit resolves GPU batch modelIndex when CPU piece shares expressId in another model and misses OR lies behind the sampled GPU surface.
    scene.addMeshData({ expressId: 4321, modelIndex: 0, geometryItemId: 910, positions: new Float32Array([100, 0, 0, 101, 0, 0, 101, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    scene.addGpuTessellatedBatch(makeBatch(0, [4321], 9), collectSpanEntityBounds([{ entityId: 4321, boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] }]));
    const gpuLaneRefined = refineLaneHit(scene, { expressId: 4321, worldXYZ: { x: 0.5, y: 0.5, z: 0.5 } }, { origin: { x: 0.5, y: 0.5, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(gpuLaneRefined.modelIndex, 9); assert.equal('geometryItemId' in gpuLaneRefined, false);
    const cpuLaneRefined = refineLaneHit(scene, { expressId: 4321, worldXYZ: { x: 200.5, y: 0.5, z: 0 } }, { origin: { x: 200.5, y: 0.5, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(cpuLaneRefined.modelIndex, 0); assert.equal(cpuLaneRefined.geometryItemId, 910);
    // CPU piece with disjoint triangles at z=0 and z=4 bracketing GPU surface at z=2: sampled z=2 must still resolve GPU model 11 unambiguously.
    scene.addMeshData({ expressId: 4322, modelIndex: 0, geometryItemId: 911, positions: new Float32Array([-100, 0, 0, -99, 0, 0, -99, 1, 0, -100, 0, 4, -99, 0, 4, -99, 1, 4]), normals: new Float32Array(18), indices: new Uint32Array([0, 1, 2, 3, 4, 5]), color: [0.5, 0.5, 0.5, 1] });
    scene.addGpuTessellatedBatch(makeBatch(0, [4322], 11), collectSpanEntityBounds([{ entityId: 4322, boundsMin: [0, 0, 1.5], boundsMax: [1, 1, 2.5] }]));
    const frontGpuRefined = refineLaneHit(scene, { expressId: 4322, worldXYZ: { x: 0.8, y: 0.2, z: 2 } }, { origin: { x: 0.8, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(frontGpuRefined.modelIndex, 11); assert.equal('geometryItemId' in frontGpuRefined, false);
    const frontCpuRefined = refineLaneHit(scene, { expressId: 4322, worldXYZ: { x: 0.8, y: 0.2, z: 4 } }, { origin: { x: 0.8, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(frontCpuRefined.modelIndex, 0); assert.equal(frontCpuRefined.geometryItemId, 911);
    // Missing depth (worldXYZ absent) with CPU model 0 hit along ray + GPU model 11 span along ray must NOT report wrong CPU model/item.
    const missingDepthConflict = refineLaneHit(scene, { expressId: 4322 }, { origin: { x: 0.8, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(missingDepthConflict.modelIndex, undefined); assert.equal('geometryItemId' in missingDepthConflict, false);
    // Point (0.8, 0.8, 0) lies inside the AABB and plane of CPU triangle (0,0,0)-(1,0,0)-(0,1,0) but OUTSIDE the triangle itself: GPU hit keeps GPU model 12, while a point inside both preserves ambiguity in both refineLaneHit and Scene.raycast.
    scene.addMeshData({ expressId: 4323, modelIndex: 0, geometryItemId: 912, positions: new Float32Array([-100, 0, 0, -99, 0, 0, -100, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    scene.addGpuTessellatedBatch(makeBatch(0, [4323], 12), collectSpanEntityBounds([{ entityId: 4323, boundsMin: [0, 0, -0.5], boundsMax: [1, 1, 0] }]));
    const coplanarOutsideTri = refineLaneHit(scene, { expressId: 4323, worldXYZ: { x: 0.8, y: 0.8, z: 0 } }, { origin: { x: 0.8, y: 0.8, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(coplanarOutsideTri.modelIndex, 12); assert.equal('geometryItemId' in coplanarOutsideTri, false);
    const sharedSurfaceMiss = refineLaneHit(scene, { expressId: 4323, worldXYZ: { x: 0.2, y: 0.2, z: 0 } }, { origin: { x: 0.8, y: 0.8, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(sharedSurfaceMiss.modelIndex, undefined); assert.equal('geometryItemId' in sharedSurfaceMiss, false);
    const sharedSurfaceHit = refineLaneHit(scene, { expressId: 4323, worldXYZ: { x: 0.2, y: 0.2, z: 0 } }, { origin: { x: 0.2, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(sharedSurfaceHit.modelIndex, undefined); assert.equal('geometryItemId' in sharedSurfaceHit, false);
    const cpuGpuTie = scene.raycast({ x: 0.2, y: 0.2, z: 5 }, { x: 0, y: 0, z: -1 }, new Set([4242, 4321, 4322]));
    assert.equal(cpuGpuTie?.expressId, 4323); assert.equal(cpuGpuTie?.modelIndex, undefined); assert.equal('geometryItemId' in (cpuGpuTie ?? {}), false);
    // Degenerate collinear CPU triangle must never match a sampled GPU surface.
    scene.addMeshData({ expressId: 4324, modelIndex: 0, geometryItemId: 913, positions: new Float32Array([-100, 0, 0, -99, 0, 0, -98, 0, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    scene.addGpuTessellatedBatch(makeBatch(0, [4324], 13), collectSpanEntityBounds([{ entityId: 4324, boundsMin: [0.4, -0.1, -0.5], boundsMax: [0.6, 0.1, 0.5] }]));
    const degenCpuTri = refineLaneHit(scene, { expressId: 4324, worldXYZ: { x: 0.5, y: 0, z: 0 } }, { origin: { x: 0.5, y: 0, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(degenCpuTri.modelIndex, 13); assert.equal('geometryItemId' in degenCpuTri, false);
    // Missing depth omits geometryItemId; equal-distance raycast tie and matching-surface refineLaneHit on the SAME model preserve both modelIndex and geometryItemId, while CPU behind the sampled surface omits geometryItemId.
    scene.addMeshData({ expressId: 4325, modelIndex: 0, geometryItemId: 914, positions: new Float32Array([-100, 0, 0, -99, 0, 0, -99, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    scene.addGpuTessellatedBatch(makeBatch(0, [4325], 0), collectSpanEntityBounds([{ entityId: 4325, boundsMin: [-100, 0, -0.5], boundsMax: [-99, 1, 0] }]));
    const missingDepthSameModel = refineLaneHit(scene, { expressId: 4325 }, { origin: { x: 0.8, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(missingDepthSameModel.modelIndex, 0); assert.equal('geometryItemId' in missingDepthSameModel, false);
    const sameModelSurfaceHit = refineLaneHit(scene, { expressId: 4325, worldXYZ: { x: 0.8, y: 0.2, z: 0 } }, { origin: { x: 0.8, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(sameModelSurfaceHit.modelIndex, 0); assert.equal(sameModelSurfaceHit.geometryItemId, 914);
    const sameModelCpuBehind = refineLaneHit(scene, { expressId: 4325, worldXYZ: { x: 0.8, y: 0.2, z: -0.4 } }, { origin: { x: 0.8, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(sameModelCpuBehind.modelIndex, 0); assert.equal('geometryItemId' in sameModelCpuBehind, false);
    const sameModelTie = scene.raycast({ x: 0.8, y: 0.2, z: 5 }, { x: 0, y: 0, z: -1 }, undefined, new Set([4325]));
    assert.equal(sameModelTie?.expressId, 4325); assert.equal(sameModelTie?.modelIndex, 0); assert.equal(sameModelTie?.geometryItemId, 914);
    // Ambiguous multi-model GPU lane hit without CPU pieces must NOT fall back to an unrelated textured mesh's modelIndex.
    const prevGetTextured = scene.getTexturedMeshes.bind(scene);
    scene.getTexturedMeshes = () => [{ expressId: 7009, modelIndex: 99, bounds: { min: [500, 500, 500], max: [501, 501, 501] } } as ReturnType<typeof prevGetTextured>[number]];
    const ambiguousGpuWithTextured = refineLaneHit(scene, { expressId: 7009, worldXYZ: { x: 50.5, y: 0.5, z: 0.5 } }, { origin: { x: 50.5, y: 0.5, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null);
    assert.equal(ambiguousGpuWithTextured.modelIndex, undefined);
    scene.getTexturedMeshes = prevGetTextured;
    const bModel7Late = makeBatch(0, [7002], 7);
    scene.addGpuTessellatedBatch(bModel7Late, collectSpanEntityBounds([{ entityId: 7002, boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] }]));
    assert.deepEqual(bModel7Late.origin, [100, 0, 0]);
    assert.deepEqual(scene.getEntityBoundingBox(7002), { min: { x: 100, y: 0, z: 0 }, max: { x: 101, y: 1, z: 1 } });
    // Entity deletion removes single-entity GPU batches completely and zeroes ONLY the deleted entity's index span in shared GPU batches, allowing CPU or GPU replacements without hiding or re-exposing stale triangles.
    assert.equal(scene.removeMeshesForEntities([7002]), 1);
    assert.equal(scene.getEntityBoundingBox(7002), null); assert.ok(!scene.getAllMeshDataExpressIds().includes(7002));
    zeroWrites.length = 0;
    const bShared = makeSpannedBatch([
      { entityId: 6001, boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] },
      { entityId: 6002, boundsMin: [5, 0, 0], boundsMax: [6, 1, 1] },
    ], 1);
    scene.addGpuTessellatedBatch(bShared, collectSpanEntityBounds([{ entityId: 6001, boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] }, { entityId: 6002, boundsMin: [5, 0, 0], boundsMax: [6, 1, 1] }]));
    assert.equal(scene.removeMeshesForEntities([6001]), 1);
    assert.equal(zeroWrites.length, 1);
    assert.equal(zeroWrites[0]!.buf, bShared.indexBuffer); assert.equal(zeroWrites[0]!.offset, 0);
    assert.equal(zeroWrites[0]!.words, 36); assert.equal(zeroWrites[0]!.allZero, true);
    assert.deepEqual(bShared.expressIds, [6002]); assert.equal(bShared.entryRevision, 1);
    assert.equal(scene.getEntityBoundingBox(6001), null); assert.ok(scene.getEntityBoundingBox(6002));
    assert.ok(!scene.getAllMeshDataExpressIds().includes(6001) && scene.getAllMeshDataExpressIds().includes(6002));
    assert.deepEqual(bShared.bounds, { min: [5, 0, 0], max: [6, 1, 1] });
    // Re-adding CPU or GPU replacement for 6001 leaves old shared batch containing only 6002 (no global tombstone hiding replacement or re-exposing old triangles).
    scene.addMeshData({ expressId: 6001, modelIndex: 1, positions: new Float32Array([20, 0, 0, 21, 0, 0, 21, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] });
    assert.equal(scene.raycast({ x: 20.8, y: 0.2, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, 6001);
    const bReplacement = makeBatch(0, [6001], 1);
    scene.addGpuTessellatedBatch(bReplacement, collectSpanEntityBounds([{ entityId: 6001, boundsMin: [30, 0, 0], boundsMax: [31, 1, 1] }]));
    assert.deepEqual(bShared.expressIds, [6002]);
    assert.deepEqual(scene.getEntityBoundingBox(6001), { min: { x: 20, y: 0, z: 0 }, max: { x: 31, y: 1, z: 1 } });
    // Normal device recovery reports `'gpu-tessellated-batches'` omission and clears GPU batches/bounds.
    scene['restoreGpuResourcesAfterRecovery'] = () => {};
    const rec = await r.recoverDevice();
    assert.equal(rec.ok, true); if (rec.ok) assert.ok(rec.omissions.includes('gpu-tessellated-batches'));
    assert.equal(scene.hasGpuTessellatedBatches(), false); assert.equal(scene.getEntityBoundingBox(9999), null);
    assert.equal(vDestroyed, 19); assert.equal(iDestroyed, 19);
    // Released-scene recovery also reports `'gpu-tessellated-batches'` omission and clears GPU bounds, preserving modelIndex on released GPU raycast.
    const r2 = makeLostRenderer(), s2 = r2['scene'];
    s2.addGpuTessellatedBatch(makeBatch(0, [7777], 5), collectSpanEntityBounds([{ entityId: 7777, boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] }]));
    s2.releaseGeometryData();
    const relHit = s2.raycast({ x: 0.5, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 });
    assert.equal(relHit?.expressId, 7777); assert.equal(relHit?.modelIndex, 5);
    assert.ok(s2.selectRect(0, 0, 200, 200, 200, 200, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).has(7777));
    r2.setReleasedSceneRebuild(async () => true);
    const rec2 = await r2.recoverDevice();
    assert.equal(rec2.ok, true); if (rec2.ok) assert.ok(rec2.omissions.includes('gpu-tessellated-batches'));
    assert.equal(s2.hasGpuTessellatedBatches(), false); assert.equal(s2.getEntityBoundingBox(7777), null);
    } finally { (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage; }
  });

  it('validates WebGPU error scopes (oom/internal/validation), same-device post-adoption readback, placement index checks, and cleanup', async () => {
    const usage = { STORAGE: 0x80, VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, COPY_DST: 0x08, COPY_SRC: 0x04, MAP_READ: 0x01, QUERY_RESOLVE: 0x200 };
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage, prevMap = (globalThis as { GPUMapMode?: unknown }).GPUMapMode;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = usage; (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      let liveBuffers = 0, liveQueries = 0;
      const makeDevice = (opts?: { failOnBuffer?: number; maxBind?: number; failTimestampMap?: boolean; failFlagMap?: boolean; flagValues?: readonly number[]; scopeError?: Record<string, GPUError | null> }) => {
        let created = 0; const scopes: string[] = []; const copiedSources: GPUBuffer[] = [];
        const owned = new WeakMap<GPUBuffer, { destroyed: boolean; bytes: Uint8Array<ArrayBuffer> }>();
        const dev = {
          features: new Set(['timestamp-query']), limits: { maxStorageBufferBindingSize: opts?.maxBind ?? 128 * 1024 * 1024 },
          pushErrorScope: (f: string) => { scopes.push(f); },
          popErrorScope: async () => opts?.scopeError?.[scopes.pop() ?? ''] ?? null,
          createBuffer: ({ label, size, usage: u }: GPUBufferDescriptor) => {
            created++; if (opts?.failOnBuffer === created) throw new Error('simulated OOM');
            liveBuffers++; const st = { destroyed: false, bytes: new Uint8Array(size) };
            const isFlagRead = label === 'gpu-tess-fallback-read';
            const isTsRead = !isFlagRead && size === 16 && Boolean(u & usage.MAP_READ);
            if (label === 'gpu-tess-fallback' && opts?.flagValues) new Uint32Array(st.bytes.buffer).set(opts.flagValues);
            const buf = {
              size,
              usage: u,
              destroy: () => { if (!st.destroyed) { st.destroyed = true; liveBuffers--; } },
              mapAsync: async () => {
                if (st.destroyed) throw new Error('mapped destroyed buffer');
                if ((opts?.failTimestampMap && isTsRead) || (opts?.failFlagMap && isFlagRead)) throw new Error('device lost');
              },
              getMappedRange: (offset = 0, length = size - offset) => st.bytes.buffer.slice(offset, offset + length), unmap: () => {},
            } as unknown as GPUBuffer;
            owned.set(buf, st); return buf;
          },
          createQuerySet: () => { liveQueries++; let d = false; return { destroy: () => { if (!d) { d = true; liveQueries--; } } }; },
          createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}),
          createCommandEncoder: () => ({
            beginComputePass: () => ({ setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {} }),
            resolveQuerySet: () => {},
            copyBufferToBuffer: (src: GPUBuffer, srcOffset: number, dst: GPUBuffer, dstOffset: number, length: number) => {
              const ss = owned.get(src), ds = owned.get(dst);
              if (!ss || ss.destroyed || !ds || ds.destroyed) throw new Error('invalid copyBufferToBuffer on foreign or destroyed buffer');
              ds.bytes.set(ss.bytes.subarray(srcOffset, srcOffset + length), dstOffset);
              copiedSources.push(src);
            },
            finish: () => ({}),
          }),
          queue: { writeBuffer: () => {}, submit: () => {} },
        } as unknown as GPUDevice;
        return { dev, copiedSources };
      };
      const { dev, copiedSources } = makeDevice({ failTimestampMap: true }), tess = new GpuTessellator(dev);
      const packed = packParametricExtrusions([{ entityId: 42, kind: ParametricProfileKind.Rectangle, params: [2, 2], depth: 4, transform: IDENTITY_3X4 }]);
      const handle = tess.dispatchParametricExtrusions(packed, { measureGpuTime: true, readFallbackFlags: true });
      assert.equal(await handle.ready, null); assert.equal(await handle.gpuTimePromise, null); assert.equal(liveQueries, 0);
      assert.deepEqual(await handle.fallbackFlags, Uint32Array.of(0));
      assert.ok(copiedSources.includes(handle.fallbackBuffer!));
      assert.ok(!copiedSources.includes(handle.result.vertexBuffer) && !copiedSources.includes(handle.result.indexBuffer));
      const mixedFlags = new GpuTessellator(makeDevice({ flagValues: [0, 1] }).dev).dispatchParametricExtrusions(
        packParametricExtrusions([42, 43].map((entityId) => ({ entityId, kind: ParametricProfileKind.Rectangle,
          params: [2, 2], depth: 4, transform: IDENTITY_3X4 }))), { readFallbackFlags: true },
      );
      try {
        assert.deepEqual(await mixedFlags.fallbackFlags, Uint32Array.of(0, 1));
      } finally {
        mixedFlags.result.destroy();
      }
      const fakePipe = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, spans: [], indexCount: 0 }, { colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), { name: 'RangeError', message: /empty or non-triangle/ });
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, spans: [{ ...handle.result.spans[0]!, indexOffset: 0, indexCount: 18 }, { ...handle.result.spans[0]!, entityId: 0x02000001, indexOffset: 18, indexCount: 18 }] }, { colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), { name: 'RangeError', message: /2\^24 lane page/ });
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, indexCount: 60, spans: [{ ...handle.result.spans[0]!, indexOffset: 0, indexCount: 36 }, { ...handle.result.spans[0]!, entityId: 43, indexOffset: 24, indexCount: 36 }] }, { colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), { name: 'RangeError', message: /disjoint index ranges/ });
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, indexCount: 75, spans: [{ ...handle.result.spans[0]!, indexOffset: 0, indexCount: 36 }, { ...handle.result.spans[0]!, entityId: 43, indexOffset: 36, indexCount: 36 }] }, { colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), { name: 'RangeError', message: /without gaps/ });
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, spans: [handle.result.spans[0]!, { ...handle.result.spans[0]!, entityId: 43, indexOffset: 36, indexCount: 0 }] }, { colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), { name: 'RangeError', message: /non-empty and within result bounds/ });
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, spans: [{ ...handle.result.spans[0]!, vertexCount: 0 }] }, { colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), { name: 'RangeError', message: /non-empty and within result bounds/ });
      assert.throws(() => createGpuTessellatedBatchedMesh({ ...handle.result, indexBuffer: { usage: usage.STORAGE | usage.INDEX | usage.COPY_SRC } as unknown as GPUBuffer, spans: [{ ...handle.result.spans[0]!, indexOffset: 0, indexCount: 18 }, { ...handle.result.spans[0]!, entityId: 43, indexOffset: 18, indexCount: 18 }] }, { colorKey: 'k', color: [1, 1, 1, 1], device: dev, pipeline: fakePipe }), { name: 'RangeError', message: /COPY_DST/ });
      // Once flags have been checked, adoption can release the flag buffer.
      const destroyedFallback = handle.fallbackBuffer!;
      const batch = createGpuTessellatedBatchedMesh(handle.result, { colorKey: 'k', color: [1, 1, 1, 1], finish: { metallic: 0.25 }, device: dev, pipeline: fakePipe, origin: [10, 20, 30], dispatchHandle: handle });
      assert.equal(handle.fallbackBuffer, null);
      assert.deepEqual(batch.finish, { metallic: 0.25 });
      assert.deepEqual(batch.bounds, { min: [9, 19, 30], max: [11, 21, 34] });
      copiedSources.length = 0;
      const rbAfterAdopt = await tess.readback(handle.result, handle.fallbackBuffer);
      assert.deepEqual(Array.from(rbAfterAdopt.fallbackFlags), [0]);
      assert.ok(copiedSources.includes(handle.result.vertexBuffer) && copiedSources.includes(handle.result.indexBuffer) && !copiedSources.includes(destroyedFallback));
      batch.vertexBuffer.destroy(); batch.indexBuffer.destroy(); batch.uniformSlot?.release();
      const beforeLostMap = liveBuffers;
      const lostMap = new GpuTessellator(makeDevice({ failFlagMap: true }).dev)
        .dispatchParametricExtrusions(packed, { readFallbackFlags: true });
      assert.equal(await lostMap.ready, null);
      assert.equal(await lostMap.fallbackFlags, null);
      lostMap.result.destroy();
      assert.equal(liveBuffers, beforeLostMap);
      // Async WebGPU OOM and internal error scopes automatically destroy output buffers and report error on `ready`.
      for (const [scope, msg] of [['out-of-memory', 'oom'], ['internal', 'driver internal error']] as const) {
        const before = liveBuffers;
        const errHandle = new GpuTessellator(makeDevice({ scopeError: { [scope]: { message: msg } as GPUError } }).dev).dispatchParametricExtrusions(packed);
        assert.equal((await errHandle.ready)?.message, msg); assert.equal(liveBuffers, before);
      }
      // Synchronous OOM throws and leaks zero buffers.
      const liveBeforeSync = liveBuffers;
      assert.throws(() => new GpuTessellator(makeDevice({ failOnBuffer: 4 }).dev).dispatchParametricExtrusions(packed), /simulated OOM/);
      assert.equal(liveBuffers, liveBeforeSync);
      // Placement source range + local index bounds + async error scope cleanup.
      const pl = packMeshPlacements([{ entityId: 7, srcVertexOffset: 0, srcVertexCount: 4, srcIndexOffset: 0, srcIndexCount: 3, transform: IDENTITY_3X4 }]);
      assert.throws(() => dispatchGpuMeshPlacement(dev, new Float32Array(9), new Float32Array(12), new Uint32Array([0, 1, 3]), pl), RangeError);
      assert.throws(() => dispatchGpuMeshPlacement(dev, new Float32Array(12), new Float32Array(12), new Uint32Array([0, 1]), pl), RangeError);
      assert.throws(() => dispatchGpuMeshPlacement(dev, new Float32Array(12), new Float32Array(12), new Uint32Array([0, 1, 4]), pl), RangeError);
      assert.throws(() => dispatchGpuMeshPlacement(makeDevice({ maxBind: 16 }).dev, new Float32Array(12), new Float32Array(12), new Uint32Array([0, 1, 3]), pl), RangeError);
      const plValErr = dispatchGpuMeshPlacement(makeDevice({ scopeError: { validation: { message: 'bad shader' } as GPUError } }).dev, new Float32Array(12), new Float32Array(12), new Uint32Array([0, 1, 3]), pl);
      assert.equal((await plValErr.ready)?.message, 'bad shader');
      const plOut = dispatchGpuMeshPlacement(dev, new Float32Array(12), new Float32Array(12), new Uint32Array([0, 1, 3]), pl);
      assert.equal(await plOut.ready, null); assert.equal(await plOut.gpuTimePromise, null); plOut.destroy();
    } finally {
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('packs all 8 GPU-matched complex parametric profiles, routes ZShape/overlapping fillets to fallback, and separates fast/complex tiers', () => {
    const complexSamples = [
      { entityId: 500, kind: ParametricProfileKind.RectangleHollow, params: [0.4, 0.3, 0.02, 0, 0, 4], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 501, kind: ParametricProfileKind.RectangleHollow, params: [0.4, 0.3, 0.02, 0.01, 0.02, 4], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 502, kind: ParametricProfileKind.RoundedRectangle, params: [0.4, 0.3, 0.05, 4], depth: 2, transform: IDENTITY_3X4 },
      { entityId: 503, kind: ParametricProfileKind.IShape, params: [0.3, 0.5, 0.02, 0.03, 0.01, 4], depth: 4, transform: IDENTITY_3X4 },
      { entityId: 504, kind: ParametricProfileKind.AsymmetricIShape, params: [0.3, 0.5, 0.02, 0.03, 0.2, 0.025], depth: 4, transform: IDENTITY_3X4 },
      { entityId: 505, kind: ParametricProfileKind.LShape, params: [0.2, 0.15, 0.02, 0.01, 0.005, 4], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 506, kind: ParametricProfileKind.UShape, params: [0.3, 0.12, 0.015, 0.02, 0.01, 0.005, 4], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 507, kind: ParametricProfileKind.TShape, params: [0.3, 0.2, 0.02, 0.025, 0.01, 0.005, 0.005, 4], depth: 3, transform: IDENTITY_3X4 },
      { entityId: 508, kind: ParametricProfileKind.CShape, params: [0.3, 0.15, 0.015, 0.04], depth: 3, transform: IDENTITY_3X4 },
    ];
    const invalidSamples = [
      { entityId: 600, kind: ParametricProfileKind.RectangleHollow, params: [0.4, 0.3, 0.15], depth: 2, transform: IDENTITY_3X4 }, // 2*wall == height
      { entityId: 601, kind: ParametricProfileKind.IShape, params: [0.3, 0.5, 0.3, 0.03], depth: 2, transform: IDENTITY_3X4 }, // web == width
      { entityId: 602, kind: ParametricProfileKind.IShape, params: [0.3, 0.1, 0.02, 0.03, 0.03, 4], depth: 2, transform: IDENTITY_3X4 }, // 2*fillet > webH (overlapping fillets)
      { entityId: 603, kind: ParametricProfileKind.AsymmetricIShape, params: [0.3, 0.5, 0.02, 0.3, 0.2, 0.2], depth: 2, transform: IDENTITY_3X4 }, // flanges == depth
      { entityId: 604, kind: ParametricProfileKind.LShape, params: [0.2, 0.15, 0.02, 0.01, 0.03, 4], depth: 2, transform: IDENTITY_3X4 }, // edgeRadius > thickness
      { entityId: 605, kind: ParametricProfileKind.UShape, params: [0.3, 0.12, 0.02, 0.02, 0.06, 0.05, 4], depth: 2, transform: IDENTITY_3X4 }, // fillet+edge > flangeShelf
      { entityId: 606, kind: ParametricProfileKind.CShape, params: [0.3, 0.15, 0.02, 0.02], depth: 2, transform: IDENTITY_3X4 }, // girth == wall
      { entityId: 607, kind: ParametricProfileKind.ZShape, params: [0.3, 0.12, 0.015, 0.02], depth: 3, transform: IDENTITY_3X4 }, // routed to CPU for parity
      { entityId: 608, kind: ParametricProfileKind.RoundedRectangle, params: [0.4, 0.3, 0.05, 20], depth: 2, transform: IDENTITY_3X4 }, // 4*(20+1) = 84 > MAX_PARAM_POLY_VERTS
    ];
    const mixed = packParametricExtrusions([
      ...complexSamples,
      { entityId: 510, kind: ParametricProfileKind.Rectangle, params: [1, 2], depth: 3, transform: IDENTITY_3X4 },
      ...invalidSamples,
    ]);
    assert.equal(mixed.fastCount, 1);
    assert.equal(mixed.count, complexSamples.length + 1);
    assert.deepEqual(mixed.fallbackIndices, invalidSamples.map((_, i) => complexSamples.length + 1 + i));
    for (const s of complexSamples) assert.equal(isFastAnalyticKind(s.kind), false);
    assert.equal(parametricExtrusionBudget(ParametricProfileKind.ZShape, [0.3, 0.12, 0.015, 0.02]), null);
    // Default fillet segs resolved to 6 in descriptor slot.
    const defaultFillet = packParametricExtrusions([{ entityId: 520, kind: ParametricProfileKind.IShape, params: [0.3, 0.5, 0.02, 0.03, 0.01, 0], depth: 2, transform: IDENTITY_3X4 }]);
    const f = new Float32Array(defaultFillet.descriptors);
    assert.equal(f[8 + 5], 6);
  });

  it('packs 4-tier arbitrary polygon extrusions with f64 rebasing, strict hole containment, and sliver guards', () => {
    assert.equal(typeof gpuTess.packArbitraryExtrusions, 'function');
    const circlePts = (n: number, r: number, ccw = true): number[] => {
      const pts: number[] = [];
      for (let i = 0; i < n; i++) {
        const a = (ccw ? 1 : -1) * (2 * Math.PI * i) / n;
        pts.push(r * Math.cos(a), r * Math.sin(a));
      }
      return pts;
    };

    const packed = gpuTess.packArbitraryExtrusions([
      // Tiny (CW outer with closing dup + collinear midpoint -> sanitized to 4 CCW verts, 0 holes)
      { entityId: 700, outer: [0, 0, 0, 1, 0, 2, 2, 2, 2, 0, 0, 0], depth: 3, transform: IDENTITY_3X4 },
      // Tiny at LV95 georef coordinates (0.30 x 0.20 m at 2,600,000 / 1,200,000) with RTC transform -> exact f64 rebase!
      { entityId: 704, outer: [2600000, 1200000, 2600000.3, 1200000, 2600000.3, 1200000.2, 2600000, 1200000.2], depth: 1, transform: [1, 0, 0, -2600000, 0, 1, 0, -1200000, 0, 0, 1, 0] },
      // Small (24 verts, 0 holes)
      { entityId: 701, outer: circlePts(24, 2, true), depth: 2, transform: IDENTITY_3X4 },
      // Med (4 outer + 1 hole of 4 verts -> bridged = 10 <= 64, CCW hole -> normalized CW)
      { entityId: 702, outer: [0, 0, 4, 0, 4, 4, 0, 4], holes: [[1, 1, 2, 1, 2, 2, 1, 2]], depth: 1.5, transform: IDENTITY_3X4 },
      // General (80 verts, 0 holes -> > 64 and <= 192)
      { entityId: 703, outer: circlePts(80, 5, true), depth: 1, transform: IDENTITY_3X4 },
      // Fallbacks: > 192 verts, odd coords, NaN, collinear sliver, outside hole, touching hole, > 32 holes, singular matrix, un-rebased LV95
      { entityId: 800, outer: circlePts(200, 5, true), depth: 1, transform: IDENTITY_3X4 },
      { entityId: 801, outer: [0, 0, 1, 0, 1], depth: 1, transform: IDENTITY_3X4 },
      { entityId: 802, outer: [0, 0, Number.NaN, 0, 1, 1], depth: 1, transform: IDENTITY_3X4 },
      { entityId: 803, outer: [0, 0, 1, 1.0000001, 2, 2], depth: 1, transform: IDENTITY_3X4 },
      { entityId: 804, outer: [0, 0, 4, 0, 4, 4, 0, 4], holes: [[10, 10, 11, 10, 11, 11, 10, 11]], depth: 1, transform: IDENTITY_3X4 },
      { entityId: 805, outer: [0, 0, 4, 0, 4, 4, 0, 4], holes: [[0, 1, 1, 1, 1, 2, 0, 2]], depth: 1, transform: IDENTITY_3X4 },
      { entityId: 806, outer: [0, 0, 4, 0, 4, 4, 0, 4], holes: Array.from({ length: 33 }, () => [1, 1, 1.1, 1, 1.1, 1.1]), depth: 1, transform: IDENTITY_3X4 },
      { entityId: 807, outer: [0, 0, 2, 0, 2, 2, 0, 2], depth: 1, transform: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
      { entityId: 808, outer: [2600000, 1200000, 2600000.3, 1200000, 2600000.3, 1200000.2, 2600000, 1200000.2], depth: 1, transform: IDENTITY_3X4 },
    ]);
    assert.equal(packed.count, 5);
    assert.equal(packed.tinyCount, 2);
    assert.equal(packed.smallCount, 3);
    assert.equal(packed.medCount, 4);
    assert.deepEqual(packed.fallbackIndices, [5, 6, 7, 8, 9, 10, 11, 12, 13]);
    // Verify RTC-rebased LV95 outline retained exact 0.30 x 0.20 m bounds (< 1e-4 m error).
    const lvSpan = packed.spans[1]!;
    assert.equal(lvSpan.entityId, 704);
    assert.ok(Math.abs((lvSpan.boundsMax[0] - lvSpan.boundsMin[0]) - 0.3) < 1e-4);
    assert.ok(Math.abs((lvSpan.boundsMax[1] - lvSpan.boundsMin[1]) - 0.2) < 1e-4);
    const u = new Uint32Array(packed.descriptors);
    assert.equal(u[2], 4);
    const p = packed.points;
    let tinyArea2 = 0;
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; tinyArea2 += p[i * 2]! * p[j * 2 + 1]! - p[j * 2]! * p[i * 2 + 1]!; }
    assert.ok(tinyArea2 > 0);
    // Med item (k = 3, stride = 28 words) with 1 hole normalized CW.
    const medOff = 3 * 28;
    assert.equal(u[medOff + 0], 702);
    assert.equal(u[medOff + 2], 4);
    assert.equal(u[medOff + 4], 1);
    assert.equal(packed.holeMeta[1], 4);
    const hPtOff = packed.holeMeta[0]!;
    let holeArea2 = 0;
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; holeArea2 += p[(hPtOff + i) * 2]! * p[(hPtOff + j) * 2 + 1]! - p[(hPtOff + j) * 2]! * p[(hPtOff + i) * 2 + 1]!; }
    assert.ok(holeArea2 < 0);
  });

  it('dispatches dual-tier parametric and 4-tier arbitrary extrusions with error-scope cleanup and pipeline rollback', async () => {
    assert.equal(typeof gpuTess.packArbitraryExtrusions, 'function');
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    const prevMap = (globalThis as { GPUMapMode?: unknown }).GPUMapMode;
    const usage = { STORAGE: 0x80, VERTEX: 0x20, INDEX: 0x10, COPY_SRC: 0x04, COPY_DST: 0x08, MAP_READ: 0x01, UNIFORM: 0x40, QUERY_RESOLVE: 0x200 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = usage;
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      let liveBuffers = 0;
      const makeDevice = (opts?: { failOnBuffer?: number; scopeError?: Record<string, GPUError | null>; maxBind?: number }) => {
        let created = 0;
        const scopes: string[] = [];
        const dispatchedPipelines: string[] = [];
        const dev = {
          features: new Set<string>(),
          limits: opts?.maxBind ? { maxStorageBufferBindingSize: opts.maxBind } : {},
          pushErrorScope: (filter: string) => { scopes.push(filter); },
          popErrorScope: async () => opts?.scopeError?.[scopes.pop() ?? ''] ?? null,
          createBuffer: () => {
            created++;
            if (opts?.failOnBuffer && created === opts.failOnBuffer) throw new Error('simulated OOM');
            liveBuffers++; let destroyed = false;
            return { destroy: () => { if (!destroyed) { destroyed = true; liveBuffers--; } } } as unknown as GPUBuffer;
          },
          createShaderModule: (d: { label: string }) => ({ label: d.label }),
          createComputePipeline: (d: { label: string }) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
          createBindGroup: () => ({}),
          createCommandEncoder: () => ({
            beginComputePass: () => ({
              setPipeline: (p: { label: string }) => { dispatchedPipelines.push(p.label); },
              setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {},
            }),
            finish: () => ({}),
          }),
          queue: { writeBuffer: () => {}, submit: () => {} },
        } as unknown as GPUDevice;
        return { dev, dispatchedPipelines };
      };

      const circlePts = (n: number): number[] => Array.from({ length: n * 2 }, (_, k) => (k % 2 === 0 ? Math.cos(Math.PI * k / n) : Math.sin(Math.PI * k / n)));
      const paramBatch = packParametricExtrusions([
        { entityId: 1, kind: ParametricProfileKind.Rectangle, params: [2, 2], depth: 3, transform: IDENTITY_3X4 },
        { entityId: 2, kind: ParametricProfileKind.IShape, params: [0.3, 0.5, 0.02, 0.03], depth: 4, transform: IDENTITY_3X4 },
      ]);
      const arbBatch = gpuTess.packArbitraryExtrusions([
        { entityId: 10, outer: [0, 0, 2, 0, 2, 2, 0, 2], depth: 2, transform: IDENTITY_3X4 },
        { entityId: 11, outer: circlePts(24), depth: 2, transform: IDENTITY_3X4 },
        { entityId: 12, outer: [0, 0, 4, 0, 4, 4, 0, 4], holes: [[1, 1, 2, 1, 2, 2, 1, 2]], depth: 2, transform: IDENTITY_3X4 },
        { entityId: 13, outer: circlePts(80), depth: 2, transform: IDENTITY_3X4 },
      ]);

      const { dev, dispatchedPipelines } = makeDevice();
      const tess = new GpuTessellator(dev);
      assert.equal(typeof tess.dispatchArbitraryExtrusions, 'function');
      const pHandle = tess.dispatchParametricExtrusions(paramBatch);
      assert.equal(await pHandle.ready, null);
      assert.deepEqual(dispatchedPipelines, ['gpu-tess-param-fast', 'gpu-tess-param-complex']);
      pHandle.result.destroy();

      dispatchedPipelines.length = 0;
      const aHandle = tess.dispatchArbitraryExtrusions(arbBatch);
      assert.equal(await aHandle.ready, null);
      assert.deepEqual(dispatchedPipelines, ['gpu-tess-arb-tiny', 'gpu-tess-arb-small', 'gpu-tess-arb-med', 'gpu-tess-arb-general']);
      aHandle.result.destroy();
      assert.equal(liveBuffers, 0);

      // Async WebGPU OOM rolls back output buffers and newly created pipelines.
      const oomDev = makeDevice({ scopeError: { 'out-of-memory': { message: 'arb oom' } as GPUError } });
      const oomTess = new GpuTessellator(oomDev.dev);
      const oomHandle = oomTess.dispatchArbitraryExtrusions(arbBatch);
      assert.equal((await oomHandle.ready)?.message, 'arb oom');
      assert.equal(liveBuffers, 0);

      // Sync OOM and storage binding limit reject cleanly with zero buffer leaks.
      assert.throws(() => new GpuTessellator(makeDevice({ failOnBuffer: 5 }).dev).dispatchArbitraryExtrusions(arbBatch), /simulated OOM/);
      assert.equal(liveBuffers, 0);
      assert.throws(() => new GpuTessellator(makeDevice({ maxBind: 16 }).dev).dispatchArbitraryExtrusions(arbBatch), RangeError);
      assert.equal(liveBuffers, 0);
    } finally {
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('packs swept disks, revolved solids, and surface-curve sweeps with bounds, frame modes, and fallback guards', () => {
    assert.equal(typeof gpuTess.packSweptDisks, 'function');
    assert.equal(typeof gpuTess.packRevolvedSolids, 'function');
    assert.equal(typeof gpuTess.packSurfaceCurveSweeps, 'function');

    const disks = gpuTess.packSweptDisks([
      // Solid open tube (3 stations, 12 segs -> 3*12 + 2 = 38 verts, (2*12*2 + 2*12)*3 = 216 indices)
      { entityId: 900, points: [0, 0, 0, 0, 0, 2, 1, 0, 4], radius: 0.1, segments: 12, transform: IDENTITY_3X4 },
      // Hollow closed preframed torus-like run with closing duplicate & mitre-stretched axes (5 raw -> 4 stations)
      {
        entityId: 901, points: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0], radius: 0.2, innerRadius: 0.1, segments: 8, closed: true,
        uAxes: [0, 0, 3, 0, 0, 1, 0, 0, 1, 0, 0, 1], vAxes: [0, 1, 0, -1, 0, 0, 0, -1, 0, 1, 0, 0], transform: IDENTITY_3X4,
      },
      // Fallbacks: < 2 stations, inner >= outer, odd coords, singular transform, non-finite radius, closed 2-station, subnormal innerR
      { entityId: 910, points: [0, 0, 0], radius: 0.1, segments: 8, transform: IDENTITY_3X4 },
      { entityId: 911, points: [0, 0, 0, 0, 0, 1], radius: 0.1, innerRadius: 0.1, segments: 8, transform: IDENTITY_3X4 },
      { entityId: 912, points: [0, 0, 0, 1, 2], radius: 0.1, segments: 8, transform: IDENTITY_3X4 },
      { entityId: 913, points: [0, 0, 0, 0, 0, 1], radius: 0.1, segments: 8, transform: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
      { entityId: 914, points: [0, 0, 0, 0, 0, 1], radius: Number.NaN, segments: 8, transform: IDENTITY_3X4 },
      { entityId: 915, points: [0, 0, 0, 1, 0, 0], radius: 0.1, segments: 8, closed: true, transform: IDENTITY_3X4 },
      { entityId: 916, points: [0, 0, 0, 0, 0, 1], radius: 0.1, innerRadius: 1e-40, segments: 8, transform: IDENTITY_3X4 },
    ]);
    assert.equal(disks.count, 2);
    assert.equal(disks.totalStations, 7);
    assert.equal(disks.totalRingWork, 36 + 64);
    assert.equal(disks.spans[0]!.vertexCount, 38);
    assert.equal(disks.spans[0]!.indexCount, 216);
    assert.equal(disks.spans[1]!.vertexCount, 64);
    // Stretched uAxis length 3 + vAxis length 1 pads radius 0.2 by at least 0.8 (exceeding old 1.5x = 0.3).
    assert.ok(disks.spans[1]!.boundsMax[2] >= 0.79);
    // Explicit hollow flag bit (4) + preframed (2) + closed (1) = 7 on second descriptor.
    assert.equal(new Uint32Array(disks.descriptors)[28 + 8], 7);
    assert.deepEqual(disks.fallbackIndices, [2, 3, 4, 5, 6, 7, 8]);

    const rev = gpuTess.packRevolvedSolids([
      // Partial revolution (90 deg, 8 segs, 4-vert square)
      { entityId: 920, outer: [1, 0, 2, 0, 2, 1, 1, 1], axisLocation: [0, 0, 0], axisDirection: [0, 2, 0], angle: Math.PI / 2, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
      // Full revolution with 1 hole (unit-normalized axisDirection)
      { entityId: 921, outer: [1, 0, 3, 0, 3, 2, 1, 2], holes: [[1.5, 0.5, 2.5, 0.5, 2.5, 1.5, 1.5, 1.5]], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI * 2, segments: 12, fullCircle: true, transform: IDENTITY_3X4 },
      // Partial revolution WITH hole: 4 outer + 4 hole -> 10 bridged cap verts -> 2*(10-2)=16 cap tris + 8*8*2=128 wall tris = 144 tris (432 verts/indices)
      { entityId: 922, outer: [1, 0, 3, 0, 3, 2, 1, 2], holes: [[1.5, 0.5, 2.5, 0.5, 2.5, 1.5, 1.5, 1.5]], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: 1, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
      // Fallbacks: zero axisDir, zero angle partial, out-of-XY axis, TDR segments > 512, hole outside outer, axis crossing.
      { entityId: 930, outer: [1, 0, 2, 0, 2, 1, 1, 1], axisLocation: [0, 0, 0], axisDirection: [0, 0, 0], angle: 1, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
      { entityId: 931, outer: [1, 0, 2, 0, 2, 1, 1, 1], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: 0, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
      { entityId: 933, outer: [1, 0, 2, 0, 2, 1, 1, 1], axisLocation: [0, 0, 0], axisDirection: [0, 0, 1], angle: Math.PI, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
      { entityId: 934, outer: [1, 0, 2, 0, 2, 1, 1, 1], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI * 2, segments: 600, fullCircle: true, transform: IDENTITY_3X4 },
      { entityId: 935, outer: [1, 0, 3, 0, 3, 2, 1, 2], holes: [[5, 5, 6, 5, 6, 6, 5, 6]], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI * 2, segments: 8, fullCircle: true, transform: IDENTITY_3X4 },
      // A profile on both sides of the revolution axis has opposing orbital velocities (#12952).
      { entityId: 936, outer: [1, 0, 3, 0, 3, 2, 1, 2], axisLocation: [2, 0, 0], axisDirection: [0, -1, 0], angle: Math.PI, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
    ]);
    assert.equal(rev.count, 3);
    assert.equal(rev.spans[2]!.vertexCount, 432);
    assert.equal(rev.spans[2]!.indexCount, 432);
    assert.deepEqual(rev.fallbackIndices, [3, 4, 5, 6, 7, 8]);
    const rf = new Float32Array(rev.descriptors);
    assert.ok(Math.abs(rf[17]! - 1) < 1e-6); // axisDirection normalized from [0,2,0] to [0,1,0]

    const surf = gpuTess.packSurfaceCurveSweeps([
      // Open projected-roll sweep
      { entityId: 940, outer: [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5], points: [0, 0, 0, 0, 5, 0], rollMode: 'projected', rollVector: [1, 0, 0], transform: IDENTITY_3X4 },
      // Closed 90° square frame with closing duplicate (5 raw -> 4 stations, mitre corners stretched by sqrt(2))
      { entityId: 941, outer: [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5], points: [0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0, 0, 0, 0], rollMode: 'projected', rollVector: [0, 0, 1], closed: true, transform: IDENTITY_3X4 },
      // Open sweep WITH hole: 1 strip * 8 pts * 2 = 16 wall tris + 2*(10-2)=16 cap tris = 32 tris (96 verts/indices)
      { entityId: 942, outer: [0, 0, 4, 0, 4, 4, 0, 4], holes: [[1, 1, 2, 1, 2, 2, 1, 2]], points: [0, 0, 0, 0, 0, 3], transform: IDENTITY_3X4 },
      // Closed sweep WITH hole: 4 strips * 8 pts * 2 = 64 wall tris, 0 cap tris = 192 verts/indices
      { entityId: 943, outer: [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5], holes: [[-0.2, -0.2, 0.2, -0.2, 0.2, 0.2, -0.2, 0.2]], points: [0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0, 0, 0, 0], rollMode: 'projected', rollVector: [0, 0, 1], closed: true, transform: IDENTITY_3X4 },
      // Fallbacks: < 2 stations, hole outside outer, non-finite point, closed 2-station
      { entityId: 950, outer: [0, 0, 1, 0, 1, 1], points: [0, 0, 0], transform: IDENTITY_3X4 },
      { entityId: 951, outer: [0, 0, 4, 0, 4, 4, 0, 4], holes: [[10, 10, 11, 10, 11, 11, 10, 11]], points: [0, 0, 0, 0, 0, 3], transform: IDENTITY_3X4 },
      { entityId: 952, outer: [0, 0, 1, 0, 1, 1], points: [0, 0, 0, Number.POSITIVE_INFINITY, 0, 1], transform: IDENTITY_3X4 },
      { entityId: 953, outer: [0, 0, 1, 0, 1, 1], points: [0, 0, 0, 1, 0, 0], closed: true, transform: IDENTITY_3X4 },
    ]);
    assert.equal(surf.count, 4);
    assert.equal(surf.spans[2]!.vertexCount, 96);
    assert.equal(surf.spans[2]!.indexCount, 96);
    assert.equal(surf.spans[3]!.vertexCount, 192);
    assert.equal(surf.spans[3]!.indexCount, 192);
    assert.deepEqual(surf.fallbackIndices, [4, 5, 6, 7]);
    // Projected roll along +Y with ref +X puts perp1 = +X, perp2 = +Y x +X = -Z.
    assert.ok(Math.abs(surf.frames3d[4]! - 1) < 1e-6 && Math.abs(surf.frames3d[10]! + 1) < 1e-6);
    // Second sweep deduplicated 5 -> 4 stations, and its mitred corner perp2 stretches to sqrt(2); 3rd adds 2, 4th adds 4 (total 12).
    const st2Off = 2 * 12;
    assert.equal(surf.frames3d.length, 12 * 12);
    assert.ok(Math.abs(Math.hypot(surf.frames3d[st2Off + 8]!, surf.frames3d[st2Off + 9]!, surf.frames3d[st2Off + 10]!) - Math.SQRT2) < 1e-4);

    // Bridged-vertex cap boundary on partial revolve (30+32+2=64 accepted, 30+33+2=65 fallback) vs full-circle (30+34=64 accepted, 30+35=65 fallback)
    const ringCircle = (n: number, r: number, cx = 0) => Array.from({ length: n * 2 }, (_, k) => {
      const a = (2 * Math.PI * Math.floor(k / 2)) / n;
      return k % 2 === 0 ? cx + r * Math.cos(a) : r * Math.sin(a);
    });
    const revBound = gpuTess.packRevolvedSolids([
      { entityId: 956, outer: ringCircle(30, 5, 10), holes: [ringCircle(32, 2, 10)], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: 1, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
      { entityId: 957, outer: ringCircle(30, 5, 10), holes: [ringCircle(33, 2, 10)], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: 1, segments: 8, fullCircle: false, transform: IDENTITY_3X4 },
      { entityId: 958, outer: ringCircle(30, 5, 10), holes: [ringCircle(34, 2, 10)], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI * 2, segments: 8, fullCircle: true, transform: IDENTITY_3X4 },
      { entityId: 959, outer: ringCircle(30, 5, 10), holes: [ringCircle(35, 2, 10)], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI * 2, segments: 8, fullCircle: true, transform: IDENTITY_3X4 },
    ]);
    assert.equal(revBound.count, 2);
    assert.deepEqual(revBound.fallbackIndices, [1, 3]);

    // Oversized outer + hole rings must fall back before O(N*M) hole-containment checks in all three packers.
    const bigOuter = ringCircle(2000, 10, 15);
    const bigHole = ringCircle(2000, 5, 15);
    const arbBig = gpuTess.packArbitraryExtrusions([{ entityId: 960, outer: bigOuter, holes: [bigHole], depth: 1, transform: IDENTITY_3X4 }]);
    assert.equal(arbBig.count, 0);
    assert.deepEqual(arbBig.fallbackIndices, [0]);
    const revBig = gpuTess.packRevolvedSolids([{ entityId: 961, outer: bigOuter, holes: [bigHole], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI * 2, segments: 12, fullCircle: true, transform: IDENTITY_3X4 }]);
    assert.equal(revBig.count, 0);
    assert.deepEqual(revBig.fallbackIndices, [0]);
    const surfBig = gpuTess.packSurfaceCurveSweeps([{ entityId: 962, outer: bigOuter, holes: [bigHole], points: [0, 0, 0, 0, 0, 3], transform: IDENTITY_3X4 }]);
    assert.equal(surfBig.count, 0);
    assert.deepEqual(surfBig.fallbackIndices, [0]);
  });

  it('dispatches swept disks, revolved solids, and surface-curve sweeps with error-scope cleanup', async () => {
    assert.equal(typeof gpuTess.packSweptDisks, 'function');
    assert.equal(typeof gpuTess.packRevolvedSolids, 'function');
    assert.equal(typeof gpuTess.packSurfaceCurveSweeps, 'function');
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    const prevMap = (globalThis as { GPUMapMode?: unknown }).GPUMapMode;
    const usage = { STORAGE: 0x80, VERTEX: 0x20, INDEX: 0x10, COPY_SRC: 0x04, COPY_DST: 0x08, MAP_READ: 0x01, UNIFORM: 0x40, QUERY_RESOLVE: 0x200 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = usage;
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      let liveBuffers = 0;
      const makeDevice = (opts?: { scopeError?: Record<string, GPUError | null>; maxBind?: number }) => {
        const scopes: string[] = [];
        const dispatched: string[] = [];
        const dev = {
          features: new Set<string>(),
          limits: opts?.maxBind ? { maxStorageBufferBindingSize: opts.maxBind } : {},
          pushErrorScope: (filter: string) => { scopes.push(filter); },
          popErrorScope: async () => opts?.scopeError?.[scopes.pop() ?? ''] ?? null,
          createBuffer: () => {
            liveBuffers++; let d = false;
            return { destroy: () => { if (!d) { d = true; liveBuffers--; } } } as unknown as GPUBuffer;
          },
          createShaderModule: (s: { label: string }) => ({ label: s.label }),
          createComputePipeline: (s: { label: string }) => ({ label: s.label, getBindGroupLayout: () => ({}) }),
          createBindGroup: () => ({}),
          createCommandEncoder: () => ({
            beginComputePass: () => ({
              setPipeline: (p: { label: string }) => { dispatched.push(p.label); },
              setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {},
            }),
            finish: () => ({}),
          }),
          queue: { writeBuffer: () => {}, submit: () => {} },
        } as unknown as GPUDevice;
        return { dev, dispatched };
      };

      const { dev, dispatched } = makeDevice();
      const tess = new GpuTessellator(dev);
      assert.equal(typeof tess.dispatchSweptDisks, 'function');
      assert.equal(typeof tess.dispatchRevolvedSolids, 'function');
      assert.equal(typeof tess.dispatchSurfaceCurveSweeps, 'function');

      const dBatch = gpuTess.packSweptDisks([{ entityId: 1, points: [0, 0, 0, 0, 0, 3], radius: 0.1, segments: 8, transform: IDENTITY_3X4 }]);
      const rBatch = gpuTess.packRevolvedSolids([{ entityId: 2, outer: [1, 0, 2, 0, 2, 1, 1, 1], axisLocation: [0, 0, 0], axisDirection: [0, 1, 0], angle: Math.PI, segments: 8, fullCircle: false, transform: IDENTITY_3X4 }]);
      const sBatch = gpuTess.packSurfaceCurveSweeps([{ entityId: 3, outer: [0, 0, 1, 0, 1, 1, 0, 1], points: [0, 0, 0, 0, 0, 3], transform: IDENTITY_3X4 }]);

      const dh = tess.dispatchSweptDisks(dBatch);
      const rh = tess.dispatchRevolvedSolids(rBatch);
      const sh = tess.dispatchSurfaceCurveSweeps(sBatch);
      assert.equal(await dh.ready, null);
      assert.equal(await rh.ready, null);
      assert.equal(await sh.ready, null);
      assert.deepEqual(dispatched, ['gpu-tess-disk-frames', 'gpu-tess-disk-tube', 'gpu-tess-revolved', 'gpu-tess-surface-sweep']);
      dh.result.destroy(); rh.result.destroy(); sh.result.destroy();
      assert.equal(liveBuffers, 0);

      // Async WebGPU OOM rolls back buffers cleanly across all 3 sweep dispatchers.
      for (const run of [
        (t: GpuTessellator) => t.dispatchSweptDisks(dBatch),
        (t: GpuTessellator) => t.dispatchRevolvedSolids(rBatch),
        (t: GpuTessellator) => t.dispatchSurfaceCurveSweeps(sBatch),
      ]) {
        const h = run(new GpuTessellator(makeDevice({ scopeError: { 'out-of-memory': { message: 'sweep oom' } as GPUError } }).dev));
        assert.equal((await h.ready)?.message, 'sweep oom');
        assert.equal(liveBuffers, 0);
      }
      assert.throws(() => new GpuTessellator(makeDevice({ maxBind: 16 }).dev).dispatchSweptDisks(dBatch), RangeError);
      assert.equal(liveBuffers, 0);
    } finally {
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('decodes IFGP v1 binary blobs across all 5 kinds, splits lane pages, preserves & translates GPU batches, and supports readback', async () => {
    assert.equal(typeof gpuTess.decodeGpuParametricBlob, 'function');
    assert.equal(typeof gpuTess.readbackGpuBatchesAsMeshData, 'function');
    const chunks: ArrayBuffer[] = [];
    const header = new ArrayBuffer(12);
    const hdv = new DataView(header);
    hdv.setUint32(0, 0x5047_4649, true); // literal "IFGP"
    hdv.setUint32(4, 1, true); // literal IFGP v1
    hdv.setUint32(8, 10, true);
    chunks.push(header);
    const pushItem = (kind: number, entityId: number, color: [number, number, number, number], tr: readonly number[], payload: ArrayBuffer) => {
      const ih = new ArrayBuffer(124);
      const dv = new DataView(ih);
      dv.setUint32(0, kind, true); dv.setUint32(4, entityId, true);
      for (let i = 0; i < 4; i++) dv.setFloat32(8 + i * 4, color[i]!, true);
      for (let i = 0; i < 12; i++) dv.setFloat64(24 + i * 8, tr[i]!, true);
      dv.setUint32(120, payload.byteLength, true);
      chunks.push(ih, payload);
    };
    const idTr = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    // Kind 0: parametric extrusion (two distinct 2^24 lane pages)
    const p0 = new ArrayBuffer(40);
    const dv0 = new DataView(p0);
    dv0.setUint32(0, ParametricProfileKind.Rectangle, true); dv0.setFloat32(4, 3, true);
    dv0.setFloat32(8, 2, true); dv0.setFloat32(12, 1, true);
    pushItem(0, 10, [0.8, 0.2, 0.1, 1], [1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 5], p0);
    pushItem(0, (1 << 24) + 5, [0.8, 0.2, 0.1, 1], idTr, p0);
    // Kind 1: arbitrary extrusion with f64 outer (4 pts) + 1 f64 hole (3 pts)
    const p1 = new ArrayBuffer(16 + 4 + (4 + 3) * 16);
    const dv1 = new DataView(p1);
    dv1.setFloat32(0, 2.5, true); dv1.setUint32(4, 1, true); dv1.setUint32(8, 4, true); dv1.setUint32(12, 1, true);
    dv1.setUint32(16, 3, true);
    [0, 0, 4, 0, 4, 4, 0, 4, 1, 1, 2, 1, 1, 2].forEach((v, i) => dv1.setFloat64(20 + i * 8, v, true));
    pushItem(1, 11, [0.8, 0.2, 0.1, 1], idTr, p1);
    // Kind 2: swept disk with precomputed u/v axes (2 stations)
    const p2 = new ArrayBuffer(20 + 2 * 12 * 3);
    const dv2 = new DataView(p2);
    dv2.setFloat32(0, 0.2, true); dv2.setFloat32(4, 0.1, true); dv2.setUint32(8, 12, true);
    dv2.setUint32(12, 2, true); dv2.setUint32(16, 2, true);
    [0, 0, 0, 0, 0, 5, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0].forEach((v, i) => dv2.setFloat32(20 + i * 4, v, true));
    pushItem(2, 12, [0.8, 0.2, 0.1, 1], idTr, p2);
    // Kind 3: revolved solid with f32 outer (4 pts) + 1 hole (3 pts)
    const p3 = new ArrayBuffer(44 + 4 + (4 + 3) * 8);
    const dv3 = new DataView(p3);
    [0, 0, 0, 0, 1, 0].forEach((v, i) => dv3.setFloat32(i * 4, v, true));
    dv3.setFloat32(24, Math.PI / 2, true); dv3.setUint32(28, 12, true); dv3.setUint32(32, 0, true);
    dv3.setUint32(36, 4, true); dv3.setUint32(40, 1, true); dv3.setUint32(44, 3, true);
    [1, 0, 3, 0, 3, 2, 1, 2, 1.5, 0.5, 2.5, 0.5, 1.5, 1.5].forEach((v, i) => dv3.setFloat32(48 + i * 4, v, true));
    pushItem(3, 13, [0.8, 0.2, 0.1, 1], idTr, p3);
    // Kind 4: surface-curve sweep with f32 outer (4 pts) + 1 hole (3 pts) + 2 stations with precomputed axes
    const p4 = new ArrayBuffer(16 + 4 + (4 + 3) * 8 + 2 * 12 * 3);
    const dv4 = new DataView(p4);
    dv4.setUint32(0, 2, true); dv4.setUint32(4, 4, true); dv4.setUint32(8, 1, true); dv4.setUint32(12, 2, true);
    dv4.setUint32(16, 3, true);
    [0, 0, 2, 0, 2, 2, 0, 2, 0.5, 0.5, 1.5, 0.5, 0.5, 1.5].forEach((v, i) => dv4.setFloat32(20 + i * 4, v, true));
    [0, 0, 0, 0, 0, 3, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0].forEach((v, i) => dv4.setFloat32(20 + 14 * 4 + i * 4, v, true));
    pushItem(4, 14, [0.8, 0.2, 0.1, 1], idTr, p4);
    // Unknown kind 99 with distinct color must NOT create an empty bucket
    pushItem(99, 15, [0.1, 0.9, 0.1, 1], idTr, new ArrayBuffer(4));
    const finishPayload = (metallic: number, roughness: number) => {
      const payload = new Uint8Array(p0.byteLength + 8);
      const values = new DataView(payload.buffer);
      values.setFloat32(0, metallic, true);
      values.setFloat32(4, roughness, true);
      payload.set(new Uint8Array(p0), 8);
      return payload.buffer;
    };
    pushItem(0x8000_0000, 16, [0.8, 0.2, 0.1, 1], idTr, finishPayload(NaN, 0.5));
    pushItem(0x8000_0000, 17, [0.8, 0.2, 0.1, 1], idTr, finishPayload(0.25, 0.5));
    pushItem(0x8000_0000, 18, [0.8, 0.2, 0.1, 1], idTr, finishPayload(Infinity, 0.5));

    const totalLen = chunks.reduce((s, c) => s + c.byteLength, 0);
    const blob = new Uint8Array(totalLen);
    let pos = 0;
    for (const c of chunks) { blob.set(new Uint8Array(c), pos); pos += c.byteLength; }

    const decoded = gpuTess.decodeGpuParametricBlob(blob, { entityIdBias: 100 });
    assert.equal(decoded.length, 4, 'lane pages and finishes split buckets; invalid records create no bucket');
    assert.equal(decoded[0]!.parametric[0]!.entityId, 110);
    // Z-up (1,2,5) -> Y-up (1, 5, -2) without pre-packing lift distortion.
    assert.deepEqual([decoded[0]!.parametric[0]!.transform[3], decoded[0]!.parametric[0]!.transform[7], decoded[0]!.parametric[0]!.transform[11]], [1, 5, -2]);
    assert.equal(decoded[0]!.arbitrary.length, 1);
    assert.equal(decoded[0]!.arbitrary[0]!.holes?.length, 1);
    assert.equal(decoded[0]!.sweptDisk.length, 1);
    assert.equal(decoded[0]!.sweptDisk[0]!.uAxes?.length, 6);
    assert.equal(decoded[0]!.revolved.length, 1);
    assert.equal(decoded[0]!.revolved[0]!.holes?.length, 1);
    assert.equal(decoded[0]!.surfaceSweep.length, 1);
    assert.equal(decoded[0]!.surfaceSweep[0]!.holes?.length, 1);
    assert.equal(decoded[0]!.surfaceSweep[0]!.uAxes?.length, 6);
    assert.equal(decoded[1]!.parametric[0]!.entityId, (1 << 24) + 105);
    assert.deepEqual(decoded[2]!.finish, { roughness: 0.5 });
    assert.deepEqual(decoded[3]!.finish, { metallic: 0.25, roughness: 0.5 });
    assert.deepEqual(decoded[0]!.color, decoded[2]!.color);
    assert.equal(new Set([0, 2, 3].map(i => decoded[i]!.colorKey)).size, 3, 'a finish keeps its own batch key');
    assert.equal(decoded[2]!.parametric[0]!.depth, 3);
    assert.deepEqual(decoded.flatMap(bucket => bucket.parametric.map(item => item.entityId)),
      [110, (1 << 24) + 105, 116, 117]);
    assert.deepEqual(gpuTess.decodeGpuParametricBlob(new Uint8Array(4)), []);

    // Verify Scene.clearFlatGeometry preserves GPU batches (P0 reshape safety), while removeGpuTessellatedModel & clear() tear them down;
    // also verify model-scoped getGpuTessellatedEntityBounds isolates overlapping-id collab models.
    const scene = new Scene();
    let destroyed = 0;
    const mkBatch = (eid: number, modelIndex: number, minX: number): BatchedMesh => ({
      id: 0, colorKey: 'k', color: [1, 1, 1, 1] as [number, number, number, number],
      vertexBuffer: { destroy() { destroyed++; } } as unknown as GPUBuffer,
      indexBuffer: { destroy() { destroyed++; } } as unknown as GPUBuffer,
      indexCount: 3, expressIds: [eid], modelIndices: [modelIndex],
      bindGroup: {} as GPUBindGroup, bounds: { min: [minX, 0, 0] as [number, number, number], max: [minX + 1, 1, 1] as [number, number, number] },
    });
    const b10a = mkBatch(10, 0, 0);
    const b10b = mkBatch(10, 1, 50);
    scene.addGpuTessellatedBatch(b10a);
    scene.addGpuTessellatedBatch(b10b);
    scene.addGpuTessellatedBatch(mkBatch(20, 1, 60));
    scene.clearFlatGeometry();
    assert.equal(scene.hasGpuTessellatedBatches(), true, 'flat reshape must preserve surviving GPU-tessellated batches');
    assert.equal(destroyed, 0);
    assert.equal(scene.getBatchedMeshes().length, 3);
    scene.setInstancedVisible(false);
    assert.equal(scene.getBatchedMeshes().length, 0, 'Types view hides GPU-tessellated class-0 batches from draw');
    scene.setInstancedVisible(true);
    assert.equal(scene.getBatchedMeshes().length, 3);
    assert.equal(scene.getGpuTessellatedEntityBounds(10, 0)?.min.x, 0);
    assert.equal(scene.getGpuTessellatedEntityBounds(10, 1)?.min.x, 50);
    assert.equal(scene.translateGpuTessellatedBatchEntity(b10b, 10, [0, 3, 0]), true, 'per-batch lift moves only the newly adopted batch');
    assert.deepEqual(b10b.origin, [0, 3, 0], 'lifted single-entity batch origin reflects lift');
    assert.equal(b10a.origin, undefined, 'earlier batch origin stays unchanged');
    assert.equal(scene.getGpuTessellatedEntityBounds(10, 0)?.min.y, 0, 'earlier batch must not be double-lifted');
    assert.equal(scene.getGpuTessellatedEntityBounds(10, 1)?.min.y, 3);
    scene.setModelTranslation(1, [10, 0, 0]);
    assert.deepEqual(b10b.origin, [10, 3, 0], 'later model translation preserves the per-batch lift');
    scene.setModelTranslation(1, [0, 0, 0]);
    assert.deepEqual(b10b.origin, [0, 3, 0]);
    assert.equal(scene.translateMeshesForEntity(20, [0, 5, 0]), true, 'exploded/gizmo move must translate GPU-tessellated entity');
    assert.equal(scene.getGpuTessellatedEntityBounds(20, 1)?.min.y, 5);
    assert.equal(scene.getGpuTessellatedEntityBounds(20, 1)?.max.y, 6);
    assert.equal(scene.translateMeshesForEntity(9999, [0, 5, 0]), false);
    assert.deepEqual(scene.getGpuTessellatedEntityIds().sort((a, b) => a - b), [10, 20]);
    assert.equal(scene.removeGpuTessellatedModel(1), true);
    assert.equal(scene.removeGpuTessellatedModel(1), false);
    assert.equal(destroyed, 4);
    assert.deepEqual(scene.getGpuTessellatedEntityIds(), [10]);
    scene.clear();
    assert.equal(scene.hasGpuTessellatedBatches(), false);
    assert.equal(destroyed, 6);

    // Verify Renderer.destroy() disposes live GPU-tessellated batch buffers via teardown() -> scene.clear().
    const rendererForDestroy = new Renderer({ width: 1, height: 1 } as unknown as HTMLCanvasElement);
    let destroyCount = 0;
    rendererForDestroy.getScene().addGpuTessellatedBatch?.({
      id: 0, colorKey: 'k', color: [1, 1, 1, 1],
      vertexBuffer: { destroy() { destroyCount++; } } as unknown as GPUBuffer,
      indexBuffer: { destroy() { destroyCount++; } } as unknown as GPUBuffer,
      indexCount: 3, expressIds: [55], modelIndices: [0],
      bindGroup: {} as GPUBindGroup, bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    });
    assert.equal(rendererForDestroy.getScene().hasGpuTessellatedBatches?.(), true);
    rendererForDestroy.destroy();
    assert.equal(rendererForDestroy.getScene().hasGpuTessellatedBatches?.(), false);
    assert.equal(destroyCount, 2, 'Renderer.destroy() disposes live GPU-tessellated vertex and index buffers');

    // Verify readbackGpuBatchesAsMeshData compacts live vertices, skips degenerate tris, honors modelIndices/origin, and destroys staging buffers.
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    const prevMap = (globalThis as { GPUMapMode?: unknown }).GPUMapMode;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 };
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      // 1 unreferenced dead vertex (index 0) + 3 live vertices (indices 1..3; each 7 f32 words: px,py,pz,nx,ny,nz,id) + 1 valid tri + 1 degenerate tri
      const vData = new Float32Array([
        99, 99, 99, 1, 0, 0, 10,
        0, 0, 0, 0, 1, 0, 10,
        1, 0, 0, 0, 1, 0, 10,
        0, 0, 1, 0, 1, 0, 10,
      ]);
      const iData = new Uint32Array([1, 2, 3, 1, 1, 1]);
      const bufData = new WeakMap<GPUBuffer, Uint8Array>();
      const vGpu = { size: vData.byteLength, destroy() {} } as unknown as GPUBuffer;
      const iGpu = { size: iData.byteLength, destroy() {} } as unknown as GPUBuffer;
      bufData.set(vGpu, new Uint8Array(vData.buffer));
      bufData.set(iGpu, new Uint8Array(iData.buffer));
      let stageLive = 0;
      const mockDev = {
        createBuffer: ({ size }: { size: number }) => {
          stageLive++;
          const mem = new Uint8Array(size);
          let alive = true;
          const b = {
            size,
            mapAsync: async () => {},
            getMappedRange: () => mem.buffer,
            unmap: () => {},
            destroy: () => { if (alive) { alive = false; stageLive--; } },
          } as unknown as GPUBuffer;
          bufData.set(b, mem);
          return b;
        },
        createCommandEncoder: () => ({
          copyBufferToBuffer: (src: GPUBuffer, sOff: number, dst: GPUBuffer, dOff: number, len: number) => {
            bufData.get(dst)!.set(bufData.get(src)!.subarray(sOff, sOff + len), dOff);
          },
          finish: () => ({}),
        }),
        queue: { submit: () => {} },
      } as unknown as GPUDevice;
      const rbBatch = {
        id: 1, colorKey: 'k', color: [0.5, 0.6, 0.7, 1] as [number, number, number, number],
        finish: { roughness: 0.5 },
        vertexBuffer: vGpu, indexBuffer: iGpu, indexCount: 6, expressIds: [10], modelIndices: [2],
        origin: [5, 6, 7] as [number, number, number], bindGroup: {} as GPUBindGroup,
      };
      const meshes = await gpuTess.readbackGpuBatchesAsMeshData(mockDev, [rbBatch], { modelIndices: new Set([2]) });
      assert.equal(stageLive, 0, 'staging buffers destroyed in finally');
      assert.equal(meshes.length, 1);
      assert.equal(meshes[0]!.expressId, 10);
      assert.equal(meshes[0]!.modelIndex, 2);
      assert.deepEqual(meshes[0]!.material, { roughness: 0.5 });
      assert.deepEqual(Array.from(meshes[0]!.indices), [0, 1, 2], 'dead vertex compacted and degenerate triangle stripped');
      assert.deepEqual(Array.from(meshes[0]!.positions), [0, 0, 0, 1, 0, 0, 0, 0, 1], 'live vertex positions copied in compacted order');
      assert.deepEqual(Array.from(meshes[0]!.normals), [0, 1, 0, 0, 1, 0, 0, 1, 0], 'live vertex normals copied in compacted order');
      assert.deepEqual(meshes[0]!.origin, [5, 6, 7]);
      assert.deepEqual(await gpuTess.readbackGpuBatchesAsMeshData(mockDev, [rbBatch], { modelIndices: new Set([99]) }), []);

      // Regression for #13182: if allocating the index staging buffer throws, the vertex staging buffer is destroyed.
      let allocCalls = 0;
      const failSecondDev = {
        ...mockDev,
        createBuffer: (desc: { size: number }) => {
          allocCalls++;
          if (allocCalls === 2) throw new Error('simulated OOM on index staging buffer');
          return mockDev.createBuffer(desc as GPUBufferDescriptor);
        },
      } as unknown as GPUDevice;
      await assert.rejects(
        () => gpuTess.readbackGpuBatchesAsMeshData(failSecondDev, [rbBatch], { modelIndices: new Set([2]) }),
        /simulated OOM/,
      );
      assert.equal(stageLive, 0, 'vertex staging buffer must be destroyed when index staging buffer allocation throws');
    } finally {
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('exports WGSL compute shader entry points and expected layout constants', () => {
    assert.ok(meshPlacementWgsl.includes('fn placeVertices') && meshPlacementWgsl.includes('fn placeTriangles'));
    assert.ok(meshPlacementWgsl.includes('maxLocalV') && meshPlacementWgsl.includes('0x00FFFFFFu') && extrusionFastWgsl.includes('@compute') && extrusionFastWgsl.includes('floor(rawN + 0.5)') && extrusionFastWgsl.includes('floor(p2 + 0.5)'));
  });
});
