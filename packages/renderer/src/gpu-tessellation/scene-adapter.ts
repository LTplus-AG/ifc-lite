/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Renderer/Scene integration bridge, on-demand readback converter, and dominant-load
 * GPU mesh-placement pass.
 *
 * Compute outputs bind directly as `BatchedMesh` buffers (`STORAGE | VERTEX | COPY_SRC`,
 * 28 B/vertex) so rendering, picking, selection, shadows, and sections run with zero
 * CPU readback; callers can materialize CPU `MeshData[]` on demand via `readbackBatchAsMeshData`
 * (optionally verifying spans against CPU references when `cpuReferences` + `modelSize` are supplied).
 */

import type { MeshData } from '@ifc-lite/geometry';
import { entityIdAnchor } from '../entity-color-table.js';
import { meshUniformArena } from '../mesh-uniform-arena.js';
import type { RenderPipeline } from '../pipeline.js';
import { registerGpuBatchSpanMeta } from '../scene-gpu-batches.js';
import type { BatchedMesh, MeshFinish } from '../types.js';
import { classifyGpuEquivalence, measurePackedGpuMesh } from './equivalence.js';
import {
  assertStorageBindingLimit, createGpuDataBuffer, createGpuTimestampPair, destroyGpuTimestampPair,
  dispatchGrid, readGpuTimestampMs, withGpuErrorScopes, type GpuDispatchHandle, type GpuTessellator,
} from './gpu-tessellator.js';
import { MESH_PLACEMENT_STRIDE_WORDS, meshPlacementWgsl } from './mesh-placement.wgsl.js';
import { writeAffine } from './pack-extrusions.js';
import { GPU_VERTEX_BYTES, GPU_VERTEX_WORDS, type Affine3x4, type CpuReferenceMetrics, type GpuTessellationResult } from './types.js';

const isF32Finite = (x: number) => Number.isFinite(x) && Number.isFinite(Math.fround(x));

/** Pre-multiply an IFC Z-up affine transform by the +1-det rotation `(x, y, z)_viewer = (x, z, -y)_ifc`. */
export function ifcZUpToViewerYUp(m: Affine3x4): Affine3x4 {
  return [m[0], m[1], m[2], m[3], m[8], m[9], m[10], m[11], -m[4], -m[5], -m[6], -m[7]];
}

/** Build per-entity world-space analytical `BoundingBox` entries from GPU spans for `Scene.addGpuTessellatedBatch`. */
export function collectSpanEntityBounds(
  spans: readonly { entityId: number; boundsMin: [number, number, number]; boundsMax: [number, number, number] }[],
  origin?: readonly [number, number, number],
): Map<number, { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }> {
  const ox = origin ? origin[0] : 0, oy = origin ? origin[1] : 0, oz = origin ? origin[2] : 0;
  const out = new Map<number, { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }>();
  for (const sp of spans) {
    const mnX = sp.boundsMin[0] + ox, mnY = sp.boundsMin[1] + oy, mnZ = sp.boundsMin[2] + oz;
    const mxX = sp.boundsMax[0] + ox, mxY = sp.boundsMax[1] + oy, mxZ = sp.boundsMax[2] + oz;
    const cur = out.get(sp.entityId);
    if (!cur) {
      out.set(sp.entityId, { min: { x: mnX, y: mnY, z: mnZ }, max: { x: mxX, y: mxY, z: mxZ } });
    } else {
      cur.min.x = Math.min(cur.min.x, mnX); cur.min.y = Math.min(cur.min.y, mnY); cur.min.z = Math.min(cur.min.z, mnZ);
      cur.max.x = Math.max(cur.max.x, mxX); cur.max.y = Math.max(cur.max.y, mxY); cur.max.z = Math.max(cur.max.z, mxZ);
    }
  }
  return out;
}

