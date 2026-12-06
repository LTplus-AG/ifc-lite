/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Device-scoped GPU vertex dictionary and compact flat-vertex expander.
 *
 * Compresses CPU→GPU flat vertex transfers into the existing 12-byte quantized
 * and 28-byte f32 vertex buffer layouts:
 *  - Repeated shapes (verified translation matches within 50 µm) are stored
 *    once at 16B/vertex in a device-local dictionary and expanded via 32B
 *    per-mesh descriptors. Early streaming fragments also intern here so
 *    finalize reuses them even across f32→quantized upgrades.
 *  - Unique quantized meshes upload at 8B/vertex (no entityId); GPU stamps
 *    each mesh's entity lane once.
 *  - Unique f32 meshes upload at 16B/vertex (pos f32x3 + 16×2-bit oct normal);
 *    GPU unpacks unit normals (≤0.004°) and stamps the entity lane into 28B.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { canUseGpuCompute } from './gpu-index-rebase.js';
import { computeDispatch2D, packOct16x2, VERTEX_EXPAND_WGSL } from './gpu-geometry-codec-shaders.js';
import { entityLaneOf, frameShift, packEntityLane } from './scene-geometry.js';
import { octEncode, QUANT_STEP } from './quantize.js';

const INITIAL_DICT_VERTS = 16384; // 256 KiB @ 16B/vert
const MAX_DICT_VERTS = 524288; // 8 MiB hard cap per device
const TRANS_POS_TOL = 5e-5; // 50 µm max relative position error
const TRANS_NORM_TOL = 2e-3;

interface VertDictEntry { readonly positions: Float32Array; readonly normals: Float32Array; readonly vertOffset: number; }
interface VertPipelineState {
  readonly layout: GPUBindGroupLayout;
  readonly pipelineLayout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  quantPipeline?: GPUComputePipeline;
  f32Pipeline?: GPUComputePipeline;
  readonly dummyStorage: GPUBuffer;
}
interface VertDictState {
  pool: GPUBuffer | null;
  poolCapacityVerts: number;
  poolUsedVerts: number;
  readonly map: Map<string, VertDictEntry[]>;
}
interface PlannedMesh {
  mesh: MeshData; vc: number; dstOff: number; mode: 0 | 1;
  srcVertOff: number; entityLane: number; offX: number; offY: number; offZ: number;
}
export interface FlatVertexExpandOptions {
  readonly origin: readonly [number, number, number];
  /** Present when expanding into 12-byte quantized layout; omitted for 28-byte f32. */
  readonly quantMin?: readonly [number, number, number];
  /** Intern every eligible mesh (early streaming fragments) so finalize reuses them. */
  readonly internAll?: boolean;
}

const devicePipelines = new WeakMap<GPUDevice, VertPipelineState>();
const deviceDicts = new WeakMap<GPUDevice, VertDictState>();

