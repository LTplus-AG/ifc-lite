/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-side consolidation of ephemeral streaming fragments (#15080).
 *
 * Ephemeral streaming (`replayReleasedGeometry`, huge-file mode) drops each
 * slice's CPU arrays as soon as its GPU fragments are uploaded, so it cannot
 * rebuild buckets from `bucket.meshData` at finalize. Without consolidation,
 * every slice leaves one GPU fragment per bucket (e.g. 4x draw calls after an
 * Exploded switch on a released model).
 *
 * Fragments of the same bucket share a frame origin and quantization lattice
 * (`StreamAssembly.latticeFor`) and upload with `copySource: true`, so finalize
 * merges compatible fragments purely on the GPU via `copyBufferToBuffer` for
 * vertices and `encodeAssembleIndicesOnGpu` for rebased indices — zero CPU
 * geometry retained, and atomic rollback on any GPU allocation failure.
 */

import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import { BATCH_CONSTANTS } from './constants.js';
import { QUANT_BYTES_PER_VERTEX } from './quantize.js';
import { destroyGpuResources } from './scene-geometry.js';
import { createBatchUniform } from './scene-batch-upload.js';
import { canAssembleIndicesOnGpu, encodeAssembleIndicesOnGpu, type IndexRebaseRun } from './gpu-index-rebase.js';
import { setGpuComputeCheck } from './gpu-geometry-codec-shaders.js';
import { canUseGpuCompute } from './gpu-codec-loader.js';
import type { MeshUniformSlot } from './mesh-uniform-arena.js';
import type { Scene } from './scene.js';

export type EphemeralConsolidateScene = Pick<Scene,
  | 'streamingFragments' | 'batchedMeshes' | 'streamWork' | 'nextBatchId' | 'arenaCopySource'
  | 'cachedMaxBufferSize' | 'getMaxBufferSize' | 'dropPartialCacheForBatch' | 'lastDrawnFrame'
  | 'modelTranslations'
>;

interface FragmentEntry {
  readonly fragment: BatchedMesh;
  readonly vertexCount: number;
  readonly vertexBytes: number;
  readonly indexCount: number;
  readonly modelIndex: number;
}

interface ConsolidationPlan {
  readonly entries: readonly FragmentEntry[];
  readonly runs: readonly IndexRebaseRun[];
  readonly vertexCount: number;
  readonly vertexBytes: number;
  readonly indexCount: number;
  readonly modelIndex: number;
}

function compatibilityKey(fragment: BatchedMesh, modelIndex: number): string {
  const [ox, oy, oz] = fragment.origin!;
  const q = fragment.quantized;
  const enc = q ? `q:${q.step}:${q.min[0]},${q.min[1]},${q.min[2]}` : 'f32';
  const f = fragment.finish;
  const finish = f ? `${f.metallic ?? ''}|${f.roughness ?? ''}` : '';
  return `${fragment.colorKey}\0m${modelIndex}\0${ox},${oy},${oz}\0${enc}\0${finish}`;
}

function canRebaseSource(fragment: BatchedMesh, maxStorage: number): boolean {
  const usage = fragment.indexBuffer.usage;
  return typeof usage === 'number' && (usage & GPUBufferUsage.STORAGE) !== 0 && fragment.indexBuffer.size <= maxStorage;
}

function canCopyIndexSource(fragment: BatchedMesh): boolean {
  const usage = fragment.indexBuffer.usage;
  return typeof usage === 'number' && (usage & GPUBufferUsage.COPY_SRC) !== 0;
}

function buildPlans(
  scene: EphemeralConsolidateScene,
  device: GPUDevice,
): ConsolidationPlan[] {
  const liveBatches = new Set(scene.batchedMeshes);
  const seen = new Set<BatchedMesh>();
  const groups = new Map<string, FragmentEntry[]>();

  for (const fragment of scene.streamingFragments) {
    if (seen.has(fragment) || !liveBatches.has(fragment)) continue;
    seen.add(fragment);
    if (fragment.gpuResident === false || fragment.indexFormat !== undefined || !fragment.origin || fragment.indexCount <= 0) {
      continue;
    }
    const vertexCount = scene.streamWork.ephemeralVertexCount(fragment);
    if (vertexCount === undefined || vertexCount <= 0) continue;
    const stride = fragment.quantized ? QUANT_BYTES_PER_VERTEX : BATCH_CONSTANTS.BYTES_PER_VERTEX;
    const vertexBytes = vertexCount * stride;
    const vUsage = fragment.vertexBuffer.usage;
    if (typeof vUsage !== 'number' || (vUsage & GPUBufferUsage.COPY_SRC) === 0) continue;
    if (fragment.vertexBuffer.size < vertexBytes || fragment.indexBuffer.size < fragment.indexCount * 4) continue;

    const modelIndex = fragment.modelIndices?.[0] ?? 0;
    const key = compatibilityKey(fragment, modelIndex);
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push({ fragment, vertexCount, vertexBytes, indexCount: fragment.indexCount, modelIndex });
  }

  const maxBufferSize = scene.cachedMaxBufferSize || scene.getMaxBufferSize(device);
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  const maxIndexBytes = Math.min(maxBufferSize, maxStorage);
  const align = Math.max(16, device.limits?.minUniformBufferOffsetAlignment ?? 256);
  const maxRebaseRuns = Math.floor(maxBufferSize / align);

  const plans: ConsolidationPlan[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    let chunk: FragmentEntry[] = [];
    let runs: IndexRebaseRun[] = [];
    let vCount = 0;
    let vBytes = 0;
    let iCount = 0;

    const flush = (): void => {
      if (chunk.length >= 2 && canAssembleIndicesOnGpu(device, runs, iCount * 4, { allowSmallRuns: true })) {
        plans.push({
          entries: chunk,
          runs,
          vertexCount: vCount,
          vertexBytes: vBytes,
          indexCount: iCount,
          modelIndex: chunk[0]!.modelIndex,
        });
      }
      chunk = [];
      runs = [];
      vCount = 0;
      vBytes = 0;
      iCount = 0;
    };

    for (const entry of list) {
      const fitsExisting = chunk.length > 0
        && vBytes + entry.vertexBytes <= maxBufferSize
        && (iCount + entry.indexCount) * 4 <= maxIndexBytes
        && vCount + entry.vertexCount <= 0xffffffff
        && chunk.length <= maxRebaseRuns
        && canRebaseSource(entry.fragment, maxStorage);

      if (!fitsExisting) {
        flush();
        if (!canCopyIndexSource(entry.fragment) || entry.vertexBytes > maxBufferSize || entry.indexCount * 4 > maxIndexBytes) {
          continue;
        }
      }
      runs.push({
        buffer: entry.fragment.indexBuffer,
        indexCount: entry.indexCount,
        dstOffset: iCount,
        baseVertex: vCount,
      });
      chunk.push(entry);
      vCount += entry.vertexCount;
      vBytes += entry.vertexBytes;
      iCount += entry.indexCount;
    }
    flush();
  }
  return plans;
}

function mergeBounds(entries: readonly FragmentEntry[]): BatchedMesh['bounds'] {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const { fragment: { bounds } } of entries) {
    if (!bounds) continue;
    any = true;
    for (let axis = 0; axis < 3; axis++) {
      if (bounds.min[axis] < min[axis]) min[axis] = bounds.min[axis];
      if (bounds.max[axis] > max[axis]) max[axis] = bounds.max[axis];
    }
  }
  return any ? { min, max } : undefined;
}