/**
 * Wrap a non-empty `GpuTessellationResult` directly as a renderer `BatchedMesh` with ZERO CPU copies.
 * Rejects empty batches or cross-2^24-page federated entity IDs. Await `handle.ready` (must be `null`)
 * before adopting into `Scene` so an async GPU error cannot destroy buffers already scheduled to draw.
 * `Scene.addGpuTessellatedBatch` assigns the authoritative `batch.id`. Pass `dispatchHandle` so its
 * unused fallback flag buffer is destroyed and nulled out atomically before any later `readbackBatchAsMeshData`.
 */
export function createGpuTessellatedBatchedMesh(
  result: GpuTessellationResult,
  options: {
    id?: number; colorKey: string; color: [number, number, number, number]; finish?: MeshFinish;
    device: GPUDevice; pipeline: Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout'>; modelIndex?: number; origin?: [number, number, number];
    dispatchHandle?: { fallbackBuffer: GPUBuffer | null } | null;
  },
): BatchedMesh {
  if (result.spans.length === 0 || !Number.isInteger(result.vertexCount) || result.vertexCount <= 0
    || !Number.isInteger(result.indexCount) || result.indexCount <= 0 || result.indexCount % 3 !== 0) {
    throw new RangeError('Cannot create a GPU BatchedMesh from an empty or non-triangle GpuTessellationResult');
  }
  const ox = options.origin ? options.origin[0] : 0, oy = options.origin ? options.origin[1] : 0, oz = options.origin ? options.origin[2] : 0;
  let mnX = Infinity, mnY = Infinity, mnZ = Infinity, mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
  const expressIds: number[] = [], modelIndices: (number | undefined)[] = [];
  const spanMap = new Map<number, { vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number }[]>();
  const spanBounds = new Map<number, { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }[]>();
  const indexRanges: [number, number][] = [];
  for (const sp of result.spans) {
    if (!Number.isInteger(sp.vertexOffset) || !Number.isInteger(sp.vertexCount) || sp.vertexOffset < 0 || sp.vertexCount <= 0
      || sp.vertexOffset + sp.vertexCount > result.vertexCount
      || !Number.isInteger(sp.indexOffset) || !Number.isInteger(sp.indexCount) || sp.indexCount % 3 !== 0
      || sp.indexOffset < 0 || sp.indexCount <= 0 || sp.indexOffset + sp.indexCount > result.indexCount) {
      throw new RangeError('GPU tessellation span vertex/index range must be non-empty and within result bounds');
    }
    indexRanges.push([sp.indexOffset, sp.indexOffset + sp.indexCount]);
    const x0 = sp.boundsMin[0] + ox, y0 = sp.boundsMin[1] + oy, z0 = sp.boundsMin[2] + oz;
    const x1 = sp.boundsMax[0] + ox, y1 = sp.boundsMax[1] + oy, z1 = sp.boundsMax[2] + oz;
    if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0)
      || !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1)
      || x0 > x1 || y0 > y1 || z0 > z1) {
      throw new RangeError('GPU tessellation span bounds must be finite with min <= max');
    }
    expressIds.push(sp.entityId); modelIndices.push(options.modelIndex);
    const list = spanMap.get(sp.entityId);
    const range = { vertexOffset: sp.vertexOffset, vertexCount: sp.vertexCount, indexOffset: sp.indexOffset, indexCount: sp.indexCount };
    if (list) list.push(range);
    else spanMap.set(sp.entityId, [range]);
    const box = { min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } };
    const bList = spanBounds.get(sp.entityId);
    if (bList) bList.push(box); else spanBounds.set(sp.entityId, [box]);
    if (x0 < mnX) mnX = x0; if (y0 < mnY) mnY = y0; if (z0 < mnZ) mnZ = z0;
    if (x1 > mxX) mxX = x1; if (y1 > mxY) mxY = y1; if (z1 > mxZ) mxZ = z1;
  }
  indexRanges.sort((a, b) => a[0] - b[0]);
  let coveredEnd = 0;
  for (const [start, end] of indexRanges) {
    if (start < coveredEnd) throw new RangeError('GPU tessellation spans must have disjoint index ranges');
    if (start > coveredEnd) throw new RangeError('GPU tessellation spans must cover all result indices without gaps');
    coveredEnd = end;
  }
  if (coveredEnd !== result.indexCount) {
    throw new RangeError('GPU tessellation spans must cover all result indices without gaps');
  }
  if (spanMap.size > 1 && typeof result.indexBuffer.usage === 'number' && (result.indexBuffer.usage & 0x08) === 0) {
    throw new RangeError('Multi-entity GPU BatchedMesh indexBuffer must include GPUBufferUsage.COPY_DST');
  }
  if (entityIdAnchor(expressIds) === null) throw new RangeError('GPU BatchedMesh entity IDs must stay within a single 2^24 lane page');
  const uniformSlot = meshUniformArena(options.device, options.pipeline.getUniformBufferSize()).allocate();
  let bindGroup: GPUBindGroup;
  try {
    bindGroup = options.device.createBindGroup({
      layout: options.pipeline.getBindGroupLayout(),
      entries: [{ binding: 0, resource: { buffer: uniformSlot.buffer, offset: uniformSlot.offset, size: uniformSlot.size } }],
    });
  } catch (error) { uniformSlot.release(); throw error; }
  const dh = options.dispatchHandle;
  if (dh?.fallbackBuffer) { dh.fallbackBuffer.destroy(); dh.fallbackBuffer = null; }
  const bounds = { min: [mnX, mnY, mnZ] as [number, number, number], max: [mxX, mxY, mxZ] as [number, number, number] };
  const batch: BatchedMesh = { id: options.id ?? 0, colorKey: options.colorKey, vertexBuffer: result.vertexBuffer, indexBuffer: result.indexBuffer, indexCount: result.indexCount, color: options.color, expressIds, modelIndices, uniformSlot, bindGroup, bounds, origin: options.origin, ...(options.finish ? { finish: options.finish } : {}) };
  registerGpuBatchSpanMeta(batch, options.device, spanMap, spanBounds);
  return batch;
}

