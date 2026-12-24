/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The renderer's drain for GPU-instancing shards (`store/instancedShardQueue`).
 *
 * It subscribes to the queue instead of selecting store state, so a streamed
 * batch's shards cost one decode + upload and no React render (NEW-1). A
 * drain runs in a task of its own, scheduled on the first enqueue since the
 * last drain: React has by then committed any store write made in the same
 * task as the enqueue (a federated finalize registers the model, then
 * enqueues), so the model-index and id-offset maps read here already list
 * that model. Shards enqueued in one task are drained together.
 *
 * A shard belongs to its model. Removal withdraws it from the queue
 * (`modelSlice.sessionRelease`), and it is never uploaded under index 0 and
 * offset 0, which are another model's (#9628 review). Every producer publishes
 * the owner before enqueueing, so an owner missing from the drain's maps is
 * either one render behind (the live store lists it: wait for the maps) or
 * gone for good (the store does not: drop and count, never hold the bytes).
 */

import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { decodeInstancedShard, type DecodedInstancedShard, type MeshData } from '@ifc-lite/geometry';
import { collectInstanceLifts, noteInstancesLifted, placeArrivingShard } from '@/lib/geometry-backing/moved-shapes';
import { activeLoadTrace } from '@/lib/perf/activeLoadTrace';
import { useViewerStore } from '@/store';
import { drawInstancesAligned } from '@/lib/geo/instance-alignment';
import { remeshOversizedInstances } from '@/lib/geo/oversized-instances';
import { drainInstancedShards, hasPendingInstancedShards, noteDroppedInstancedShards, subscribeInstancedShards } from '@/store/instancedShardQueue';
import { tellPartMissing } from './tell-part-missing.js';
import { applyFederationOffsetToShard } from './instancedFederationOffset.js';
import { fitInstanceOnlyBounds, instanceOnlyLoadPossible } from './streamingInstancedBounds.js';
import type { Bounds } from './streamingBounds.js';

export interface InstancedShardDrainParams {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  geometryKernel: 'exact' | 'retained';
  geometry: MeshData[] | null;
  appearanceSourceGeometry?: readonly MeshData[] | null;
  currentLevelY?: ReadonlyMap<number, number>;
  modelIdToIndex?: ReadonlyMap<string, number>;
  modelIdToOffset?: ReadonlyMap<string, number>;
  cameraFittedRef: MutableRefObject<boolean>;
  cameraSnapshotRef: Parameters<typeof fitInstanceOnlyBounds>[0]['cameraSnapshotRef'];
  geometryBoundsRef: MutableRefObject<Bounds>;
  finalBoundsRefittedRef: MutableRefObject<boolean>;
  lastFitPolicyKindRef: MutableRefObject<'compact' | 'linear' | null>;
  lastGeometryRef: MutableRefObject<MeshData[] | null>;
  /** Whether the load is still streaming: an exact load's shard-only fit is partial while it is, its completion fit once not. */
  isStreaming?: boolean;
}

export function useInstancedShardDrain(params: InstancedShardDrainParams): void {
  const latest = useRef(params);
  const schedule = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { latest.current = params; });
  const { isInitialized, gpuRecoveryEpoch, modelIdToIndex, modelIdToOffset } = params;
  // An owner the drain was waiting for may have just been published.
  useLayoutEffect(() => {
    if (hasPendingInstancedShards()) schedule.current?.();
  }, [modelIdToIndex, modelIdToOffset]);

  useEffect(() => (isInitialized ? subscribeDrain(latest, schedule) : undefined), [isInitialized, gpuRecoveryEpoch]);
}

/**
 * Drain now and on every enqueue until the returned stop. Module-level, not in the hook: the queue keeps its
 * listener until the next recovery, and a closure made in the hook shares that render's scope, so it kept
 * `params` alive (its `geometry`: the model loaded at the last device recovery, held across every reopen since).
 */
