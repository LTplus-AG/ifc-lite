/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mandatory mesh-equivalence checker comparing GPU-tessellated meshes against
 * the CPU kernel reference on:
 * - Bounding box (tolerance 1e-6 relative to model size)
 * - Volume (within 0.1% relative tolerance)
 * - Watertightness (open & non-manifold edges at 10 um weld)
 * - Normal orientation (stored vertex normals agree with outward geometric face normals)
 */

import {
  GPU_VERTEX_WORDS,
  type CpuReferenceMetrics,
  type MeshEquivalenceReport,
} from './types.js';

export const EQUIVALENCE_BBOX_REL_TOL = 1e-6;
export const EQUIVALENCE_VOLUME_REL_TOL = 1e-3; // 0.1%
const WELD_TOL = 1e-5; // 10 um matches rust/processing/examples/mesh_census.rs

export interface MeshMetrics {
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  signedVolume: number;
  openEdges: number;
  nonManifoldEdges: number;
  outwardNormalRatio: number;
  nonDegenerateTris: number;
  invalidVertices: number;
  invalidIndices: number;
}

/** Compute bbox, divergence-theorem signed volume, watertightness, and normal alignment from interleaved 28-byte vertices. */
export function measurePackedGpuMesh(
  vertexFloats: Float32Array,
  indices: Uint32Array,
  indexOffset: number,
  indexCount: number,
): MeshMetrics {
  let mnX = Infinity, mnY = Infinity, mnZ = Infinity;
  let mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
  const end = indexOffset + indexCount;
  const totalVerts = Math.floor(vertexFloats.length / GPU_VERTEX_WORDS);
  const activeTris: [number, number, number][] = [];
  let invalidVertices = 0;
  let invalidIndices = 0;

  for (let i = indexOffset; i + 2 < end; i += 3) {
    const i0 = indices[i]!, i1 = indices[i + 1]!, i2 = indices[i + 2]!;
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    if (i0 >= totalVerts || i1 >= totalVerts || i2 >= totalVerts) { invalidIndices++; continue; }
    const o0 = i0 * GPU_VERTEX_WORDS, o1 = i1 * GPU_VERTEX_WORDS, o2 = i2 * GPU_VERTEX_WORDS;
    const ax = vertexFloats[o0]!, ay = vertexFloats[o0 + 1]!, az = vertexFloats[o0 + 2]!;
    const bx = vertexFloats[o1]!, by = vertexFloats[o1 + 1]!, bz = vertexFloats[o1 + 2]!;
    const cx = vertexFloats[o2]!, cy = vertexFloats[o2 + 1]!, cz = vertexFloats[o2 + 2]!;
    if (!(Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(az)
      && Number.isFinite(bx) && Number.isFinite(by) && Number.isFinite(bz)
      && Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)
      && Number.isFinite(vertexFloats[o0 + 3]!) && Number.isFinite(vertexFloats[o0 + 4]!) && Number.isFinite(vertexFloats[o0 + 5]!))) {
      invalidVertices++;
      continue;
    }
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz <= 1e-24) continue;
    activeTris.push([i0, i1, i2]);
    for (const [px, py, pz] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] as const) {
      if (px < mnX) mnX = px; if (px > mxX) mxX = px;
      if (py < mnY) mnY = py; if (py > mxY) mxY = py;
      if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
    }
  }

  if (activeTris.length === 0) {
    return {
      bboxMin: [0, 0, 0], bboxMax: [0, 0, 0], signedVolume: 0,
      openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, nonDegenerateTris: 0,
      invalidVertices, invalidIndices,
    };
  }

  // Reference point at bbox center keeps divergence volume accurate away from origin.
  const rx = (mnX + mxX) * 0.5, ry = (mnY + mxY) * 0.5, rz = (mnZ + mxZ) * 0.5;
  let sixVol = 0;
  let alignedArea = 0;
  let totalArea = 0;

  // Welded undirected edge count for watertightness (10 um tolerance).
  const vertKeyMap = new Map<string, number>();
  const vertIdOf = (vIdx: number): number => {
    const o = vIdx * GPU_VERTEX_WORDS;
    const qx = Math.round((vertexFloats[o]! - rx) / WELD_TOL);
    const qy = Math.round((vertexFloats[o + 1]! - ry) / WELD_TOL);
    const qz = Math.round((vertexFloats[o + 2]! - rz) / WELD_TOL);
    const k = `${qx},${qy},${qz}`;
    let id = vertKeyMap.get(k);
    if (id === undefined) { id = vertKeyMap.size; vertKeyMap.set(k, id); }
    return id;
  };
  const edgeUses = new Map<string, number>();

  for (const [i0, i1, i2] of activeTris) {
    const o0 = i0 * GPU_VERTEX_WORDS, o1 = i1 * GPU_VERTEX_WORDS, o2 = i2 * GPU_VERTEX_WORDS;
    const ax = vertexFloats[o0]! - rx, ay = vertexFloats[o0 + 1]! - ry, az = vertexFloats[o0 + 2]! - rz;
    const bx = vertexFloats[o1]! - rx, by = vertexFloats[o1 + 1]! - ry, bz = vertexFloats[o1 + 2]! - rz;
    const cx = vertexFloats[o2]! - rx, cy = vertexFloats[o2 + 1]! - ry, cz = vertexFloats[o2 + 2]! - rz;
    sixVol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const area2 = Math.hypot(fx, fy, fz);
    if (area2 > 1e-18) {
      totalArea += area2;
      const fnx = fx / area2, fny = fy / area2, fnz = fz / area2;
      const avgNx = vertexFloats[o0 + 3]! + vertexFloats[o1 + 3]! + vertexFloats[o2 + 3]!;
      const avgNy = vertexFloats[o0 + 4]! + vertexFloats[o1 + 4]! + vertexFloats[o2 + 4]!;
      const avgNz = vertexFloats[o0 + 5]! + vertexFloats[o1 + 5]! + vertexFloats[o2 + 5]!;
      const nl = Math.hypot(avgNx, avgNy, avgNz);
      if (nl > 1e-9 && (avgNx * fnx + avgNy * fny + avgNz * fnz) / nl > 0) {
        alignedArea += area2;
      }
    }

    const w0 = vertIdOf(i0), w1 = vertIdOf(i1), w2 = vertIdOf(i2);
    if (w0 === w1 || w1 === w2 || w0 === w2) continue;
    for (const [ea, eb] of [[w0, w1], [w1, w2], [w2, w0]] as const) {
      const ek = ea < eb ? `${ea}:${eb}` : `${eb}:${ea}`;
      edgeUses.set(ek, (edgeUses.get(ek) ?? 0) + 1);
    }
  }

  let openEdges = 0, nonManifoldEdges = 0;
  for (const cnt of edgeUses.values()) {
    if (cnt === 1) openEdges++;
    else if (cnt > 2) nonManifoldEdges++;
  }

  return {
    bboxMin: [mnX, mnY, mnZ],
    bboxMax: [mxX, mxY, mxZ],
    signedVolume: sixVol / 6.0,
    openEdges,
    nonManifoldEdges,
    outwardNormalRatio: totalArea > 0 ? alignedArea / totalArea : 1,
    nonDegenerateTris: activeTris.length,
    invalidVertices,
    invalidIndices,
  };
}