function mergeMetadata(entries: readonly FragmentEntry[]): {
  expressIds: number[];
  modelIndices?: (number | undefined)[];
  laneIds?: number[];
} {
  const expressIds: number[] = [];
  let hasModelIndices = false;
  let laneSet: Set<number> | undefined;
  for (const { fragment } of entries) {
    for (const id of fragment.expressIds) expressIds.push(id);
    if (fragment.modelIndices) hasModelIndices = true;
    if (fragment.laneIds) {
      laneSet ??= new Set();
      for (const id of fragment.laneIds) laneSet.add(id);
    }
  }
  let modelIndices: (number | undefined)[] | undefined;
  if (hasModelIndices) {
    modelIndices = [];
    for (const { fragment } of entries) {
      if (fragment.modelIndices) {
        for (let i = 0; i < fragment.expressIds.length; i++) modelIndices.push(fragment.modelIndices[i]);
      } else {
        for (let i = 0; i < fragment.expressIds.length; i++) modelIndices.push(undefined);
      }
    }
  }
  const laneIds = laneSet ? [...laneSet].sort((a, b) => a - b) : undefined;
  return {
    expressIds,
    ...(modelIndices ? { modelIndices } : {}),
    ...(laneIds ? { laneIds } : {}),
  };
}

/**
 * Merge compatible ephemeral streaming fragments in `scene` on the GPU.
 * Returns how many consolidated batches replaced multi-fragment groups.
 */
