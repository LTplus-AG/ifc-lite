/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Device-scoped GPU vertex dictionary and bit-exact compact flat-vertex expander.
 *
 * Compresses CPU→GPU flat vertex transfers into the existing 12-byte quantized
 * and 28-byte f32 vertex buffer layouts:
 *  - Repeated shapes (50 µm translated match + exact matching normals) intern
 *    once at 16B/vertex in a device-local dictionary.
 *  - Quantized batches reproduce `quantizeInterleaved` bit-for-bit via mode 0
 *    (dict) + rare 8B `(dstWord, value)` patches, or mode 1 (8B/vert raw).
 *  - f32 batches reproduce `mergeGeometry` positions bit-for-bit via mode 0
 *    (exact), mode 2 (2B/vert ±15 ULP), mode 3 (4B/vert ±511 ULP) + optional
 *    8B scalar patches, or mode 1 (16B/vert raw), preserving zero normals via
 *    the `0xffffffff` sentinel.
 */

import { copyPendingPrefixes, retainPrefix } from './gpu-dictionary-growth.js';
import type { MeshData } from '@ifc-lite/geometry';
import { stageVertexWords, type DictionaryUpload } from './gpu-vertex-staging.js';
import { computeDispatch2D, hasGpuCompute, packOct16x2, VERTEX_EXPAND_WGSL } from './gpu-geometry-codec-shaders.js';
import {
  chooseExactDictPlan,
  meshFrameShift,
  packCombinedRawPayload,
  packMeshEntityLane,
  shapeCandidateMatches,
  translationShapeKey,
  type PlannedVertexMesh,
} from './gpu-vertex-codec-pack.js';

const INITIAL_DICT_VERTS = 16384; // 256 KiB @ 16B/vert
const MAX_DICT_VERTS = 524288; // 8 MiB hard cap per device

