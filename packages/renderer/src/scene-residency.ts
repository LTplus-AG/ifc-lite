/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ModelTranslations } from './model-translation.js';
import type { RenderPipeline } from './pipeline.js';
import { residentBatchBytes } from './render-stats.js';
import { selectEvictions, type BatchUseFrames, type ColdGeometryProvider, type ResidencyShell } from './residency.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { ColdResidencyHost } from './scene-cold-residency.js';
import { destroyGpuResources } from './scene-geometry.js';
import type { SubsetParentResidency } from './scene-subset-residency.js';
import type { BatchedMesh } from './types.js';

type ColdResidencyModule = typeof import('./scene-cold-residency.js');
type ColdResidencyDeps = Parameters<ColdResidencyModule['evictColdBuckets']>[3];

export interface SceneResidencyHost {
  gpuBudgetBytes: number | null;
  residencyFrame: number;
  residencyOverBudgetWarned: boolean;
  coldProvider: ColdGeometryProvider | null;
  hostBudgetBytes: number | null;
  hostEnforceCountdown: number;
  readonly lastDrawnFrame: BatchUseFrames;
  readonly buckets: Map<string, PrecisionBucket>;
  readonly coldBuckets: Set<string>;
  readonly dirtyBuckets: Set<string>;
  readonly residencyRestoreQueue: Set<string>;
  readonly subsetResidency: Pick<SubsetParentResidency, 'warmOnly' | 'rebuildEvicted' | 'sweep' | 'noteEvicted'>;
  readonly coldRestoresInFlight: Map<string, Promise<void>>;
  readonly hostBudgetWarning: { emitted: boolean };
  readonly geometryReleased: boolean;
  readonly ephemeralStreamingMode: boolean;
  readonly streamingFragments: BatchedMesh[];
  readonly finalizeInProgress: boolean;
  readonly appearanceController?: { owns(expressId: number): boolean };
  readonly modelTranslations: Pick<ModelTranslations, 'sourceDrawableBounds'>;
  readonly coldHost: ColdResidencyHost;
  readonly coldResidencyDeps: ColdResidencyDeps;
  getColdResidency(): ColdResidencyModule | undefined;
  prepareColdResidency(): Promise<void>;
  enforceHostBudget(): void;
}

/** Set (or clear) the GPU residency budget in bytes. */
export function setGpuResidencyBudgetIn(host: SceneResidencyHost, bytes: number | null): void {
  if (bytes !== null && !(Number.isFinite(bytes) && bytes > 0)) {
    console.warn('[Scene] ignoring invalid GPU residency budget:', bytes);
    return;
  }
  host.gpuBudgetBytes = bytes;
  host.residencyOverBudgetWarned = false;
}

/** Advance the rendered-frame counter used for LRU residency age. */
export function beginResidencyFrameIn(host: Pick<SceneResidencyHost, 'residencyFrame'>): void {
  host.residencyFrame++;
}

/** Record that `batch` drew from its own buffers this frame. */
export function recordBatchDrawnIn(
  host: Pick<SceneResidencyHost, 'gpuBudgetBytes' | 'lastDrawnFrame' | 'residencyFrame'>,
  batch: BatchedMesh,
): void {
  if (host.gpuBudgetBytes === null) return;
  host.lastDrawnFrame.set(batch.id, host.residencyFrame);
}

/** Queue an evicted warm or cold bucket for time-sliced GPU restore. */
export function requestBatchResidencyIn(
  host: Pick<SceneResidencyHost, 'buckets' | 'coldBuckets' | 'residencyRestoreQueue' | 'subsetResidency'>,
  batch: BatchedMesh,
): void {
  const bucket = host.buckets.get(batch.colorKey);
  if (!bucket || bucket.batchedMesh !== batch) return;
  if (bucket.meshData.length > 0 || host.coldBuckets.has(bucket.key)) {
    host.residencyRestoreQueue.add(bucket.key);
    host.subsetResidency.warmOnly.delete(bucket.key);
  }
}

export function hasResidencyRestoreWorkIn(host: Pick<SceneResidencyHost, 'residencyRestoreQueue'>): boolean {
  return host.residencyRestoreQueue.size > 0;
}

/** Rebuild evicted batches from bucket CPU meshData within `budgetMs`. */
export function processResidencyRestoresIn(
  host: SceneResidencyHost,
  device: GPUDevice,
  pipeline: RenderPipeline,
  budgetMs: number = 6,
): number {
  if (host.residencyRestoreQueue.size === 0) return 0;
  const start = performance.now();
  let restored = 0;
  for (const key of host.residencyRestoreQueue) {
    host.residencyRestoreQueue.delete(key);
    const bucket = host.buckets.get(key);
    const old = bucket?.batchedMesh;
    if (!bucket || !old || old.gpuResident !== false) {
      host.subsetResidency.warmOnly.delete(key);
      continue;
    }
    if (bucket.meshData.length === 0) {
      if (host.coldBuckets.has(key)) startColdRestoreIn(host, key);
      continue;
    }
    if (host.subsetResidency.warmOnly.delete(key)) {
      restored++;
      continue;
    }
    host.subsetResidency.rebuildEvicted(bucket, old, device, pipeline);
    restored++;
    if (performance.now() - start >= budgetMs) break;
  }
  return restored;
}

/** Wire (or clear) the cold-storage provider and load cold-residency helpers on demand. */
export function setColdGeometryProviderIn(host: SceneResidencyHost, provider: ColdGeometryProvider | null): void {
  host.coldProvider = provider;
  if (provider && !host.getColdResidency()) {
    void host.prepareColdResidency().then(() => {
      if (host.coldProvider === provider) host.enforceHostBudget();
    }).catch((error) => console.warn('[Scene] cold residency could not enforce the host budget:', error));
  }
}

