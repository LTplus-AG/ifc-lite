/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import type { GpuDispatchHandle, GpuTessellationResult } from '@ifc-lite/renderer/gpu-tessellation';
import type { GpuTessellationClass } from '@/utils/gpuTessellationConfig';
import { dispatchColorBucket, type DispatchLimits } from './gpu-parametric-dispatch.js';
import { destroyGpuDispatchHandle, filterCpuReplacedBuckets } from './gpu-parametric-fallback.js';

type GpuModule = typeof import('@ifc-lite/renderer/gpu-tessellation');
type Tessellator = Parameters<typeof dispatchColorBucket>[2] & Pick<InstanceType<GpuModule['GpuTessellator']>, 'retainSpans'>;
type Bucket = ReturnType<GpuModule['decodeGpuParametricBlob']>[number];
type Batch = ReturnType<GpuModule['createGpuTessellatedBatchedMesh']>;

const BUCKET_CLASSES = {
  'analytic-extrusion': 'parametric',
  'arbitrary-extrusion': 'arbitrary',
  'swept-disk': 'sweptDisk',
  revolved: 'revolved',
  'surface-sweep': 'surfaceSweep',
} as const;

/** A product needs CPU meshing when any of its solids is excluded by the rollout mask. */
export function addDisabledGpuEntityIds(
  buckets: readonly Bucket[], classes: readonly GpuTessellationClass[], rejected: Set<number>,
): void {
  for (const [name, key] of Object.entries(BUCKET_CLASSES)) {
    if (classes.some((enabled) => enabled === name)) continue;
    for (const bucket of buckets) for (const solid of bucket[key]) rejected.add(solid.entityId);
  }
}

interface PendingBatch {
  readonly handle: GpuDispatchHandle;
  readonly submitted: readonly number[];
  readonly bucket: Bucket;
  result: GpuTessellationResult | null;
  batch?: Batch;
  adopted?: boolean;
}

async function collectRejected(batch: PendingBatch, rejected: Set<number>): Promise<void> {
  const { handle, submitted } = batch;
  try {
    const [error, flags] = await Promise.all([handle.ready, handle.fallbackFlags]);
    if (error) throw new Error(error.message);
    if (!flags) throw new Error('GPU tessellation fallback flags could not be read');
    if (flags.length !== handle.result.spans.length || handle.result.indexCount === 0) {
      throw new Error('GPU tessellation did not return a flag for every drawable span');
    }
    const packedInputs = new Map<number, number>();
    for (let i = 0; i < flags.length; i++) {
      const span = handle.result.spans[i]!;
      if (flags[i] !== 0) rejected.add(span.entityId);
      packedInputs.set(span.entityId, (packedInputs.get(span.entityId) ?? 0) + 1);
    }
    for (const id of submitted) {
      const count = packedInputs.get(id) ?? 0;
      if (count === 0) rejected.add(id);
      else packedInputs.set(id, count - 1);
    }
  } catch (error) {
    console.warn('[useGpuParametricDrain] GPU tessellation unavailable for dispatch:', error);
    batch.result = null;
    for (const id of submitted) rejected.add(id);
    for (const span of handle.result.spans) rejected.add(span.entityId);
  }
}

interface AdoptionOptions {
  readonly device: GPUDevice;
  readonly pipeline: NonNullable<ReturnType<Renderer['getPipeline']>>;
  readonly modelIndex: number;
  readonly isCurrent: () => boolean;
  readonly adopt: (batch: Batch) => void;
}

async function compactRejectedBatches(pending: readonly PendingBatch[], tessellator: Tessellator, rejected: Set<number>): Promise<void> {
  // A copy failure can reject an entity with pieces in another batch. Iterate until
  // every surviving index buffer reflects the complete set of failed products.
  for (;;) {
    const mixed = pending.filter(({ result }) => result?.spans.some((span) => rejected.has(span.entityId)));
    if (mixed.length === 0) return;
    await Promise.all(mixed.map(async (entry) => {
      const previous = entry.result!;
      try {
        entry.result = await tessellator.retainSpans(previous, rejected);
      } catch (error) {
        console.warn('[useGpuParametricDrain] GPU index compaction failed:', error);
        for (const span of previous.spans) rejected.add(span.entityId);
        entry.result = null;
      }
      if (!entry.result && previous !== entry.handle.result) previous.indexBuffer.destroy();
    }));
  }
}

/** Resolve every solid in the blob before adopting any part of a product. */
export async function adoptGpuParametricBatches(
  buckets: readonly Bucket[],
  mod: GpuModule,
  tessellator: Tessellator,
  limits: DispatchLimits,
  rejected: Set<number>,
  options: AdoptionOptions,
): Promise<void> {
  const pending: PendingBatch[] = [];
  try {
    for (const bucket of filterCpuReplacedBuckets(buckets, rejected)) {
      const { handles, handleEntityIds, fallbackEntityIds } = dispatchColorBucket(bucket, mod, tessellator, limits);
      for (const id of fallbackEntityIds) rejected.add(id);
      for (const [i, handle] of handles.entries()) {
        pending.push({ handle, submitted: handleEntityIds[i]!, bucket, result: handle.result });
      }
    }
    await Promise.all(pending.map((entry) => collectRejected(entry, rejected)));
    if (!options.isCurrent()) return;

    if (rejected.size > 0) {
      await compactRejectedBatches(pending, tessellator, rejected);
      if (!options.isCurrent()) return;
    }

    for (const entry of pending) {
      if (!entry.result) continue;
      entry.batch = mod.createGpuTessellatedBatchedMesh(entry.result, {
        colorKey: entry.bucket.colorKey, color: entry.bucket.color,
        device: options.device, pipeline: options.pipeline, modelIndex: options.modelIndex,
        dispatchHandle: entry.handle,
        ...(entry.bucket.finish ? { finish: entry.bucket.finish } : {}),
      });
    }
    for (const entry of pending) {
      if (!entry.batch) continue;
      options.adopt(entry.batch);
      entry.adopted = true;
    }
  } finally {
    for (const entry of pending) {
      if (entry.adopted) continue;
      entry.batch?.uniformSlot?.release();
      if (entry.result && entry.result !== entry.handle.result) entry.result.indexBuffer.destroy();
      destroyGpuDispatchHandle(entry.handle);
    }
  }
}
