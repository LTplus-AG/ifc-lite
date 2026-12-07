/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy-loaded GPU compute upload adapters for flat batches and stream assembly.
 * Imports ZERO eager renderer modules at runtime so Rolldown keeps every eager
 * module inlined without cross-chunk export overhead.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { canAssembleIndicesOnGpu, encodeAssembleIndicesOnGpu, type IndexRebaseRun } from './gpu-index-rebase.js';
import { encodeExpandFlatIndices, encodeExpandSingleIndexArray } from './gpu-topology-dict.js';
import { computeQuantizedFrame } from './gpu-vertex-codec-pack.js';
import { encodeExpandFlatVertices } from './gpu-vertex-expander.js';
import type { LatticeFrame, QuantizedVertexData } from './quantize.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import type { MergedBatchBytes } from './scene-snapshot-batches.js';

const BYTES_PER_VERTEX = 28;

export type StaticGpuBufFn = (device: GPUDevice, data: ArrayBuffer | ArrayBufferView, usage: number) => GPUBuffer;

export type StagedBatchTuple = [
  vertexBuffer: GPUBuffer,
  indexBuffer: GPUBuffer,
  quantized: { min: [number, number, number]; step: number } | undefined,
  quantizedData: QuantizedVertexData | null,
  lod1IndexBuffer: GPUBuffer | undefined,
  lod1IndexCount: number | undefined,
];

export interface BatchGpuStageOptions {
  colorKey: string;
  origin: [number, number, number];
  quantized: BatchQuantization;
  onMerged?: (bytes: MergedBatchBytes) => void;
  lattice?: LatticeFrame;
  copySource?: boolean;
  arenaCopySource?: boolean;
}

export interface StreamRunInput {
  readonly fragment: { readonly vertexBuffer: GPUBuffer; readonly indexBuffer: GPUBuffer };
  readonly meshes: readonly MeshData[];
}

/** Stage flat batch vertex, index, and optional LOD1 GPU buffers via compute expansion. */
export function stageSceneBatchBuffersGpu(
  device: GPUDevice,
  meshDataArray: MeshData[],
  merged: { vertexData: Float32Array; indices: Uint32Array; origin: [number, number, number] },
  vertexCount: number,
  wantsQuant: boolean,
  lodIndices: Uint32Array | null | undefined,
  options: BatchGpuStageOptions,
  quantize: (data: Float32Array, stride: number, lattice?: LatticeFrame) => QuantizedVertexData | null,
  createStatic: StaticGpuBufFn,
  track: (buffer: GPUBuffer) => GPUBuffer,
  untrackLast: () => void,
): StagedBatchTuple {
  const transient: GPUBuffer[] = [];
  const retired: GPUBuffer[] = [];
  let encoder: GPUCommandEncoder | null = null;
  let encodedAny = false;
  const getEncoder = (): GPUCommandEncoder => (encoder ??= device.createCommandEncoder({ label: 'batch-expand' }));
  try {
    let quantized: { min: [number, number, number]; step: number } | undefined;
    let vertexBuffer: GPUBuffer;
    let quantizedData = wantsQuant && Boolean(options.onMerged)
      ? quantize(merged.vertexData, BYTES_PER_VERTEX / 4, options.lattice)
      : null;
    const quantFrame = quantizedData
      ? { quantMin: quantizedData.quantMin, step: quantizedData.step }
      : (wantsQuant ? computeQuantizedFrame(merged.vertexData, BYTES_PER_VERTEX / 4, options.lattice) : null);
    if (!quantFrame && options.quantized === 'required') {
      console.warn(
        `[Scene] derived batch ${options.colorKey} could not inherit its source batch's quantization; ` +
        'its partial-batch depth will not match the base geometry (#4832).',
      );
    }
    const arenaUsage = options.arenaCopySource ? GPUBufferUsage.COPY_SRC : 0;
    const vertexUsage = GPUBufferUsage.VERTEX | (options.copySource ? GPUBufferUsage.COPY_SRC : 0) | arenaUsage;
    let vertexExpanded = false;
    if (vertexCount > 0 && !(options.onMerged && !quantFrame)) {
      const dstVertex = track(device.createBuffer({
        size: Math.max(4, vertexCount * (quantFrame ? 12 : BYTES_PER_VERTEX)),
        usage: vertexUsage | GPUBufferUsage.STORAGE,
      }));
      if (encodeExpandFlatVertices(
        device, getEncoder(), meshDataArray, vertexCount, dstVertex,
        { origin: merged.origin, quantMin: quantFrame?.quantMin, internAll: options.copySource === true },
        transient, retired,
      )) {
        vertexBuffer = dstVertex;
        if (quantFrame) quantized = { min: quantFrame.quantMin, step: quantFrame.step };
        vertexExpanded = true;
        encodedAny = true;
      } else {
        untrackLast();
        dstVertex.destroy();
      }
    }
    if (!vertexExpanded) {
      if (quantFrame && !quantizedData) quantizedData = quantize(merged.vertexData, BYTES_PER_VERTEX / 4, options.lattice);
      if (quantizedData) {
        vertexBuffer = track(createStatic(device, quantizedData.vertexData, vertexUsage));
        quantized = { min: quantizedData.quantMin, step: quantizedData.step };
      } else {
        vertexBuffer = track(createStatic(device, merged.vertexData, vertexUsage));
      }
    }

    const indexUsage = GPUBufferUsage.INDEX | (options.copySource ? GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE : 0) | arenaUsage;
    let indexBuffer: GPUBuffer | null = null;
    if (merged.indices.length > 0) {
      const dstIndex = track(device.createBuffer({
        size: Math.max(4, merged.indices.length * 4),
        usage: indexUsage | GPUBufferUsage.STORAGE,
      }));
      if (encodeExpandFlatIndices(device, getEncoder(), meshDataArray, merged.indices.length, dstIndex, transient, retired)) {
        indexBuffer = dstIndex;
        encodedAny = true;
      } else {
        untrackLast();
        dstIndex.destroy();
      }
    }
    if (!indexBuffer) indexBuffer = track(createStatic(device, merged.indices, indexUsage));

    let lod1IndexBuffer: GPUBuffer | undefined;
    let lod1IndexCount: number | undefined;
    if (lodIndices) {
      if (lodIndices.length > 0 && vertexCount <= 65536) {
        const dstLod = track(device.createBuffer({
          size: Math.max(4, lodIndices.length * 4),
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE | arenaUsage,
        }));
        if (encodeExpandSingleIndexArray(device, getEncoder(), lodIndices, dstLod, transient, retired, false)) {
          lod1IndexBuffer = dstLod;
          encodedAny = true;
        } else {
          untrackLast();
          dstLod.destroy();
        }
      }
      if (!lod1IndexBuffer) lod1IndexBuffer = track(createStatic(device, lodIndices, GPUBufferUsage.INDEX | arenaUsage));
      lod1IndexCount = lodIndices.length;
    }
    if (encodedAny) device.queue.submit([getEncoder().finish()]);
    return [vertexBuffer!, indexBuffer, quantized, quantizedData, lod1IndexBuffer, lod1IndexCount];
  } finally {
    for (const buf of transient) { try { buf.destroy(); } catch (e) { console.warn('[Scene] transient disposal failed', e); } }
    for (const buf of retired) { try { buf.destroy(); } catch (e) { console.warn('[Scene] retired disposal failed', e); } }
  }
}

