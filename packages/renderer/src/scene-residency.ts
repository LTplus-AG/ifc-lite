/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { copyMeshShell, materializeCompactMeshes } from '@ifc-lite/geometry/compact';
import { BATCH_CONSTANTS } from './constants.js';
import { hashGeometry } from './mesh-geometry-hash.js';
import type { RenderPipeline } from './pipeline.js';
import { residentBatchBytes } from './render-stats.js';
import { selectEvictions, type ColdGeometryProvider, type ResidencyShell } from './residency.js';
import { LATTICE_KEY_SUFFIX } from './scene-bucket-routing.js';
import { repartitionHydratedRecoveryBucket } from './scene-device-recovery.js';
import { destroyGpuResources } from './scene-geometry.js';
import type { SceneResidencyLayer } from './scene-residency-layer.js';

// The cold tier is prepared only for scenes with a persisted geometry provider.
let coldResidency: typeof import('./scene-cold-residency.js') | undefined;
let loadingColdResidency: Promise<void> | undefined;
function prepareColdResidency(): Promise<void> {
  return loadingColdResidency ??= import('./scene-cold-residency.js').then((module) => { coldResidency = module; })
    .catch((error) => {
      loadingColdResidency = undefined;
      console.warn('[Scene] cold residency could not be loaded:', error);
    });
}
const coldResidencyDeps = {
  selectEvictions, hashGeometry, copyMeshShell: (mesh: MeshData) => materializeCompactMeshes([copyMeshShell(mesh)])[0], repartitionHydratedRecoveryBucket, // a cache v29 compact member is f32 again
  latticeSuffix: LATTICE_KEY_SUFFIX, vertexBytes: BATCH_CONSTANTS.BYTES_PER_VERTEX,
};

export interface SceneResidencyBridge {
  getResidencyOverBudgetWarned(scene: SceneResidencyLayer): boolean;
  setResidencyOverBudgetWarned(scene: SceneResidencyLayer, value: boolean): void;
  getColdProvider(scene: SceneResidencyLayer): ColdGeometryProvider | null;
  setColdProvider(scene: SceneResidencyLayer, provider: ColdGeometryProvider | null): void;
  getHostBudgetBytes(scene: SceneResidencyLayer): number | null;
  setHostBudgetBytes(scene: SceneResidencyLayer, bytes: number | null): void;
  decrementHostEnforceCountdown(scene: SceneResidencyLayer): number;
  resetHostEnforceCountdown(scene: SceneResidencyLayer, frames: number): void;
  coldRestoresInFlight(scene: SceneResidencyLayer): Map<string, Promise<void>>;
  hostBudgetWarning(scene: SceneResidencyLayer): { emitted: boolean };
  enforceHostBudget(scene: SceneResidencyLayer): void;
}

/** Set (or clear) the GPU residency budget in bytes. */
export function setGpuResidencyBudgetIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge, bytes: number | null): void {
  if (bytes !== null && !(Number.isFinite(bytes) && bytes > 0)) {
    console.warn('[Scene] ignoring invalid GPU residency budget:', bytes);
    return;
  }
  scene.gpuBudgetBytes = bytes;
  bridge.setResidencyOverBudgetWarned(scene, false);
}

/** Rebuild evicted batches from bucket CPU meshData within `budgetMs`. */
export function processResidencyRestoresIn(
  scene: SceneResidencyLayer,
  bridge: SceneResidencyBridge,
  device: GPUDevice,
  pipeline: RenderPipeline,
  budgetMs: number = 6,
): number {
  if (scene.residencyRestoreQueue.size === 0) return 0;
  const start = performance.now();
  let restored = 0;
  for (const key of scene.residencyRestoreQueue) {
    scene.residencyRestoreQueue.delete(key);
    const bucket = scene.buckets.get(key);
    const old = bucket?.batchedMesh;
    // Only restore a still-evicted bucket batch — a recolour/finalize may
    // have rebuilt (or emptied) it in the meantime.
    if (!bucket || !old || old.gpuResident !== false) {
      scene.subsetResidency.warmOnly.delete(key);
      continue;
    }
    // Cold bucket: geometry is on disk — kick off the async provider fetch
    // (it re-queues the key as warm when the meshes land).
    if (bucket.meshData.length === 0) {
      if (scene.coldBuckets.has(key)) startColdRestoreIn(scene, bridge, key);
      continue;
    }
    if (scene.subsetResidency.warmOnly.delete(key)) {
      restored++;
      continue; // warm again, only a subset wanted it: no parent rebuild
    }
    scene.subsetResidency.rebuildEvicted(bucket, old, device, pipeline);
    restored++;
    if (performance.now() - start >= budgetMs) break;
  }
  return restored;
}

