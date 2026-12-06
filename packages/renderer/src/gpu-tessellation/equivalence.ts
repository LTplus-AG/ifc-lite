/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opt-in mesh-equivalence oracle and CPU-fallback classifier comparing
 * GPU meshes against CPU kernel references (finite/in-span geometry, bbox 1e-6
 * rel, volume 0.1%, watertightness, signed-volume sign, and normal orientation).
 */

import { GPU_VERTEX_WORDS, type CpuReferenceMetrics, type MeshEquivalenceReport } from './types.js';

export const EQUIVALENCE_BBOX_REL_TOL = 1e-6;
export const EQUIVALENCE_VOLUME_REL_TOL = 1e-3;
const WELD_TOL = 1e-5; // 10 um weld matches mesh_census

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

export type GpuEquivalenceRoute = 'gpu' | 'cpu-fallback';

const isFiniteVert = (vf: Float32Array, o: number) =>
  Number.isFinite(vf[o]!) && Number.isFinite(vf[o + 1]!) && Number.isFinite(vf[o + 2]!)
  && Number.isFinite(vf[o + 3]!) && Number.isFinite(vf[o + 4]!) && Number.isFinite(vf[o + 5]!);

/** Compute bbox, divergence signed volume, watertightness, and normal alignment from 28-byte vertices. */
export function measurePackedGpuMesh(
  vertexFloats: Float32Array, indices: Uint32Array, indexOffset: number, indexCount: number,
  vertexRange?: { offset: number; count: number },
): MeshMetrics {
  let mnX = Infinity, mnY = Infinity, mnZ = Infinity, mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
  const end = indexOffset + indexCount;
  const totalVerts = Math.floor(vertexFloats.length / GPU_VERTEX_WORDS);
  const vStart = vertexRange ? vertexRange.offset : 0;
  const vEnd = vertexRange ? Math.min(totalVerts, vertexRange.offset + vertexRange.count) : totalVerts;
  const activeTris: [number, number, number][] = [];
  let invalidVertices = 0, invalidIndices = 0;

  if (!Number.isInteger(indexOffset) || !Number.isInteger(indexCount) || indexOffset < 0 || indexCount < 0 || indexCount % 3 !== 0
    || (vertexRange && (!Number.isInteger(vertexRange.offset) || !Number.isInteger(vertexRange.count)
      || vertexRange.offset < 0 || vertexRange.count < 0 || vertexRange.offset + vertexRange.count > totalVerts))) {
    return { bboxMin: [0, 0, 0], bboxMax: [0, 0, 0], signedVolume: 0, openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 0, nonDegenerateTris: 0, invalidVertices: 0, invalidIndices: 1 };
  }
  const safeEnd = Math.min(end, indices.length);
  if (end > indices.length) {
    invalidIndices += Math.max(1, Math.ceil((end - indices.length) / 3));
  }

  for (let i = indexOffset; i + 2 < safeEnd; i += 3) {
    const i0 = indices[i]!, i1 = indices[i + 1]!, i2 = indices[i + 2]!;
    if (i0 < vStart || i0 >= vEnd || i1 < vStart || i1 >= vEnd || i2 < vStart || i2 >= vEnd) { invalidIndices++; continue; }
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    const o0 = i0 * GPU_VERTEX_WORDS, o1 = i1 * GPU_VERTEX_WORDS, o2 = i2 * GPU_VERTEX_WORDS;
    if (!isFiniteVert(vertexFloats, o0) || !isFiniteVert(vertexFloats, o1) || !isFiniteVert(vertexFloats, o2)) { invalidVertices++; continue; }
    const ax = vertexFloats[o0]!, ay = vertexFloats[o0 + 1]!, az = vertexFloats[o0 + 2]!;
    const bx = vertexFloats[o1]!, by = vertexFloats[o1 + 1]!, bz = vertexFloats[o1 + 2]!;
    const cx = vertexFloats[o2]!, cy = vertexFloats[o2 + 1]!, cz = vertexFloats[o2 + 2]!;
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const uSq = ux * ux + uy * uy + uz * uz, vSq = vx * vx + vy * vy + vz * vz;
    const nSq = nx * nx + ny * ny + nz * nz;
    if (!(nSq > uSq * vSq * 1e-24) || !Number.isFinite(nSq)) continue;
    activeTris.push([i0, i1, i2]);
    for (const [px, py, pz] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] as const) {
      if (px < mnX) mnX = px; if (px > mxX) mxX = px;
      if (py < mnY) mnY = py; if (py > mxY) mxY = py;
      if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
    }
  }
  if (activeTris.length === 0) {
    return { bboxMin: [0, 0, 0], bboxMax: [0, 0, 0], signedVolume: 0, openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1, nonDegenerateTris: 0, invalidVertices, invalidIndices };
  }

  const rx = (mnX + mxX) * 0.5, ry = (mnY + mxY) * 0.5, rz = (mnZ + mxZ) * 0.5;
  const diag = Math.hypot(mxX - mnX, mxY - mnY, mxZ - mnZ);
  const weldTol = diag > 0 ? Math.min(WELD_TOL, Math.max(diag * 1e-4, Number.MIN_VALUE)) : WELD_TOL;
  let sixVol = 0, alignedArea = 0, totalArea = 0, collapsedWeldedTris = 0;
  const vertKeyMap = new Map<string, number>();
  const vertIdOf = (vIdx: number): number => {
    const o = vIdx * GPU_VERTEX_WORDS;
    const k = `${Math.round((vertexFloats[o]! - rx) / weldTol)},${Math.round((vertexFloats[o + 1]! - ry) / weldTol)},${Math.round((vertexFloats[o + 2]! - rz) / weldTol)}`;
    let id = vertKeyMap.get(k);
    if (id === undefined) { id = vertKeyMap.size; vertKeyMap.set(k, id); }
    return id;
  };
  // Track directed half-edges `[fwd, rev]` per undirected welded edge so same-direction
  // inconsistent winding or duplicate coincident triangles are flagged as non-manifold.
  const edgeUses = new Map<string, [number, number]>();

  for (const [i0, i1, i2] of activeTris) {
    const o0 = i0 * GPU_VERTEX_WORDS, o1 = i1 * GPU_VERTEX_WORDS, o2 = i2 * GPU_VERTEX_WORDS;
    const ax = vertexFloats[o0]! - rx, ay = vertexFloats[o0 + 1]! - ry, az = vertexFloats[o0 + 2]! - rz;
    const bx = vertexFloats[o1]! - rx, by = vertexFloats[o1 + 1]! - ry, bz = vertexFloats[o1 + 2]! - rz;
    const cx = vertexFloats[o2]! - rx, cy = vertexFloats[o2 + 1]! - ry, cz = vertexFloats[o2 + 2]! - rz;
    sixVol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const fx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const fy = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const fz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const area2 = Math.hypot(fx, fy, fz);
    if (area2 > 0) {
      totalArea += area2;
      const avgNx = vertexFloats[o0 + 3]! + vertexFloats[o1 + 3]! + vertexFloats[o2 + 3]!;
      const avgNy = vertexFloats[o0 + 4]! + vertexFloats[o1 + 4]! + vertexFloats[o2 + 4]!;
      const avgNz = vertexFloats[o0 + 5]! + vertexFloats[o1 + 5]! + vertexFloats[o2 + 5]!;
      const nl = Math.hypot(avgNx, avgNy, avgNz);
      if (nl > 1e-9 && (avgNx * fx + avgNy * fy + avgNz * fz) / (nl * area2) > 0) alignedArea += area2;
    }
    const w0 = vertIdOf(i0), w1 = vertIdOf(i1), w2 = vertIdOf(i2);
    if (w0 === w1 || w1 === w2 || w0 === w2) { collapsedWeldedTris++; continue; }
    for (const [ea, eb] of [[w0, w1], [w1, w2], [w2, w0]] as const) {
      const fwd = ea < eb;
      const ek = fwd ? `${ea}:${eb}` : `${eb}:${ea}`;
      let counts = edgeUses.get(ek);
      if (!counts) { counts = [0, 0]; edgeUses.set(ek, counts); }
      counts[fwd ? 0 : 1]++;
    }
  }

  let openEdges = 0, nonManifoldEdges = collapsedWeldedTris;
  for (const [fwd, rev] of edgeUses.values()) {
    if (fwd === 1 && rev === 1) continue;
    if (fwd + rev === 1) openEdges++;
    else nonManifoldEdges++;
  }
  return {
    bboxMin: [mnX, mnY, mnZ], bboxMax: [mxX, mxY, mxZ], signedVolume: sixVol / 6.0, openEdges, nonManifoldEdges,
    outwardNormalRatio: totalArea > 0 ? alignedArea / totalArea : 1, nonDegenerateTris: activeTris.length, invalidVertices, invalidIndices,
  };
}

