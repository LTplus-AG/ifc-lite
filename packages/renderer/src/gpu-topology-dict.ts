/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Device-scoped GPU topology dictionary and u16→u32 compute expander.
 *
 * Interns unique ordered local index sequences (max index ≤ 65535) once into a
 * growable device-local storage buffer packed as two u16s per u32 word. Flat
 * batches, LOD1 buffers, and instanced templates upload only 16-byte descriptors
 * and expand bit-identical u32 index buffers on the GPU in one dispatch.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { canUseGpuCompute } from './gpu-geometry-codec-shaders.js';
import { computeDispatch2D, TOPO_EXPAND_WGSL } from './gpu-geometry-codec-shaders.js';

const INITIAL_POOL_WORDS = 65536; // 256 KiB = 131,072 u16 indices
const MAX_POOL_WORDS = 1024 * 1024; // 4 MiB hard cap per device

interface TopoEntry {
  readonly indices: Uint32Array;
  readonly wordOffset: number;
}

interface TopoPipelineState {
  readonly layout: GPUBindGroupLayout;
  readonly pipeline: GPUComputePipeline;
}

interface TopoDictState {
  pool: GPUBuffer | null;
  poolCapacityWords: number;
  poolUsedWords: number;
  readonly map: Map<string, TopoEntry[]>;
}

const devicePipelines = new WeakMap<GPUDevice, TopoPipelineState>();
const deviceDicts = new WeakMap<GPUDevice, TopoDictState>();

function getTopoPipeline(device: GPUDevice): TopoPipelineState {
  let state = devicePipelines.get(device);
  if (state) return state;
  const layout = device.createBindGroupLayout({
    label: 'topo-expand-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: 16 } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipeline = device.createComputePipeline({
    label: 'topo-expand-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: {
      module: device.createShaderModule({ label: 'topo-expand-wgsl', code: TOPO_EXPAND_WGSL }),
      entryPoint: 'main',
    },
  });
  state = { layout, pipeline };
  devicePipelines.set(device, state);
  return state;
}

function getTopoDict(device: GPUDevice): TopoDictState {
  let dict = deviceDicts.get(device);
  if (!dict) {
    dict = { pool: null, poolCapacityWords: 0, poolUsedWords: 0, map: new Map() };
    deviceDicts.set(device, dict);
  }
  return dict;
}

/** Release GPU topology dictionary memory for `device` (keeps compiled compute pipeline warm). */
export function releaseTopologyDict(device?: GPUDevice | null): void {
  if (!device) return;
  const dict = deviceDicts.get(device);
  if (!dict) return;
  dict.pool?.destroy();
  dict.pool = null;
  dict.poolCapacityWords = 0;
  dict.poolUsedWords = 0;
  dict.map.clear();
}

function topologyKey(indices: Uint32Array): string {
  const n = indices.length;
  let h1 = 2166136261 >>> 0;
  let h2 = n >>> 0;
  const step = n <= 32 ? 1 : Math.floor(n / 24);
  for (let i = 0; i < n; i += step) {
    const v = indices[i];
    h1 ^= v;
    h1 = Math.imul(h1, 16777619) >>> 0;
    h2 = (Math.imul(h2, 31) + v) >>> 0;
  }
  h1 ^= indices[n - 1];
  h1 = Math.imul(h1, 16777619) >>> 0;
  return `${n}:${h1}:${h2}`;
}