function subscribeDrain(latest: MutableRefObject<InstancedShardDrainParams>, schedule: MutableRefObject<(() => void) | null>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  const drain = () => {
    timer = undefined;
    const p = latest.current;
    const renderer = p.rendererRef.current;
    const device = renderer?.getGPUDevice();
    // No device (lost or not yet up): keep the shards queued. Recovery bumps
    // `gpuRecoveryEpoch`, which re-subscribes and drains again.
    if (!renderer || !device) return;
    const scene = renderer.getScene();
    const drained = new Set<string>();
    try {
      drainInstancedShards((shards, settle) => {
        const trace = activeLoadTrace(); // #6979: shards only arrive while a load streams
        const ownerless: string[] = [];
        const unreadable: string[] = [];
        const notUploaded: string[] = [];
        let uploaded = 0;
        let dropped = 0;
        const liveModels = useViewerStore.getState().models;
        for (const pending of shards) {
          const { modelId, bytes } = pending;
          // No maps at all is the single-model legacy wiring (index 0, offset 0).
          const modelIndex = p.modelIdToIndex ? p.modelIdToIndex.get(modelId) : 0;
          const idOffset = p.modelIdToOffset ? p.modelIdToOffset.get(modelId) : 0;
          if (modelIndex === undefined || idOffset === undefined) {
            if (liveModels.has(modelId)) settle(pending, 'waiting');
            else { ownerless.push(modelId); settle(pending, 'dropped'); }
            continue;
          }
          let shard: DecodedInstancedShard;
          try {
            shard = trace.span('instanced.decode', () => decodeInstancedShard(new Uint8Array(bytes)));
          } catch (err) {
            // The data itself is bad, so no retry or device recovery brings this part back.
            console.error('[useInstancedShardDrain] instanced shard could not be read:', err);
            unreadable.push(modelId);
            dropped++;
            settle(pending, 'dropped');
            continue;
          }
          // CRITICAL: never let a shard upload throw out of the drain.
          // addInstancedShard creates GPU buffers; on a degraded backend whose
          // device is being lost (e.g. CI's SwiftShader), createBuffer throws.
          // A failed shard is dropped, so the rest still draws. Its elements are in
          // no flat mesh, so the user is told that they are missing.
          let outcome: 'uploaded' | 'dropped' = 'dropped';
          try {
            applyFederationOffsetToShard(shard, idOffset);
            // The model's record may be newer than the last sync: its parts must arrive where it was aligned to (#14862).
            const frame = liveModels.get(modelId)?.instanceAlignment?.frame ?? null;
            drawInstancesAligned(scene, () => scene, modelIndex, liveModels.get(modelId));
            const placed = placeArrivingShard(modelId, shard, p.currentLevelY ?? new Map(), frame);
            trace.span('instanced.upload', () => scene.addInstancedShard(device, placed, modelIndex));
            noteInstancesLifted(modelId, collectInstanceLifts(shard, p.currentLevelY, frame));
            uploaded++;
            outcome = 'uploaded';
          } catch (err) {
            console.warn('[useInstancedShardDrain] instanced shard upload failed (device lost?), skipping:', err);
          }
          // Settled once its upload was attempted: a later throw cannot replay it.
          if (outcome === 'dropped') { dropped++; notUploaded.push(modelId); }
          settle(pending, outcome);
        }
        for (const { modelId } of shards) drained.add(modelId);
        noteDroppedInstancedShards('ownerless', ownerless.length, ownerless);
        noteDroppedInstancedShards('unreadable', unreadable.length, unreadable);
        for (const modelId of new Set([...unreadable, ...notUploaded])) tellPartMissing(modelId);
        if (uploaded === 0) { if (dropped > 0 || ownerless.length > 0) renderer.requestRender(); return; }
        if (instanceOnlyLoadPossible(p.geometryKernel, scene) && p.geometry?.length === 0 && !p.appearanceSourceGeometry?.length
          && scene.getInstancedModelIndices().length > 0) {
          // A shard-only arrival owns the load and fits now, as the first flat batch would. An exact
          // load under the global instance plan may still stream flat geometry: its first flat batch
          // keeps this camera, and completion refits the whole scene (finalize, or here when its
          // shards drain after the stream already ended).
          const completed = p.geometryKernel !== 'retained' && !p.isStreaming;
          fitInstanceOnlyBounds({ renderer, cameraFittedRef: p.cameraFittedRef, cameraSnapshotRef: p.cameraSnapshotRef,
            geometryBoundsRef: p.geometryBoundsRef, finalBoundsRefittedRef: p.finalBoundsRefittedRef,
            lastFitPolicyKindRef: p.lastFitPolicyKindRef, complete: completed, initialAtCompletion: completed });
          p.lastGeometryRef.current = p.geometry;
        }
        renderer.requestRender();
      });
      // Only now is a shard that still waits back in the queue, where this looks for it.
      for (const modelId of drained) remeshOversizedInstances(modelId);
      failures = 0;
    } catch (err) {
      // The queue restored every shard the drain had not settled. Retry a few
      // times with backoff; after that the next enqueue, owner change or
      // device recovery drains again.
      failures++;
      console.error('[useInstancedShardDrain] drain failed; unsettled shards stay queued:', err);
      if (failures <= 3 && hasPendingInstancedShards() && timer === undefined) timer = setTimeout(drain, 250 * 2 ** failures);
    }
  };
  const later = () => { if (timer === undefined) timer = setTimeout(drain, 0); };
  schedule.current = later;
  const unsubscribe = subscribeInstancedShards((event) => {
    if (event.kind === 'enqueued') later();
  });
  // Shards queued before the renderer was ready, or across a device recovery.
  drain();
  return () => {
    if (schedule.current === later) schedule.current = null;
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
  };
}
