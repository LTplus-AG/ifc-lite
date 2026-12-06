/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Renderer/Scene integration bridge, feature-flag policy, fallback router,
 * export readback converter, and dominant-load GPU mesh-placement helper.
 *
 * ## Export & CPU-Side Geometry Policy
 * 1. **Zero-readback render path**: Compute outputs bind directly as `BatchedMesh`
 *    vertex/index buffers (`STORAGE | VERTEX | COPY_SRC`, 28 bytes/vertex matching
 *    `MESH_VERTEX_BUFFERS`). Main rendering, GPU objectId picking, selection
 *    highlighting, shadows, and section planes + stencil caps all work with zero
 *    CPU readback. Analytical AABBs (`spans[i].boundsMin/Max`) drive camera framing,
 *    frustum culling, and raycast broadphase.
 * 2. **Export (CPU on demand vs GPU readback)**:
 *    - **Primary (`'cpu-on-demand'`)**: When source IFC bytes are retained (standard
 *      IFC-Lite viewer/CLI), STEP/glTF/OBJ export evaluates exact CPU `rust/geometry`
 *      meshes on demand so load memory stays minimal with zero readback stalls.
 *    - **Source-free / verification (`'gpu-readback'`)**: `readbackBatchAsMeshData()`
 *      reads back the 28-byte vertex + u32 index buffers on demand into `MeshData[]`
 *      for export without retained IFC bytes or for equivalence verification.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { meshUniformArena } from '../mesh-uniform-arena.js';
import type { RenderPipeline } from '../pipeline.js';
import type { BatchedMesh } from '../types.js';
import { checkMeshEquivalence, measurePackedGpuMesh } from './equivalence.js';
import type { GpuDispatchHandle, GpuTessellator } from './gpu-tessellator.js';
import { MESH_PLACEMENT_STRIDE_WORDS, meshPlacementWgsl } from './mesh-placement.wgsl.js';
import { writeAffine } from './pack-helpers.js';
import {
  GPU_TESS_WORKGROUP,
  GPU_VERTEX_BYTES,
  GPU_VERTEX_WORDS,
  MAX_WG_X,
  type Affine3x4,
  type CpuReferenceMetrics,
  type GpuTessellationResult,
} from './types.js';

export type GpuExportStrategy = 'cpu-on-demand' | 'gpu-readback';

export interface GpuTessellationOptions {
  /** Opt-in flag; default `false` keeps the CPU kernel as the sole default path. */
  enabled?: boolean;
  /** How CPU-side meshes are supplied to exporters when GPU tessellation is enabled. */
  exportStrategy?: GpuExportStrategy;
  /** When true, run GPU readback + mandatory equivalence oracle and fall back to CPU on any mismatch. */
  verifyEquivalence?: boolean;
}

export const DEFAULT_GPU_TESSELLATION_OPTIONS: Required<GpuTessellationOptions> = {
  enabled: false,
  exportStrategy: 'cpu-on-demand',
  verifyEquivalence: false,
};

/**
 * Pre-multiply an IFC Z-up affine transform by the exact +1-det Z-up -> Y-up
 * rotation `(x, y, z)_viewer = (x, z, -y)_ifc` so compute shaders emit viewer
 * Y-up vertices and normals directly at zero extra runtime cost.
 */
export function ifcZUpToViewerYUp(m: Affine3x4): Affine3x4 {
  return [
    m[0], m[1], m[2], m[3],
    m[8], m[9], m[10], m[11],
    -m[4], -m[5], -m[6], -m[7],
  ];
}

/**
 * Wrap a `GpuTessellationResult` directly as a renderer `BatchedMesh` with ZERO
 * CPU vertex/index copies. Transfers ownership of `vertexBuffer` and `indexBuffer`
 * to the returned `BatchedMesh` (caller must not call `result.destroy()` after
 * registering the batch in `Scene`, which destroys its GPU resources on `clear()`).
 */