/** Assemble a streamed bucket's vertex and index buffers on the GPU, avoiding CPU index uploads when eligible. */
export function assembleStreamBuffersGpu(
  device: GPUDevice,
  runs: readonly StreamRunInput[],
  stride: number,
  arenaUsage: number,
  needsCpuIndicesForCaller: boolean,
  buildCpuIndices: (indexCount: number) => Uint32Array,
  createStatic: StaticGpuBufFn,
  track: (buffer: GPUBuffer) => GPUBuffer,
): [vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, indices: Uint32Array | null, copyBytes: number] {
  const indexRuns: IndexRebaseRun[] = [];
  let vertexCount = 0, indexCount = 0;
  for (const { fragment, meshes } of runs) {
    let rv = 0, ri = 0;
    for (const m of meshes) { rv += m.positions.length / 3; ri += m.indices.length; }
    indexRuns.push({ buffer: fragment.indexBuffer, indexCount: ri, dstOffset: indexCount, baseVertex: vertexCount });
    vertexCount += rv;
    indexCount += ri;
  }
  const indexBytes = Math.max(4, indexCount * 4);
  const gpuIndex = canAssembleIndicesOnGpu(device, indexRuns, indexBytes);
  const indices = (!gpuIndex || needsCpuIndicesForCaller) ? buildCpuIndices(indexCount) : null;
  const transient: GPUBuffer[] = [];
  try {
    const vertexBuffer = track(device.createBuffer({
      size: Math.max(4, Math.ceil((vertexCount * stride) / 4) * 4),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | arenaUsage,
    }));
    const encoder = device.createCommandEncoder();
    let offset = 0;
    for (const { fragment, meshes } of runs) {
      let bytes = 0;
      for (const m of meshes) bytes += (m.positions.length / 3) * stride;
      if (bytes > 0) encoder.copyBufferToBuffer(fragment.vertexBuffer, 0, vertexBuffer, offset, bytes);
      offset += bytes;
    }
    let indexBuffer: GPUBuffer;
    if (gpuIndex) {
      const hasRebase = indexRuns.some((r) => r.baseVertex > 0 && r.indexCount > 0);
      indexBuffer = track(device.createBuffer({
        size: indexBytes,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | (hasRebase ? GPUBufferUsage.STORAGE : 0) | arenaUsage,
      }));
      encodeAssembleIndicesOnGpu(device, encoder, indexRuns, indexBuffer, transient);
    } else {
      indexBuffer = track(createStatic(device, indices!, GPUBufferUsage.INDEX | arenaUsage));
    }
    device.queue.submit([encoder.finish()]);
    return [vertexBuffer, indexBuffer, indices, offset + (gpuIndex ? indexCount * 4 : 0)];
  } finally {
    for (const buf of transient) { try { buf.destroy(); } catch (e) { console.warn('[Scene] transient disposal failed', e); } }
  }
}