function indicesEqual(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function maxIndexWithinU16(indices: Uint32Array): boolean {
  for (let i = 0; i < indices.length; i++) if (indices[i] > 65535) return false;
  return true;
}

function packU16Words(indices: Uint32Array, dst: Uint32Array, wordOffset: number): number {
  const n = indices.length;
  const pairs = n >> 1;
  let w = wordOffset;
  for (let i = 0; i < pairs; i++) {
    dst[w++] = (indices[i * 2] & 0xffff) | ((indices[i * 2 + 1] & 0xffff) << 16);
  }
  if ((n & 1) !== 0) dst[w++] = indices[n - 1] & 0xffff;
  return w - wordOffset;
}

function ensurePoolCapacity(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  dict: TopoDictState,
  requiredWords: number,
  retiredBuffers: GPUBuffer[],
): boolean {
  const maxStorageWords = Math.floor((device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024) / 4);
  const capWords = Math.min(MAX_POOL_WORDS, maxStorageWords);
  if (requiredWords > capWords) return false;
  if (dict.pool && requiredWords <= dict.poolCapacityWords) return true;
  let nextWords = Math.max(INITIAL_POOL_WORDS, dict.poolCapacityWords * 2);
  while (nextWords < requiredWords) nextWords *= 2;
  nextWords = Math.min(nextWords, capWords);
  const nextPool = device.createBuffer({
    label: 'topo-dict-u16',
    size: nextWords * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  if (dict.pool && dict.poolUsedWords > 0) {
    encoder.copyBufferToBuffer(dict.pool, 0, nextPool, 0, dict.poolUsedWords * 4);
  }
  if (dict.pool) retiredBuffers.push(dict.pool);
  dict.pool = nextPool;
  dict.poolCapacityWords = nextWords;
  return true;
}

function dispatchTopoExpand(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  descWords: Uint32Array,
  descCount: number,
  totalIndices: number,
  poolBuffer: GPUBuffer,
  dstBuffer: GPUBuffer,
  transientBuffers: GPUBuffer[],
): void {
  const { layout, pipeline } = getTopoPipeline(device);
  const { wx, wy, strideX } = computeDispatch2D(totalIndices);

  const paramBuf = device.createBuffer({
    label: 'topo-expand-params',
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  transientBuffers.push(paramBuf);
  device.queue.writeBuffer(paramBuf, 0, new Uint32Array([totalIndices, descCount, strideX, 0]));

  const descBuf = device.createBuffer({
    label: 'topo-expand-descs',
    size: Math.max(16, descWords.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  transientBuffers.push(descBuf);
  device.queue.writeBuffer(descBuf, 0, descWords);

  const bg = device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 1, resource: { buffer: descBuf } },
      { binding: 2, resource: { buffer: poolBuffer } },
      { binding: 3, resource: { buffer: dstBuffer } },
    ],
  });
  const pass = encoder.beginComputePass({ label: 'topo-expand-pass' });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bg);
  pass.dispatchWorkgroups(wx, wy, 1);
  pass.end();
}

/** Expand a flat batch's indices into `dstBuffer` (`STORAGE`) via the u16 dictionary. */
export function encodeExpandFlatIndices(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  meshes: readonly MeshData[],
  totalIndices: number,
  dstBuffer: GPUBuffer,
  transientBuffers: GPUBuffer[],
  retiredBuffers: GPUBuffer[],
): boolean {
  if (!canUseGpuCompute(device) || totalIndices < 24) return false;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (totalIndices * 4 > maxStorage) return false;

  const dict = getTopoDict(device);
  const startUsedWords = dict.poolUsedWords;
  let pendingWords = 0;
  const MAX_BUCKET_SCAN = 16;
  const newlyInterned: Array<{ key: string | null; indices: Uint32Array; wordOffset: number }> = [];
  const pendingByKey = new Map<string, Array<{ indices: Uint32Array; wordOffset: number }>>();
  const planned: Array<{ wordOffset: number; dstEnd: number; dstOff: number; baseVertex: number }> = [];

  let dstOff = 0;
  let baseVertex = 0;
  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m];
    const indices = mesh.indices;
    const vertCount = (mesh.positions.length / 3) | 0;
    const idxCount = indices.length;
    if (idxCount === 0) { baseVertex += vertCount; continue; }
    if (!maxIndexWithinU16(indices)) return false;

    const key = topologyKey(indices);
    let foundWordOff = -1;
    let scanned = 0;
    const bucket = dict.map.get(key);
    if (bucket) {
      for (let b = 0; b < bucket.length && scanned < MAX_BUCKET_SCAN; b++, scanned++) {
        if (indicesEqual(bucket[b].indices, indices)) { foundWordOff = bucket[b].wordOffset; break; }
      }
    }
    const pBucket = foundWordOff < 0 ? pendingByKey.get(key) : undefined;
    if (foundWordOff < 0 && pBucket) {
      for (let k = 0; k < pBucket.length && scanned < MAX_BUCKET_SCAN; k++, scanned++) {
        if (indicesEqual(pBucket[k].indices, indices)) { foundWordOff = pBucket[k].wordOffset; break; }
      }
    }
    if (foundWordOff < 0) {
      const canIntern = (bucket?.length ?? 0) + (pBucket?.length ?? 0) < MAX_BUCKET_SCAN;
      foundWordOff = startUsedWords + pendingWords;
      pendingWords += (idxCount + 1) >> 1;
      newlyInterned.push({ key: canIntern ? key : null, indices, wordOffset: foundWordOff });
      if (canIntern) {
        if (pBucket) pBucket.push({ indices, wordOffset: foundWordOff });
        else pendingByKey.set(key, [{ indices, wordOffset: foundWordOff }]);
      }
    }
    planned.push({ wordOffset: foundWordOff, dstEnd: dstOff + idxCount, dstOff, baseVertex });
    dstOff += idxCount;
    baseVertex += vertCount;
  }

  if (planned.length === 0 || dstOff !== totalIndices || planned.length * 16 > maxStorage) return false;
  if (pendingWords * 4 + planned.length * 16 + 16 >= totalIndices * 4) return false;
  if (!ensurePoolCapacity(device, encoder, dict, startUsedWords + pendingWords, retiredBuffers)) return false;

  if (pendingWords > 0) {
    const packed = new Uint32Array(pendingWords);
    let cursor = 0;
    for (let k = 0; k < newlyInterned.length; k++) {
      const item = newlyInterned[k];
      cursor += packU16Words(item.indices, packed, cursor);
      if (item.key !== null) {
        let bucket = dict.map.get(item.key);
        if (!bucket) { bucket = []; dict.map.set(item.key, bucket); }
        // Snapshot indices so later caller mutations cannot corrupt dictionary matching.
        bucket.push({ indices: new Uint32Array(item.indices), wordOffset: item.wordOffset });
      }
    }
    device.queue.writeBuffer(dict.pool!, startUsedWords * 4, packed);
    dict.poolUsedWords = startUsedWords + pendingWords;
  }

  const descWords = new Uint32Array(planned.length * 4);
  for (let i = 0; i < planned.length; i++) {
    const p = planned[i], o = i * 4;
    descWords[o] = p.wordOffset;
    descWords[o + 1] = p.dstEnd;
    descWords[o + 2] = p.dstOff;
    descWords[o + 3] = p.baseVertex;
  }

  dispatchTopoExpand(device, encoder, descWords, planned.length, totalIndices, dict.pool!, dstBuffer, transientBuffers);
  return true;
}

/** Expand a single `Uint32Array` index buffer (instanced template IB or LOD1 IB) via u16. */
export function encodeExpandSingleIndexArray(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  indices: Uint32Array,
  dstBuffer: GPUBuffer,
  transientBuffers: GPUBuffer[],
  retiredBuffers: GPUBuffer[],
  intern: boolean,
): boolean {
  const n = indices.length;
  if (!canUseGpuCompute(device) || n === 0) return false;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (n * 4 > maxStorage || !maxIndexWithinU16(indices)) return false;

  let poolBuffer: GPUBuffer | null = null;
  let srcWordOff = 0;

  if (intern) {
    const MAX_BUCKET_SCAN = 16;
    const dict = getTopoDict(device);
    const key = topologyKey(indices);
    let bucket = dict.map.get(key);
    if (bucket) {
      for (let i = 0; i < bucket.length && i < MAX_BUCKET_SCAN; i++) {
        if (indicesEqual(bucket[i].indices, indices) && dict.pool) {
          poolBuffer = dict.pool;
          srcWordOff = bucket[i].wordOffset;
          break;
        }
      }
    }
    if (!poolBuffer && (bucket?.length ?? 0) < MAX_BUCKET_SCAN) {
      const words = (n + 1) >> 1;
      const wordOff = dict.poolUsedWords;
      if (ensurePoolCapacity(device, encoder, dict, wordOff + words, retiredBuffers)) {
        const packed = new Uint32Array(words);
        packU16Words(indices, packed, 0);
        device.queue.writeBuffer(dict.pool!, wordOff * 4, packed);
        dict.poolUsedWords = wordOff + words;
        if (!bucket) { bucket = []; dict.map.set(key, bucket); }
        bucket.push({ indices: new Uint32Array(indices), wordOffset: wordOff });
        poolBuffer = dict.pool!;
        srcWordOff = wordOff;
      }
    }
  }

  if (!poolBuffer) {
    const packed = new Uint32Array((n + 1) >> 1);
    packU16Words(indices, packed, 0);
    poolBuffer = device.createBuffer({
      label: 'topo-transient-u16',
      size: Math.max(4, packed.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    transientBuffers.push(poolBuffer);
    device.queue.writeBuffer(poolBuffer, 0, packed);
  }

  dispatchTopoExpand(device, encoder, new Uint32Array([srcWordOff, n, 0, 0]), 1, n, poolBuffer, dstBuffer, transientBuffers);
  return true;
}