export function createGpuTessellatedBatchedMesh(
  result: GpuTessellationResult,
  options: {
    id: number;
    colorKey: string;
    color: [number, number, number, number];
    device: GPUDevice;
    pipeline: RenderPipeline;
    modelIndex?: number;
    origin?: [number, number, number];
  },
): BatchedMesh {
  const uniformSlot = meshUniformArena(options.device, options.pipeline.getUniformBufferSize()).allocate();
  let bindGroup: GPUBindGroup;
  try {
    bindGroup = options.device.createBindGroup({
      layout: options.pipeline.getBindGroupLayout(),
      entries: [{ binding: 0, resource: { buffer: uniformSlot.buffer, offset: uniformSlot.offset, size: uniformSlot.size } }],
    });
  } catch (error) {
    uniformSlot.release();
    throw error;
  }
  let mnX = Infinity, mnY = Infinity, mnZ = Infinity;
  let mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
  const expressIds: number[] = [];
  const modelIndices: (number | undefined)[] = [];
  for (const sp of result.spans) {
    expressIds.push(sp.entityId);
    modelIndices.push(options.modelIndex);
    if (sp.boundsMin[0] < mnX) mnX = sp.boundsMin[0];
    if (sp.boundsMin[1] < mnY) mnY = sp.boundsMin[1];
    if (sp.boundsMin[2] < mnZ) mnZ = sp.boundsMin[2];
    if (sp.boundsMax[0] > mxX) mxX = sp.boundsMax[0];
    if (sp.boundsMax[1] > mxY) mxY = sp.boundsMax[1];
    if (sp.boundsMax[2] > mxZ) mxZ = sp.boundsMax[2];
  }
  const bounds = Number.isFinite(mnX)
    ? { min: [mnX, mnY, mnZ] as [number, number, number], max: [mxX, mxY, mxZ] as [number, number, number] }
    : undefined;
  return {
    id: options.id,
    colorKey: options.colorKey,
    vertexBuffer: result.vertexBuffer,
    indexBuffer: result.indexBuffer,
    indexCount: result.indexCount,
    color: options.color,
    expressIds,
    modelIndices,
    uniformSlot,
    bindGroup,
    bounds,
    origin: options.origin,
  };
}

/**
 * Materialize GPU-tessellated spans back into CPU `MeshData[]` on demand
 * (used for source-free export or equivalence-checked fallback routing).
 */
export async function readbackBatchAsMeshData(
  tessellator: GpuTessellator,
  handle: GpuDispatchHandle,
  color: [number, number, number, number],
  options?: {
    modelIndex?: number;
    cpuReferences?: readonly (CpuReferenceMetrics | undefined)[];
    modelSize?: number;
  },
): Promise<{ meshes: MeshData[]; fallbackInputIndices: number[]; gpuTimeMs: number | null }> {
  const rb = await tessellator.readback(handle.result, handle.fallbackBuffer, handle.gpuTimePromise);
  const vf = new Float32Array(rb.vertexBytes);
  const meshes: MeshData[] = [];
  const fallbackInputIndices = [...handle.result.fallbackIndices];

  for (let s = 0; s < handle.result.spans.length; s++) {
    const sp = handle.result.spans[s]!;
    if (rb.fallbackFlags[s] !== 0) {
      fallbackInputIndices.push(sp.inputIndex);
      continue;
    }
    const cpuRef = options?.cpuReferences?.[sp.inputIndex];
    if (cpuRef) {
      const metrics = measurePackedGpuMesh(vf, rb.indices, sp.indexOffset, sp.indexCount);
      const report = checkMeshEquivalence(metrics, cpuRef, options?.modelSize ?? 1.0);
      if (!report.passed) {
        fallbackInputIndices.push(sp.inputIndex);
        continue;
      }
    }
    const positions = new Float32Array(sp.vertexCount * 3);
    const normals = new Float32Array(sp.vertexCount * 3);
    for (let v = 0; v < sp.vertexCount; v++) {
      const src = (sp.vertexOffset + v) * GPU_VERTEX_WORDS;
      positions[v * 3 + 0] = vf[src + 0]!;
      positions[v * 3 + 1] = vf[src + 1]!;
      positions[v * 3 + 2] = vf[src + 2]!;
      normals[v * 3 + 0] = vf[src + 3]!;
      normals[v * 3 + 1] = vf[src + 4]!;
      normals[v * 3 + 2] = vf[src + 5]!;
    }
    // Filter out zero/degenerate cap-padding triangles and prevent Uint32 underflow when subtracting sp.vertexOffset.
    const rawIdx: number[] = [];
    const vEnd = sp.vertexOffset + sp.vertexCount;
    for (let i = 0; i + 2 < sp.indexCount; i += 3) {
      const a = rb.indices[sp.indexOffset + i]!;
      const b = rb.indices[sp.indexOffset + i + 1]!;
      const c = rb.indices[sp.indexOffset + i + 2]!;
      if (a === b || b === c || a === c) continue;
      if (a < sp.vertexOffset || a >= vEnd || b < sp.vertexOffset || b >= vEnd || c < sp.vertexOffset || c >= vEnd) continue;
      rawIdx.push(a - sp.vertexOffset, b - sp.vertexOffset, c - sp.vertexOffset);
    }
    const indices = new Uint32Array(rawIdx);
    meshes.push({
      expressId: sp.entityId,
      modelIndex: options?.modelIndex,
      positions,
      normals,
      indices,
      color,
    });
  }
  return { meshes, fallbackInputIndices, gpuTimeMs: rb.gpuTimeMs };
}