/** Check GPU mesh equivalence against CPU kernel reference metrics. */
export function checkMeshEquivalence(
  gpu: MeshMetrics, cpu: CpuReferenceMetrics, modelSize: number, options?: { bboxRelTol?: number; volumeRelTol?: number },
): MeshEquivalenceReport {
  const safeModelSize = Number.isFinite(modelSize) && modelSize > 0 ? modelSize : NaN;
  const bboxRelTol = options?.bboxRelTol ?? EQUIVALENCE_BBOX_REL_TOL;
  const volRelTol = options?.volumeRelTol ?? EQUIVALENCE_VOLUME_REL_TOL;
  const bboxTol = bboxRelTol * Math.max(safeModelSize, 1.0);
  const reasons: string[] = [];

  if (!Number.isFinite(safeModelSize) || !Number.isFinite(bboxRelTol) || !(bboxRelTol >= 0) || !Number.isFinite(volRelTol) || !(volRelTol >= 0)) {
    reasons.push(`invalid equivalence tolerance or modelSize=${modelSize}`);
  }
  if (gpu.invalidVertices > 0 || gpu.invalidIndices > 0) reasons.push(`invalid GPU geometry: verts=${gpu.invalidVertices}, idx=${gpu.invalidIndices}`);
  if (!Number.isInteger(cpu.triangleCount) || cpu.triangleCount < 0 || (gpu.nonDegenerateTris === 0) !== (cpu.triangleCount === 0)) reasons.push(`empty/non-empty triangle mismatch: gpu=${gpu.nonDegenerateTris} vs cpu=${cpu.triangleCount}`);

  let maxBboxDiff = 0;
  for (let a = 0; a < 3; a++) maxBboxDiff = Math.max(maxBboxDiff, Math.abs(gpu.bboxMin[a]! - cpu.bboxMin[a]!), Math.abs(gpu.bboxMax[a]! - cpu.bboxMax[a]!));
  const bboxRelError = maxBboxDiff / Math.max(safeModelSize, 1.0);
  if (!(maxBboxDiff <= bboxTol)) reasons.push(`bbox diff ${maxBboxDiff.toExponential(3)} exceeds tol ${bboxTol.toExponential(3)}`);

  const cpuVol = Math.abs(cpu.signedVolume), gpuVol = Math.abs(gpu.signedVolume);
  const volumeRelError = !Number.isFinite(cpuVol) || !Number.isFinite(gpuVol)
    ? NaN : (cpuVol > 0 ? Math.abs(gpuVol - cpuVol) / cpuVol : (gpuVol > 1e-9 ? 1 : 0));
  if (!Number.isFinite(volumeRelError) || ((cpuVol > 0 || gpuVol > 1e-9) && !(volumeRelError <= volRelTol))) {
    reasons.push(`volume rel err ${(volumeRelError * 100).toFixed(4)}% exceeds ${(volRelTol * 100).toFixed(2)}%`);
  }

  const watertightOk = gpu.nonManifoldEdges <= cpu.nonManifoldEdges
    && gpu.openEdges === cpu.openEdges
    && (cpu.openEdges === 0 || gpu.nonDegenerateTris >= cpu.triangleCount);
  if (!watertightOk) reasons.push(`watertightness mismatch: gpu(${gpu.openEdges}/${gpu.nonManifoldEdges}) vs cpu(${cpu.openEdges}/${cpu.nonManifoldEdges})`);

  const signOk = Number.isFinite(gpu.signedVolume) && Number.isFinite(cpu.signedVolume)
    && (cpu.signedVolume > 0 ? gpu.signedVolume > 0 : (cpu.signedVolume < 0 ? gpu.signedVolume < 0 : true));
  const normalOrientationOk = signOk && Number.isFinite(gpu.outwardNormalRatio) && Number.isFinite(cpu.outwardNormalRatio)
    && gpu.outwardNormalRatio >= Math.min(0.99, Math.max(0, cpu.outwardNormalRatio - 0.01));
  if (!normalOrientationOk) reasons.push(`normal orientation mismatch: ratio=${gpu.outwardNormalRatio.toFixed(4)}, gpuVol=${gpu.signedVolume.toExponential(3)}`);

  return {
    passed: reasons.length === 0, bboxRelError, volumeRelError, gpuOpenEdges: gpu.openEdges,
    gpuNonManifoldEdges: gpu.nonManifoldEdges, watertightOk, normalOrientationOk, outwardNormalRatio: gpu.outwardNormalRatio, reasons,
  };
}

/** Classify whether a GPU mesh satisfies strict equivalence (`'gpu'`) or must fall back to CPU (`'cpu-fallback'`). */
export function classifyGpuEquivalence(
  gpu: MeshMetrics, cpu: CpuReferenceMetrics, modelSize: number, options?: { bboxRelTol?: number; volumeRelTol?: number },
): { route: GpuEquivalenceRoute; report: MeshEquivalenceReport } {
  const report = checkMeshEquivalence(gpu, cpu, modelSize, options);
  return { route: report.passed ? 'gpu' : 'cpu-fallback', report };
}
