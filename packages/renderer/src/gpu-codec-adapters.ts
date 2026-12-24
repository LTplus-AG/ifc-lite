/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy-loaded GPU compute upload adapters for flat batches and stream assembly.
 * Imports ZERO eager renderer modules at runtime so Rolldown keeps every eager
 * module inlined without cross-chunk export overhead.
 */

import { perfCount } from '@ifc-lite/load-trace';
import type { MeshData } from '@ifc-lite/geometry';
import { canAssembleIndicesOnGpu, encodeAssembleIndicesOnGpu, type IndexRebaseRun } from './gpu-index-rebase.js';
import { canOrderIndicesOnGpu, encodeOrderedIndicesOnGpu, orderedPieces } from './gpu-index-order.js';
import { encodeExpandFlatIndices, encodeExpandSingleIndexArray, releaseTopologyDict } from './gpu-topology-dict.js';
import { computeQuantizedFrame } from './gpu-vertex-codec-pack.js';
import { encodeExpandFlatVertices, releaseVertexDict } from './gpu-vertex-expander.js';
import type { DictionaryUpload } from './gpu-vertex-staging.js';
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
  wantsQuant: boolean,
  lodIndices: Uint32Array | null | undefined,
  options: BatchGpuStageOptions,
  quantize: (data: Float32Array, stride: number, lattice?: LatticeFrame) => QuantizedVertexData | null,
  createStatic: StaticGpuBufFn,
  allocated: GPUBuffer[],
  /** The order to write the meshes' indices in (`entityIndexOrder`), as in `merged.indices`. */
  order: Uint32Array | null = null,
): StagedBatchTuple {
  const vertexCount = (merged.vertexData.length / (BYTES_PER_VERTEX / 4)) | 0;
  const track = (b: GPUBuffer): GPUBuffer => { allocated.push(b); return b; };
  const untrackLast = (): void => { allocated.pop(); };
  const transient: GPUBuffer[] = [];
  const retired: Array<() => void> = [];
  let encoder: GPUCommandEncoder | null = null;
  let encodedAny = false;
  const upload: DictionaryUpload = {};
  const releaseInput = (): void => {
    for (const retire of retired) retire();
    delete upload.replay;
    upload.input?.destroy();
    delete upload.input;
  };
  let scopes = 0;
  const invalidate = (): void => { releaseVertexDict(device); releaseTopologyDict(device); };
  const getEncoder = (): GPUCommandEncoder => (encoder ??= device.createCommandEncoder({ label: 'batch-expand' }));
  try {
    if (typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function') {
      for (const kind of ['out-of-memory', 'validation', 'internal'] as const) {
        device.pushErrorScope(kind);
        scopes++;
      }
    }
    let quantized: { min: [number, number, number]; step: number } | undefined;
    let vertexBuffer: GPUBuffer;
    let quantizedData = wantsQuant && Boolean(options.onMerged)
      ? quantize(merged.vertexData, BYTES_PER_VERTEX / 4, options.lattice)
      : null;
    const quantFrame = quantizedData
      ? { quantMin: quantizedData.quantMin, step: quantizedData.step }
      : (wantsQuant ? computeQuantizedFrame(merged.vertexData, BYTES_PER_VERTEX / 4, options.lattice) : null);
    const arenaUsage = options.arenaCopySource ? GPUBufferUsage.COPY_SRC : 0;
    const vertexUsage = GPUBufferUsage.VERTEX | (options.copySource ? GPUBufferUsage.COPY_SRC : 0) | arenaUsage;
    let vertexExpanded = false;
    // Capture retains the CPU merge, so oct16 transport never changes snapshot normals.
    if (vertexCount > 0) {
      const dstVertex = track(device.createBuffer({
        size: Math.max(4, vertexCount * (quantFrame ? 12 : BYTES_PER_VERTEX)),
        usage: vertexUsage | GPUBufferUsage.STORAGE,
      }));
      if (encodeExpandFlatVertices(
        device, getEncoder(), meshDataArray, vertexCount, dstVertex,
        { origin: merged.origin, quantMin: quantFrame?.quantMin, internAll: options.copySource === true },
        transient, retired, upload,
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
      if (encodeExpandFlatIndices(device, getEncoder(), meshDataArray, merged.indices.length, dstIndex, transient, retired, order)) {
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
        if (encodeExpandSingleIndexArray(device, getEncoder(), lodIndices, dstLod, transient)) {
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
  } catch (error) {
    // An aborted encoder never populated its newly interned dictionary entries.
    invalidate();
    throw error;
  } finally {
    if (scopes) {
      const pending = Array.from({ length: scopes }, () => device.popErrorScope());
      const reject = (error: unknown): void => {
        invalidate();
        perfCount('gpu.uncapturedErrors');
        console.error('[Scene] GPU batch upload rejected', error);
      };
      void Promise.all(pending).then(errors => {
        const error = errors.find(Boolean);
        if (error) reject(error);
      }, reject).finally(releaseInput);
    } else releaseInput();
    for (const buf of transient) { try { buf.destroy(); } catch (e) { console.warn('[Scene] transient disposal failed', e); } }
  }
}

/** Encode GPU copy/rebase for a streamed bucket's index buffer into `encoder`, returning `[indexBuffer, disposeTransient]` or null. */
export function assembleStreamIndicesGpu(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  runs: readonly StreamRunInput[],
  indexCount: number,
  arenaUsage: number,
  track: (buffer: GPUBuffer) => GPUBuffer,
  /** The order to write the meshes in (`entityIndexOrder`), counted over all runs; null: as they stand. */
  order: Uint32Array | null = null,
): [indexBuffer: GPUBuffer, disposeTransient: () => void] | null {
  const indexRuns: IndexRebaseRun[] = [];
  let vertexCount = 0, dstOffset = 0;
  for (const { fragment, meshes } of runs) {
    let rv = 0, ri = 0;
    for (const m of meshes) { rv += m.positions.length / 3; ri += m.indices.length; }
    indexRuns.push({ buffer: fragment.indexBuffer, indexCount: ri, dstOffset, baseVertex: vertexCount });
    vertexCount += rv;
    dstOffset += ri;
  }
  const indexBytes = Math.max(4, indexCount * 4);
  const pieces = order && orderedPieces(runs, order);
  if (pieces ? !canOrderIndicesOnGpu(device, indexRuns, pieces, indexBytes) : !canAssembleIndicesOnGpu(device, indexRuns, indexBytes)) return null;
  const transient: GPUBuffer[] = [];
  const dispose = (): void => {
    for (const buf of transient) { try { buf.destroy(); } catch (e) { console.warn('[Scene] transient disposal failed', e); } }
  };
  try {
    const hasRebase = pieces !== null || indexRuns.some((r) => r.baseVertex > 0 && r.indexCount > 0);
    const indexBuffer = track(device.createBuffer({
      size: indexBytes,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | (hasRebase ? GPUBufferUsage.STORAGE : 0) | arenaUsage,
    }));
    if (pieces) encodeOrderedIndicesOnGpu(device, encoder, indexRuns, pieces, indexBuffer, transient);
    else encodeAssembleIndicesOnGpu(device, encoder, indexRuns, indexBuffer, transient);
    return [indexBuffer, dispose];
  } catch (err) {
    dispose();
    throw err;
  }
}
