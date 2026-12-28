/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import { mergeGeometry } from './scene-geometry.js';
import { BATCH_CONSTANTS } from './constants.js';
import { latticeCollapsesGeometry, quantizeInterleaved, type LatticeFrame } from './quantize.js';
import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { getGpuCodecFor } from './gpu-codec-loader.js';
import type { MergedBatchBytes } from './scene-snapshot-batches.js';
import { meshUniformArena, type MeshUniformSlot } from './mesh-uniform-arena.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import { laneIdsOf } from './batch-entities.js';
import { entityIndexOrder } from './entity-index-order.js';
import {
  simplifyIndicesByClustering,
  lodCellSizeForBounds,
  LOD_MIN_TRIANGLES,
} from './lod-simplify.js';

/**
 * Batches built while the scene drew no quantized vertices (`'off'`), e.g. before the quantized
 * pipeline probe resolved. `requantizeEarlyBatches` (quantized-lifecycle.ts) rebuilds the bucket
 * batches among them once the pipelines exist.
 */
export const builtUnquantized = new WeakSet<BatchedMesh>();

/** Record `batch` in `builtUnquantized` when it was built with quantization off; returns it. */
export function noteQuantization(quantized: BatchQuantization, batch: BatchedMesh): BatchedMesh {
  if (quantized === 'off') builtUnquantized.add(batch);
  return batch;
}

/** Stage a complete GPU batch. No Scene state changes until this succeeds. */
export function createSceneBatch(
  meshDataArray: MeshData[],
  color: [number, number, number, number],
  device: GPUDevice,
  pipeline: RenderPipeline,
  options: {
    id: number;
    colorKey: string;
    /** Already validated by Scene before this GPU allocation boundary. */
    origin: [number, number, number];
    /** See `BatchQuantization`; derived batches pass their source's decision (#4832). */
    quantized: BatchQuantization;
    lod: boolean;
    /** Receives the CPU batch for reopen, before any GPU transport compression. */
    onMerged?: (bytes: MergedBatchBytes) => void;
    /** Encode against this shared lattice origin when it fits (a streamed bucket's fragments). */
    lattice?: LatticeFrame;
    /** The vertex buffer can be copied from (a fragment a finalize may assemble from). */
    copySource?: boolean;
    /** The CPU-uploaded index buffer can be copied/rebased on the GPU (consolidatable replay fragments only, #15080). */
    indexCopySource?: boolean;
    /** Vertex and index buffers can be copied from (draw-stream arenas, `Scene.setDrawStreamArena`). */
    arenaCopySource?: boolean;
  },
  bucketKey?: string,
): BatchedMesh {
  // Use ONE shared scene origin for every batch (the model's frame, else the
  // first batch's world bbox centre: `Scene.sharedFrame`). A per-batch origin would make abutting elements in
  // different colour batches diverge by a few f32 ULP at building-scale world
  // coords → seam/end-cap z-fighting. A shared origin makes every coincident
  // world point relativize identically → no seam z-fight, and the model
  // sits at most ±(model extent) from it (f32-precise at building scale).
  // A fragment keeps the order it arrived in: a finalize assembles from it and orders the whole batch.
  const order = options.copySource ? null : entityIndexOrder(meshDataArray);
  const merged = mergeGeometry(meshDataArray, options.origin, order);
  const expressIds = meshDataArray.map((m) => m.expressId);
  // Parallel to `expressIds` (same index = same source piece) so picking
  // can scope each batch ENTRY to its own model — batches group by colour,
  // not by model, so distinct models sharing an expressId+colour can be
  // co-batched (see BatchedMesh.modelIndices doc).
  const modelIndices = meshDataArray.map((m) => m.modelIndex);

  // Create vertex buffer (interleaved positions + normals) through
  // `createStaticGpuBuffer` — never `mappedAtCreation`, which on Chromium pins
  // a hidden shared-memory copy of the whole buffer for its lifetime (#5429).
  // Quantized path (issue #1682 phase 6): 12-byte lattice records instead
  // of the 28-byte f32 layout. Falls back to f32 when the batch exceeds
  // the u16 lattice range. Order note: the LOD build further down reads
  // merged.vertexData (the CPU f32 copy) and produces INDICES only, which
  // are valid for either vertex format.
  // This function allocates a RUN of GPU buffers (vertex, index, uniform,
  // and — when LOD1 qualifies — a second index buffer). A GPU call in the run
  // can still throw synchronously (Safari throws `InvalidStateError` on a
  // lost device; a test or host shim may throw anything), so every
  // buffer created earlier in the run must be destroyed before a later throw
  // propagates — otherwise it is orphaned: allocated, never referenced again,
  // never freed. Same paired-allocation idiom as `appendChunkToNode` /
  // `DeviationPipeline.uploadBvh` (see paired-buffer-leak.test.ts), generalised
  // to a run of N instead of a pair.
  const allocated: GPUBuffer[] = [];
  let uniformSlot: MeshUniformSlot | undefined;
  const track = (buffer: GPUBuffer): GPUBuffer => {
    allocated.push(buffer);
    return buffer;
  };
  const codec = getGpuCodecFor(device);
  try {
    let quantized: { min: [number, number, number]; step: number } | undefined;
    let vertexBuffer: GPUBuffer;
    let indexBuffer: GPUBuffer;
    let lod1IndexBuffer: GPUBuffer | undefined;
    let lod1IndexCount: number | undefined;
    const fPV = BATCH_CONSTANTS.BYTES_PER_VERTEX / 4;
    // `auto` also stays f32 when the ~1 mm lattice would collapse or crumple an
    // entity's shape (#9068, #11444); `required` keeps its source batch's decision (#4832).
    const wantsQuant = options.quantized === 'required' || (options.quantized === 'auto'
      && !latticeCollapsesGeometry(merged.vertexData, fPV, merged.indices, meshDataArray));
    const lodIndices = (options.lod && bucketKey !== undefined && merged.bounds && merged.indices.length >= LOD_MIN_TRIANGLES * 3)
      ? simplifyIndicesByClustering(
          merged.vertexData, fPV, merged.indices,
          lodCellSizeForBounds(merged.bounds.min, merged.bounds.max), { frameOrigin: options.origin },
        )
      : undefined;
    let quantizedData: ReturnType<typeof quantizeInterleaved> = null;
    if (codec) {
      [vertexBuffer, indexBuffer, quantized, quantizedData, lod1IndexBuffer, lod1IndexCount] = codec.batch(
        device, meshDataArray, merged, wantsQuant, lodIndices, options,
        quantizeInterleaved, createStaticGpuBuffer, allocated, order,
      );
    } else {
      quantizedData = wantsQuant ? quantizeInterleaved(merged.vertexData, fPV, options.lattice) : null;
      const arenaUsage = options.arenaCopySource ? GPUBufferUsage.COPY_SRC : 0;
      const vertexUsage = GPUBufferUsage.VERTEX | (options.copySource ? GPUBufferUsage.COPY_SRC : 0) | arenaUsage;
      if (quantizedData) {
        vertexBuffer = track(createStaticGpuBuffer(device, quantizedData.vertexData, vertexUsage));
        quantized = { min: quantizedData.quantMin, step: quantizedData.step };
      } else {
        vertexBuffer = track(createStaticGpuBuffer(device, merged.vertexData, vertexUsage));
      }
      const indexUsage = GPUBufferUsage.INDEX | (options.indexCopySource ? GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE : 0) | arenaUsage;
      indexBuffer = track(createStaticGpuBuffer(device, merged.indices, indexUsage));
      if (lodIndices) {
        lod1IndexBuffer = track(createStaticGpuBuffer(device, lodIndices, GPUBufferUsage.INDEX | arenaUsage));
        lod1IndexCount = lodIndices.length;
      }
    }
    if (!quantized && options.quantized === 'required') {
      console.warn(
        `[Scene] derived batch ${options.colorKey} could not inherit its source batch's quantization; ` +
        'its partial-batch depth will not match the base geometry (#4832).',
      );
    }
    const uniform = createBatchUniform(device, pipeline);
    uniformSlot = uniform.uniformSlot;
    const bindGroup = uniform.bindGroup;
    options.onMerged?.({ vertexData: quantizedData?.vertexData ?? merged.vertexData, indices: merged.indices, ...(lodIndices ? { lod1Indices: lodIndices } : {}) });

    return noteQuantization(options.quantized, {
      id: options.id,
      colorKey: options.colorKey,
      vertexBuffer: vertexBuffer!,
      indexBuffer,
      indexCount: merged.indices.length,
      color,
      // #5582: every piece in a bucket shares its material (the colour key
      // folds it in — see Scene.colorKey), so the first piece speaks for all.
      ...(meshDataArray[0]?.material ? { finish: meshDataArray[0].material } : {}),
      expressIds,
      bindGroup,
      uniformSlot,
      bounds: merged.bounds,
      modelIndices,
      ...laneIdsOf(meshDataArray),
      // Per-batch local frame: positions are stored relative to this; the draw
      // loop applies model = translate(origin) so they land in world space.
      origin: merged.origin,
      ...(lod1IndexBuffer ? { lod1IndexBuffer, lod1IndexCount } : {}),
      ...(quantized ? { quantized } : {}),
    });
  } catch (error) {
    uniformSlot?.release();
    codec?.free(device);
    for (const buffer of allocated) {
      try {
        buffer.destroy();
      } catch (disposeError) {
        console.warn('[Scene] batch rollback disposal failed', disposeError);
      }
    }
    throw error;
  }
}

