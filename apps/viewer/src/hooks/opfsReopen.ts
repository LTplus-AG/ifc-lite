/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pre-preflight OPFS instant re-open path for primary local IFC loads.
 *
 * Runs BEFORE `localAdmission.preflight()` and `acquireFileBuffer(file)`:
 * - Cold open (empty manifest or unknown file size): returns `'miss'` in 0.01 ms.
 * - Warm hit: starts pipelined OPFS worker `SyncAccessHandle` reads IMMEDIATELY
 *   in parallel with the 4 KB `file.slice(0, 4096)` header check, skipping both
 *   the 160 ms dense-geometry preflight read and any full-file read or WASM parse.
 * - Verifies `headHash` (or 160 KB spread sample if mtime changed), adopts the
 *   GPU snapshot (flat + compact pages + LOD1 + instanced shards) onto the
 *   pre-warmed WebGPU renderer, restores zero-copy metadata + cached georef
 *   facts + cached symbolic overlays (`IfcGrid`/`IfcAnnotation`), and schedules
 *   lazy full SHA-256 confirmation off the critical path.
 */

import { type GeometryResult, type TessellationQuality } from '@ifc-lite/geometry';
import { sceneSnapshotPolicyCompatible } from '@ifc-lite/renderer';
import { detectFormat, type IfcDataStore, type IfcStoreData } from '@ifc-lite/parser';
import { headIsZip } from './ingest/sourceBuffers.js';
import { buildModelLoadedGeometryProps } from './modelLoadedGeometryProps.js';
import { useViewerStore } from '../store/index.js';
import { instancedShardModelEpoch, instancedShardSupplyCurrent, instancedShardSupplyToken } from '../store/instancedShardQueue.js';
import {
  clearDirectSnapshotFit,
  fitCameraToSnapshot,
  noteDirectSnapshotModelArrival,
  type SnapshotCameraFit,
} from '../components/viewer/sceneSnapshotOwnership.js';
import { clearSnapshotTypeIndex, installSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { publishMetadataAtMark } from '../lib/geometry-restore-gate.js';
import { seedSharedMeshedIds } from '../lib/object-count.js';
import { recordFirstVisible } from '../lib/perf/loadTrace.js';
import { runAfterModelSettled } from '../lib/perf/afterLoad.js';
import { startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { captureModelLoaded, snapshotFromGeometry } from '../utils/loadTelemetry.js';
import { reportRenderStats } from '../utils/renderStatsReport.js';
import { isQuantizedEnabled } from '../utils/quantizedConfig.js';
import { overlayRtcContextFor } from '../lib/overlay-parse/rtc-context.js';
import { sourceFlatKey } from './symbolic-parse-cache-keys.js';
import { seedSourceFlat } from './symbolic-source-flat-cache.js';
import { ensureParseFor } from './symbolic-parse-cache.js';
import { getGlobalRenderer } from './useBCF.js';
import { buildGeometryCacheKey } from './geometryCacheKey.js';
import { compactGeometryExpected } from '../utils/compactGeometryLoad.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { decideCacheHit } from './cacheTier.js';
import { defineLazyOnDemandMaps, lazyOnDemandMapsBuilder } from './ifcCacheDecodeStore.js';
import { attestAdoptedShards, uploadSnapshotShards, waitRendererReady } from './sceneSnapshotLoad.js';
import { computeHeadHash, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import {
  deleteOpfsSnapshotEntry,
  isDefiniteOpfsMissSync,
  lookupOpfsSnapshot,
  peekOpfsMtimeCandidate,
  readOpfsSnapshotFiles,
  touchOpfsEntry,
  type OpfsStreamingRead,
} from '../services/opfs-cache/opfs-store.js';
import { decodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import { decodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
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

export function buildOpfsOptionsKey(opts: {
  mergeLayers: boolean;
  skipSmallCuts: boolean;
  tessellationTier: TessellationQuality | undefined;
  compact: boolean;
}): string {
  return `v${OPFS_SNAPSHOT_FORMAT_VERSION}|m${opts.mergeLayers ? 1 : 0}|s${opts.skipSmallCuts ? 1 : 0}|t${opts.tessellationTier ?? 'medium'}|c${opts.compact ? 1 : 0}`;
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
 * Fast pre-preflight OPFS re-open handler registered into `opfsReopenBridge`.
 * Returns `'served'` on instant hit, `'stale'` if superseded, or `'miss'` to
 * fall back cleanly to normal preflight + cold load.
 */
export async function tryOpfsFastReopen(params: OpfsFastReopenHookParams): Promise<'served' | 'stale' | 'miss'> {
  const {
    file, target, modelId, fileSizeMB, options, totalStartTime, wasHidden, isResourceRetryLoad,
    isStale, trace, beginLoad, setProgress, setGeometryResult, updateModel, finalizeModel, settleLoadUi,
    revalidateServedCacheHit, watchLoadSupersession,
  } = params;

  if (target.kind !== 'primary' || options?.ifcxOverlays) return 'miss';
  if (file.size < OPFS_MIN_BYTES || file.size > OPFS_MAX_BYTES) return 'miss';
  if (isDefiniteOpfsMissSync(file)) return 'miss';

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
  let specStream: OpfsStreamingRead | null = specEntry ? readOpfsSnapshotFiles(specEntry) : null;

  const headBuf = await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
  if (isStale()) return 'stale';
  if (headIsZip(headBuf) || detectFormat(headBuf) !== 'ifc') return 'miss';

  let entry: OpfsManifestEntry | null = null;
  let matchTier: 'mtime-head' | 'sampled' = 'mtime-head';
  const headHash = computeHeadHash(headBuf);
  if (specEntry && specEntry.headHash === headHash) {
    entry = specEntry;
    touchOpfsEntry(specEntry.key);
  } else {
    specStream = null;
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

  const { serve, revalidateAgainst } = decideCacheHit({
    sourceDecoupled: true,
    storedMtime: entry.lastModified || undefined,
    freshMtime: file.lastModified,
    fullSourceHash: entry.fullSourceHash,
  });
  if (!serve) {
    console.warn(`[OPFS Cache] stale entry (source changed) — purging "${file.name}"`);
    await deleteOpfsSnapshotEntry(entry.key);
    return 'miss';
  }

  // Start the load session WITHOUT triggering fast-path WASM (`skipPickStart = true`).
  beginLoad(true);
  if (isStale()) return 'stale';
  const supply = instancedShardSupplyToken(modelId);
  const supplyMoved = () => instancedShardModelEpoch(modelId) !== supply.epoch;

  setProgress({ phase: 'Loading from cache', percent: 15 });
  updateModel(modelId, { sourceFingerprint: `${file.name}:${entry.sampledFingerprint}` });

  const stream = specStream ?? readOpfsSnapshotFiles(entry);
  const georefModPromise = import('../lib/geo/georef-diagnosis.js').catch(() => { /* swallow-ok: georef pre-seed is optional on reopen */ return null; });
  let adoption: object | null = null;
  let typeToken: object | null = null;

  const cleanupOnMiss = async (purge: boolean) => {
    if (typeToken) clearSnapshotTypeIndex(typeToken);
    if (adoption) getGlobalRenderer()?.getScene().abandonSceneSnapshot(adoption);
    clearDirectSnapshotFit();
    if (purge) await deleteOpfsSnapshotEntry(entry.key);
  };

  try {
    const [gpuBuf, renderer] = await Promise.all([
      trace.span('cache.snapshotRead', () => stream.gpu),
      waitRendererReady(isStale),
    ]);
    if (isStale() || supplyMoved()) { await cleanupOnMiss(false); return 'stale'; }
    const device = renderer?.getGPUDevice();
    const pipeline = renderer?.getPipeline();
    if (!gpuBuf || !renderer || !device || !pipeline) {
      await cleanupOnMiss(!gpuBuf);
      return 'miss';
    }

    const scene = renderer.getScene();
    const storedPolicy = policyOfKey(entry.sceneSnapshotKey);
    if (policyNeedsQuantized(storedPolicy) && !sceneSnapshotPolicyCompatible(storedPolicy, scene.sceneSnapshotPolicy()) && isQuantizedEnabled()) {
      await renderer.enableQuantizedBatches();
    }
    if (isStale() || supplyMoved()) { await cleanupOnMiss(false); return 'stale'; }
    if (!sceneSnapshotPolicyCompatible(storedPolicy, scene.sceneSnapshotPolicy())) {
      await cleanupOnMiss(true);
      return 'miss';
    }

    // Worker already verified the payload checksum off the main thread (`verifyPayload = false`).
    const decodedGpu = trace.span('cache.gpuDecode', () => decodeOpfsGpuSnapshot(gpuBuf, false));
    const host = decodedGpu?.snapshot.hostData as SnapshotHostData | undefined;
    if (!decodedGpu || !host?.fitBounds || !host.sceneBounds || !host.typeIndex) {
      console.warn(`[OPFS Cache] corrupt gpu.bin for "${file.name}"; purging and falling back to parse`);
      await cleanupOnMiss(true);
      return 'miss';
    }

    typeToken = {};
    const typeOk = await installSnapshotTypeIndex(typeToken, host.typeIndex);
    if (!typeOk || isStale() || !instancedShardSupplyCurrent(modelId, supply)) {
      await cleanupOnMiss(false);
      return isStale() || supplyMoved() ? 'stale' : 'miss';
    }

    setGeometryResult(null);
    adoption = trace.span(
      'scene.snapshotAdopt',
      () => scene.adoptSceneSnapshot(decodedGpu.snapshot, device, pipeline),
      { batches: decodedGpu.snapshot.batches.length, compactPages: decodedGpu.snapshot.compactPages?.length ?? 0 },
    );
    if (!adoption) {
      await cleanupOnMiss(true);
      return 'miss';
    }
    trace.milestone('scene.snapshotAdopted');

    const shardsUploaded = uploadSnapshotShards(scene, device, modelId, decodedGpu.instancedShards);
    const camera = renderer.getCamera();
    camera.reset();
    fitCameraToSnapshot(renderer, host);
    noteDirectSnapshotModelArrival(host);
    renderer.clearCaches();
    renderer.requestRender();
    const firstVisible = recordFirstVisible(trace, trace.milestone('geometry.firstAppend'));

    const [metaBuf, sourceBuf] = await trace.span('cache.read', () => Promise.all([stream.meta, stream.source]));
    if (isStale() || supplyMoved()) { await cleanupOnMiss(false); return 'stale'; }
    if (!metaBuf || !sourceBuf) {
      console.warn(`[OPFS Cache] missing meta/source files for "${file.name}"; purging and falling back`);
      await cleanupOnMiss(true);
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
    if (!decodedMeta) {
      console.warn(`[OPFS Cache] corrupt meta.bin for "${file.name}"; purging and falling back`);
      await cleanupOnMiss(true);
      return 'miss';
    }

    const { dataStore, geometry, meshedExpressIds, hasGeorefFacts, georefFacts, symbolicFlat } = decodedMeta;
    const geometryResult: GeometryResult = {
      meshes: [],
      totalVertices: geometry.totalVertices,
      totalTriangles: geometry.totalTriangles,
      coordinateInfo: geometry.coordinateInfo,
    };
    if (meshedExpressIds && meshedExpressIds.length > 0) {
      seedSharedMeshedIds(geometryResult, new Set(meshedExpressIds));
    }
    if (hasGeorefFacts) {
      const georefMod = await georefModPromise;
      georefMod?.seedCachedGeorefFacts(dataStore, georefFacts ?? null);
    }

    setGeometryResult(geometryResult);
    attestAdoptedShards(modelId, { shards: decodedGpu.instancedShards, shardsUploaded }, supply);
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
      entry.fullSourceHash,
    ));

    if (isStale() || supplyMoved()) { await cleanupOnMiss(false); return 'stale'; }

    // Prime cached symbolic overlay (IfcGrid / IfcAnnotation) so Frame 1 renders grids immediately (0% pixel diff).
    if (symbolicFlat) {
      const rtc = overlayRtcContextFor(dataStore);
      if (rtc.mode !== 'pending') {
        const flatKey = sourceFlatKey(dataStore, rtc);
        if (flatKey) seedSourceFlat(flatKey, symbolicFlat);
        void Promise.allSettled(ensureParseFor([dataStore]));
      }
    }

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

    if (revalidateAgainst) {
      const keyToRevalidate = entry.key;
      runAfterModelSettled({ job: 'opfs-revalidate', modelId, store: dataStore }, () => {
        if (isStale()) return;
        const identity = startLoadSourceIdentity(modelId, file, isStale);
        void revalidateServedCacheHit({
          file, target, modelId, identity, cacheKey: keyToRevalidate, expectedHash: revalidateAgainst,
          supersession: watchLoadSupersession('any'),
          deleteEntry: (dk: string) => deleteOpfsSnapshotEntry(dk),
        });
      });
    }
    return 'served';
  } catch (err) {
    console.warn(`[OPFS Cache] Instant reopen failed for "${file.name}"; falling back to cold parse:`, err);
    await cleanupOnMiss(true);
    return 'miss';
  }
}

// Self-register on module evaluation so subsequent loads reach this handler synchronously.
registerOpfsFastReopen(tryOpfsFastReopen);
