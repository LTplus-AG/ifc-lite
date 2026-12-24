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
import { type GeometryResult } from '@ifc-lite/geometry';
import { sceneSnapshotPolicyCompatible } from '@ifc-lite/renderer/core';
import { detectFormat, extractGeoreferencingOnDemand, type IfcDataStore, type IfcStoreData } from '@ifc-lite/parser';
import { importOptionalChunk } from '../lib/chunk-version-skew.js';
import { offersCesium } from '../lib/geo/effective-georef.js';
import { headIsZip } from './ingest/sourceBuffers.js';
import { buildModelLoadedGeometryProps } from './modelLoadedGeometryProps.js';
import { useViewerStore } from '../store/index.js';
import { instancedShardModelRemoved, instancedShardSupplyToken } from '../store/instancedShardQueue.js';
import {
  clearDirectSnapshotOwner,
  fitCameraToSnapshot,
  registerDirectSnapshotOwner,
  type SnapshotCameraFit,
} from '../components/viewer/sceneSnapshotOwnership.js';
import { clearSnapshotTypeIndex, installSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { publishMetadataAtMark } from '../lib/geometry-restore-gate.js';
import { seedSharedMeshedIds } from '../lib/object-count.js';
import { recordFirstVisible } from '../lib/perf/loadTrace.js';
import { runAfterModelSettled } from '../lib/perf/afterLoad.js';
import { startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { captureModelLoaded, snapshotFromGeometry } from '../utils/loadTelemetry.js';
import { reportRenderStats } from '../utils/renderStatsReport.js';
import { isQuantizedEnabled } from '../utils/quantizedConfig.js';
import { overlayRtcContextForFrame } from '../lib/overlay-parse/rtc-context.js';
import { sourceFlatKey } from './symbolic-parse-cache-keys.js';
import { seedSourceFlat } from './symbolic-source-flat-cache.js';
import { markFlatParse } from './symbolic-parse-outcomes.js';
import { ensureParseFor } from './symbolic-parse-cache.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from './geometryCacheKey.js';
import { compactGeometryExpected } from '../utils/compactGeometryLoad.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { decideCacheHit } from './cacheTier.js';
import { defineLazyOnDemandMaps, lazyOnDemandMapsBuilder } from './ifcCacheDecodeStore.js';
import { holdStoredModel } from './ingest/storedModelUse.js';
import { attestAdoptedShards, commitOpfsSceneSnapshot, waitRendererReady } from './sceneSnapshotLoad.js';
import { computeHeadHash, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import {
  deleteOpfsSnapshotEntry,
  isDefiniteOpfsMissSync,
  lookupOpfsSnapshot,
  peekOpfsMtimeCandidate,
  readOpfsSnapshotFiles, readOpfsCpuFile,
  touchOpfsEntry,
  type RetainedOpfsRead,
} from '../services/opfs-cache/opfs-store.js';
import { decodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import { decodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { restoreInstancedEvidence } from '../services/opfs-cache/opfs-analysis-evidence.js';
import { setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { decodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { registerOpfsFastReopen, type OpfsFastReopenHookParams } from './opfsReopenBridge.js';

const OPFS_MIN_BYTES = 4096;
const OPFS_MAX_BYTES = 400 * 1024 * 1024;
const FORMAT_HEAD_BYTES = 4096;
const SNAPSHOT_KEY_SUFFIX = '~all-meshes';

interface SnapshotHostData extends SnapshotCameraFit {
  shards: { offset: number; size: number } | null;
  typeIndex?: unknown;
}

function getSchemaVersion(ds: IfcDataStore): 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5' {
  if (ds.schemaVersion === 'IFC4' || ds.schemaVersion === 'IFC4X3' || ds.schemaVersion === 'IFC5') return ds.schemaVersion;
  return 'IFC2X3';
}

function policyOfKey(snapshotKey: string): string {
  return snapshotKey.endsWith(SNAPSHOT_KEY_SUFFIX) ? snapshotKey.slice(0, -SNAPSHOT_KEY_SUFFIX.length) : snapshotKey;
}

function policyNeedsQuantized(storedPolicy: string): boolean {
  return storedPolicy.split('|')[2] === 'q';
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

  let committedAdoption: object | null = null, typeToken: object | null = null;
  let beginLoadThrew = false;
  let matchedEntry: OpfsManifestEntry | null = null;
  let retainedRead: RetainedOpfsRead | null = null;
  const loading = new AbortController();

  const cleanupOnMiss = async (purge: boolean) => {
    if (committedAdoption) clearDirectSnapshotOwner({ modelId, adoption: committedAdoption });
    if (typeToken) clearSnapshotTypeIndex(typeToken);
    if (purge && matchedEntry) await deleteOpfsSnapshotEntry(matchedEntry.key, matchedEntry.dirName);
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

    // Speculatively start OPFS worker SyncAccessHandle read in parallel with 4 KB header check!
    const specEntry = peekOpfsMtimeCandidate(file, optKey(compactKey))
      ?? (compactKey ? peekOpfsMtimeCandidate(file, optKey(false)) : null);
    retainedRead = specEntry ? readOpfsSnapshotFiles(specEntry) : null;

    const headBuf = await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
    if (isStale()) return 'stale';
    if (headIsZip(headBuf) || detectFormat(headBuf) !== 'ifc') return 'miss';

    let entry: OpfsManifestEntry | null = null;
    let matchTier: 'mtime-head' | 'sampled' = 'mtime-head';
    const headHash = computeHeadHash(headBuf);
    if (specEntry && specEntry.headHash === headHash) {
      const fp = await computeSourceFingerprintFromBlob(file);
      if (isStale()) return 'stale';
      if (fp.hex === specEntry.sampledFingerprint) {
        entry = specEntry;
        touchOpfsEntry(specEntry.key);
      }
    }
    if (!entry) {
      retainedRead?.release(); retainedRead = null;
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

    const { serve, revalidateAgainst } = decideCacheHit({
      sourceDecoupled: true,
      storedMtime: Number.isFinite(entry.lastModified) ? entry.lastModified : undefined,
      freshMtime: file.lastModified,
      fullSourceHash: entry.fullSourceHash,
    });
    if (!serve) {
      console.warn(`[OPFS Cache] stale entry (source changed) — purging "${file.name}"`);
      await deleteOpfsSnapshotEntry(entry.key, entry.dirName);
      return 'miss';
    }

    // Read and validate every snapshot section before admitting the replacement.
    const stream = retainedRead ??= readOpfsSnapshotFiles(entry);
    const georefModPromise = importOptionalChunk(() => import('../lib/geo/georef-diagnosis.js'), error => {
      console.warn('[OPFS Cache] Georeference facts unavailable:', error);
    });
    let unreadable = false; // then the file is read anew, which need not wait for the 3D view
    const needed = async <T>(part: Promise<T>) => { const got = await part; unreadable ||= !got; return got; };
    const [gpuBuf, metaBuf, sourceBuf, renderer, fileHeld] = await Promise.all([
      needed(trace.span('cache.snapshotRead', () => stream.gpu)),
      needed(trace.span('cache.read', () => stream.meta)),
      needed(stream.source),
      waitRendererReady(() => unreadable || isStale(), trace),
      needed(holdStoredModel(entry.key, modelId, loading.signal)), // no tab clears any copy of this file from now on (#14851)
    ]);
    if (isStale()) return 'stale';
    const device = renderer?.getGPUDevice(), pipeline = renderer?.getPipeline();
    if (!gpuBuf || !metaBuf || !sourceBuf || !renderer || !device || !pipeline || !fileHeld) {
      await cleanupOnMiss(!gpuBuf || !metaBuf || !sourceBuf);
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
    const maxBuffer = device.limits?.maxBufferSize ?? 256 * 1024 * 1024;
    const exceedsMaxBuffer = decodedGpu.snapshot.batches.some((b) => b.vertexData.byteLength > maxBuffer || b.indices.byteLength > maxBuffer || (b.lod1Indices && b.lod1Indices.byteLength > maxBuffer))
      || (decodedGpu.snapshot.compactPages?.some((p) => p.vertexData.byteLength > maxBuffer || p.indices.byteLength > maxBuffer || (p.lod1Indices && p.lod1Indices.byteLength > maxBuffer) || (p.lod1VertexData && p.lod1VertexData.byteLength > maxBuffer)) ?? false);
    if (!sceneSnapshotPolicyCompatible(decodedGpu.snapshot.policy, scene.sceneSnapshotPolicy()) || exceedsMaxBuffer) {
      await cleanupOnMiss(false);
      return 'miss';
    }

    const source = trace.span('cache.sourceDecode', () => decodeOpfsSource(sourceBuf, false));
    if (!source) {
      console.warn(`[OPFS Cache] corrupt source.bin for "${file.name}"; purging and falling back`);
      await cleanupOnMiss(true);
      return 'miss';
    }

    const decodedMeta = trace.span('cache.decode', () => decodeOpfsMeta(metaBuf, source, (storeData: IfcStoreData) => {
      defineLazyOnDemandMaps(storeData, lazyOnDemandMapsBuilder(storeData.entities, storeData.relationships, storeData.entityIndex, trace));
    }, false));
    if (!decodedMeta?.analysis) {
      console.warn(`[OPFS Cache] incomplete meta.bin for "${file.name}"; purging and falling back`);
      await cleanupOnMiss(true);
      return 'miss';
    }

    // Cesium needs CPU meshes. Keep authored World View models on the ordinary mesh-supplying path.
    if (offersCesium(extractGeoreferencingOnDemand(decodedMeta.dataStore))) return 'miss';
    if (!await renderer.prepareDirectSnapshotPicking(decodedGpu.instancedShards.length > 0)) return isStale() ? 'stale' : 'miss';
    if (isStale()) return 'stale';

    const rendererChanged = () => getGlobalRenderer() !== renderer
      || renderer.getGPUDevice() !== device || renderer.getPipeline() !== pipeline;
    const current = useViewerStore.getState();
    if (rendererChanged() || current.editEnabled) return 'miss';
    // A failed GPU commit can fall back only after the ordinary preflight has admitted the replacement.
    if ((current.models.size || current.ifcDataStore || current.geometryResult) && !await preflightReplacement()) return 'miss';
    if (isStale()) return 'stale';
    if (rendererChanged() || useViewerStore.getState().editEnabled) return 'miss';

    try { beginLoad(true); } catch (err) { beginLoadThrew = true; throw err; }
    if (isStale()) return 'stale';
    const supply = instancedShardSupplyToken(modelId);
    const supplyMoved = () => instancedShardModelRemoved(modelId, supply);
    typeToken = {};
    const typeOk = await installSnapshotTypeIndex(typeToken, host.typeIndex);
    if (!typeOk || isStale() || supplyMoved() || rendererChanged()) {
      await cleanupOnMiss(false);
      return isStale() || supplyMoved() ? 'stale' : 'miss';
    }

    setProgress({ phase: 'Loading from cache', percent: 15 });
    setGeometryResult(null);
    committedAdoption = commitOpfsSceneSnapshot(renderer, device, pipeline, decodedGpu, modelId, trace);
    if (!committedAdoption) {
      await cleanupOnMiss(false);
      return 'miss';
    }
    registerDirectSnapshotOwner({ modelId, adoption: committedAdoption, fit: host, typeToken });
    updateModel(modelId, { sourceFingerprint: `${file.name}:${entry.sampledFingerprint}` });
    trace.milestone('scene.snapshotAdopted');

    const camera = renderer.getCamera();
    camera.reset();
    fitCameraToSnapshot(renderer, host);
    renderer.clearCaches();
    renderer.requestRender();
    const firstVisible = recordFirstVisible(trace, trace.milestone('geometry.firstAppend'));

    const { dataStore, geometry, meshedExpressIds, hasGeorefFacts, georefFacts, symbolicFlat, analysis } = decodedMeta;
    const geometryResult: GeometryResult = {
      meshes: [],
      totalVertices: geometry.totalVertices,
      totalTriangles: geometry.totalTriangles,
      coordinateInfo: geometry.coordinateInfo,
      ...restoreInstancedEvidence(analysis.instanced),
    };
    if (meshedExpressIds && meshedExpressIds.length > 0) {
      seedSharedMeshedIds(geometryResult, new Set(meshedExpressIds));
    }
    if (hasGeorefFacts) {
      const georefMod = await georefModPromise;
      if (isStale() || supplyMoved()) { await cleanupOnMiss(false); return 'stale'; }
      georefMod?.seedCachedGeorefFacts(dataStore, georefFacts ?? null);
    }

    // Populate the source cache before readers can see the restored store and start a worker parse.
    const flatKey = symbolicFlat && sourceFlatKey(dataStore, overlayRtcContextForFrame(geometry.coordinateInfo.wasmRtcFrame));
    if (symbolicFlat && flatKey) {
      if (decodedMeta.symbolicFlatComplete) markFlatParse(symbolicFlat, { kind: 'success' });
      seedSourceFlat(flatKey, symbolicFlat);
    }
    const adoptedEntry = entry;
    setOpfsAnalysisBacking(dataStore, {
      flatEvidence: analysis.flat,
      coordinateInfo: geometry.coordinateInfo,
      async readMeshes() {
        const codec = await importOptionalChunk(() => import('../services/opfs-cache/opfs-cpu-geometry.js'), error => {
          console.warn('[OPFS Cache] CPU geometry reader unavailable:', error);
        });
        if (!codec) throw new Error('The cached CPU geometry reader is unavailable.');
        try {
          const buffer = await readOpfsCpuFile(adoptedEntry);
          if (!buffer) throw new Error('Missing or corrupt CPU geometry frame');
          return await codec.decodeOpfsCpuGeometry(buffer, geometry.meshCount);
        } catch (error) {
          await deleteOpfsSnapshotEntry(adoptedEntry.key, adoptedEntry.dirName);
          throw new Error('The cached CPU geometry could not be restored. Reopen the IFC to rebuild it.', { cause: error });
        }
      },
    });
    setGeometryResult(geometryResult);
    attestAdoptedShards(modelId, { shards: decodedGpu.instancedShards, shardsUploaded: true }, supply);
    publishMetadataAtMark(modelId, dataStore, firstVisible, trace, isStale);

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
      },
      decodedGpu.instancedShards,
    ));

    if (isStale() || supplyMoved()) { await cleanupOnMiss(false); return 'stale'; }

    if (flatKey) void Promise.allSettled(ensureParseFor([dataStore]));

    trace.milestone('cache.storeReady');
    const totalMs = trace.finish({ journey: 'J2', loadPath: 'cache', cacheTier: 'opfs' });
    trace.span('load.settleUi', () => settleLoadUi({ phase: 'Complete', percent: 100 }));
    console.log(`[OPFS Cache] INSTANT REOPEN "${file.name}" (${matchTier}): ${totalMs.toFixed(1)}ms`);

    captureModelLoaded({
      format: 'ifc', file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'cache',
      total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden(),
      ...buildModelLoadedGeometryProps({ diagnostics: undefined, tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad, isResourceRetry: isResourceRetryLoad }),
    }, snapshotFromGeometry(fileSizeMB, geometryResult), trace);
    void reportRenderStats({ fileName: file.name, fileSizeMB, isStale: () => isStale() });

    const supersession = revalidateAgainst ? watchLoadSupersession('any') : null;
    runAfterModelSettled(
      { job: 'opfs-revalidate', modelId, store: dataStore },
      () => {
        if (isStale()) { supersession?.stop(); return; }
        const identity = startLoadSourceIdentity(modelId, file, isStale);
        if (!revalidateAgainst || !supersession) return;
        void revalidateServedCacheHit({
          file, target, modelId, identity, cacheKey: adoptedEntry.key, expectedHash: revalidateAgainst,
          supersession,
          deleteEntry: () => deleteOpfsSnapshotEntry(adoptedEntry.key, adoptedEntry.dirName),
        });
      },
      () => supersession?.stop(),
    );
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
    console.warn(`[OPFS Cache] Instant reopen failed for "${file.name}"; falling back to cold parse:`, err);
    await cleanupOnMiss(true);
    return 'miss';
  } finally {
    retainedRead?.release(); loading.abort(); // a model in the store keeps the file's lock
  }
}

// Self-register on module evaluation so subsequent loads reach this handler synchronously.
registerOpfsFastReopen(tryOpfsFastReopen);
