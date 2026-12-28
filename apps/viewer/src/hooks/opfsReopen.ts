/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * OPFS instant reopen for primary local IFC loads. A warm hit reads the snapshot
 * in parallel with the header check and skips the full source read and WASM parse.
 * It restores the GPU scene and cached metadata, with full SHA-256 confirmation
 * deferred. Replacements share preflight with the normal load.
 */

import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { yieldToTask } from '@ifc-lite/data';
import { sceneSnapshotPolicyCompatible } from '@ifc-lite/renderer/core';
import { detectFormat, type IfcDataStore } from '@ifc-lite/parser';
import { importOptionalChunk } from '../lib/chunk-version-skew.js';
import { headIsZip } from './ingest/sourceBuffers.js';
import { buildModelLoadedGeometryProps } from './modelLoadedGeometryProps.js';
import { useViewerStore } from '../store/index.js';
import { instancedShardRevision, noteInstancedShardsWithdrawn } from '../store/instancedShardModels.js';
import { forgetStoredOccurrences, instancedShardModelRemoved, instancedShardSupplyToken } from '../store/instancedShardQueue.js';
import {
  clearDirectSnapshotOwner, fitCameraToSnapshot,
  registerDirectSnapshotOwner, type SnapshotCameraFit,
} from '../components/viewer/sceneSnapshotOwnership.js';
import { clearSnapshotTypeIndex, installSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { storedSceneDrawn } from '../lib/geometry-backing/stored-scene-read.js';
import { publishMetadataAtMark } from '../lib/geometry-restore-gate.js';
import { recordFirstVisible } from '../lib/perf/loadTrace.js';
import { runAfterModelSettled } from '../lib/perf/afterLoad.js';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { captureModelLoaded, snapshotFromGeometry } from '../utils/loadTelemetry.js';
import { reportRenderStats } from '../utils/renderStatsReport.js';
import { isQuantizedEnabled } from '../utils/quantizedConfig.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from './geometryCacheKey.js';
import { compactGeometryExpected } from '../utils/compactGeometryLoad.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { checkCacheSource } from './cacheTier.js';
import { holdStoredModel } from './ingest/storedModelUse.js';
import { attestAdoptedShards, commitOpfsSceneSnapshot, waitRendererReady } from './sceneSnapshotLoad.js';
import { computeHeadHash, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { isAbortError } from '../lib/runs/abort.js';
import { isOutOfMemory } from '../services/opfs-cache/out-of-memory.js';
import {
  deleteOpfsSnapshotEntry, isDefiniteOpfsMissSync, lookupOpfsSnapshot, peekOpfsMtimeCandidate,
  readOpfsSnapshotFiles, touchOpfsEntry, type RetainedOpfsRead,
} from '../services/opfs-cache/opfs-store.js';
import { decodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { OpfsSections } from './opfsReopenSections.js';
import { endUnusedOpfsRead, exceedsBufferLimit, policyNeedsQuantized, policyOfKey, readStoredCopy } from './opfsReopenRead.js';
import { registerOpfsFastReopen, type OpfsFastReopenHookParams } from './opfsReopenBridge.js';
import { loadPhase } from '@/lib/file-opening-text';

const OPFS_MIN_BYTES = 4096;
const OPFS_MAX_BYTES = 400 * 1024 * 1024;
const FORMAT_HEAD_BYTES = 4096;

interface SnapshotHostData extends SnapshotCameraFit {
  shards: { offset: number; size: number } | null;
  typeIndex?: unknown;
}

function getSchemaVersion(ds: IfcDataStore): 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5' {
  if (ds.schemaVersion === 'IFC4' || ds.schemaVersion === 'IFC4X3' || ds.schemaVersion === 'IFC5') return ds.schemaVersion;
  return 'IFC2X3';
}

function viewerHoldsModel(): boolean {
  const { models, ifcDataStore, geometryResult } = useViewerStore.getState();
  return models.size > 0 || ifcDataStore !== null || geometryResult !== null;
}

/**
 * Fast OPFS reopen handler registered into `opfsReopenBridge`.
 * Returns `'served'` on instant hit, `'stale'` if superseded, or `'miss'` to
 * fall back cleanly to normal preflight + cold load.
 */
export async function tryOpfsFastReopen(params: OpfsFastReopenHookParams): Promise<'served' | 'stale' | 'miss'> {
  const {
    file, target, modelId, fileSizeMB, options, totalStartTime, wasHidden, isResourceRetryLoad,
    isStale, trace, preflightReplacement, beginLoad, setProgress, setGeometryResult, updateModel, finalizeModel, settleLoadUi,
    revalidateServedCacheHit, watchLoadSupersession,
  } = params;

  if (target.kind !== 'primary' || options?.ifcxOverlays || useViewerStore.getState().editEnabled) return 'miss';
  if (file.size < OPFS_MIN_BYTES || file.size > OPFS_MAX_BYTES) return 'miss';
  if (isDefiniteOpfsMissSync(file)) return 'miss';

  let committedAdoption: object | null = null;
  let committedShards = 0; // the model's shard revision right after this adoption's own upload
  let committedFor = instancedShardSupplyToken(modelId); // the load it was uploaded for
  let beginLoadThrew = false;
  let typeToken: object | null = null;
  let matchedEntry: OpfsManifestEntry | null = null;
  let retainedRead: RetainedOpfsRead | null = null;
  let sceneRead: ReturnType<typeof storedSceneDrawn> | undefined; // ends the wait of whoever needs the drawn model's shapes
  const loading = new AbortController();
  let interrupted = false;

  const cleanupOnMiss = async (purge: boolean) => {
    if (committedAdoption) { clearDirectSnapshotOwner({ modelId, adoption: committedAdoption }); noteInstancedShardsWithdrawn(modelId, committedShards); forgetStoredOccurrences(modelId, committedFor); }
    if (typeToken) clearSnapshotTypeIndex(typeToken);
    if (!purge || !matchedEntry || retainedRead?.interrupted()) return;
    const { key, dirName } = matchedEntry;
    matchedEntry = null; // nothing left for the late check
    await deleteOpfsSnapshotEntry(key, dirName);
  };

  try {
    const storeState = useViewerStore.getState();
    const mergeLayersAtLoad = storeState.mergeLayers;
    const skipSmallCutsAtLoad = storeState.geometryMode === 'fast';
    const loadTessellationTier = options?.tierOverride ?? resolveLoadTessellationTier(fileSizeMB, storeState.geometryMode);
    const compactKey = compactGeometryExpected(target.kind, file.size);
    const optKey = (compact: boolean) => buildOpfsOptionsKey({
      mergeLayers: mergeLayersAtLoad, skipSmallCuts: skipSmallCutsAtLoad, tessellationTier: loadTessellationTier, compact,
    });

    const specEntry = peekOpfsMtimeCandidate(file, optKey(compactKey))
      ?? (compactKey ? peekOpfsMtimeCandidate(file, optKey(false)) : null);
    retainedRead = specEntry ? readOpfsSnapshotFiles(specEntry) : null;

    const specFingerprint = specEntry ? computeSourceFingerprintFromBlob(file) : null;
    specFingerprint?.catch(() => { /* swallow-ok: awaited below, or dropped with the candidate */ });

    const headBuf = await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
    if (isStale()) return 'stale';
    if (headIsZip(headBuf) || detectFormat(headBuf) !== 'ifc') return 'miss';

    let entry: OpfsManifestEntry | null = null;
    let matchTier: 'mtime-head' | 'sampled' = 'mtime-head';
    const headHash = computeHeadHash(headBuf);
    if (specEntry && specFingerprint && specEntry.headHash === headHash) {
      const fp = await specFingerprint;
      if (isStale()) return 'stale';
      if (fp.hex === specEntry.sampledFingerprint) entry = specEntry;
    }
    if (!entry) {
      retainedRead?.release();
      retainedRead = null;
      const hit = await trace.span('cache.lookup', async () => {
        const lookup = (compact: boolean) => lookupOpfsSnapshot({
          file, headBuf, optionsKey: optKey(compact),
          buildKey: (hex) => buildGeometryCacheKey(file.size, hex, mergeLayersAtLoad, undefined, skipSmallCutsAtLoad, loadTessellationTier, compact),
        });
        return (await lookup(compactKey)) ?? (compactKey ? await lookup(false) : null);
      });
      if (isStale()) return 'stale';
      if (!hit) return 'miss';
      entry = hit.entry;
      matchTier = hit.matchTier;
    }
    matchedEntry = entry;

    const { serve, revalidateAgainst, confirmedHash } = await checkCacheSource({
      sourceDecoupled: true,
      storedMtime: Number.isFinite(entry.lastModified) ? entry.lastModified : undefined,
      freshMtime: file.lastModified,
      fullSourceHash: entry.fullSourceHash,
    }, () => placementSourceIdentity(file, isStale));
    if (isStale()) return 'stale';
    if (!serve) {
      console.warn(`[OPFS Cache] stale entry (source changed) — purging "${file.name}"`);
      matchedEntry = null; await deleteOpfsSnapshotEntry(entry.key, entry.dirName);
      return 'miss';
    }

    // An empty viewer has no open model to protect, so a stored scene its writer cleared of World View draws from gpu.bin
    // alone and decodes the rest after its first frame. Everything else validates every section before it replaces what is open.
    const drawFirst = entry.worldView === false && !viewerHoldsModel();
    const stream = retainedRead ??= readOpfsSnapshotFiles(entry);
    const { needed, metadata, unreadable } = readStoredCopy(stream, trace);
    // No tab clears any copy of this file from now on (#14851). A refused lock says nothing about the copy, so it is no reason to delete it.
    let refused = false;
    const holding = holdStoredModel(entry.key, modelId, loading.signal).then((held) => { refused = !held; return held; });
    const georefModPromise = importOptionalChunk(() => import('../lib/geo/georef-diagnosis.js'), error => {
      console.warn('[OPFS Cache] Georeference facts unavailable:', error);
    });
    // Never rejects: a chunk that does not load gives null, and says nothing about the stored copy, which stays.
    const sectionsModPromise = importOptionalChunk(() => import('./opfsReopenSections.js'), error => {
      console.warn('[OPFS Cache] Metadata decoder unavailable; reading the file instead:', error);
    });
    let supply: ReturnType<typeof instancedShardSupplyToken> | null = null;
    const begin = () => {
      try { beginLoad(true); } catch (err) { beginLoadThrew = true; throw err; }
      supply = instancedShardSupplyToken(modelId);
    };
    if (drawFirst) begin(); // the store reset renders while the worker reads
    const decodeMetadata = async (): Promise<OpfsSections | null> => {
      const [[metaBuf, sourceBuf], sectionsMod] = await Promise.all([metadata, sectionsModPromise]);
      return sectionsMod && metaBuf && sourceBuf && !isStale() ? sectionsMod.decodeOpfsSections(metaBuf, sourceBuf, file.name, trace) : null;
    };

    const [gpuBuf, renderer, fileHeld] = await Promise.all([needed(trace.span('cache.snapshotRead', () => stream.gpu)), waitRendererReady(() => unreadable() || refused || isStale(), trace), holding]);
    if (isStale()) return 'stale';
    const device = renderer?.getGPUDevice();
    const pipeline = renderer?.getPipeline();
    if (!gpuBuf || unreadable() || !fileHeld || !renderer || !device || !pipeline) {
      await cleanupOnMiss(unreadable());
      return 'miss';
    }

    const scene = renderer.getScene();
    const storedPolicy = policyOfKey(entry.sceneSnapshotKey);
    if (policyNeedsQuantized(storedPolicy) && !sceneSnapshotPolicyCompatible(storedPolicy, scene.sceneSnapshotPolicy()) && isQuantizedEnabled()) {
      await renderer.enableQuantizedBatches();
    }
    if (isStale()) return 'stale';
    if (!sceneSnapshotPolicyCompatible(storedPolicy, scene.sceneSnapshotPolicy())) {
      await cleanupOnMiss(false);
      return 'miss';
    }

    // Worker already verified payload checksums off the main thread (`verifyPayload = false`).
    const decodedGpu = trace.span('cache.gpuDecode', () => decodeOpfsGpuSnapshot(gpuBuf, false));
    const host = decodedGpu?.snapshot.hostData as SnapshotHostData | undefined;
    if (!decodedGpu || !host?.fitBounds || !host.sceneBounds || !host.typeIndex || !TypeHiddenIndex.fromMetadata(host.typeIndex)) {
      console.warn(`[OPFS Cache] corrupt gpu.bin for "${file.name}"; purging and falling back to parse`);
      await cleanupOnMiss(true);
      return 'miss';
    }
    if (!sceneSnapshotPolicyCompatible(decodedGpu.snapshot.policy, scene.sceneSnapshotPolicy())
      || exceedsBufferLimit(decodedGpu.snapshot, device.limits?.maxBufferSize ?? 256 * 1024 * 1024)) {
      await cleanupOnMiss(false);
      return 'miss';
    }

    let sections = drawFirst ? null : await decodeMetadata();
    if (isStale()) return 'stale';
    if (!drawFirst) {
      const sectionsMod = await sectionsModPromise;
      if (isStale()) return 'stale';
      if (!sections || !sectionsMod) {
        await cleanupOnMiss(sectionsMod !== null);
        return 'miss';
      }
      // Cesium needs CPU meshes. Keep authored World View models on the ordinary mesh-supplying path.
      if (sectionsMod.needsWorldView(sections)) return 'miss';
    }
    const pickingReady = await trace.span('cache.pickingReady', () => renderer.prepareDirectSnapshotPicking(decodedGpu.instancedShards.length > 0));
    if (!pickingReady) return isStale() ? 'stale' : 'miss';
    if (isStale()) return 'stale';

    const rendererChanged = () => getGlobalRenderer() !== renderer
      || renderer.getGPUDevice() !== device || renderer.getPipeline() !== pipeline;
    if (rendererChanged() || useViewerStore.getState().editEnabled) return 'miss';
    if (!supply) {
      // A failed GPU commit can fall back only after the ordinary preflight has admitted the replacement.
      if (viewerHoldsModel() && !await preflightReplacement()) return 'miss';
      if (isStale()) return 'stale';
      if (rendererChanged() || useViewerStore.getState().editEnabled) return 'miss';
      begin();
    }
    if (isStale()) return 'stale';
    const owned = supply ?? instancedShardSupplyToken(modelId);
    // The model this load began: gone when it was removed or everything was cleared, though the load itself is not superseded.
    const modelGone = () => isStale() || instancedShardModelRemoved(modelId, owned) || !useViewerStore.getState().models.has(modelId);
    /** After the draw: 'stale' when the drawn model is gone, 'miss' when its renderer is. Its stored copy is good either way. */
    const adoptionLost = (): 'stale' | 'miss' | null => (modelGone() ? 'stale' : rendererChanged() ? 'miss' : null);
    const snapshotTypeToken = typeToken = {};
    // Waits for a viewport commit after beginLoad's store reset: the render it triggers is on the critical path.
    const typeOk = await trace.span('cache.typeIndexAck', () => installSnapshotTypeIndex(snapshotTypeToken, host.typeIndex));
    if (!typeOk || adoptionLost()) {
      await cleanupOnMiss(false);
      return modelGone() ? 'stale' : 'miss';
    }

    setProgress({ ...loadPhase('fromCache'), percent: 15 });
    setGeometryResult(null);
    committedAdoption = commitOpfsSceneSnapshot(renderer, device, pipeline, decodedGpu, modelId, trace);
    committedShards = instancedShardRevision(modelId); committedFor = owned;
    if (!committedAdoption) {
      await cleanupOnMiss(false);
      return 'miss';
    }
    registerDirectSnapshotOwner({ modelId, adoption: committedAdoption, fit: host, typeToken: snapshotTypeToken });
    updateModel(modelId, {
      sourceFingerprint: `${file.name}:${entry.sampledFingerprint}`,
      ...(confirmedHash && { sourceContentHash: confirmedHash }),
    });
    trace.milestone('scene.snapshotAdopted');

    const camera = renderer.getCamera();
    camera.reset();
    fitCameraToSnapshot(renderer, host);
    renderer.clearCaches();
    renderer.requestRender();
    const firstVisible = recordFirstVisible(trace, trace.milestone('geometry.firstAppend'));

    if (!sections) {
      sceneRead = storedSceneDrawn({ id: modelId, name: file.name });
      // The scene is complete: let it paint before any metadata work. A hidden tab paints nothing to wait for.
      if (document.visibilityState !== 'hidden') await firstVisible.then(yieldToTask);
      sections = await decodeMetadata();
    }
    const sectionsMod = await sectionsModPromise;
    let lost = adoptionLost();
    if (lost) { await cleanupOnMiss(lost === 'miss' && !sections && sectionsMod !== null); return lost; } // a corrupt copy goes either way
    if (!sectionsMod) { await cleanupOnMiss(false); return 'miss'; }
    if (!sections || (drawFirst && sectionsMod.needsWorldView(sections))) {
      await cleanupOnMiss(true); // corrupt, or an entry that wrongly says it has no World View: kept, it would draw and withdraw on every open
      return 'miss';
    }
    const { dataStore, hasGeorefFacts, georefFacts } = sections;
    const geometryResult = trace.span('cache.geometryResult', () => sectionsMod.opfsGeometryResult(sections));
    if (hasGeorefFacts) {
      const georefMod = await georefModPromise;
      lost = adoptionLost();
      if (lost) { await cleanupOnMiss(false); return lost; }
      georefMod?.seedCachedGeorefFacts(dataStore, georefFacts ?? null);
    }
    const afterPublish = sectionsMod.seedOpfsSymbolicFlat(sections);
    const adoptedEntry = entry;
    sectionsMod.backOpfsAnalysis(dataStore, sections, adoptedEntry);

    // Geometry, metadata, registry and load end go out in one synchronous block: React renders the finished model once.
    let totalMs: number | null = null;
    await trace.span('load.finalize', () => finalizeModel(
      dataStore,
      geometryResult,
      getSchemaVersion(dataStore),
      {
        loadState: 'complete',
        cacheState: 'hit',
        loadPath: 'cache',
        tessellationTier: loadTessellationTier,
        skipSmallCuts: skipSmallCutsAtLoad,
        maxExpressId: sections.geometry.maxExpressId,
        publishIf: () => (lost = adoptionLost()) === null,
        publishWith: (publish) => {
          setGeometryResult(geometryResult);
          attestAdoptedShards(modelId, { shards: decodedGpu.instancedShards, shardsUploaded: true }, owned);
          publishMetadataAtMark(modelId, dataStore, firstVisible, trace, isStale);
          publish();
          trace.milestone('cache.storeReady');
          totalMs = trace.finish({ journey: 'J2', loadPath: 'cache', cacheTier: 'opfs' });
          trace.span('load.settleUi', () => settleLoadUi({ ...loadPhase('complete'), percent: 100 }));
        },
      },
      decodedGpu.instancedShards,
    ));
    if (totalMs === null || modelGone()) { await cleanupOnMiss(false); return lost ?? 'stale'; }

    afterPublish(); sceneRead?.(true);
    if (entry === specEntry) touchOpfsEntry(entry.key); // after the reads: it rewrites the manifest in the same worker
    console.log(`[OPFS Cache] INSTANT REOPEN "${file.name}" (${matchTier}): ${(totalMs as number).toFixed(1)}ms`);

    captureModelLoaded({
      format: 'ifc', file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'cache',
      total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden(),
      ...buildModelLoadedGeometryProps({ diagnostics: undefined, tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad, isResourceRetry: isResourceRetryLoad }),
    }, snapshotFromGeometry(fileSizeMB, geometryResult), trace);
    void reportRenderStats({ fileName: file.name, fileSizeMB, isStale: () => isStale() });

    if (!confirmedHash) {
      const supersession = watchLoadSupersession('any');
      runAfterModelSettled(
        { job: 'opfs-revalidate', modelId, store: dataStore },
        () => {
          if (isStale()) { supersession.stop(); return; }
          const identity = startLoadSourceIdentity(modelId, file, isStale);
          void revalidateServedCacheHit({
            file, target, modelId, identity, cacheKey: adoptedEntry.key, expectedHash: revalidateAgainst,
            supersession,
            deleteEntry: () => deleteOpfsSnapshotEntry(adoptedEntry.key, adoptedEntry.dirName),
          });
        },
        () => supersession.stop(),
      );
    }
    if (useViewerStore.getState().models.get(modelId)?.ifcDataStore === dataStore) {
      const release = stream.release;
      const unsubscribe = useViewerStore.subscribe(state => {
        if (state.models.get(modelId)?.ifcDataStore === dataStore) return;
        unsubscribe();
        release();
      });
      retainedRead = null;
    }
    return 'served';
  } catch (err) {
    if (beginLoadThrew) {
      await cleanupOnMiss(false); // do not purge a valid OPFS entry on a beforePrimaryReset guard refusal
      throw err;
    }
    interrupted = isAbortError(err) || isOutOfMemory(err);
    if (!isAbortError(err)) console.warn(`[OPFS Cache] Instant reopen failed for "${file.name}"; falling back to cold parse:`, err);
    await cleanupOnMiss(!interrupted);
    return isStale() ? 'stale' : 'miss';
  } finally {
    if (matchedEntry && (interrupted || retainedRead?.interrupted()) && !isStale()) params.keepStoredCopy?.();
    loading.abort(); sceneRead?.(false); if (retainedRead) endUnusedOpfsRead(retainedRead, matchedEntry);
  }
}

// Self-register on module evaluation so subsequent loads reach this handler synchronously.
registerOpfsFastReopen(tryOpfsFastReopen);