/** Set (or clear) the host CPU budget in bytes for bucket geometry. */
export function setHostResidencyBudgetIn(host: SceneResidencyHost, bytes: number | null): void {
  if (bytes !== null && !(Number.isFinite(bytes) && bytes > 0)) {
    console.warn('[Scene] ignoring invalid host residency budget:', bytes);
    return;
  }
  host.hostBudgetBytes = bytes;
  host.hostBudgetWarning.emitted = false;
}

/** Mark a bucket diverged from disk so it is never cold-evicted. */
export function markBucketDirtyIn(host: Pick<SceneResidencyHost, 'dirtyBuckets'>, key: string): void {
  host.dirtyBuckets.add(key);
}

/** Demote eligible warm buckets to cold shells until CPU bytes fit `hostBudgetBytes`. */
export function enforceHostBudgetIn(host: SceneResidencyHost): void {
  const budget = host.hostBudgetBytes;
  if (budget === null || !host.coldProvider) return;
  if (host.geometryReleased || host.ephemeralStreamingMode) return;
  if (host.streamingFragments.length > 0 || host.finalizeInProgress) return;
  host.getColdResidency()?.evictColdBuckets(host.coldHost, budget, host.hostBudgetWarning, host.coldResidencyDeps);
}

/** Restore every cold bucket to warm before the cold provider goes away. */
export async function drainColdTierIn(host: SceneResidencyHost): Promise<void> {
  if (host.coldProvider && !host.getColdResidency()) await host.prepareColdResidency();
  if (host.coldBuckets.size === 0) return;
  for (const key of Array.from(host.coldBuckets)) {
    startColdRestoreIn(host, key);
  }
  await Promise.all(Array.from(host.coldRestoresInFlight.values()));
}

/** Kick off the async disk restore for one cold bucket. */
function startColdRestoreIn(host: SceneResidencyHost, key: string): void {
  if (host.geometryReleased || host.ephemeralStreamingMode) return;
  if (host.coldRestoresInFlight.has(key)) return;
  const bucket = host.buckets.get(key);
  const shell = bucket?.batchedMesh;
  const provider = host.coldProvider;
  if (!bucket || !shell || !shell.bounds || !provider) return;

  const sourceBounds = host.modelTranslations.sourceDrawableBounds(shell)!;
  const residency = host.getColdResidency();
  if (!residency) return;
  const promise = provider.loadMeshesInBounds(sourceBounds.min, sourceBounds.max)
    .then((meshes) => residency.restoreColdBucket(host.coldHost, key, bucket, shell, meshes, host.coldResidencyDeps))
    .catch((err) => {
      console.warn('[Scene] cold restore failed (bucket stays cold, will retry on demand):', err);
    })
    .finally(() => {
      host.coldRestoresInFlight.delete(key);
    });
  host.coldRestoresInFlight.set(key, promise);
}

/** Evict least-recently-drawn bucket GPU buffers until resident bytes fit `gpuBudgetBytes`. */
export function enforceGpuBudgetIn(host: SceneResidencyHost): void {
  if (host.hostBudgetBytes !== null && --host.hostEnforceCountdown <= 0) {
    host.hostEnforceCountdown = 120;
    host.enforceHostBudget();
  }

  const budget = host.gpuBudgetBytes;
  if (budget === null) return;
  if (host.geometryReleased || host.ephemeralStreamingMode) return;
  host.subsetResidency.sweep();
  if (host.streamingFragments.length > 0 || host.finalizeInProgress) return;

  let residentBytes = 0;
  for (const bucket of host.buckets.values()) {
    const b = bucket.batchedMesh;
    if (b && b.gpuResident !== false) residentBytes += residentBatchBytes(b);
  }
  if (residentBytes <= budget) return;

  const shells: ResidencyShell[] = [];
  for (const bucket of host.buckets.values()) {
    const b = bucket.batchedMesh;
    if (!b || b.gpuResident === false) continue;
    const bytes = residentBatchBytes(b);
    const lastDrawn = host.lastDrawnFrame.get(b.id) ?? -1;
    if (lastDrawn === host.residencyFrame) continue;
    if (bucket.meshData.length === 0) continue;
    if (bucket.meshData.some((part) => host.appearanceController?.owns(part.expressId))) continue;
    shells.push({ key: bucket.key, bytes, lastDrawnFrame: lastDrawn });
  }

  const evictKeys = selectEvictions(shells, residentBytes, budget, host.residencyFrame);
  let evictedBytes = 0;
  for (const key of evictKeys) {
    const bucket = host.buckets.get(key);
    const batch = bucket?.batchedMesh;
    if (!bucket || !batch || batch.gpuResident === false) continue;
    destroyGpuResources(batch);
    batch.gpuResident = false;
    evictedBytes += residentBatchBytes(batch);
    host.subsetResidency.noteEvicted(batch);
  }

  if (residentBytes - evictedBytes > budget && !host.residencyOverBudgetWarned) {
    host.residencyOverBudgetWarned = true;
    console.warn(
      `[Scene] GPU residency budget ${(budget / 1048576).toFixed(0)}MB exceeded by the ` +
      `recently-drawn set (${((residentBytes - evictedBytes) / 1048576).toFixed(0)}MB resident) — ` +
      `nothing old enough to evict. Rendering is unaffected.`
    );
  }
}