export interface MeshPlacementInstance {
  entityId: number;
  srcVertexOffset: number;
  srcVertexCount: number;
  srcIndexOffset: number;
  srcIndexCount: number;
  transform: Affine3x4;
}

export interface PackedMeshPlacementBatch {
  descriptors: ArrayBuffer;
  count: number;
  totalVertices: number;
  totalIndices: number;
}

export function packMeshPlacements(instances: readonly MeshPlacementInstance[]): PackedMeshPlacementBatch {
  const descriptors = new ArrayBuffer(instances.length * MESH_PLACEMENT_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors);
  const f = new Float32Array(descriptors);
  let totalVertices = 0;
  let totalTris = 0;
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i]!;
    const triCount = Math.floor(inst.srcIndexCount / 3);
    const o = i * MESH_PLACEMENT_STRIDE_WORDS;
    u[o + 0] = inst.entityId >>> 0;
    u[o + 1] = inst.srcVertexOffset;
    u[o + 2] = inst.srcIndexOffset;
    u[o + 3] = inst.srcVertexCount;
    u[o + 4] = totalVertices;
    u[o + 5] = triCount;
    u[o + 6] = totalTris;
    const m = inst.transform;
    // Precompute signed cofactor 3x3 normal matrix & determinant flip flag once per occurrence.
    const c00 = m[5] * m[10] - m[6] * m[9], c01 = m[6] * m[8] - m[4] * m[10], c02 = m[4] * m[9] - m[5] * m[8];
    const c10 = m[2] * m[9] - m[1] * m[10], c11 = m[0] * m[10] - m[2] * m[8], c12 = m[1] * m[8] - m[0] * m[9];
    const c20 = m[1] * m[6] - m[2] * m[5],  c21 = m[2] * m[4] - m[0] * m[6],  c22 = m[0] * m[5] - m[1] * m[4];
    const det = m[0] * c00 + m[1] * c01 + m[2] * c02;
    const s = Math.abs(det) > 1e-24 ? (det < 0 ? -1 : 1) : 0;
    u[o + 7] = det < 0 ? 1 : 0;
    writeAffine(f, o + 8, m);
    // Rows of sign(det) * cof(M): col j of M -> cof_j is row j of transpose, so row r of cof(M) = [c0r, c1r, c2r] -> check:
    // cof(M)_{0,0} = m[5]*m[10] - m[6]*m[9] = c00, cof(M)_{0,1} = c01, cof(M)_{0,2} = c02!
    f[o + 24] = c00 * s; f[o + 25] = c01 * s; f[o + 26] = c02 * s; f[o + 27] = 0;
    f[o + 28] = c10 * s; f[o + 29] = c11 * s; f[o + 30] = c12 * s; f[o + 31] = 0;
    f[o + 32] = c20 * s; f[o + 33] = c21 * s; f[o + 34] = c22 * s; f[o + 35] = 0;
    totalVertices += inst.srcVertexCount;
    totalTris += triCount;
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

/** Build per-entity analytical `BoundingBox` entries (`{ min: Vec3, max: Vec3 }`) from GPU spans for `Scene.addGpuTessellatedBatch`. */
export function collectSpanEntityBounds(
  spans: readonly { entityId: number; boundsMin: [number, number, number]; boundsMax: [number, number, number] }[],
): Map<number, { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }> {
  const out = new Map<number, { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }>();
  for (const sp of spans) {
    const cur = out.get(sp.entityId);
    if (!cur) {
      out.set(sp.entityId, {
        min: { x: sp.boundsMin[0], y: sp.boundsMin[1], z: sp.boundsMin[2] },
        max: { x: sp.boundsMax[0], y: sp.boundsMax[1], z: sp.boundsMax[2] },
      });
    } else {
      cur.min.x = Math.min(cur.min.x, sp.boundsMin[0]);
      cur.min.y = Math.min(cur.min.y, sp.boundsMin[1]);
      cur.min.z = Math.min(cur.min.z, sp.boundsMin[2]);
      cur.max.x = Math.max(cur.max.x, sp.boundsMax[0]);
      cur.max.y = Math.max(cur.max.y, sp.boundsMax[1]);
      cur.max.z = Math.max(cur.max.z, sp.boundsMax[2]);
    }
  }
  return out;
}

/**
 * Dispatch the dominant-load GPU mesh-placement + 28-byte interleave compute pass
 * directly into `STORAGE | VERTEX | COPY_SRC` and `STORAGE | INDEX | COPY_SRC` buffers.
 */