/** Materialize GPU-tessellated spans back into CPU `MeshData[]` on demand (source-free export or opt-in equivalence verification). */
export async function readbackBatchAsMeshData(
  tessellator: Pick<GpuTessellator, 'readback'>, handle: GpuDispatchHandle, color: [number, number, number, number],
  options?: { modelIndex?: number; origin?: [number, number, number]; cpuReferences?: readonly (CpuReferenceMetrics | undefined)[]; modelSize?: number },
): Promise<{ meshes: MeshData[]; fallbackInputIndices: number[]; gpuTimeMs: number | null }> {
  if (options?.cpuReferences && !(typeof options.modelSize === 'number' && Number.isFinite(options.modelSize) && options.modelSize > 0)) {
    throw new RangeError('readbackBatchAsMeshData requires a positive finite modelSize when cpuReferences is provided');
  }
  const allFallback = () => [...handle.result.fallbackIndices, ...handle.result.spans.map((sp) => sp.inputIndex)];
  const gpuError = handle.ready ? await handle.ready : null;
  if (gpuError) {
    return {
      meshes: [],
      fallbackInputIndices: allFallback(),
      gpuTimeMs: handle.gpuTimePromise ? await handle.gpuTimePromise : handle.result.gpuTimeMs,
    };
  }
  let rb: Awaited<ReturnType<Pick<GpuTessellator, 'readback'>['readback']>>;
  try {
    rb = await tessellator.readback(handle.result, handle.fallbackBuffer, handle.gpuTimePromise);
  } catch (error) {
    // swallow-ok: device loss or mapAsync failure during readback routes all unread spans to CPU fallback
    void error;
    return { meshes: [], fallbackInputIndices: allFallback(), gpuTimeMs: null };
  }
  const vf = new Float32Array(rb.vertexBytes), totalVerts = Math.floor(vf.length / GPU_VERTEX_WORDS);
  const meshes: MeshData[] = [], fallbackInputIndices = [...handle.result.fallbackIndices];
  for (let s = 0; s < handle.result.spans.length; s++) {
    const sp = handle.result.spans[s]!;
    if (rb.fallbackFlags[s] !== 0 || !Number.isInteger(sp.vertexOffset) || !Number.isInteger(sp.vertexCount)
      || sp.vertexOffset < 0 || sp.vertexCount <= 0 || sp.vertexOffset + sp.vertexCount > totalVerts
      || !Number.isInteger(sp.indexOffset) || !Number.isInteger(sp.indexCount) || sp.indexCount % 3 !== 0
      || sp.indexOffset < 0 || sp.indexCount <= 0 || sp.indexOffset + sp.indexCount > rb.indices.length) { fallbackInputIndices.push(sp.inputIndex); continue; }
    if (options?.cpuReferences) {
      const cpuRef = options.cpuReferences[sp.inputIndex];
      if (!cpuRef || classifyGpuEquivalence(measurePackedGpuMesh(vf, rb.indices, sp.indexOffset, sp.indexCount, { offset: sp.vertexOffset, count: sp.vertexCount }), cpuRef, options.modelSize!).route === 'cpu-fallback') { fallbackInputIndices.push(sp.inputIndex); continue; }
    }
    const positions = new Float32Array(sp.vertexCount * 3), normals = new Float32Array(sp.vertexCount * 3);
    let okVerts = true;
    for (let v = 0; v < sp.vertexCount; v++) {
      const src = (sp.vertexOffset + v) * GPU_VERTEX_WORDS;
      const px = vf[src]!, py = vf[src + 1]!, pz = vf[src + 2]!, nx = vf[src + 3]!, ny = vf[src + 4]!, nz = vf[src + 5]!;
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) || !Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) { okVerts = false; break; }
      positions[v * 3] = px; positions[v * 3 + 1] = py; positions[v * 3 + 2] = pz; normals[v * 3] = nx; normals[v * 3 + 1] = ny; normals[v * 3 + 2] = nz;
    }
    if (!okVerts) { fallbackInputIndices.push(sp.inputIndex); continue; }
    const rawIdx: number[] = [], vEnd = sp.vertexOffset + sp.vertexCount;
    let corruptIdx = false;
    for (let i = 0; i + 2 < sp.indexCount; i += 3) {
      const a = rb.indices[sp.indexOffset + i]!, b = rb.indices[sp.indexOffset + i + 1]!, c = rb.indices[sp.indexOffset + i + 2]!;
      if (a < sp.vertexOffset || a >= vEnd || b < sp.vertexOffset || b >= vEnd || c < sp.vertexOffset || c >= vEnd) { corruptIdx = true; break; }
      if (a === b || b === c || a === c) continue;
      rawIdx.push(a - sp.vertexOffset, b - sp.vertexOffset, c - sp.vertexOffset);
    }
    if (corruptIdx || rawIdx.length === 0) { fallbackInputIndices.push(sp.inputIndex); continue; }
    meshes.push({ expressId: sp.entityId, modelIndex: options?.modelIndex, positions, normals, indices: new Uint32Array(rawIdx), color, ...(options?.origin ? { origin: options.origin } : {}) });
  }
  return { meshes, fallbackInputIndices, gpuTimeMs: rb.gpuTimeMs };
}

