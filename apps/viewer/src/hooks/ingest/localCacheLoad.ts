/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `loadFile` cache read: find a servable geometry-cache entry for this
 * source and adopt it, primary or federated. Moved out of `useIfcLoader.ts`
 * (module-size budget).
 *
 * Server is PRIMARY-ONLY; the cache serves both roles (a federated hit
 * registers through finalizeModel like a fresh federated parse).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { TessellationQuality } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { loadedModelData } from './modelDataWriters.js';
import { instancedShardModelRemoved, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { decideCacheHit, decideCacheLoadOutcome } from '../cacheTier.js';
import { getCached, deleteCached, type useIfcCache } from '../useIfcCache.js';
import { getViewerSchemaVersion } from './viewerModelIngest.js';
import { joinSceneOffset } from './cachedModelFrame.js';
import type { sharedRtcOffsetForAdd } from './pendingPrimarySession.js';
import type { ServedCacheHit } from './cacheRevalidation.js';
import type { EarlyGeometryScout } from './earlyScoutSlot.js';
import { LOAD_COMPLETE, watchLoadSupersession, type createModelLoadActivity } from '../modelLoadCanceller.js';
import type { LoadTarget } from '../useIfcLoader.js';
import type { LoadBranchContext } from './modelFinalize.js';
import { findServableCacheEntry } from '../../utils/compactGeometryLoad.js';
import { buildModelLoadedGeometryProps } from '../modelLoadedGeometryProps.js';
import { captureModelLoaded, snapshotFromGeometry } from '../../utils/loadTelemetry.js';
import { reportRenderStats } from '../../utils/renderStatsReport.js';
import { runAfterModelSettled } from '../../lib/perf/afterLoad.js';
import { compactSource } from '../../lib/source-compaction/source-compaction.js';
import { loadPhase } from '@/lib/file-opening-text';

type CacheOps = ReturnType<typeof useIfcCache>;

export interface LocalCacheLoadOptions extends Omit<LoadBranchContext, 'targetKind' | 'showLoadError' | 'updateModel' | 'setIfcDataStore'> {
  target: LoadTarget;
  buffer: ArrayBuffer | SharedArrayBuffer;
  /** Drops the load's own binding to the raw source once the restored store compacted it (#2183). */
  dropSourceBuffer(): void;
  /** Resolves to false when another tab may be clearing the file's stored copy: then it is not read (`holdStoredModel`). */
  copyHeld: Promise<boolean>;
  format: string;
  compactKey: boolean;
  cacheKeyFor(compactRecords: boolean): string;
  compactSizeForLoad: Parameters<typeof findServableCacheEntry>[3];
  cacheTier: string;
  loadTessellationTier: TessellationQuality | undefined;
  skipSmallCuts: boolean;
  isResourceRetryLoad: boolean;
  activity: ReturnType<typeof createModelLoadActivity>;
  earlyScout: EarlyGeometryScout | null;
  /** The offset the scene is drawn against, once known; null when the load was aborted first. */
  sceneOffset(): ReturnType<typeof sharedRtcOffsetForAdd>;
  /** The load's identity pass, read once the hit is served. */
  placementIdentity(): Promise<string | undefined>;
  loadFromCache: CacheOps['loadFromCache'];
  loadFederatedFromCache: CacheOps['loadFederatedFromCache'];
  revalidateServedCacheHit(hit: ServedCacheHit): unknown;
}

/** True when the cache ended this load (served, superseded or removed): the caller returns. False is a miss. */
export async function loadFromLocalCache(opts: LocalCacheLoadOptions): Promise<boolean> {
  const {
    file, target, modelId, buffer, format, compactKey, cacheKeyFor, compactSizeForLoad, cacheTier, loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
    isResourceRetryLoad, activity, earlyScout, fileSizeMB, totalStartTime, wasHidden, trace, isStale, settleLoadUi, setProgress, setGeometryResult,
    finalize: finalizeModel, loadFromCache, loadFederatedFromCache, revalidateServedCacheHit,
  } = opts;
  setProgress({ ...loadPhase('checkingCache'), percent: 5 });
  const lookupSupply = instancedShardSupplyToken(modelId); // before the lookups' awaits: a removal during them supersedes the load
  // Checked after the lookup and again before a miss leaves the loop: the model's removal since the lookup began (reads, a compact-code wait) supersedes the load. `loadFromCache`
  // checks its own token too; the federated read through `isStale`. A compact entry `loadFromCache` rejected (corrupt; deleted) after the source check
  // passed sends the lookup on to the f32 one behind it; a failed source check does not (the file changed: a legacy f32 entry would serve stale geometry).
  const removedSinceLookup = () => instancedShardModelRemoved(modelId, lookupSupply);
  const endedByRemoval = () => {
    if (!removedSinceLookup()) return false;
    if (!isStale()) { activity.cancelled = true; settleLoadUi(); }
    return true;
  };
  const copyHeld = await opts.copyHeld;
  if (endedByRemoval()) return true;
  if (!copyHeld) return false;
  for (let rejectedKey = '', loadRejected = false; ; loadRejected = false) {
    const { entry: cacheResult, key: servedKey } = await trace.span('cache.lookup', () => findServableCacheEntry(compactKey, cacheKeyFor, getCached, compactSizeForLoad, rejectedKey));
    if (endedByRemoval()) return true; // parse nothing
    if (cacheResult) { // never the rejected entry, even if its delete failed: the lookup counts it as absent
      // The O(1) spread key only KEYS the lookup — it can't see a
      // byte-length-preserving in-place edit between its sample windows —
      // so BOTH tiers gate on the mtime guard before serving (#4269): a
      // changed on-disk mtime → MISS (reparse). Mesh-only (no persisted
      // source; hydrates cached geometry against the FRESH buffer →
      // chimera risk) is strict: unvalidatable (no mtime AND no full
      // hash) → MISS. Source-persisting is softer: unknown mtime serves
      // (worst case stale-but-consistent; legacy entries lack the field).
      // A served hit with a stored full hash is revalidated after finalize;
      // a hash from before #7022 cannot be compared, so that entry misses.
      const { serve: mayServe, revalidateAgainst } = decideCacheHit({ sourceDecoupled: !cacheResult.sourceBuffer,
        storedMtime: cacheResult.lastModified, freshMtime: file.lastModified, fullSourceHash: cacheResult.fullSourceHash });

      if (!mayServe) {
        console.warn(`[useIfc] cache MISS (source changed / unvalidatable) — reparsing "${file.name}"`);
        await deleteCached(servedKey);
      } else {
        // Pass the freshly read file buffer as the source fallback: the
        // desktop cache doesn't persist a sourceBuffer, and without one the
        // restored store can't carry the lazy entity accessors.
        // Pass the same staleness check `loadFromServer` already takes (see its `isStale` param): `getCached`
        // above is an awaited IndexedDB read, so a second primary load can own the active slot by now.
        let federatedHitStore: IfcDataStore | null = null;
        earlyScout?.supersede(setGeometryResult);
        const supersededHit = { success: false, meshCount: 0, totalVertices: 0, totalTriangles: 0, superseded: true };
        const cacheLoadResult = target.kind === 'federated'
          ? await loadFederatedFromCache(cacheResult, servedKey, buffer, () => isStale() || removedSinceLookup(), trace, async (hit) => {
            const scene = await opts.sceneOffset();
            // Meshed again: this load ended (checked below), or the entry does not reach that far.
            if (!scene || isStale() || removedSinceLookup() || !joinSceneOffset(hit, scene.rtcOffset)) return false;
            scene.announceFrame(hit.geometry.coordinateInfo.wasmRtcOffset);
            federatedHitStore = hit.dataStore;
            await finalizeModel(hit.dataStore, hit.geometry, getViewerSchemaVersion(hit.dataStore), { loadState: 'complete', cacheState: 'hit',
              loadPath: 'cache', tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad }, hit.instancedShards);
          }).then((result) => (!result.success && removedSinceLookup() ? supersededHit : result))
          : await loadFromCache(cacheResult, file.name, modelId, servedKey, buffer, () => isStale(), trace);
        // `loadFromCache` returns the SAME `{ success: false }` for a
        // superseded load as for an ordinary miss, so branching on
        // `success` alone would send a superseded load on to a full
        // server/WASM reparse of the OLD file below — the very race the
        // `isStale` guards close, just later and far more expensive.
        // Re-check the session here (the predicate is already in scope) and
        // name the three outcomes explicitly.
        const cacheOutcome = decideCacheLoadOutcome({
          loadSucceeded: cacheLoadResult.success,
          isStale: isStale(), superseded: cacheLoadResult.superseded === true, // a removed model's adoption reparses nothing (r4655016554)
        });
        if (cacheOutcome === 'stale') {
          // A newer load owns the active slot: write nothing, parse
          // nothing. The newer load drives `setLoading`/progress itself; with none (model removed mid-adoption) settle ours.
          if (!isStale()) { activity.cancelled = true; settleLoadUi(); }
          return true;
        }
        if (cacheOutcome === 'serve') {
          const own = loadedModelData(modelId);
          if (target.kind === 'primary' && cacheLoadResult.meshCount === 0 && !own.geometryResult?.meshes.length) earlyScout?.clearProvisionalIfActive(setGeometryResult, 'instanced-only');
          if (target.kind === 'primary') await trace.span('load.finalize', () => finalizeModel(own.ifcDataStore, own.geometryResult, getViewerSchemaVersion(own.ifcDataStore), {
            loadState: 'complete', cacheState: 'hit',
            loadPath: 'cache', tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
          }));
          const servedGeometry = target.kind === 'primary' ? own.geometryResult : useViewerStore.getState().models.get(modelId)?.geometryResult ?? null;
          if (isStale()) return true;
          const cacheTotalMs = trace.finish({ journey: 'J2', loadPath: 'cache', cacheTier });
          console.log(`[useIfc] TOTAL LOAD TIME (from cache): ${cacheTotalMs.toFixed(0)}ms`);
          // Geometry attribution (#2388): diagnostics stay undefined on cache hits (no streaming complete event).
          captureModelLoaded({ format, file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'cache', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden(), ...buildModelLoadedGeometryProps({ diagnostics: undefined, tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad, isResourceRetry: isResourceRetryLoad }) }, snapshotFromGeometry(fileSizeMB, servedGeometry), trace);
          // Steady-state draw-call/GPU telemetry — same reporter as the
          // fresh path so warm (cache) loads are comparable (issue #1682).
          void reportRenderStats({
            fileName: file.name,
            fileSizeMB,
            isStale: () => isStale(),
          });
          trace.span('load.settleUi', () => settleLoadUi(LOAD_COMPLETE)); // #1570, as the fresh path (span: measurement)
          // #2183: compact the restored source, then drop this scope's binding to the raw file.
          const restoredStore = target.kind === 'federated' ? federatedHitStore : own.ifcDataStore;
          if (restoredStore) runAfterModelSettled({ job: 'source-compaction', modelId, store: restoredStore }, () => void compactSource(restoredStore.source).then((o) => { if (o === 'compacted') opts.dropSourceBuffer(); }));
          // Belt-and-suspenders for BOTH tiers (#4269): revalidate the
          // full-content hash (this load's identity pass) and, if the source
          // changed with its mtime preserved, purge + auto-reload.
          // Fire-and-forget so the instant hit above is never delayed.
          // Also without a stored hash: until a hash confirms them, these contents may be older than the file (#14860).
          void revalidateServedCacheHit({
            file,
            target,
            modelId,
            identity: opts.placementIdentity(),
            cacheKey: servedKey,
            expectedHash: revalidateAgainst,
            supersession: watchLoadSupersession('any'),
          });
          return true;
        }
        loadRejected = true; // passed the source check, then not adopted: the next servable entry may serve
      }
    }
    if (endedByRemoval()) return true; // removed while an unusable entry was read or deleted: no reparse (#14229)
    if (!loadRejected || servedKey !== cacheKeyFor(true)) break; // only a compact entry has one behind it
    rejectedKey = servedKey;
  }
  trace.milestone('cache.miss'); // Looked up, not served. Gap to geometry.pool includes server, init and source copy.
  return false;
}