export function dispatchGpuMeshPlacement(
  device: GPUDevice,
  srcPositions: Float32Array,
  srcNormals: Float32Array,
  srcIndices: Uint32Array,
  packed: PackedMeshPlacementBatch,
  options?: { measureGpuTime?: boolean },
): { vertexBuffer: GPUBuffer; indexBuffer: GPUBuffer; gpuTimePromise: Promise<number | null>; destroy: () => void } {
  const { vPipe, tPipe } = getPlacementPipes(device);

  const mk = (data: ArrayBufferView | ArrayBuffer, usage: GPUBufferUsageFlags, label: string) => {
    const size = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
    const buf = device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST });
    if (data.byteLength > 0) {
      device.queue.writeBuffer(buf, 0, data instanceof ArrayBuffer ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    }
    return buf;
  };
  const totalTris = Math.floor(packed.totalIndices / 3);
  const vGroups = Math.ceil(Math.max(packed.totalVertices, 1) / GPU_TESS_WORKGROUP);
  const tGroups = Math.ceil(Math.max(totalTris, 1) / GPU_TESS_WORKGROUP);
  const wxV = Math.min(vGroups, MAX_WG_X), wyV = Math.ceil(vGroups / wxV);
  const wxT = Math.min(tGroups, MAX_WG_X), wyT = Math.ceil(tGroups / wxT);

  const uVBuf = mk(new Uint32Array([packed.count, packed.totalVertices, totalTris, wxV]), GPUBufferUsage.UNIFORM, 'place-uv');
  const uTBuf = mk(new Uint32Array([packed.count, packed.totalVertices, totalTris, wxT]), GPUBufferUsage.UNIFORM, 'place-ut');
  const dBuf = mk(packed.descriptors, GPUBufferUsage.STORAGE, 'place-d');
  const pBuf = mk(srcPositions, GPUBufferUsage.STORAGE, 'place-p');
  const nBuf = mk(srcNormals, GPUBufferUsage.STORAGE, 'place-n');
  const iBuf = mk(srcIndices, GPUBufferUsage.STORAGE, 'place-i');

  const vertexBuffer = device.createBuffer({
    label: 'place-out-v',
    size: Math.max(GPU_VERTEX_BYTES, packed.totalVertices * GPU_VERTEX_BYTES),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC,
  });
  const indexBuffer = device.createBuffer({
    label: 'place-out-i',
    size: Math.max(16, packed.totalIndices * 4),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC,
  });

  const bgV = device.createBindGroup({
    layout: vPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uVBuf } }, { binding: 1, resource: { buffer: dBuf } },
      { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: nBuf } },
      { binding: 5, resource: { buffer: vertexBuffer } },
    ],
  });
  const bgT = device.createBindGroup({
    layout: tPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uTBuf } }, { binding: 1, resource: { buffer: dBuf } },
      { binding: 4, resource: { buffer: iBuf } }, { binding: 6, resource: { buffer: indexBuffer } },
    ],
  });

  const hasTs = Boolean(options?.measureGpuTime && device.features?.has('timestamp-query'));
  const qs = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
  const rBuf = hasTs ? device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
  const mBuf = hasTs ? device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) : null;

  const enc = device.createCommandEncoder({ label: 'gpu-mesh-placement' });
  const pass = enc.beginComputePass(qs ? { timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);
  if (packed.totalVertices > 0) { pass.setPipeline(vPipe); pass.setBindGroup(0, bgV); pass.dispatchWorkgroups(wxV, wyV); }
  if (totalTris > 0) { pass.setPipeline(tPipe); pass.setBindGroup(0, bgT); pass.dispatchWorkgroups(wxT, wyT); }
  pass.end();
  if (qs && rBuf && mBuf) { enc.resolveQuerySet(qs, 0, 2, rBuf, 0); enc.copyBufferToBuffer(rBuf, 0, mBuf, 0, 16); }
  device.queue.submit([enc.finish()]);
  uVBuf.destroy(); uTBuf.destroy(); dBuf.destroy(); pBuf.destroy(); nBuf.destroy(); iBuf.destroy();

  const gpuTimePromise = mBuf
    ? mBuf.mapAsync(GPUMapMode.READ).then(() => {
        const big = new BigUint64Array(mBuf.getMappedRange().slice(0));
        mBuf.unmap();
        return big[1]! >= big[0]! ? Number(big[1]! - big[0]!) / 1e6 : 0;
      }).finally(() => { qs?.destroy(); rBuf?.destroy(); mBuf.destroy(); })
    : Promise.resolve(null);

  return { vertexBuffer, indexBuffer, gpuTimePromise, destroy: () => { vertexBuffer.destroy(); indexBuffer.destroy(); } };
}