export interface MeshPlacementInstance {
  entityId: number; srcVertexOffset: number; srcVertexCount: number; srcIndexOffset: number; srcIndexCount: number; transform: Affine3x4;
}

export interface PackedMeshPlacementBatch { descriptors: ArrayBuffer; count: number; totalVertices: number; totalIndices: number; }

export function packMeshPlacements(instances: readonly MeshPlacementInstance[]): PackedMeshPlacementBatch {
  const descriptors = new ArrayBuffer(instances.length * MESH_PLACEMENT_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  let totalVertices = 0, totalTris = 0;
  const isU32 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xFFFFFFFF;
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i]!, m = inst.transform;
    const triCount = inst.srcIndexCount / 3;
    if (!isU32(inst.srcVertexOffset) || !isU32(inst.srcVertexCount)
      || !isU32(inst.srcIndexOffset) || !isU32(inst.srcIndexCount) || inst.srcIndexCount % 3 !== 0
      || !isU32(inst.srcVertexOffset + inst.srcVertexCount)
      || !isU32(inst.srcIndexOffset + inst.srcIndexCount)
      || !isU32(totalVertices + inst.srcVertexCount)
      || !isU32((totalTris + triCount) * 3)
      || (triCount > 0 && inst.srcVertexCount === 0) || !m.every(isF32Finite)) {
      throw new RangeError(`Invalid MeshPlacementInstance at index ${i}`);
    }
    const o = i * MESH_PLACEMENT_STRIDE_WORDS;
    u[o] = inst.entityId >>> 0; u[o + 1] = inst.srcVertexOffset; u[o + 2] = inst.srcIndexOffset;
    u[o + 3] = inst.srcVertexCount; u[o + 4] = totalVertices; u[o + 5] = triCount; u[o + 6] = totalTris;
    // Hoisted signed-cofactor 3x3 normal matrix & determinant flip flag from the packed f32 linear part.
    const m0 = Math.fround(m[0]), m1 = Math.fround(m[1]), m2 = Math.fround(m[2]);
    const m4 = Math.fround(m[4]), m5 = Math.fround(m[5]), m6 = Math.fround(m[6]);
    const m8 = Math.fround(m[8]), m9 = Math.fround(m[9]), m10 = Math.fround(m[10]);
    const c00 = m5 * m10 - m6 * m9, c01 = m6 * m8 - m4 * m10, c02 = m4 * m9 - m5 * m8;
    const c10 = m2 * m9 - m1 * m10, c11 = m0 * m10 - m2 * m8, c12 = m1 * m8 - m0 * m9;
    const c20 = m1 * m6 - m2 * m5,  c21 = m2 * m4 - m0 * m6,  c22 = m0 * m5 - m1 * m4;
    const det = m0 * c00 + m1 * c01 + m2 * c02;
    if (!(Math.abs(det) > 1e-24) || !isF32Finite(det)
      || ![c00, c01, c02, c10, c11, c12, c20, c21, c22,
        Math.abs(c00) + Math.abs(c01) + Math.abs(c02),
        Math.abs(c10) + Math.abs(c11) + Math.abs(c12),
        Math.abs(c20) + Math.abs(c21) + Math.abs(c22)].every(isF32Finite)) {
      throw new RangeError(`MeshPlacementInstance ${i} transform is singular in f32 or cofactors exceed f32 range`);
    }
    const s = det < 0 ? -1 : 1;
    u[o + 7] = det < 0 ? 1 : 0;
    writeAffine(f, o + 8, m);
    f[o + 24] = c00 * s; f[o + 25] = c01 * s; f[o + 26] = c02 * s; f[o + 27] = 0;
    f[o + 28] = c10 * s; f[o + 29] = c11 * s; f[o + 30] = c12 * s; f[o + 31] = 0;
    f[o + 32] = c20 * s; f[o + 33] = c21 * s; f[o + 34] = c22 * s; f[o + 35] = 0;
    totalVertices += inst.srcVertexCount; totalTris += triCount;
  }
  return { descriptors, count: instances.length, totalVertices, totalIndices: totalTris * 3 };
}