export function consolidateEphemeralFragments(
  scene: EphemeralConsolidateScene,
  device: GPUDevice,
  pipeline: RenderPipeline,
): number {
  if (scene.streamingFragments.length < 2) return 0;
  // Bind the canonical compute capability check so consolidation works even
  // when the lazy GPU expansion codec runtime has not been preloaded.
  setGpuComputeCheck(canUseGpuCompute);
  const plans = buildPlans(scene, device);
  if (plans.length === 0) return 0;

  const arenaUsage = scene.arenaCopySource ? GPUBufferUsage.COPY_SRC : 0;
  const allocated: GPUBuffer[] = [];
  const slots: MeshUniformSlot[] = [];
  const transient: GPUBuffer[] = [];
  const track = (buffer: GPUBuffer): GPUBuffer => { allocated.push(buffer); return buffer; };

  const created: Array<{ batch: BatchedMesh; modelIndex: number; first: BatchedMesh }> = [];
  const retired = new Set<BatchedMesh>();
  let nextId = scene.nextBatchId;

  try {
    const encoder = device.createCommandEncoder({ label: 'ephemeral-consolidate' });
    for (const plan of plans) {
      const first = plan.entries[0]!.fragment;
      const vertexBuffer = track(device.createBuffer({
        size: Math.max(4, Math.ceil(plan.vertexBytes / 4) * 4),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | arenaUsage,
      }));
      let vOffset = 0;
      for (const entry of plan.entries) {
        encoder.copyBufferToBuffer(entry.fragment.vertexBuffer, 0, vertexBuffer, vOffset, entry.vertexBytes);
        vOffset += entry.vertexBytes;
      }

      const hasRebase = plan.runs.some((r) => r.baseVertex > 0 && r.indexCount > 0);
      const indexBuffer = track(device.createBuffer({
        size: Math.max(4, plan.indexCount * 4),
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | (hasRebase ? GPUBufferUsage.STORAGE : 0) | arenaUsage,
      }));
      encodeAssembleIndicesOnGpu(device, encoder, plan.runs, indexBuffer, transient);

      const uniform = createBatchUniform(device, pipeline);
      slots.push(uniform.uniformSlot);

      const bounds = mergeBounds(plan.entries);
      const meta = mergeMetadata(plan.entries);
      const origin = first.origin!;
      const batch: BatchedMesh = {
        id: nextId++,
        colorKey: first.colorKey,
        vertexBuffer,
        indexBuffer,
        indexCount: plan.indexCount,
        color: [first.color[0], first.color[1], first.color[2], first.color[3]],
        ...(first.finish ? { finish: { ...first.finish } } : {}),
        ...meta,
        bindGroup: uniform.bindGroup,
        uniformSlot: uniform.uniformSlot,
        ...(bounds ? { bounds } : {}),
        origin: [origin[0], origin[1], origin[2]],
        ...(first.quantized
          ? { quantized: { min: [first.quantized.min[0], first.quantized.min[1], first.quantized.min[2]], step: first.quantized.step } }
          : {}),
      };
      created.push({ batch, modelIndex: plan.modelIndex, first });
      for (const entry of plan.entries) retired.add(entry.fragment);
    }

    device.queue.submit([encoder.finish()]);

    // Publish atomically after GPU submission succeeds.
    scene.nextBatchId = nextId;
    const replacements = new Map<BatchedMesh, BatchedMesh>();
    for (const { batch, modelIndex, first } of created) {
      scene.modelTranslations.registerDrawable(batch, modelIndex);
      replacements.set(first, batch);
    }
    const nextBatches: BatchedMesh[] = [];
    for (const existing of scene.batchedMeshes) {
      const replacement = replacements.get(existing);
      if (replacement) nextBatches.push(replacement);
      else if (!retired.has(existing)) nextBatches.push(existing);
    }
    scene.batchedMeshes = nextBatches;

    for (const fragment of retired) {
      scene.dropPartialCacheForBatch(fragment);
      scene.lastDrawnFrame.delete(fragment.id);
      destroyGpuResources(fragment);
    }
    return created.length;
  } catch (error) {
    for (const slot of slots) slot.release();
    for (const buffer of allocated) {
      try {
        buffer.destroy();
      } catch (disposeError) {
        console.warn('[Scene] ephemeral consolidation rollback disposal failed', disposeError);
      }
    }
    throw error;
  } finally {
    for (const buffer of transient) {
      try {
        buffer.destroy();
      } catch (disposeError) {
        console.warn('[Scene] ephemeral consolidation transient disposal failed', disposeError);
      }
    }
  }
}