function getVertPipeline(device: GPUDevice): VertPipelineState {
  let state = devicePipelines.get(device);
  if (state) return state;
  const module = device.createShaderModule({ label: 'vertex-expand-wgsl', code: VERTEX_EXPAND_WGSL });
  const layout = device.createBindGroupLayout({
    label: 'vertex-expand-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: 16 } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  state = {
    layout, pipelineLayout, module,
    dummyStorage: device.createBuffer({ label: 'vertex-expand-dummy', size: 16, usage: GPUBufferUsage.STORAGE }),
  };
  devicePipelines.set(device, state);
  return state;
}

function getVertDict(device: GPUDevice): VertDictState {
  let dict = deviceDicts.get(device);
  if (!dict) {
    dict = { pool: null, poolCapacityVerts: 0, poolUsedVerts: 0, map: new Map() };
    deviceDicts.set(device, dict);
  }
  return dict;
}

/** Release GPU vertex dictionary memory (keeps compiled compute pipelines warm). */
export function releaseVertexDict(device: GPUDevice | null | undefined): void {
  if (!device) return;
  const dict = deviceDicts.get(device);
  if (!dict) return;
  dict.pool?.destroy();
  dict.pool = null;
  dict.poolCapacityVerts = 0;
  dict.poolUsedVerts = 0;
  dict.map.clear();
}

function translationShapeKey(pos: Float32Array, vc: number): string {
  const x0 = pos[0], y0 = pos[1], z0 = pos[2];
  let h1 = 2166136261 >>> 0, h2 = vc >>> 0;
  const step = vc <= 12 ? 1 : Math.floor(vc / 12);
  for (let i = 1; i < vc; i += step) {
    const o = i * 3;
    const dx = Math.round((pos[o] - x0) * 1000), dy = Math.round((pos[o + 1] - y0) * 1000), dz = Math.round((pos[o + 2] - z0) * 1000);
    h1 = Math.imul(h1 ^ dx, 16777619) >>> 0;
    h1 = Math.imul(h1 ^ dy, 16777619) >>> 0;
    h1 = Math.imul(h1 ^ dz, 16777619) >>> 0;
    h2 = (Math.imul(h2, 31) + dx + dy * 7 + dz * 13) >>> 0;
  }
  const lo = (vc - 1) * 3;
  h1 = Math.imul(h1 ^ Math.round((pos[lo] - x0) * 1000), 16777619) >>> 0;
  h1 = Math.imul(h1 ^ Math.round((pos[lo + 1] - y0) * 1000), 16777619) >>> 0;
  h1 = Math.imul(h1 ^ Math.round((pos[lo + 2] - z0) * 1000), 16777619) >>> 0;
  return `${vc}:${h1}:${h2}`;
}

function translationMatches(pos: Float32Array, norm: Float32Array, tPos: Float32Array, tNorm: Float32Array, vc: number): boolean {
  if (pos.length !== tPos.length) return false;
  const x0 = pos[0], y0 = pos[1], z0 = pos[2], tx0 = tPos[0], ty0 = tPos[1], tz0 = tPos[2];
  const hasN = norm.length >= vc * 3;
  if (hasN !== (tNorm.length >= vc * 3)) return false;
  for (let i = 0; i < vc; i++) {
    const o = i * 3;
    if (!(Math.abs((pos[o] - x0) - (tPos[o] - tx0)) <= TRANS_POS_TOL)
      || !(Math.abs((pos[o + 1] - y0) - (tPos[o + 1] - ty0)) <= TRANS_POS_TOL)
      || !(Math.abs((pos[o + 2] - z0) - (tPos[o + 2] - tz0)) <= TRANS_POS_TOL)) return false;
    if (hasN && (!(Math.abs(norm[o] - tNorm[o]) <= TRANS_NORM_TOL)
      || !(Math.abs(norm[o + 1] - tNorm[o + 1]) <= TRANS_NORM_TOL)
      || !(Math.abs(norm[o + 2] - tNorm[o + 2]) <= TRANS_NORM_TOL))) return false;
  }
  return true;
}

function ensureDictCapacity(
  device: GPUDevice, encoder: GPUCommandEncoder, dict: VertDictState, requiredVerts: number, retiredBuffers: GPUBuffer[],
): boolean {
  const capVerts = Math.min(MAX_DICT_VERTS, Math.floor((device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024) / 16));
  if (requiredVerts > capVerts) return false;
  if (dict.pool && requiredVerts <= dict.poolCapacityVerts) return true;
  let nextVerts = Math.max(INITIAL_DICT_VERTS, dict.poolCapacityVerts * 2);
  while (nextVerts < requiredVerts) nextVerts *= 2;
  nextVerts = Math.min(nextVerts, capVerts);
  const nextPool = device.createBuffer({
    label: 'vert-dict-16b',
    size: nextVerts * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  if (dict.pool && dict.poolUsedVerts > 0) encoder.copyBufferToBuffer(dict.pool, 0, nextPool, 0, dict.poolUsedVerts * 16);
  if (dict.pool) retiredBuffers.push(dict.pool);
  dict.pool = nextPool;
  dict.poolCapacityVerts = nextVerts;
  return true;
}

function packRawMeshes(planned: readonly PlannedMesh[], totalRawVerts: number, qMin: readonly [number, number, number] | undefined): ArrayBuffer {
  const isQuant = qMin !== undefined;
  const rawBuf = new ArrayBuffer(totalRawVerts * (isQuant ? 8 : 16));
  if (isQuant) {
    const ru = new Uint32Array(rawBuf);
    const [qx0, qy0, qz0] = qMin;
    for (let p = 0; p < planned.length; p++) {
      const item = planned[p];
      if (item.mode !== 1) continue;
      const pos = item.mesh.positions, norm = item.mesh.normals, hasN = norm.length >= item.vc * 3;
      const dx = item.offX - qx0, dy = item.offY - qy0, dz = item.offZ - qz0;
      let out = item.srcVertOff * 2;
      for (let i = 0; i < item.vc; i++) {
        const s = i * 3;
        const qx = Math.min(65535, Math.max(0, Math.round((pos[s] + dx) / QUANT_STEP)));
        const qy = Math.min(65535, Math.max(0, Math.round((pos[s + 1] + dy) / QUANT_STEP)));
        const qz = Math.min(65535, Math.max(0, Math.round((pos[s + 2] + dz) / QUANT_STEP)));
        const [ox, oy] = hasN ? octEncode(norm[s], norm[s + 1], norm[s + 2]) : [128, 128];
        ru[out++] = ((qy << 16) | qx) >>> 0;
        ru[out++] = ((((ox << 8) | oy) << 16) | qz) >>> 0;
      }
    }
  } else {
    const rf = new Float32Array(rawBuf), ru = new Uint32Array(rawBuf);
    for (let p = 0; p < planned.length; p++) {
      const item = planned[p];
      if (item.mode !== 1) continue;
      const pos = item.mesh.positions, norm = item.mesh.normals, hasN = norm.length >= item.vc * 3;
      const dx = item.offX, dy = item.offY, dz = item.offZ;
      let out = item.srcVertOff * 4;
      for (let i = 0; i < item.vc; i++) {
        const s = i * 3;
        rf[out] = pos[s] + dx; rf[out + 1] = pos[s + 1] + dy; rf[out + 2] = pos[s + 2] + dz;
        ru[out + 3] = hasN ? packOct16x2(norm[s], norm[s + 1], norm[s + 2]) : packOct16x2(0, 0, 1);
        out += 4;
      }
    }
  }
  return rawBuf;
}

/** Expand a flat batch's vertices into `dstBuffer` (`STORAGE`) via GPU compute. */
export function encodeExpandFlatVertices(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  meshes: readonly MeshData[],
  totalVerts: number,
  dstBuffer: GPUBuffer,
  options: FlatVertexExpandOptions,
  transientBuffers: GPUBuffer[],
  retiredBuffers: GPUBuffer[],
): boolean {
  if (!canUseGpuCompute(device) || totalVerts < 16) return false;
  const isQuant = options.quantMin !== undefined;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (totalVerts * (isQuant ? 12 : 28) > maxStorage) return false;

  const keys: Array<string | null> = new Array(meshes.length);
  const keyCounts = new Map<string, number>();
  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m];
    if (mesh.entityIds && mesh.entityIds.length > 0) return false;
    const vc = (mesh.positions.length / 3) | 0;
    if (vc === 0) { keys[m] = null; continue; }
    for (let i = 0; i < mesh.positions.length; i++) if (!Number.isFinite(mesh.positions[i])) return false;
    if (vc >= 4) {
      const k = translationShapeKey(mesh.positions, vc);
      keys[m] = k;
      keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    } else {
      keys[m] = null;
    }
  }

  const dict = getVertDict(device);
  const startUsedVerts = dict.poolUsedVerts;
  const capVerts = Math.min(MAX_DICT_VERTS, Math.floor(maxStorage / 16));
  let pendingDictVerts = 0, totalRawVerts = 0, dstOff = 0;
  const newlyInterned: Array<{ key: string; positions: Float32Array; normals: Float32Array; vertOffset: number }> = [];
  const planned: PlannedMesh[] = [];
  const qMin = options.quantMin;

  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m];
    const vc = (mesh.positions.length / 3) | 0;
    if (vc === 0) continue;
    const { entityId, saltByte } = entityLaneOf(mesh);
    const entityLane = packEntityLane(entityId, saltByte);
    const [dox, doy, doz] = frameShift(mesh, options.origin);
    const key = keys[m];
    let dictOff = -1;

    if (key !== null) {
      const existing = dict.map.get(key);
      if (existing) {
        for (let b = 0; b < existing.length; b++) {
          if (translationMatches(mesh.positions, mesh.normals, existing[b].positions, existing[b].normals, vc)) {
            dictOff = existing[b].vertOffset; break;
          }
        }
      }
      if (dictOff < 0) {
        for (let k = 0; k < newlyInterned.length; k++) {
          const item = newlyInterned[k];
          if (item.key === key && translationMatches(mesh.positions, mesh.normals, item.positions, item.normals, vc)) {
            dictOff = item.vertOffset; break;
          }
        }
      }
      if (dictOff < 0 && (options.internAll === true || (keyCounts.get(key) ?? 0) >= 2) && startUsedVerts + pendingDictVerts + vc <= capVerts) {
        dictOff = startUsedVerts + pendingDictVerts;
        pendingDictVerts += vc;
        newlyInterned.push({ key, positions: mesh.positions, normals: mesh.normals, vertOffset: dictOff });
      }
    }

    if (dictOff >= 0) {
      planned.push({
        mesh, vc, dstOff, mode: 0, srcVertOff: dictOff, entityLane,
        offX: mesh.positions[0] + dox - (qMin ? qMin[0] : 0),
        offY: mesh.positions[1] + doy - (qMin ? qMin[1] : 0),
        offZ: mesh.positions[2] + doz - (qMin ? qMin[2] : 0),
      });
    } else {
      planned.push({ mesh, vc, dstOff, mode: 1, srcVertOff: totalRawVerts, entityLane, offX: dox, offY: doy, offZ: doz });
      totalRawVerts += vc;
    }
    dstOff += vc;
  }

  if (planned.length === 0 || dstOff !== totalVerts || planned.length * 32 > maxStorage) return false;
  if (totalRawVerts * (isQuant ? 8 : 16) > maxStorage) return false;
  if (pendingDictVerts > 0 && !ensureDictCapacity(device, encoder, dict, startUsedVerts + pendingDictVerts, retiredBuffers)) return false;

  if (pendingDictVerts > 0) {
    const dictBuf = new ArrayBuffer(pendingDictVerts * 16);
    const df = new Float32Array(dictBuf), du = new Uint32Array(dictBuf);
    let cursor = 0;
    for (let k = 0; k < newlyInterned.length; k++) {
      const { key, positions: pos, normals: norm, vertOffset } = newlyInterned[k];
      const vc = (pos.length / 3) | 0, hasN = norm.length >= vc * 3;
      const x0 = pos[0], y0 = pos[1], z0 = pos[2];
      for (let i = 0; i < vc; i++) {
        const s = i * 3, o = cursor * 4;
        df[o] = pos[s] - x0; df[o + 1] = pos[s + 1] - y0; df[o + 2] = pos[s + 2] - z0;
        du[o + 3] = hasN ? packOct16x2(norm[s], norm[s + 1], norm[s + 2]) : packOct16x2(0, 0, 1);
        cursor++;
      }
      let bucket = dict.map.get(key);
      if (!bucket) { bucket = []; dict.map.set(key, bucket); }
      bucket.push({ positions: new Float32Array(pos), normals: new Float32Array(norm), vertOffset });
    }
    device.queue.writeBuffer(dict.pool!, startUsedVerts * 16, dictBuf);
    dict.poolUsedVerts = startUsedVerts + pendingDictVerts;
  }

  const pipeState = getVertPipeline(device);
  let rawGpuBuf = pipeState.dummyStorage;
  if (totalRawVerts > 0) {
    const rawBuf = packRawMeshes(planned, totalRawVerts, qMin);
    rawGpuBuf = device.createBuffer({
      label: isQuant ? 'vert-raw-8b' : 'vert-raw-16b',
      size: Math.max(16, rawBuf.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    transientBuffers.push(rawGpuBuf);
    device.queue.writeBuffer(rawGpuBuf, 0, rawBuf);
  }

  const descBufCpu = new ArrayBuffer(planned.length * 32);
  const du = new Uint32Array(descBufCpu), df = new Float32Array(descBufCpu);
  for (let i = 0; i < planned.length; i++) {
    const p = planned[i], o = i * 8;
    du[o] = p.srcVertOff; du[o + 1] = p.dstOff + p.vc; du[o + 2] = p.dstOff; du[o + 3] = p.entityLane;
    df[o + 4] = p.offX; df[o + 5] = p.offY; df[o + 6] = p.offZ; du[o + 7] = p.mode;
  }
  const descGpuBuf = device.createBuffer({
    label: 'vert-expand-descs',
    size: Math.max(32, descBufCpu.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  transientBuffers.push(descGpuBuf);
  device.queue.writeBuffer(descGpuBuf, 0, descBufCpu);

  const { wx, wy, strideX } = computeDispatch2D(totalVerts);
  const paramBuf = device.createBuffer({ label: 'vert-expand-params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  transientBuffers.push(paramBuf);
  device.queue.writeBuffer(paramBuf, 0, new Uint32Array([totalVerts, planned.length, strideX, 0]));

  const bg = device.createBindGroup({
    layout: pipeState.layout,
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 1, resource: { buffer: descGpuBuf } },
      { binding: 2, resource: { buffer: dict.pool ?? pipeState.dummyStorage } },
      { binding: 3, resource: { buffer: rawGpuBuf } },
      { binding: 4, resource: { buffer: dstBuffer } },
    ],
  });
  const pipeline = isQuant
    ? (pipeState.quantPipeline ??= device.createComputePipeline({ label: 'vertex-expand-quant', layout: pipeState.pipelineLayout, compute: { module: pipeState.module, entryPoint: 'expand_quantized' } }))
    : (pipeState.f32Pipeline ??= device.createComputePipeline({ label: 'vertex-expand-f32', layout: pipeState.pipelineLayout, compute: { module: pipeState.module, entryPoint: 'expand_f32' } }));
  const pass = encoder.beginComputePass({ label: isQuant ? 'vert-expand-quant-pass' : 'vert-expand-f32-pass' });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bg);
  pass.dispatchWorkgroups(wx, wy, 1);
  pass.end();
  return true;
}