interface VertDictEntry { readonly upload: DictionaryUpload; readonly positions: Float32Array; readonly normals: Float32Array; readonly vertOffset: number; }
interface VertPipelineState {
  readonly layout: GPUBindGroupLayout;
  readonly pipelineLayout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  quantPipeline?: GPUComputePipeline;
  f32Pipeline?: GPUComputePipeline;
  patchPipeline?: GPUComputePipeline;
  readonly dummyStorage: GPUBuffer;
}
interface VertDictState {
  pool: GPUBuffer | null;
  poolCapacityVerts: number;
  poolUsedVerts: number;
  readonly map: Map<string, VertDictEntry[]>;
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

/** Release GPU vertex dictionary memory for `device` (keeps compiled compute pipelines warm). */
export function releaseVertexDict(device?: GPUDevice | null): void {
  if (!device) return;
  const dict = deviceDicts.get(device);
  if (!dict) return;
  dict.pool?.destroy();
  dict.pool = null;
  dict.poolCapacityVerts = 0;
  dict.poolUsedVerts = 0;
  dict.map.clear();
}

function ensureDictCapacity(
  device: GPUDevice, dict: VertDictState, requiredVerts: number, retiredBuffers: Array<() => void>,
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
  if (dict.pool) retainPrefix(dict.pool, nextPool, dict.poolUsedVerts * 16, retiredBuffers);
  dict.pool = nextPool;
  dict.poolCapacityVerts = nextVerts;
  return true;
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
  retiredBuffers: Array<() => void>,
  upload: DictionaryUpload,
): boolean {
  if (!hasGpuCompute(device) || totalVerts < 16) return false;
  const isQuant = options.quantMin !== undefined;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (totalVerts * (isQuant ? 12 : 28) > maxStorage) return false;

  const keys: Array<string | null> = new Array(meshes.length);
  const keyCounts = new Map<string, number>();
  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m]!;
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
  let pendingDictVerts = 0, totalRawVerts = 0, totalDeltaWords = 0, totalPatches = 0, dstOff = 0;
  const newlyInterned: Array<{ key: string; positions: Float32Array; normals: Float32Array; vertOffset: number }> = [];
  const MAX_BUCKET_SCAN = 16;
  const pendingByKey = new Map<string, Array<{ positions: Float32Array; normals: Float32Array; vertOffset: number }>>();
  const planned: PlannedVertexMesh[] = [];
  const pendingUploads = new Set<DictionaryUpload>();
  const qMin = options.quantMin;

  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m]!;
    const vc = (mesh.positions.length / 3) | 0;
    if (vc === 0) continue;
    const entityLane = packMeshEntityLane(mesh);
    const [dox, doy, doz] = meshFrameShift(mesh, options.origin);
    const key = keys[m];
    let dictOff = -1;
    let templatePos: Float32Array | undefined;

    if (key !== null) {
      let scanned = 0;
      const existing = dict.map.get(key);
      if (existing) {
        for (let b = 0; b < existing.length && scanned < MAX_BUCKET_SCAN; b++, scanned++) {
          if (shapeCandidateMatches(mesh.positions, mesh.normals, existing[b]!.positions, existing[b]!.normals, vc, isQuant)) {
            if (existing[b]!.upload.replay) pendingUploads.add(existing[b]!.upload);
            dictOff = existing[b]!.vertOffset; templatePos = existing[b]!.positions; break;
          }
        }
      }
      const pBucket = dictOff < 0 ? pendingByKey.get(key) : undefined;
      if (dictOff < 0 && pBucket) {
        for (let k = 0; k < pBucket.length && scanned < MAX_BUCKET_SCAN; k++, scanned++) {
          const item = pBucket[k]!;
          if (shapeCandidateMatches(mesh.positions, mesh.normals, item.positions, item.normals, vc, isQuant)) {
            dictOff = item.vertOffset; templatePos = item.positions; break;
          }
        }
      }
      const bucketLen = (existing?.length ?? 0) + (pBucket?.length ?? 0);
      if (dictOff < 0 && bucketLen < MAX_BUCKET_SCAN && (options.internAll === true || (keyCounts.get(key) ?? 0) >= 2) && startUsedVerts + pendingDictVerts + vc <= capVerts) {
        dictOff = startUsedVerts + pendingDictVerts;
        pendingDictVerts += vc;
        templatePos = mesh.positions;
        newlyInterned.push({ key, positions: mesh.positions, normals: mesh.normals, vertOffset: dictOff });
        if (pBucket) pBucket.push({ positions: mesh.positions, normals: mesh.normals, vertOffset: dictOff });
        else pendingByKey.set(key, [{ positions: mesh.positions, normals: mesh.normals, vertOffset: dictOff }]);
      }
    }

    if (dictOff >= 0 && templatePos) {
      const plan = chooseExactDictPlan(mesh.positions, templatePos, vc, dox, doy, doz, qMin);
      if (plan.mode !== 1) {
        planned.push({
          mesh, vc, dstOff, mode: plan.mode, srcVertOff: dictOff, deltaWordOff: totalDeltaWords,
          entityLane, offX: plan.offX, offY: plan.offY, offZ: plan.offZ, templatePos, dox, doy, doz,
        });
        totalDeltaWords += plan.deltaWords;
        totalPatches += plan.patchCount;
        dstOff += vc;
        continue;
      }
    }
    planned.push({ mesh, vc, dstOff, mode: 1, srcVertOff: totalRawVerts, deltaWordOff: 0, entityLane, offX: dox, offY: doy, offZ: doz, dox, doy, doz });
    totalRawVerts += vc;
    dstOff += vc;
  }

  if (planned.length === 0 || dstOff !== totalVerts || planned.length * 32 > maxStorage) return false;
  const rawWords = totalRawVerts * (isQuant ? 2 : 4);
  const combinedWords = rawWords + totalDeltaWords + totalPatches * 2;
  if (combinedWords * 4 > maxStorage) return false;
  const staticBytes = totalVerts * (isQuant ? 12 : 28);
  const gpuBytes = pendingDictVerts * 16 + combinedWords * 4 + planned.length * 32 + 16 + (totalPatches > 0 ? 16 : 0);
  if ((pendingDictVerts === 0 || !options.internAll) && gpuBytes >= staticBytes) return false;
  if (pendingDictVerts > 0 && !ensureDictCapacity(device, dict, startUsedVerts + pendingDictVerts, retiredBuffers)) return false;

  if (dict.pool) copyPendingPrefixes(encoder, dict.pool);
  // A previous submit can still be rejected. Replay its packed input once
  // per dependent encoder, after any growth copy, into the current pool.
  for (const pending of pendingUploads) pending.replay?.(encoder, dict.pool!);
  if (pendingDictVerts > 0) {
    const dictBuf = new ArrayBuffer(pendingDictVerts * 16);
    const df = new Float32Array(dictBuf), du = new Uint32Array(dictBuf);
    let cursor = 0;
    for (let k = 0; k < newlyInterned.length; k++) {
      const { key, positions: pos, normals: norm, vertOffset } = newlyInterned[k]!;
      const vc = (pos.length / 3) | 0, hasN = norm.length >= vc * 3;
      for (let i = 0; i < vc; i++) {
        const s = i * 3, o = cursor * 4;
        df[o] = pos[s]!; df[o + 1] = pos[s + 1]!; df[o + 2] = pos[s + 2]!;
        du[o + 3] = hasN ? packOct16x2(norm[s]!, norm[s + 1]!, norm[s + 2]!) : 0xffffffff;
        cursor++;
      }
      let bucket = dict.map.get(key);
      if (!bucket) { bucket = []; dict.map.set(key, bucket); }
      bucket.push({ upload, positions: new Float32Array(pos), normals: new Float32Array(norm), vertOffset });
    }
    stageVertexWords(device, encoder, dict.pool!, startUsedVerts * 16, dictBuf, transientBuffers, upload);
    dict.poolUsedVerts = startUsedVerts + pendingDictVerts;
  }

  const pipeState = getVertPipeline(device);
  let rawGpuBuf = pipeState.dummyStorage;
  let patchWordOff = 0;
  if (combinedWords > 0) {
    const packed = packCombinedRawPayload(planned, totalRawVerts, totalDeltaWords, totalPatches, qMin);
    patchWordOff = packed.patchWordOff;
    rawGpuBuf = device.createBuffer({
      label: isQuant ? 'vert-raw-8b' : 'vert-raw-16b',
      size: Math.max(16, packed.buffer.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    transientBuffers.push(rawGpuBuf);
    if (isQuant) device.queue.writeBuffer(rawGpuBuf, 0, packed.buffer);
    else stageVertexWords(device, encoder, rawGpuBuf, 0, packed.buffer, transientBuffers);
  }

  const descBufCpu = new ArrayBuffer(planned.length * 32);
  const du = new Uint32Array(descBufCpu), df = new Float32Array(descBufCpu);
  for (let i = 0; i < planned.length; i++) {
    const p = planned[i]!, o = i * 8;
    const absDeltaWord = p.mode >= 2 ? (rawWords + p.deltaWordOff) : 0;
    du[o] = p.srcVertOff; du[o + 1] = p.dstOff + p.vc; du[o + 2] = p.dstOff; du[o + 3] = p.entityLane;
    df[o + 4] = p.offX; df[o + 5] = p.offY; df[o + 6] = p.offZ; du[o + 7] = ((absDeltaWord << 2) | p.mode) >>> 0;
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

  const dictPool = dict.pool ?? pipeState.dummyStorage;
  const bg = device.createBindGroup({
    layout: pipeState.layout,
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 1, resource: { buffer: descGpuBuf } },
      { binding: 2, resource: { buffer: dictPool } },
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

  if (totalPatches > 0) {
    const pDim = computeDispatch2D(totalPatches);
    const patchParamBuf = device.createBuffer({ label: 'vert-patch-params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    transientBuffers.push(patchParamBuf);
    device.queue.writeBuffer(patchParamBuf, 0, new Uint32Array([totalPatches, 0, pDim.strideX, patchWordOff]));
    const patchBg = device.createBindGroup({
      layout: pipeState.layout,
      entries: [
        { binding: 0, resource: { buffer: patchParamBuf } },
        { binding: 1, resource: { buffer: descGpuBuf } },
        { binding: 2, resource: { buffer: dictPool } },
        { binding: 3, resource: { buffer: rawGpuBuf } },
        { binding: 4, resource: { buffer: dstBuffer } },
      ],
    });
    const patchPipe = (pipeState.patchPipeline ??= device.createComputePipeline({ label: 'vertex-patch-words', layout: pipeState.pipelineLayout, compute: { module: pipeState.module, entryPoint: 'patch_words' } }));
    const patchPass = encoder.beginComputePass({ label: 'vert-patch-words-pass' });
    patchPass.setPipeline(patchPipe);
    patchPass.setBindGroup(0, patchBg);
    patchPass.dispatchWorkgroups(pDim.wx, pDim.wy, 1);
    patchPass.end();
  }
  return true;
}