/**
 * A batch's uniform block: a slice of the shared per-device arena, so the frame
 * uploads every drawn batch in one write (mesh-uniform-arena.ts). The caller
 * owns the slot, and releases it if the rest of the batch fails.
 */
export function createBatchUniform(device: GPUDevice, pipeline: RenderPipeline): { uniformSlot: MeshUniformSlot; bindGroup: GPUBindGroup } {
  const uniformSlot = meshUniformArena(device, pipeline.getUniformBufferSize()).allocate();
  try {
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(),
      entries: [{ binding: 0, resource: { buffer: uniformSlot.buffer, offset: uniformSlot.offset, size: uniformSlot.size } }],
    });
    return { uniformSlot, bindGroup };
  } catch (error) {
    uniformSlot.release();
    throw error;
  }
}

/** Repartition an evicted batch without allocating replacement GPU buffers. */
export function createSceneBatchShell(
  meshDataArray: MeshData[],
  source: BatchedMesh,
  id: number,
  colorKey: string,
): BatchedMesh {
  const merged = mergeGeometry(meshDataArray, source.origin);
  return {
    id,
    colorKey,
    vertexBuffer: source.vertexBuffer,
    indexBuffer: source.indexBuffer,
    indexCount: merged.indices.length,
    color: meshDataArray[0].color,
    ...(meshDataArray[0]?.material ? { finish: meshDataArray[0].material } : {}), // #5582
    expressIds: meshDataArray.map((mesh) => mesh.expressId),
    modelIndices: meshDataArray.map((mesh) => mesh.modelIndex),
    ...laneIdsOf(meshDataArray),
    bounds: merged.bounds,
    origin: merged.origin,
    gpuResident: false,
  };
}
