/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The streaming finalize (#13378): re-group the meshes streamed since the last
 * finalize and rebuild their buckets' batches, either in one synchronous pass
 * (`finalizeStreamingInner`) or time-sliced across event-loop turns
 * (`finalizeStreamingAsync`). Both keep the old fragments and batches drawing
 * until the replacements exist, and roll back to them if the rebuild throws.
 */

import { yieldToTask } from '@ifc-lite/data/yield';
import { perfCount, perfCounters, perfTally, type LoadTrace } from '@ifc-lite/load-trace';
import type { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';
import type { BatchedMesh } from './types.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import { destroyGpuResources } from './scene-geometry.js';
import { regroupStreamedBuckets, type FinalizeRegroup } from './scene-finalize-regroup.js';

/** The scene state a finalize reads and swaps. */
export type FinalizeScene = Pick<Scene,
  | 'buckets' | 'meshDataBucket' | 'activeBucketKey' | 'coldBuckets' | 'pendingBatchKeys' | 'streamedBucketKeys'
  | 'bucketBaseKey' | 'resolveActiveBucket' | 'bucketFrame' | 'fragmentPieces' | 'streamWork' | 'lastDrawnFrame'
  | 'dropPartialCacheForBatch' | 'streamingFragments' | 'batchedMeshes' | 'bumpPickGeometryRevision'
  | 'rebuildAndPublishBatches' | 'createBatchedMesh' | 'ephemeralStreamingMode' | 'ephemeralConsolidate'
  | 'finishEphemeralStreaming' | 'compact' | 'snapshots' | 'instancePool' | 'hasStreamingFragments'
  | 'finalizeInProgress' | 'limitStreamingFragments' | 'replayEpoch' | 'nextBatchId' | 'arenaCopySource'
  | 'cachedMaxBufferSize' | 'getMaxBufferSize' | 'modelTranslations'
>;

/** Finalizes under way per scene, scoped by replace generation. */
const underWay = new WeakMap<object, number>();
const finalizeGeneration = new WeakMap<object, number>();

/**
 * Raise `scene.finalizeInProgress`; the returned function takes this claim back, once. Two finalizes can overlap
 * (a second model ends while the first still settles), and the flag stays up until the last one ends.
 */
export function claimFinalize(scene: Pick<Scene, 'finalizeInProgress'>): () => void {
  const gen = finalizeGeneration.get(scene) ?? 0;
  underWay.set(scene, (underWay.get(scene) ?? 0) + 1);
  scene.finalizeInProgress = true;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if ((finalizeGeneration.get(scene) ?? 0) !== gen) return;
    const left = Math.max(0, (underWay.get(scene) ?? 1) - 1);
    underWay.set(scene, left);
    scene.finalizeInProgress = left > 0;
  };
}

/**
 * Synchronously end any in-flight finalize claims when the model is explicitly
 * replaced (`loadGeometry(..., { replace: true })`, #16138), so the new model's
 * first pick is not forced onto the pending-finalize path.
 */
export function cancelFinalizeForReplace(scene: Pick<Scene, 'finalizeInProgress'>): void {
  finalizeGeneration.set(scene, (finalizeGeneration.get(scene) ?? 0) + 1);
  underWay.set(scene, 0);
  scene.finalizeInProgress = false;
}

function regroupStreamed(scene: FinalizeScene): FinalizeRegroup {
  return regroupStreamedBuckets<PrecisionBucket>({
    buckets: scene.buckets,
    meshDataBucket: scene.meshDataBucket,
    activeBucketKey: scene.activeBucketKey,
    coldBuckets: scene.coldBuckets,
    pendingBatchKeys: scene.pendingBatchKeys,
    streamedBucketKeys: scene.streamedBucketKeys,
    bucketBaseKey: (md) => scene.bucketBaseKey(md),
    resolveActiveBucket: (base, md) => scene.resolveActiveBucket(base, md, scene.streamWork.topology ?? undefined),
    createBucket: (key) => ({ key, meshData: [], batchedMesh: null, vertexBytes: 0 }),
    beforeJoin: (bucket) => scene.fragmentPieces.recordBuilt(bucket),
    freshFrameOrigin: (md) => scene.bucketFrame(md, scene.streamWork.topology ?? undefined),
  });
}

/** Free batches the finalize swap replaced, with their per-batch caches. */
function retireFinalizedBatches(scene: FinalizeScene, batches: Iterable<BatchedMesh>): void {
  for (const batch of batches) {
    scene.dropPartialCacheForBatch(batch);
    scene.lastDrawnFrame.delete(batch.id);
    destroyGpuResources(batch);
  }
}

/** The synchronous finalize body; `Scene.finalizeStreaming` owns the in-progress flag and codec release. */
export function finalizeStreamingInner(scene: FinalizeScene, device: GPUDevice, pipeline: RenderPipeline): void {
  // Save references to old fragments/batches — keep them rendering
  // until the new proper batches are fully built (no visual gap).
  const oldFragments = scene.streamingFragments;
  perfTally('render.finalize', oldFragments.length, 'fragments'); // #6957 fragment rebuilds
  scene.streamWork.beginFinalize(oldFragments);
  const oldBatches = scene.batchedMeshes;
  const fragmentSet = new Set(oldFragments);
  const oldBatchSet = new Set(oldBatches);
  // The re-group detaches the streamed buckets BEFORE the replacement GPU
  // buffers exist. If a createBuffer fails part-way through, callers that
  // CONTAIN the throw to keep the canvas alive would otherwise be left
  // rendering a half-built scene, turning a crash into a silently blank model.
  let regroup: FinalizeRegroup | null = null;
  let rebuilt = false;
  try {
    scene.streamingFragments = [];
    regroup = regroupStreamed(scene);
    scene.batchedMeshes = []; scene.bumpPickGeometryRevision('keep'); // meshes past the fragment budget become pickable here
    scene.rebuildAndPublishBatches(device, pipeline); // publishes untouched batches too, even with no key pending (#9154)
    rebuilt = true;
  } finally {
    if (!rebuilt) {
      // Free ONLY what this attempt created: anything live before the
      // rebuild is what the restored arrays point back at.
      for (const created of scene.batchedMeshes) {
        if (!oldBatchSet.has(created) && !fragmentSet.has(created)) {
          destroyGpuResources(created);
        }
      }
      regroup?.rollback();
      scene.streamingFragments = oldFragments;
      scene.batchedMeshes = oldBatches;
    }
  }

  // NOW free the fragments and the dissolved buckets' batches (the
  // replacements are live). Batches of rebuilt surviving buckets were
  // already retired by rebuildAndPublishBatches.
  retireFinalizedBatches(scene, oldFragments);
  retireFinalizedBatches(scene, regroup?.retired ?? []);
  scene.fragmentPieces.retainOnly(scene.streamingFragments);
  // #6957: same batch tally as the time-sliced path (only reached when the rebuild succeeded).
  if (perfCounters.enabled) perfCount('render.finalize.batches', scene.batchedMeshes.filter((b) => !oldBatchSet.has(b)).length);
}

/** `Scene.finalizeStreamingAsync`; `freeCodec` releases the scene's GPU codec on every settle. */
export function finalizeStreamingAsync(
  scene: FinalizeScene,
  device: GPUDevice,
  pipeline: RenderPipeline,
  freeCodec: () => void,
  budgetMs: number = 8,
  trace?: LoadTrace,
): Promise<void> {
  const span = trace?.enabled ? trace.begin('scene.finalize', { fragments: scene.streamingFragments.length, ephemeral: scene.ephemeralStreamingMode }) : -1;
  if (scene.ephemeralStreamingMode) {
    if (!scene.ephemeralConsolidate || scene.streamingFragments.length <= 1) {
      scene.finishEphemeralStreaming();
      trace?.end(span);
      return Promise.resolve();
    }
    const gen = finalizeGeneration.get(scene) ?? 0;
    const release = claimFinalize(scene);
    const replayEpoch = scene.replayEpoch;
    return import('./scene-ephemeral-consolidate.js').then(
      async ({ consolidateEphemeralFragments }) => {
        try {
          if ((finalizeGeneration.get(scene) ?? 0) !== gen || scene.replayEpoch !== replayEpoch || !scene.ephemeralStreamingMode || !scene.ephemeralConsolidate) {
            trace?.end(span);
            return;
          }
          try {
            await consolidateEphemeralFragments(scene, device, pipeline, replayEpoch, freeCodec);
          } catch (err) {
            console.warn('[Scene] ephemeral consolidation failed; keeping unmerged fragments:', err);
          }
          if ((finalizeGeneration.get(scene) ?? 0) === gen && scene.replayEpoch === replayEpoch && scene.ephemeralStreamingMode) {
            scene.finishEphemeralStreaming();
          }
          trace?.end(span);
        } finally {
          release();
        }
      },
      (err) => {
        console.warn('[Scene] failed to load ephemeral consolidation; keeping unmerged fragments:', err);
        try {
          if ((finalizeGeneration.get(scene) ?? 0) === gen && scene.replayEpoch === replayEpoch && scene.ephemeralStreamingMode) {
            scene.finishEphemeralStreaming();
          }
        } finally {
          release();
          trace?.end(span, { error: true });
        }
      },
    );
  }
  const settleStart = performance.now();
  const claimed = scene.snapshots.armedCapture; // the capture armed before this finalize, if any
  const compact = scene.compact;
  compact?.settle(device, pipeline, true); if (!scene.snapshots.hydrating && compact && !compact.unsettled && (compact.took || compact.size > 0)) scene.snapshots.clearAdoptedCompactBatches();
  scene.instancePool.trim();
  const rebuild = (sliceStart: number) => rebuildStreamed(scene, device, pipeline, freeCodec, budgetMs, trace, span, claimed, sliceStart);
  if (!compact?.moving) return rebuild(settleStart);

  // The settle's moves to buckets come first, a slice per task: the re-group below reads the buckets they
  // fill. Until then the pages and fragments draw every mesh, and nothing has been detached: there is
  // nothing to roll back, and the moves contain their own failures.
  const gen = finalizeGeneration.get(scene) ?? 0;
  const release = claimFinalize(scene);
  const moveSlice = (sliceStart: number): Promise<void> => {
    if ((finalizeGeneration.get(scene) ?? 0) !== gen) {
      release();
      trace?.end(span);
      return Promise.resolve();
    }
    const left = budgetMs - (performance.now() - sliceStart);
    if ((left > 0 || budgetMs <= 0) && compact.stepMoves(left)) {
      release(); // the rebuild claims it again, in this task
      return rebuild(sliceStart);
    }
    return yieldToTask().then(() => moveSlice(performance.now()));
  };
  return moveSlice(settleStart);
}

/** Re-group the streamed meshes and rebuild their buckets, time-sliced; the first slice began at `firstSliceStart`. */
function rebuildStreamed(
  scene: FinalizeScene, device: GPUDevice, pipeline: RenderPipeline, freeCodec: () => void,
  budgetMs: number, trace: LoadTrace | undefined, span: number, claimed: object | null, firstSliceStart: number,
): Promise<void> {
  // A compact load with no stream (all on pages or queued): no rebuild, but its armed capture ends here (`not-exact`).
  if (!scene.hasStreamingFragments()) { freeCodec(); if (scene.compact?.took) scene.snapshots.completeCapture(claimed, trace, span); trace?.end(span); return Promise.resolve(); }
  // Mark the rebuild as in-flight: the preamble empties streamingFragments
  // synchronously, so settle-sensitive consumers need this flag until the
  // time-sliced rebuild swaps the new batch array in.
  const gen = finalizeGeneration.get(scene) ?? 0;
  const release = claimFinalize(scene);

  const oldFragments = scene.streamingFragments;
  perfTally('render.finalize', oldFragments.length, 'fragments'); // #6957
  const assembling = scene.streamWork.beginFinalize(oldFragments); // retired by this finalize's own end
  const oldBatches = scene.batchedMeshes;
  const fragmentSet = new Set(oldFragments);
  const oldBatchSet = new Set(oldBatches);

  // The chunked rebuild spans multiple event-loop turns via setTimeout, so a
  // throw inside a LATER chunk is a distinct macrotask — it does NOT reject
  // the promise below just because that code sits inside its executor (only
  // a SYNCHRONOUS throw during the executor's own call frame does that per
  // spec). Every entry point that can fail — the synchronous preamble AND
  // each chunked continuation — must therefore run under its own try/catch
  // that explicitly calls `reject`, mirroring finalizeStreamingInner's
  // try/finally contract: restore oldFragments/oldBatches and the bucket
  // map, free only what this attempt created, and always release
  // its claim on finalizeInProgress.
  return new Promise<void>((resolve, reject) => {
    // Every batch this attempt creates, paired with the bucket that now owns
    // it and the value it displaced. processChunk publishes each batch into
    // `bucket.batchedMesh`, so a rollback must repair the owner before the
    // free (no bucket may point at destroyed GPU resources). `previous` is
    // null for a freshly built bucket and, for a surviving bucket the
    // re-group added meshes to, the batch still drawn from the old array —
    // put back on failure, retired on success.
    type Owned = { bucket: PrecisionBucket; previous: BatchedMesh | null; previousFrameOrigin?: [number, number, number]; batch: BatchedMesh | null };
    const createdOwned: Owned[] = [];
    // Pending keys whose bucket ended up empty: deleted (and their batch
    // retired) at the swap, exactly as rebuildPendingBatches would.
    const emptied: string[] = [];
    let regroup: FinalizeRegroup | null = null;
    let pendingKeys: string[] = [];
    let keyIdx = 0;
    let chunks = 0;

    function rollback(): void {
      for (const { bucket, previous, previousFrameOrigin, batch } of createdOwned) {
        // Repair the owner BEFORE the free, so no bucket is ever observable
        // holding a destroyed batch; its frame origin (what a later
        // createBatchedMesh seeds from) must describe the restored batch.
        if (bucket.batchedMesh === batch) {
          bucket.batchedMesh = previous;
          bucket.frameOrigin = previousFrameOrigin;
        }
        if (batch && !oldBatchSet.has(batch) && !fragmentSet.has(batch)) {
          destroyGpuResources(batch);
        }
      }
      regroup?.rollback();
      scene.streamingFragments = [...oldFragments, ...scene.streamingFragments]; // + any streamed in meanwhile
      scene.batchedMeshes = oldBatches;
      release();
      scene.streamWork.endFinalize(assembling); freeCodec();
    }

    function retireCancelled(): void {
      for (const { batch } of createdOwned) {
        if (batch && !oldBatchSet.has(batch) && !fragmentSet.has(batch)) {
          try { destroyGpuResources(batch); }
          catch (err) { console.warn('[Scene] cancelled finalize batch cleanup failed:', err); }
        }
      }
      release();
      trace?.end(span);
      resolve();
    }

    function processChunk(): void {
      if ((finalizeGeneration.get(scene) ?? 0) !== gen) {
        retireCancelled();
        return;
      }
      try {
        const chunkStart = chunks === 0 ? firstSliceStart : performance.now();
        chunks++;
        while (keyIdx < pendingKeys.length) {
          const key = pendingKeys[keyIdx++];
          const bucket = scene.buckets.get(key);
          if (!bucket || bucket.meshData.length === 0) {
            emptied.push(key);
            continue;
          }
          const previous = bucket.batchedMesh;
          const previousFrameOrigin = bucket.frameOrigin;
          const own = scene.fragmentPieces.unclaimed(bucket.meshData, scene.streamingFragments); // a window append stays its fragment's (#9270)
          const batchedMesh = own.meshes.length ? scene.createBatchedMesh(own.meshes, own.meshes[0].color, device, pipeline, key) : null;
          if (batchedMesh) own.held(batchedMesh);
          bucket.batchedMesh = batchedMesh;
          bucket.frameOrigin = batchedMesh?.origin ?? previousFrameOrigin;
          createdOwned.push({ bucket, previous, previousFrameOrigin, batch: batchedMesh });

          // Check time budget — yield if exceeded. A MessageChannel task, not
          // setTimeout(0): nested timers clamp to >= 4 ms, idling a third of
          // every 8 ms slice; rAF and input still run between slices.
          if (performance.now() - chunkStart >= budgetMs) {
            void yieldToTask().then(processChunk).catch(reject); // a throw from its own catch still settles
            return;
          }
        }

        const retired: BatchedMesh[] = [...oldFragments, ...(regroup?.retired ?? [])];
        for (const { previous } of createdOwned) if (previous) retired.push(previous);
        for (const key of emptied) {
          const batch = scene.buckets.get(key)?.batchedMesh;
          if (batch) retired.push(batch);
          scene.buckets.delete(key);
        }
        // Atomic swap so the renderer never sees an empty array: every
        // bucket's live batch (untouched models included, evicted shells
        // too — the draw loop skips gpuResident === false and the restore
        // path revives them) plus any fragment streamed in meanwhile.
        scene.batchedMeshes = [
          ...[...scene.buckets.values()].flatMap((b) => (b.batchedMesh ? [b.batchedMesh] : [])),
          ...scene.streamingFragments,
        ];
        retireFinalizedBatches(scene, retired); scene.bumpPickGeometryRevision('keep');
        scene.fragmentPieces.retainOnly(scene.batchedMeshes); // a batch built here may already have a record
        perfCount('render.finalize.batches', createdOwned.length);
        release();
        scene.limitStreamingFragments(Number.POSITIVE_INFINITY);
        scene.streamWork.endFinalize(assembling); freeCodec();
        scene.snapshots.completeCapture(claimed, trace, span);
        trace?.end(span, { batches: createdOwned.length, chunks });
        resolve();
      } catch (err) {
        if ((finalizeGeneration.get(scene) ?? 0) !== gen) {
          retireCancelled();
          return;
        }
        rollback();
        trace?.end(span, { error: true });
        reject(err);
      }
    }

    try {
      // --- Synchronous preamble: re-group the streamed meshes only ---
      scene.streamingFragments = [];
      const regroupStart = performance.now();
      regroup = regroupStreamed(scene);
      if (trace?.enabled) trace.record('scene.finalize.regroup', regroupStart, performance.now(), undefined, span);
      pendingKeys = Array.from(scene.pendingBatchKeys);
      scene.pendingBatchKeys.clear();
    } catch (err) {
      rollback();
      trace?.end(span, { error: true });
      reject(err);
      return;
    }

    // --- Async: rebuild batches in time-sliced chunks ---
    // Settling compact pages and regrouping can consume the entire first
    // slice. Yield only once ownership and rollback are established. Zero
    // retains the one-bucket-per-turn contract, including the first turn.
    if (budgetMs > 0 && performance.now() - firstSliceStart >= budgetMs) {
      chunks++;
      void yieldToTask().then(processChunk).catch(reject);
    } else processChunk();
  });
}