/** Check GPU mesh equivalence against CPU kernel reference metrics. */
export function checkMeshEquivalence(
  gpu: MeshMetrics,
  cpu: CpuReferenceMetrics,
  modelSize: number,
  options?: { bboxRelTol?: number; volumeRelTol?: number },
): MeshEquivalenceReport {
  const bboxTol = (options?.bboxRelTol ?? EQUIVALENCE_BBOX_REL_TOL) * Math.max(modelSize, 1.0);
  const volRelTol = options?.volumeRelTol ?? EQUIVALENCE_VOLUME_REL_TOL;
  const reasons: string[] = [];

  if (gpu.invalidVertices > 0 || gpu.invalidIndices > 0) {
    reasons.push(`invalid GPU geometry: invalidVertices=${gpu.invalidVertices}, invalidIndices=${gpu.invalidIndices}`);
  }

  let maxBboxDiff = 0;
  for (let a = 0; a < 3; a++) {
    maxBboxDiff = Math.max(
      maxBboxDiff,
      Math.abs(gpu.bboxMin[a]! - cpu.bboxMin[a]!),
      Math.abs(gpu.bboxMax[a]! - cpu.bboxMax[a]!),
    );
  }
  const bboxRelError = maxBboxDiff / Math.max(modelSize, 1.0);
  if (maxBboxDiff > bboxTol) {
    reasons.push(`bbox diff ${maxBboxDiff.toExponential(3)} exceeds tol ${bboxTol.toExponential(3)} (rel ${bboxRelError.toExponential(3)})`);
  }

  const cpuVol = Math.abs(cpu.signedVolume);
  const gpuVol = Math.abs(gpu.signedVolume);
  const volumeRelError = cpuVol > 1e-12 ? Math.abs(gpuVol - cpuVol) / cpuVol : (gpuVol > 1e-9 ? 1 : 0);
  if (cpuVol > 1e-12 && volumeRelError > volRelTol) {
    reasons.push(`volume rel err ${(volumeRelError * 100).toFixed(4)}% exceeds ${(volRelTol * 100).toFixed(2)}% (gpu=${gpuVol.toExponential(4)}, cpu=${cpuVol.toExponential(4)})`);
  }

  // Watertightness: never allow non-manifold regressions (even when CPU has open edges),
  // and require 0 open edges whenever CPU is watertight.
  const watertightOk = gpu.nonManifoldEdges <= cpu.nonManifoldEdges
    && (cpu.openEdges === 0 ? gpu.openEdges === 0 : gpu.openEdges <= cpu.openEdges);
  if (!watertightOk) {
    reasons.push(`watertightness mismatch: gpu(open=${gpu.openEdges}, nonManifold=${gpu.nonManifoldEdges}) vs cpu(open=${cpu.openEdges}, nonManifold=${cpu.nonManifoldEdges})`);
  }

  // Normal orientation: stored normals must agree with geometric face normals matching CPU
  // AND signed volume sign must agree for both positive and negative non-zero CPU references.
  const signOk = cpu.signedVolume > 1e-12
    ? gpu.signedVolume > 0
    : (cpu.signedVolume < -1e-12 ? gpu.signedVolume < 0 : true);
  const minNormalRatio = Math.min(0.99, Math.max(0, cpu.outwardNormalRatio - 0.01));
  const normalOrientationOk = signOk && gpu.outwardNormalRatio >= minNormalRatio;
  if (!normalOrientationOk) {
    reasons.push(`normal orientation mismatch: outwardRatio=${gpu.outwardNormalRatio.toFixed(4)}, gpuSignedVol=${gpu.signedVolume.toExponential(3)}, cpuSignedVol=${cpu.signedVolume.toExponential(3)}`);
  }

  return {
    passed: reasons.length === 0,
    bboxRelError,
    volumeRelError,
    gpuOpenEdges: gpu.openEdges,
    gpuNonManifoldEdges: gpu.nonManifoldEdges,
    watertightOk,
    normalOrientationOk,
    outwardNormalRatio: gpu.outwardNormalRatio,
    reasons,
  };
}
