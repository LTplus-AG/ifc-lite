/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The finalize `loadFile`'s WASM geometry stream starts at `complete`, once
 * the data model (parsed in parallel) is ready: publish through
 * `finalizeModel`, then write the geometry cache (IndexedDB or OPFS) when the
 * load is cacheable. Moved out of `useIfcLoader.ts` (module-size budget);
 * behaviour is unchanged.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult, MeshData, TessellationQuality, Vec3 } from '@ifc-lite/geometry';
import { meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { type ViewerState, useViewerStore } from '@/store';
import { loadedModelData } from './modelDataWriters.js';
import { completeInstancedShardSupply } from '@/store/instancedShardQueue';
import { instancedShardsReadable } from '@/lib/instanced-shards-readable';
import { whenSceneSettled } from '@/lib/scene-settled';
import { classifyLoadError } from '../../lib/load-errors.js';
import { formatLoadError } from '../../lib/load-error-message.js';
import type { modelAppearanceAssets } from '../../lib/appearance/model-assets.js';
import { calculateMeshBounds, createCoordinateInfo } from '../../utils/localParsingUtils.js';
import { applyColorUpdatesToMeshes } from '../meshColorUpdates.js';
import type { useIfcCache } from '../useIfcCache.js';
import type { LoadTarget } from '../useIfcLoader.js';
import type { createModelLoadActivity } from '../modelLoadCanceller.js';
import type { ColdSceneCapture } from '../coldSceneCapture.js';
import type { CapturedScene } from '../sceneSnapshotWrite.js';
import type { createModelLoadCompletion } from './modelLoadCompletion.js';
import type { createStepScanOutcome } from './stepScanOutcome.js';
import type { LoadFailureReporter } from './loadFailureReport.js';
import { getMaxExpressId, getViewerSchemaVersion } from './viewerModelIngest.js';
import type { FinalizeModel, LiveLoadFacts } from './modelFinalize.js';
import { beyondInstanceReach } from './cachedModelFrame.js';
import type { GeometryStreamOutcome } from './geometryStreamLoop.js';
import type { StreamFacts } from './geometryStreamState.js';

export interface StreamedFinalizeContext {
  file: File;
  modelId: string;
  target: LoadTarget;
  trace: LoadTrace;
  isStale(): boolean;
  isCurrent(): boolean;
  /** `mine=…, current=…` for the stale-session log lines. */
  describeSession(): string;
  /** The load's session number, for the finalize log line. */
  session(): number;
  dataStorePromise: Promise<IfcDataStore | null>;
  scanOutcome: ReturnType<typeof createStepScanOutcome>;
  facts: Readonly<StreamFacts>;
  live: Pick<LiveLoadFacts, 'shardGeneration'>;
  /** Another model's offset this one was meshed against (`sharedRtcOffsetForAdd`), if any. */
  sharedRtcOffset: Vec3 | undefined;
  cachePlan: { tier: string; shouldCache: boolean };
  /** Resolves to false when this load has no lock on its file's stored copies (`holdStoredModel`): then it writes none. */
  copyHeld: Promise<boolean>;
  cacheKeyFor(compactRecords: boolean): string;
  saveToCache: ReturnType<typeof useIfcCache>['saveToCache'];
  /** The load's source buffer, read when the cache write runs. */
  sourceBuffer(): ArrayBuffer | SharedArrayBuffer;
  /** The load's identity pass, read when a cache write runs. */
  placementIdentity(): Promise<string | undefined>;
  sampledFingerprint: string;
  headBuf: ArrayBuffer;
  mergeLayers: boolean;
  loadTessellationTier: TessellationQuality | undefined;
  skipSmallCuts: boolean;
  opfsWriteEligible: boolean;
  opfsCapturedScene(): CapturedScene | null;
  coldCaptureMod: typeof import('../coldSceneCapture.js') | null;
  coldSceneCapture: ColdSceneCapture | null;
  /** Records the cache tier the load resolved to, for its final trace. */
  noteCacheTier(tier: string): void;
  finalize: FinalizeModel;
  compactSourceAfterLoad(store: IfcDataStore): void;
  updateModel: ViewerState['updateModel'];
  showLoadError: LoadFailureReporter;
  activity: ReturnType<typeof createModelLoadActivity>;
  modelCompletion: ReturnType<typeof createModelLoadCompletion> | undefined;
  appearanceLoad: ReturnType<typeof modelAppearanceAssets.begin> | undefined;
}

export function finalizeStreamedModel(ctx: StreamedFinalizeContext, outcome: GeometryStreamOutcome): Promise<void> {
  const {
    file, modelId, target, trace, isStale, isCurrent, describeSession, scanOutcome, cachePlan, cacheKeyFor, saveToCache, mergeLayers: mergeLayersAtLoad,
    loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad, opfsWriteEligible, coldCaptureMod, coldSceneCapture, finalize: finalizeModel,
    compactSourceAfterLoad, updateModel, showLoadError, activity, modelCompletion, appearanceLoad,
  } = ctx;
  const {
    allMeshes, allInstancedShards, allGpuParametricBlobs, allInstancedGeometryHashes, allInstancedGeometryAabbs, allInstancedGeometryVolumes,
    cumulativeColorUpdates, compactRecords,
  } = outcome.state;
  const finalizePromise = ctx.dataStorePromise.then(async dataStore => {
    // Guard: skip if user loaded a new file since this load started
    if (!dataStore || isStale()) {
      console.warn(`[useIfc] finalize ABORTED: stale session (${describeSession()}) — model will blank`);
      return;
    }
    console.log(`[useIfc] finalizing: session=${ctx.session()} meshes=${loadedModelData(modelId).geometryResult?.meshes?.length ?? 0} dataStore=${!!dataStore}`);

    // Neither cache format carries surface textures (#1781) or generated IFGP batches (#13182).
    // Incomplete loads must reprocess so their recovery notices are preserved (#4884, #8341, #14546).
    const { hasTexturedMeshes, finalCoordinateInfo, totalInstancedShardCount } = outcome.state;
    const { skippedHungElements, omittedTypeRecords } = ctx.facts;
    // @raw-entity-enumeration-ok cache-eligibility check on the freshly parsed source snapshot during loadWasmModel ingest; tests raw source IFCBLOBTEXTURE records before finalizeModel registers the model
    const hasUnpersistedBlobTextures = (dataStore.entityIndex?.byType?.get('IFCBLOBTEXTURE')?.length ?? 0) > 0;
    const skipsTextureCache = hasTexturedMeshes || hasUnpersistedBlobTextures;
    if (skipsTextureCache) console.log('[useIfc] Skipping cache write: model carries surface textures the cache format does not persist yet (#1781)');
    const cacheCoordinateInfo = finalCoordinateInfo;
    const boundedPrimary = target.kind === 'primary' && useViewerStore.getState().boundedGeometryMode;
    const cacheableGeometry = !skipsTextureCache && allGpuParametricBlobs.length === 0 && !boundedPrimary
      && !ctx.facts.unitRefused && !skippedHungElements && !omittedTypeRecords && !dataStore.scanWarnings?.length && !scanOutcome.droppedRecords() && !scanOutcome.refusedRecords() && allMeshes.length > 0 && !!cacheCoordinateInfo;
    const cacheable = cachePlan.shouldCache && cacheableGeometry;
    const writeCache = (meshes: MeshData[]) => cacheCoordinateInfo && trace.span('cache.write', () => saveToCache(cacheKeyFor(compactRecords.produced()), dataStore, {
      meshes, coordinateInfo: cacheCoordinateInfo,
      // A compact mesh is stored as its records (cache v29): counted from its row, never decoded.
      totalVertices: meshes.reduce((sum, m) => sum + meshVertexCount(m), 0),
      totalTriangles: meshes.reduce((sum, m) => sum + meshTriangleCount(m), 0),
      // Persist the GPU-instancing shards too, else a cache reload would
      // restore the flat meshes only and drop all instanced occurrences.
      ...(allInstancedShards.length > 0 ? { instancedShards: allInstancedShards } : {}),
    }, ctx.sourceBuffer(), file.name, {
      // mtime guard plus the load's identity as the full-content
      // validation hash (#7022: no second pass in the write).
      lastModified: file.lastModified, fullSourceHash: ctx.placementIdentity(), ownFrame: !ctx.sharedRtcOffset,
    }));
    // A load with a part that cannot be read is not stored: the next open would miss it again. Asked of the bytes the
    // write would store, not of the drain: a model removed or reset first may never have had its parts decoded.
    const partsReadable = () => instancedShardsReadable(allInstancedShards);
    // Far from another model's offset the instanced positions are too coarse to serve the model alone (#14592).
    // It decodes every part, so only after `partsReadable`: it throws on one that cannot be read.
    const withinReach = () => !ctx.sharedRtcOffset || !beyondInstanceReach(allInstancedShards);
    if (target.kind === 'federated') {
      // Build the model's geometryResult from the accumulated meshes —
      // federated never streamed into the active slot — and hand it to
      // finalizeModel, which aligns, offsets ids, builds the spatial
      // index, and registers the model via addModel. allMeshes stays
      // alive as the model's geometryResult.meshes, so it is NOT cleared.
      applyColorUpdatesToMeshes(allMeshes, cumulativeColorUpdates);
      // finalizeModel re-homes ids on the mesh objects in place; the cache keeps raw ids.
      const cacheMeshes = cacheable ? allMeshes.map((m) => ({ ...m })) : null;
      const federatedGeometry: GeometryResult = {
        meshes: allMeshes,
        totalVertices: allMeshes.reduce((sum, m) => sum + m.positions.length / 3, 0),
        totalTriangles: allMeshes.reduce((sum, m) => sum + m.indices.length / 3, 0),
        coordinateInfo: finalCoordinateInfo ?? createCoordinateInfo(calculateMeshBounds(allMeshes).bounds),
        // Populated for federated too now that instancing runs for both
        // target kinds (#1912); empty only for older wasm / models with
        // no instanced-only entities. (#924 compare parity)
        ...(allInstancedGeometryHashes.size > 0
          ? { instancedGeometryHashes: allInstancedGeometryHashes }
          : {}),
        ...(allInstancedGeometryAabbs.size > 0
          ? { instancedGeometryAabbs: allInstancedGeometryAabbs }
          : {}),
        ...(allInstancedGeometryVolumes.size > 0
          ? { instancedGeometryVolumes: allInstancedGeometryVolumes }
          : {}),
      };
      await trace.span('load.finalize', () => finalizeModel(dataStore, federatedGeometry, getViewerSchemaVersion(dataStore), {
        loadState: 'complete', loadPath: 'wasm', tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
      }, allInstancedShards, allGpuParametricBlobs));
      // Background, like the primary write; compaction waits so the write keeps the raw length.
      if (cacheMeshes && !isStale()) void whenSceneSettled(isCurrent).then(async (settled) => settled && await ctx.copyHeld && partsReadable() && withinReach() ? writeCache(cacheMeshes) : undefined).finally(() => compactSourceAfterLoad(dataStore));
      else compactSourceAfterLoad(dataStore);
      return;
    }

    completeInstancedShardSupply(modelId, totalInstancedShardCount, ctx.live.shardGeneration); // every streamed shard is queued
    const opfsCacheable = opfsWriteEligible && cacheableGeometry;
    const setCacheTier = (tier: string) => { ctx.noteCacheTier(tier); trace.setAttrs({ cacheTier: tier }); };
    ctx.noteCacheTier(opfsCacheable ? 'opfs' : cacheable ? cachePlan.tier : 'none');
    try {
      await trace.span('load.finalize', () => finalizeModel(dataStore, loadedModelData(modelId).geometryResult, getViewerSchemaVersion(dataStore), {
        loadState: 'complete',
        cacheState: (opfsCacheable || cacheable) ? 'writing' : 'none', loadPath: 'wasm', tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
      }, allInstancedShards));
      if (isStale()) return; // finalize awaited the identity pass (#7022)

      if ((opfsCacheable || cacheable) && await whenSceneSettled(isCurrent) && await ctx.copyHeld && partsReadable()) {
        applyColorUpdatesToMeshes(allMeshes, cumulativeColorUpdates);
        let opfsWritten = false;
        const opfsCapturedScene = ctx.opfsCapturedScene();
        if (opfsCacheable && opfsCapturedScene && coldCaptureMod) {
          const tv = allMeshes.reduce((s, m) => s + meshVertexCount(m), 0), tt = allMeshes.reduce((s, m) => s + meshTriangleCount(m), 0);
          opfsWritten = (await coldCaptureMod.writeOpfsCapturedScene({ captured: opfsCapturedScene, cacheKey: cacheKeyFor(compactRecords.produced()), sampledFingerprint: ctx.sampledFingerprint, file, headBuf: ctx.headBuf, modelId, dataStore, allMeshes, totalVertices: tv, totalTriangles: tt, coordinateInfo: cacheCoordinateInfo, maxExpressId: getMaxExpressId(dataStore, allMeshes, undefined, allInstancedGeometryAabbs), instancedShards: allInstancedShards, instancedEvidence: { instancedGeometryHashes: allInstancedGeometryHashes, instancedGeometryAabbs: allInstancedGeometryAabbs, instancedGeometryVolumes: allInstancedGeometryVolumes }, placementIdentity: ctx.placementIdentity(), mergeLayers: mergeLayersAtLoad, skipSmallCuts: skipSmallCutsAtLoad, tessellationTier: loadTessellationTier, compact: compactRecords.produced(), isStale, trace })) === 'written';
        }
        if (!opfsWritten && cacheable && !isStale()) {
          const idbEntry = (await writeCache(allMeshes)) || null;
          coldSceneCapture?.entryWritten(idbEntry, { allowLegacyFallback: true });
          setCacheTier(idbEntry ? cachePlan.tier : 'none');
        } else {
          setCacheTier(opfsWritten ? 'opfs' : 'none');
        }
      } else setCacheTier('none');
    } finally {
      const model = useViewerStore.getState().models.get(modelId);
      if (model?.ifcDataStore === dataStore && model.cacheState === 'writing') {
        updateModel(modelId, { cacheState: 'none' });
      }
    }

    compactSourceAfterLoad(dataStore);
    // Release closure references; geometryResult owns the rendered meshes.
    setTimeout(() => {
      allMeshes.length = 0;
      cumulativeColorUpdates.clear();
    }, 5000);
  }).catch(err => {
    // A superseded load's finalize failure is not this user's
    // problem anymore: the old primary model record was cleared by
    // the new load (updateModel would no-op) and a stale federated
    // toast would misattribute an error to the CURRENT load.
    if (isStale()) {
      console.warn('[useIfc] finalize error ignored - superseded load (stale session):', err);
      return;
    }
    // Data model parsing failed; no query index or cache can be built.
    console.warn('[useIfc] Skipping spatial index/cache - data model unavailable:', err);
    const message = formatLoadError(err, file.name, 'geometry_processing');
    // Content the parser refused (a STEP file with no entity) left nothing to show: say why on the card.
    const refused = outcome.contentRefused = classifyLoadError(err, 'geometry_processing') === 'invalid_input';
    if (target.kind === 'federated') {
      // No placeholder model exists for a federated add (it is only
      // registered on success via finalizeModel→addModel), so
      // updateModel would no-op and addModel returns null. Keep
      // the same retryable load error used by every other path.
      showLoadError(message, refused ? 'invalid_input' : 'geometry_processing');
    } else {
      updateModel(modelId, { loadState: 'error', loadError: message });
      if (refused) showLoadError(message, 'invalid_input'); else activity.error = message;
    }
  }).finally(() => { coldSceneCapture?.entryWritten(null); modelCompletion?.settleModel(); }); // null: no-op after a committed write
  if (target.kind === 'federated') void appearanceLoad?.finishAfter(finalizePromise, () => useViewerStore.getState().models.get(modelId));
  return finalizePromise;
}
