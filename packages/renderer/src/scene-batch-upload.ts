/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import { mergeGeometry } from './scene-geometry.js';
import { BATCH_CONSTANTS } from './constants.js';
import { computeQuantizedFrame, latticeCollapsesGeometry, quantizeInterleaved, type LatticeFrame } from './quantize.js';
import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { canUseGpuCompute, getGpuCodecRuntime } from './gpu-codec-loader.js';
import type { MergedBatchBytes } from './scene-snapshot-batches.js';
import { meshUniformArena, type MeshUniformSlot } from './mesh-uniform-arena.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import { laneIdsOf } from './batch-entities.js';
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

const sceneCodecDevices = new WeakMap<object, GPUDevice>();

/** Record the GPUDevice last used by `scene` so scene-scoped clears release only its dictionaries. */
export function noteSceneCodecDevice(scene: object, device: GPUDevice): void {
  sceneCodecDevices.set(scene, device);
}

/** Release temporary GPU geometry dictionaries for a `GPUDevice` or a tracked `Scene`. */
export function releaseGpuGeometryDictionaries(target: GPUDevice | object | null | undefined): void {
  if (!target) return;
  const device = 'createBuffer' in target ? (target as GPUDevice) : sceneCodecDevices.get(target);
  if (!device) return;
  if (!('createBuffer' in target)) sceneCodecDevices.delete(target);
  const codec = getGpuCodecRuntime();
  codec?.releaseTopologyDict(device);
  codec?.releaseVertexDict(device);
}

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
    /** Handed the exact arrays this batch uploads (scene-snapshot-batches.ts). */
    onMerged?: (bytes: MergedBatchBytes) => void;
    /** Encode against this shared lattice origin when it fits (a streamed bucket's fragments). */
    lattice?: LatticeFrame;
    /** The vertex buffer can be copied from (a fragment a finalize may assemble from). */
    copySource?: boolean;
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
  const merged = mergeGeometry(meshDataArray, options.origin);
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
  const transient: GPUBuffer[] = [];
  const retired: GPUBuffer[] = [];
  let uniformSlot: MeshUniformSlot | undefined;
  const track = (buffer: GPUBuffer): GPUBuffer => {
    allocated.push(buffer);
    return buffer;
  };
  const codec = canUseGpuCompute(device) ? getGpuCodecRuntime() : null;
  const useGpuExpand = codec !== null;
  let encoder: GPUCommandEncoder | null = null;
  let encodedAny = false;
  const getEncoder = (): GPUCommandEncoder => (encoder ??= device.createCommandEncoder({ label: 'batch-expand' }));
  try {
    let quantized: { min: [number, number, number]; step: number } | undefined;
    let vertexBuffer: GPUBuffer;
    const vertexCount = (merged.vertexData.length / (BATCH_CONSTANTS.BYTES_PER_VERTEX / 4)) | 0;
    // `auto` also stays f32 when the ~1 mm lattice would collapse or crumple an
    // entity's shape (#9068, #11444); `required` keeps its source batch's decision (#4832).
    const wantsQuant = options.quantized === 'required' || (options.quantized === 'auto'
      && !latticeCollapsesGeometry(merged.vertexData, BATCH_CONSTANTS.BYTES_PER_VERTEX / 4, merged.indices, meshDataArray));
    let quantizedData = wantsQuant && (!useGpuExpand || Boolean(options.onMerged))
      ? quantizeInterleaved(merged.vertexData, BATCH_CONSTANTS.BYTES_PER_VERTEX / 4, options.lattice)
      : null;
    const quantFrame = quantizedData
      ? { quantMin: quantizedData.quantMin, step: quantizedData.step }
      : (wantsQuant ? computeQuantizedFrame(merged.vertexData, BATCH_CONSTANTS.BYTES_PER_VERTEX / 4, options.lattice) : null);
    if (!quantFrame && options.quantized === 'required') {
      // A subset of a quantized batch always fits its lattice range, so this
      // cannot happen unless the derived batch was built from pieces outside
      // its source batch. Say so: a partial sub-batch drawn instead of its
      // source would otherwise resolve coplanar faces differently, silently.
      console.warn(
        `[Scene] derived batch ${options.colorKey} could not inherit its source batch's quantization; ` +
        'its partial-batch depth will not match the base geometry (#4832).',
      );
    }
    const arenaUsage = options.arenaCopySource ? GPUBufferUsage.COPY_SRC : 0;
    const vertexUsage = GPUBufferUsage.VERTEX | (options.copySource ? GPUBufferUsage.COPY_SRC : 0) | arenaUsage;
    let vertexExpanded = false;
    // When `onMerged` captures an f32 batch, keep exact CPU normals so captured
    // bytes match the GPU buffer bit-for-bit (quantized GPU expansion is exact).
    if (useGpuExpand && vertexCount > 0 && !(options.onMerged && !quantFrame)) {
      const dstVertex = track(device.createBuffer({
        size: Math.max(4, vertexCount * (quantFrame ? 12 : BATCH_CONSTANTS.BYTES_PER_VERTEX)),
        usage: vertexUsage | GPUBufferUsage.STORAGE,
      }));
      if (codec!.encodeExpandFlatVertices(
        device, getEncoder(), meshDataArray, vertexCount, dstVertex,
        { origin: merged.origin, quantMin: quantFrame?.quantMin, internAll: options.copySource === true },
        transient, retired,
      )) {
        vertexBuffer = dstVertex;
        if (quantFrame) quantized = { min: quantFrame.quantMin, step: quantFrame.step };
        vertexExpanded = true;
        encodedAny = true;
      } else {
        allocated.pop();
        dstVertex.destroy();
      }
    }
    if (!vertexExpanded) {
      if (quantFrame && !quantizedData) {
        quantizedData = quantizeInterleaved(merged.vertexData, BATCH_CONSTANTS.BYTES_PER_VERTEX / 4, options.lattice);
      }
      if (quantizedData) {
        vertexBuffer = track(createStaticGpuBuffer(device, quantizedData.vertexData, vertexUsage));
        quantized = { min: quantizedData.quantMin, step: quantizedData.step };
      } else {
        vertexBuffer = track(createStaticGpuBuffer(device, merged.vertexData, vertexUsage));
      }
    }

    // Create index buffer (fragments keep COPY_SRC | STORAGE so StreamAssembly
    // can concatenate and rebase them on the GPU without re-uploading from CPU).
    const indexUsage = GPUBufferUsage.INDEX | (options.copySource ? GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE : 0) | arenaUsage;
    let indexBuffer: GPUBuffer | null = null;
    if (useGpuExpand && merged.indices.length > 0) {
      const dstIndex = track(device.createBuffer({
        size: Math.max(4, merged.indices.length * 4),
        usage: indexUsage | GPUBufferUsage.STORAGE,
      }));
      if (codec!.encodeExpandFlatIndices(device, getEncoder(), meshDataArray, merged.indices.length, dstIndex, transient, retired)) {
        indexBuffer = dstIndex;
        encodedAny = true;
      } else {
        allocated.pop();
        dstIndex.destroy();
      }
    }
    if (!indexBuffer) {
      indexBuffer = track(createStaticGpuBuffer(device, merged.indices, indexUsage));
    }

    const uniform = createBatchUniform(device, pipeline);
    uniformSlot = uniform.uniformSlot;
    const bindGroup = uniform.bindGroup;

    // LOD1 (issue #1682 phase 5): simplified second index range over the SAME
    // vertex buffer. Bucket-owned batches only (`bucketKey` present) — the
    // transient streaming fragments and partial/overlay sub-batches never pay
    // the build. Positions in `merged.vertexData` are relative to the batch
    // origin; `frameOrigin` anchors the cells in world space, so the result
    // does not depend on which batch set the shared frame (lod-simplify.ts).
    let lod1IndexBuffer: GPUBuffer | undefined;
    let lod1IndexCount: number | undefined;
    let lodIndices: Uint32Array | null | undefined;
    if (
      options.lod &&
      bucketKey !== undefined &&
      merged.bounds &&
      merged.indices.length >= LOD_MIN_TRIANGLES * 3
    ) {
      const cellSize = lodCellSizeForBounds(
        merged.bounds.min,
        merged.bounds.max,
      );
      lodIndices = simplifyIndicesByClustering(
        merged.vertexData,
        BATCH_CONSTANTS.BYTES_PER_VERTEX / 4,
        merged.indices,
        cellSize,
        { frameOrigin: options.origin },
      );
      if (lodIndices) {
        if (useGpuExpand && lodIndices.length > 0 && vertexCount <= 65536) {
          const dstLod = track(device.createBuffer({
            size: Math.max(4, lodIndices.length * 4),
            usage: GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE | arenaUsage,
          }));
          if (codec!.encodeExpandSingleIndexArray(device, getEncoder(), lodIndices, dstLod, transient, retired, false)) {
            lod1IndexBuffer = dstLod;
            encodedAny = true;
          } else {
            allocated.pop();
            dstLod.destroy();
          }
        }
        if (!lod1IndexBuffer) {
          lod1IndexBuffer = track(createStaticGpuBuffer(device, lodIndices, GPUBufferUsage.INDEX | arenaUsage));
        }
        lod1IndexCount = lodIndices.length;
      }
    }
    if (encodedAny) {
      device.queue.submit([getEncoder().finish()]);
      for (const buf of transient) buf.destroy();
      for (const buf of retired) buf.destroy();
      transient.length = 0;
      retired.length = 0;
    }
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
    if (codec) {
      codec.releaseTopologyDict(device);
      codec.releaseVertexDict(device);
    }
    for (const buffer of [...allocated, ...transient, ...retired]) {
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