const placementPipeCache = new WeakMap<GPUDevice, { vPipe: GPUComputePipeline; tPipe: GPUComputePipeline }>();

function getPlacementPipes(device: GPUDevice) {
  let cached = placementPipeCache.get(device);
  if (!cached) {
    const mod = device.createShaderModule({ label: 'gpu-mesh-placement', code: meshPlacementWgsl });
    cached = {
      vPipe: device.createComputePipeline({ label: 'gpu-place-verts', layout: 'auto', compute: { module: mod, entryPoint: 'placeVertices' } }),
      tPipe: device.createComputePipeline({ label: 'gpu-place-tris', layout: 'auto', compute: { module: mod, entryPoint: 'placeTriangles' } }),
    };
    placementPipeCache.set(device, cached);
  }
  return cached;
}

/**
 * Dispatch the dominant-load GPU mesh-placement + 28-byte interleave compute pass directly into GPU buffers.
 * Emits raw placed vertex/index `GPUBuffer` handles plus `ready: Promise<GPUError | null>`; callers pair
 * them with per-instance bounds when wrapping into a `BatchedMesh` for `Scene.addGpuTessellatedBatch`.
 */
export function dispatchGpuMeshPlacement(
  device: GPUDevice, srcPositions: Float32Array, srcNormals: Float32Array, srcIndices: Uint32Array,
  packed: PackedMeshPlacementBatch, options?: { measureGpuTime?: boolean },
): { vertexBuffer: GPUBuffer; indexBuffer: GPUBuffer; gpuTimePromise: Promise<number | null>; ready: Promise<GPUError | null>; destroy: () => void } {
  const maxPosVerts = Math.floor(srcPositions.length / 3), maxNormVerts = Math.floor(srcNormals.length / 3);
  if (packed.descriptors.byteLength < packed.count * MESH_PLACEMENT_STRIDE_WORDS * 4) {
    throw new RangeError('PackedMeshPlacementBatch descriptor buffer is truncated');
  }
  const descU = new Uint32Array(packed.descriptors);
  const validatedRanges = new Set<string>();
  for (let i = 0; i < packed.count; i++) {
    const o = i * MESH_PLACEMENT_STRIDE_WORDS;
    const svOff = descU[o + 1]!, siOff = descU[o + 2]!, svCnt = descU[o + 3]!, triCnt = descU[o + 5]!;
    const idxEnd = siOff + triCnt * 3;
    if (svOff + svCnt > maxPosVerts || svOff + svCnt > maxNormVerts
      || idxEnd > srcIndices.length || (triCnt > 0 && svCnt === 0)) {
      throw new RangeError(`MeshPlacementInstance ${i} source range exceeds input typed arrays`);
    }
    const rangeKey = `${siOff}:${triCnt}:${svCnt}`;
    if (triCnt > 0 && !validatedRanges.has(rangeKey)) {
      for (let j = siOff; j < idxEnd; j++) {
        if (srcIndices[j]! >= svCnt) {
          throw new RangeError(`MeshPlacementInstance ${i} local index ${srcIndices[j]} out of range [0, ${svCnt})`);
        }
      }
      validatedRanges.add(rangeKey);
    }
  }
  const totalTris = Math.floor(packed.totalIndices / 3);
  const vOutBytes = Math.max(GPU_VERTEX_BYTES, packed.totalVertices * GPU_VERTEX_BYTES);
  const iOutBytes = Math.max(16, packed.totalIndices * 4);
  assertStorageBindingLimit(device, vOutBytes, 'place-out-v');
  assertStorageBindingLimit(device, iOutBytes, 'place-out-i');
  assertStorageBindingLimit(device, Math.max(16, srcPositions.byteLength), 'place-p');
  assertStorageBindingLimit(device, Math.max(16, srcNormals.byteLength), 'place-n');
  assertStorageBindingLimit(device, Math.max(16, srcIndices.byteLength), 'place-i');
  assertStorageBindingLimit(device, Math.max(16, packed.descriptors.byteLength), 'place-d');

  const hadPipes = placementPipeCache.has(device);
  const { value, ready } = withGpuErrorScopes(
    device,
    () => {
      const { vPipe, tPipe } = getPlacementPipes(device);
      const [wxV, wyV] = dispatchGrid(packed.totalVertices), [wxT, wyT] = dispatchGrid(totalTris);
      let uVBuf: GPUBuffer | undefined, uTBuf: GPUBuffer | undefined, dBuf: GPUBuffer | undefined;
      let pBuf: GPUBuffer | undefined, nBuf: GPUBuffer | undefined, iBuf: GPUBuffer | undefined;
      let vertexBuffer: GPUBuffer | undefined, indexBuffer: GPUBuffer | undefined;
      let ts: ReturnType<typeof createGpuTimestampPair> = null;
      try {
        uVBuf = createGpuDataBuffer(device, new Uint32Array([packed.count, packed.totalVertices, totalTris, wxV]), GPUBufferUsage.UNIFORM, 'place-uv');
        uTBuf = createGpuDataBuffer(device, new Uint32Array([packed.count, packed.totalVertices, totalTris, wxT]), GPUBufferUsage.UNIFORM, 'place-ut');
        dBuf = createGpuDataBuffer(device, packed.descriptors, GPUBufferUsage.STORAGE, 'place-d');
        pBuf = createGpuDataBuffer(device, srcPositions, GPUBufferUsage.STORAGE, 'place-p');
        nBuf = createGpuDataBuffer(device, srcNormals, GPUBufferUsage.STORAGE, 'place-n');
        iBuf = createGpuDataBuffer(device, srcIndices, GPUBufferUsage.STORAGE, 'place-i');
        vertexBuffer = device.createBuffer({ label: 'place-out-v', size: vOutBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC });
        indexBuffer = device.createBuffer({ label: 'place-out-i', size: iOutBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });

        const bgV = device.createBindGroup({ layout: vPipe.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: uVBuf } }, { binding: 1, resource: { buffer: dBuf } },
          { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: nBuf } }, { binding: 5, resource: { buffer: vertexBuffer } },
        ] });
        const bgT = device.createBindGroup({ layout: tPipe.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: uTBuf } }, { binding: 1, resource: { buffer: dBuf } },
          { binding: 4, resource: { buffer: iBuf } }, { binding: 6, resource: { buffer: indexBuffer } },
        ] });

        ts = createGpuTimestampPair(device, options?.measureGpuTime);
        const enc = device.createCommandEncoder({ label: 'gpu-mesh-placement' });
        const pass = enc.beginComputePass(ts ? { timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);
        if (packed.totalVertices > 0) { pass.setPipeline(vPipe); pass.setBindGroup(0, bgV); pass.dispatchWorkgroups(wxV, wyV); }
        if (totalTris > 0) { pass.setPipeline(tPipe); pass.setBindGroup(0, bgT); pass.dispatchWorkgroups(wxT, wyT); }
        pass.end();
        if (ts) { enc.resolveQuerySet(ts.querySet, 0, 2, ts.resolveBuf, 0); enc.copyBufferToBuffer(ts.resolveBuf, 0, ts.readBuf, 0, 16); }
        device.queue.submit([enc.finish()]);
        return { vOut: vertexBuffer, iOut: indexBuffer, ts };
      } catch (error) {
        destroyGpuTimestampPair(ts);
        indexBuffer?.destroy(); vertexBuffer?.destroy();
        throw error;
      } finally {
        uVBuf?.destroy(); uTBuf?.destroy(); dBuf?.destroy(); pBuf?.destroy(); nBuf?.destroy(); iBuf?.destroy();
      }
    },
    ({ vOut, iOut }) => {
      vOut.destroy(); iOut.destroy();
      if (!hadPipes) placementPipeCache.delete(device);
    },
  );

  const { vOut, iOut, ts } = value;
  return { vertexBuffer: vOut, indexBuffer: iOut, gpuTimePromise: readGpuTimestampMs(ts), ready, destroy: () => { vOut.destroy(); iOut.destroy(); } };
}