/** Wire (or clear) the cold-storage provider and load cold-residency helpers on demand. */
export function setColdGeometryProviderIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge, provider: ColdGeometryProvider | null): void {
  bridge.setColdProvider(scene, provider);
  if (provider && !coldResidency) {
    void prepareColdResidency().then(() => {
      if (bridge.getColdProvider(scene) === provider) bridge.enforceHostBudget(scene);
    }).catch((error) => console.warn('[Scene] cold residency could not enforce the host budget:', error));
  }
}

/** Set (or clear) the host CPU budget in bytes for bucket geometry. */
export function setHostResidencyBudgetIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge, bytes: number | null): void {
  if (bytes !== null && !(Number.isFinite(bytes) && bytes > 0)) {
    console.warn('[Scene] ignoring invalid host residency budget:', bytes);
    return;
  }
  bridge.setHostBudgetBytes(scene, bytes);
  bridge.hostBudgetWarning(scene).emitted = false;
}

/**
 * Demote warm buckets (GPU-evicted, CPU kept) to cold (shell only) until
 * bucket CPU bytes fit the host budget. Same LRU policy as the GPU tier.
 * Eligibility is strict: pristine, non-overflow ("#N" sub-buckets are
 * excluded — their piece membership cannot be re-derived unambiguously),
 * GPU-evicted, provider present. Cold eviction removes the bucket's meshes
 * from meshDataMap/meshDataBucket too — that is what actually frees the
 * typed arrays.
 */
export function enforceHostBudgetIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge): void {
  const budget = bridge.getHostBudgetBytes(scene);
  if (budget === null || !bridge.getColdProvider(scene)) return;
  if (scene.geometryReleased || scene.ephemeralStreamingMode) return;
  if (scene.streamingFragments.length > 0 || scene.finalizeInProgress) return; // see enforceGpuBudget
  coldResidency?.evictColdBuckets(scene, budget, bridge.hostBudgetWarning(scene), coldResidencyDeps);
}

/** Restore every cold bucket to warm before the cold provider goes away. */
export async function drainColdTierIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge): Promise<void> {
  if (bridge.getColdProvider(scene) && !coldResidency) await prepareColdResidency();
  if (scene.coldBuckets.size === 0) return;
  for (const key of Array.from(scene.coldBuckets)) {
    startColdRestoreIn(scene, bridge, key);
  }
  await Promise.all(Array.from(bridge.coldRestoresInFlight(scene).values()));
}

/**
 * Detach the replaced model's cold-storage source and forget its in-flight
 * restores while preserving user-configured GPU and host residency budgets (#16138).
 */
export function detachColdStorageForReplaceIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge): void {
  bridge.setColdProvider(scene, null);
  bridge.coldRestoresInFlight(scene).clear();
  bridge.setResidencyOverBudgetWarned(scene, false);
  bridge.hostBudgetWarning(scene).emitted = false;
  bridge.resetHostEnforceCountdown(scene, 0);
}

/** Kick off the async disk restore for a cold bucket the draw loop wants.
 *  On completion the bucket is warm again and re-queued for GPU rebuild. */
function startColdRestoreIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge, key: string): void {
  if (scene.geometryReleased || scene.ephemeralStreamingMode) return;
  const inFlight = bridge.coldRestoresInFlight(scene);
  if (inFlight.has(key)) return;
  const bucket = scene.buckets.get(key);
  const shell = bucket?.batchedMesh;
  const provider = bridge.getColdProvider(scene);
  if (!bucket || !shell || !shell.bounds || !provider) return;

  const sourceBounds = scene.modelTranslations.sourceDrawableBounds(shell)!;
  const residency = coldResidency;
  if (!residency) return;
  const promise = provider.loadMeshesInBounds(sourceBounds.min, sourceBounds.max)
    .then((meshes) => {
      if (bridge.getColdProvider(scene) !== provider) return;
      residency.restoreColdBucket(scene, key, bucket, shell, meshes, coldResidencyDeps);
    })
    .catch((err) => {
      if (bridge.getColdProvider(scene) !== provider) return;
      console.warn('[Scene] cold restore failed (bucket stays cold, will retry on demand):', err);
    })
    .finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });
  inFlight.set(key, promise);
}

/** Evict least-recently-drawn bucket GPU buffers until resident bytes fit `gpuBudgetBytes`. */
export function enforceGpuBudgetIn(scene: SceneResidencyLayer, bridge: SceneResidencyBridge): void {
  // Host (CPU) tier rides the same post-submit hook on a slow cadence —
  // warm->cold demotion is not latency-sensitive and the CPU-bytes walk is
  // O(total meshes).
  if (bridge.getHostBudgetBytes(scene) !== null && bridge.decrementHostEnforceCountdown(scene) <= 0) {
    bridge.resetHostEnforceCountdown(scene, 120);
    bridge.enforceHostBudget(scene);
  }

  const budget = scene.gpuBudgetBytes;
  if (budget === null) return;
  if (scene.geometryReleased || scene.ephemeralStreamingMode) return;
  scene.subsetResidency.sweep();
  // Start once the scene is stable: not while streaming, nor in a sliced finalize, whose unpublished
  // batches look never-drawn and whose old fragments still cut subsets from meshDataMap (#9254).
  if (scene.streamingFragments.length > 0 || scene.finalizeInProgress) return;

  // Sizes only first: this runs after every frame, and under budget (the
  // common case) the eviction bookkeeping below, whose ownership scan is
  // O(meshes) per undrawn bucket, is never needed.
  let residentBytes = 0;
  for (const bucket of scene.buckets.values()) {
    const b = bucket.batchedMesh;
    if (b && b.gpuResident !== false) residentBytes += residentBatchBytes(b);
  }
  if (residentBytes <= budget) return;

  const shells: ResidencyShell[] = [];
  for (const bucket of scene.buckets.values()) {
    const b = bucket.batchedMesh;
    if (!b || b.gpuResident === false) continue;
    const bytes = residentBatchBytes(b);
    const lastDrawn = scene.lastDrawnFrame.get(b.id) ?? -1;
    if (lastDrawn === scene.residencyFrame) continue;      // drawn this frame: not evictable
    if (bucket.meshData.length === 0) continue;           // no rebuild source: keep resident
    if (bucket.meshData.some((part) => scene.appearanceController?.owns(part.expressId))) continue;
    shells.push({ key: bucket.key, bytes, lastDrawnFrame: lastDrawn });
  }

  const evictKeys = selectEvictions(shells, residentBytes, budget, scene.residencyFrame);
  let evictedBytes = 0;
  for (const key of evictKeys) {
    const bucket = scene.buckets.get(key);
    const batch = bucket?.batchedMesh;
    if (!bucket || !batch || batch.gpuResident === false) continue;
    destroyGpuResources(batch);
    batch.gpuResident = false;
    evictedBytes += residentBatchBytes(batch);
    scene.subsetResidency.noteEvicted(batch);
  }

  if (residentBytes - evictedBytes > budget && !bridge.getResidencyOverBudgetWarned(scene)) {
    bridge.setResidencyOverBudgetWarned(scene, true);
    console.warn(
      `[Scene] GPU residency budget ${(budget / 1048576).toFixed(0)}MB exceeded by the ` +
      `recently-drawn set (${((residentBytes - evictedBytes) / 1048576).toFixed(0)}MB resident) — ` +
      `nothing old enough to evict. Rendering is unaffected.`
    );
  }
}
