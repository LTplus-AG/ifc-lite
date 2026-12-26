/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded-VRAM GPU-side consolidation of replay ephemeral fragments (#15080).
 *
 * Merges compatible fragments per bucket in bounded-VRAM waves: frees GPU codec
 * dictionaries before wave 0, confirms WebGPU error scopes (`out-of-memory`,
 * `validation`, `internal`) before swapping, and destroys each wave's originals
 * before the next wave allocates so peak extra GPU memory stays bounded and an
 * OOM / validation error leaves the original fragments intact.
 */

import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import { destroyGpuResources } from './scene-geometry.js';
import { createBatchUniform } from './scene-batch-upload.js';
import { encodeAssembleIndicesOnGpu } from './gpu-index-rebase.js';
import { setGpuComputeCheck } from './gpu-geometry-codec-shaders.js';
import { canUseGpuCompute } from './gpu-codec-loader.js';
import { readEphemeralConsolidateScope, type EphemeralConsolidateScope } from './scene-replay-host.js';
import {
  buildConsolidationPlans, mergeFragmentBounds, mergeFragmentMetadata, partitionConsolidationWaves,
  type FragmentEntry,
} from './scene-ephemeral-plan.js';
import type { MeshUniformSlot } from './mesh-uniform-arena.js';
import type { Scene } from './scene.js';

/** Target merged V+I byte budget per GPU wave so peak extra VRAM stays bounded. */
export const EPHEMERAL_CONSOLIDATE_WAVE_BYTES = 16 * 1024 * 1024;

export type EphemeralConsolidateScene = Pick<Scene,
  | 'streamingFragments' | 'batchedMeshes' | 'streamWork' | 'nextBatchId' | 'arenaCopySource'
  | 'cachedMaxBufferSize' | 'getMaxBufferSize' | 'dropPartialCacheForBatch' | 'lastDrawnFrame'
  | 'modelTranslations' | 'replayEpoch' | 'ephemeralStreamingMode' | 'ephemeralConsolidate'
>;

interface StagedBatch {
  readonly batch: BatchedMesh;
  readonly modelIndex: number;
  readonly first: BatchedMesh;
  readonly entries: readonly FragmentEntry[];
}

const ERROR_SCOPES = ['out-of-memory', 'validation', 'internal'] as const;

function disposeBuffers(buffers: readonly GPUBuffer[], label: string): void {
  for (const buffer of buffers) {
    try {
      buffer.destroy();
    } catch (error) {
      console.warn(`[Scene] ephemeral consolidation ${label} disposal failed`, error);
    }
  }
}

/**
 * Merge compatible replay ephemeral fragments on the GPU in bounded-VRAM waves.
 * Confirms WebGPU error scopes per wave before swapping and destroying originals.
 */
export async function consolidateEphemeralFragments(
  scene: EphemeralConsolidateScene,
  device: GPUDevice,
  pipeline: RenderPipeline,
  replayEpoch: number,
  freeCodec: () => void,
  waveBudgetBytes: number = EPHEMERAL_CONSOLIDATE_WAVE_BYTES,
): Promise<number> {
  if (scene.streamingFragments.length < 2) return 0;
  setGpuComputeCheck(canUseGpuCompute);
  const scope: EphemeralConsolidateScope | undefined = readEphemeralConsolidateScope(scene);
  const initialLive = new Set(scene.batchedMeshes);
  const plans = buildConsolidationPlans(scene, device, initialLive, scope?.allowed, waveBudgetBytes);
  if (plans.length === 0) return 0;

  // Release GPU codec dictionaries before allocating consolidated targets.
  freeCodec();

  let deviceLost = false;
  if (device.lost && typeof device.lost.then === 'function') {
    void device.lost.then(
      () => { deviceLost = true; },
      () => { /* swallow-ok: rejected device.lost still marks the device unavailable */ deviceLost = true; },
    );
  }
  const stillValid = (): boolean =>
    !deviceLost
    && scene.replayEpoch === replayEpoch
    && scene.ephemeralStreamingMode
    && scene.ephemeralConsolidate
    && scope?.shouldCommit() !== false;

  const hasScopes = typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function';
  const arenaUsage = scene.arenaCopySource ? GPUBufferUsage.COPY_SRC : 0;
  const waves = partitionConsolidationWaves(plans, waveBudgetBytes);
  let totalConsolidated = 0;

  for (let w = 0; w < waves.length; w++) {
    if (!stillValid()) break;
    const liveBefore = w === 0 ? initialLive : new Set(scene.batchedMeshes);
    const wavePlans = waves[w]!.filter((p) => p.entries.every((e) => liveBefore.has(e.fragment)));
    if (wavePlans.length === 0) continue;

    const allocated: GPUBuffer[] = [];
    const slots: MeshUniformSlot[] = [];
    const transient: GPUBuffer[] = [];
    const staged: StagedBatch[] = [];
    const track = (buffer: GPUBuffer): GPUBuffer => { allocated.push(buffer); return buffer; };

    let pushed = 0;
    let popped: Promise<GPUError | null>[] = [];
    const popAll = (): void => {
      if (pushed === 0) return;
      popped = Array.from({ length: pushed }, () => device.popErrorScope());
      pushed = 0;
    };

    try {
      if (hasScopes) {
        for (const kind of ERROR_SCOPES) { device.pushErrorScope(kind); pushed++; }
      }
      const encoder = device.createCommandEncoder({ label: 'ephemeral-consolidate' });
      for (const plan of wavePlans) {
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
        const origin = first.origin!;
        const bounds = mergeFragmentBounds(plan.entries);
        const meta = mergeFragmentMetadata(plan.entries);
        const batch: BatchedMesh = {
          id: -1,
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
        staged.push({ batch, modelIndex: plan.modelIndex, first, entries: plan.entries });
      }
      device.queue.submit([encoder.finish()]);
      popAll();
    } catch (error) {
      popAll();
      if (popped.length > 0) {
        void Promise.all(popped).catch(() => { /* swallow-ok: synchronous throw already discards this wave */ });
      }
      for (const slot of slots) slot.release();
      disposeBuffers(allocated, 'rollback');
      throw error;
    } finally {
      disposeBuffers(transient, 'transient');
    }

    // Confirm WebGPU error scopes asynchronously before swapping or destroying originals.
    let gpuError: unknown = null;
    if (popped.length > 0) {
      try {
        const errors = await Promise.all(popped);
        gpuError = errors.find(Boolean) ?? null;
      } catch (error) {
        gpuError = error;
      }
    }
    if (gpuError || !stillValid()) {
      for (const slot of slots) slot.release();
      disposeBuffers(allocated, gpuError ? 'error-scope rollback' : 'stale rollback');
      if (gpuError) {
        console.warn('[Scene] ephemeral consolidation wave rejected by WebGPU; keeping unmerged fragments:', gpuError);
      }
      break;
    }

    const currentBatches = scene.batchedMeshes;
    const liveAfter = new Set(currentBatches);
    const replacements = new Map<BatchedMesh, BatchedMesh>();
    const retired = new Set<BatchedMesh>();
    for (const item of staged) {
      const sources = item.entries.map((e) => e.fragment);
      const liveOrigin = item.first.origin;
      const sourcesValid = liveOrigin !== undefined
        && sources.every((s) => {
          const o = s.origin;
          return liveAfter.has(s) && (!scope || scope.allowed.has(s))
            && o !== undefined && o[0] === liveOrigin[0] && o[1] === liveOrigin[1] && o[2] === liveOrigin[2];
        });
      if (!sourcesValid) {
        item.batch.uniformSlot?.release();
        disposeBuffers([item.batch.vertexBuffer, item.batch.indexBuffer], 'stale item');
        continue;
      }
      // Refresh origin and bounds from live sources in case a model translated while popErrorScope was pending.
      item.batch.origin = [liveOrigin[0], liveOrigin[1], liveOrigin[2]];
      const liveBounds = mergeFragmentBounds(item.entries);
      if (liveBounds) item.batch.bounds = liveBounds;
      else delete item.batch.bounds;
      item.batch.id = scene.nextBatchId++;
      scene.modelTranslations.registerDrawable(item.batch, item.modelIndex);
      replacements.set(item.first, item.batch);
      for (const source of sources) retired.add(source);
      scope?.onReplaced(sources, item.batch);
      totalConsolidated++;
    }
    if (replacements.size > 0) {
      const nextBatches: BatchedMesh[] = [];
      for (const existing of currentBatches) {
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
    }
  }
  return totalConsolidated;
}
