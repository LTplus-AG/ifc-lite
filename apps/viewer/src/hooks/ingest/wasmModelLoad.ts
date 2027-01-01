/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `loadFile`'s WASM path for a STEP/IFC source: the cache key and local cache
 * read, the server attempt, the geometry engine, the parallel data-model
 * parse, the geometry stream, and the load's end. Moved out of
 * `useIfcLoader.ts` (module-size budget); behaviour is unchanged.
 */

import type { StallPhaseHandle } from '@ifc-lite/geometry';
import { countCopy } from '@ifc-lite/load-trace';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { importOptionalChunk } from '../../lib/chunk-version-skew.js';
import { runAfterModelSettled } from '../../lib/perf/afterLoad.js';
import { nextPaintOrTimeout } from '../../lib/perf/loadTrace.js';
import { memoryAccounting } from '../../lib/perf/memoryAccounting.js';
import { serverUploadsEnabled } from '../../lib/processing-server.js';
import { compactSource } from '../../lib/source-compaction/source-compaction.js';
import { isMeshOnlyCacheEnabled, resolveLoadTessellationTier } from '../../store/constants.js';
import { compactCellSizeOnce, compactGeometryExpected } from '../../utils/compactGeometryLoad.js';
import { CACHE_MAX_SOURCE_SIZE, CACHE_MESH_ONLY_MAX_SIZE, CACHE_SIZE_THRESHOLD } from '../../utils/ifcConfig.js';
import type { TextureBitmapStore } from '../../utils/textureResources.js';
import { planCacheWrite } from '../cacheTier.js';
import type { ColdSceneCapture } from '../coldSceneCapture.js';
import { buildGeometryCacheKey } from '../geometryCacheKey.js';
import { LOAD_COMPLETE } from '../modelLoadCanceller.js';
import { isOpfsCacheEnabled } from '../opfsReopenBridge.js';
import { setUpGeometryEngine } from './geometryEngineSetup.js';
import { runGeometryStream, settleGeometryStreamFailure, type GeometryStreamOutcome } from './geometryStreamLoop.js';
import { GeometryStreamState, type GeometryStreamStateContext } from './geometryStreamState.js';
import { createStreamWatchdogState } from './geometryStreamWatchdog.js';
import { loadFromLocalCache } from './localCacheLoad.js';
import type { LoadBranchContext } from './modelFinalize.js';
import { createModelLoadCompletion } from './modelLoadCompletion.js';
import { sharedRtcOffsetForAdd } from './pendingPrimarySession.js';
import { headIsZip } from './sourceBuffers.js';
import { holdStoredModel } from './storedModelUse.js';
import { startStepDataModelParse } from './stepDataModelParse.js';
import { createStepScanOutcome } from './stepScanOutcome.js';
import { finalizeStreamedModel } from './streamedModelFinalize.js';
import { captureWasmModelLoaded } from './wasmLoadTelemetry.js';
import type { LocalLoadContext } from './localSourceLoad.js';
import { loadPhase } from '@/lib/file-opening-text';

/** What the local source phase hands the WASM path. */
export interface WasmModelLoadContext extends LocalLoadContext {
  headBuf: ArrayBuffer;
  mergeLayersAtLoad: boolean;
  streamingFileOoc: boolean;
  textureBitmaps: TextureBitmapStore | null;
  sourceKeyFingerprint: { hex: string };
  fileReadMs: number;
  opfsSizeEligible(bytes: number): boolean;
  branch: LoadBranchContext;
  /** The load's one source buffer binding; compaction clears it. */
  source: { buffer: ArrayBuffer | SharedArrayBuffer };
}

export async function loadWasmModel(ctx: WasmModelLoadContext): Promise<void> {
  const {
    file, modelId, target, options, fileSizeMB, wasHidden, trace, isStale, isCurrent, describeSession, isResourceRetryLoad, metadataAbort, activity, b, identity,
    session, firstPaint, facts, live, earlyScout, geometryKernel, localAdmission, tryServer, tryResourceRetry, finalizeModel, showLoadError, settleLoadUi,
    revalidateServedCacheHit, loadFromCache, loadFederatedFromCache, saveToCache, setProgress, setGeometryResult, setIfcDataStore, updateModel,
    setGeometryStreamingActive, appendGeometryBatch, updateMeshColors, updateCoordinateInfo, headBuf, mergeLayersAtLoad, streamingFileOoc, textureBitmaps,
    sourceKeyFingerprint, fileReadMs, opfsSizeEligible, branch, source,
  } = ctx;
  // Snapshot load-time tessellation inputs (#540/#1107) so the cache key and GeometryProcessor agree.
  const geometryModeAtLoad = useViewerStore.getState().geometryMode;
  const skipSmallCutsAtLoad = geometryModeAtLoad === 'fast';
  // Tier override wins (resource retry / `?geomTier=`); else fast-mode size tier or default medium.
  const loadTessellationTier = options?.tierOverride ?? resolveLoadTessellationTier(fileSizeMB, geometryModeAtLoad);
  // Filename-safe cache key pinned to FORMAT_VERSION; compact rows (v29) live under `-cg`.
  const cacheKeyFor = (compactRecords: boolean) => buildGeometryCacheKey(b.loadedBufferByteLength, sourceKeyFingerprint.hex, mergeLayersAtLoad, undefined, skipSmallCutsAtLoad, loadTessellationTier, compactRecords);
  const compactKey = compactGeometryExpected(target.kind, b.loadedBufferByteLength);
  const cacheKey = cacheKeyFor(compactKey);
  const compactSizeForLoad = compactCellSizeOnce(target.kind, b.loadedBufferByteLength);
  console.log(`[useIfc] loadFile "${file.name}" session=${session.currentSession} mergeLayers=${mergeLayersAtLoad} geomMode=${geometryModeAtLoad} tier=${loadTessellationTier ?? 'medium'} cacheKey=${cacheKey}`);

  const cachePlan = streamingFileOoc ? { tier: 'none' as const, shouldCache: false } : geometryKernel.cachePlan(planCacheWrite(b.loadedBufferByteLength, {
    meshOnlyEnabled: isMeshOnlyCacheEnabled(),
    minSize: CACHE_SIZE_THRESHOLD,
    maxSourceSize: CACHE_MAX_SOURCE_SIZE,
    maxMeshOnlySize: CACHE_MESH_ONLY_MAX_SIZE,
  }));

  const sceneOffset = () => sharedRtcOffsetForAdd(() => useViewerStore.getState().models.values(), metadataAbort.signal);
  // From before the first read no tab clears the copies of this file, until the model is closed (#14851).
  const copyHeld = holdStoredModel(cacheKey, modelId, metadataAbort.signal);

  // Texture-carrying .ifcZIPs bypass the cache READ (#1781): the format
  // cannot persist UVs/textures, so any existing entry — including one
  // written before texture support shipped — would serve the model
  // permanently untextured. Mirrors the cache-write skip below.
  if (cachePlan.shouldCache && !textureBitmaps) {
    b.loadStage = 'cache-lookup';
    if (await loadFromLocalCache({ ...branch, target, buffer: source.buffer, dropSourceBuffer: () => { source.buffer = new ArrayBuffer(0); }, copyHeld, format: b.format, compactKey, cacheKeyFor, compactSizeForLoad,
      cacheTier: cachePlan.tier, loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad, isResourceRetryLoad, activity, earlyScout, sceneOffset,
      placementIdentity: () => identity.placementIdentity, loadFromCache, loadFederatedFromCache, revalidateServedCacheHit }) || isStale()) return;
  }

  if (target.kind === 'primary' && b.format === 'ifc' && !mergeLayersAtLoad && !textureBitmaps && serverUploadsEnabled() && geometryKernel.serverEnabled) {
    if (!b.serverAttempted && await tryServer({ byteLength: b.loadedBufferByteLength })) return;
  }
  if (b.format === 'ifc' && !await localAdmission.admit(b.loadedBufferByteLength)) return;
  const shared = target.kind === 'federated' ? await sceneOffset() : { rtcOffset: undefined, announceFrame: ctx.announceFrame };
  if (!shared || isStale()) return;
  setProgress({ ...loadPhase('startingGeometry'), percent: 10 });
  let opfsCapturedScene: import('../sceneSnapshotWrite.js').CapturedScene | null = null;
  let resolvedCacheTier: string = cachePlan.tier;
  const opfsWriteEligible = !streamingFileOoc && isOpfsCacheEnabled() && geometryKernel.kind === 'exact' && target.kind === 'primary' && !textureBitmaps && !headIsZip(headBuf) && !options?.ifcxOverlays
    && typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function' && typeof Worker === 'function'
    && opfsSizeEligible(source.buffer.byteLength);
  const coldCaptureMod = (target.kind === 'primary' && !textureBitmaps && (cachePlan.shouldCache || opfsWriteEligible))
    ? await importOptionalChunk(() => import('../coldSceneCapture.js'), error => console.warn('[useIfc] Optional scene capture unavailable:', error)) : null;
  if (isStale()) return;
  const coldSceneCapture: ColdSceneCapture | null = coldCaptureMod
    ? coldCaptureMod.armColdSceneCapture(isStale, trace, modelId, opfsWriteEligible ? { onCaptured: (c) => { opfsCapturedScene = c; }, skipLegacyWrite: true } : undefined)
    : null;
  if (target.kind === 'primary') setGeometryStreamingActive(true);

  // From here the WASM tessellation path runs, so a resource-limit failure
  // downstream (stall / worker crash / OOM) is one a lower tier can help —
  // record the tier we attempted for the retry decision (tryResourceRetry).
  b.attemptedTessellationTier = geometryKernel.kind === 'exact' ? loadTessellationTier : null;

  // The load's geometry engine (ingest/geometryEngineSetup.ts): configured from the cache key's snapshot.
  const engine = await setUpGeometryEngine({ targetKind: target.kind, fileSizeMB, loadedBufferByteLength: b.loadedBufferByteLength, trace, isStale, isCurrent, geometryKernel, streamingFileOoc, loadTessellationTier, skipSmallCutsAtLoad,
    mergeLayersAtLoad, compactSizeForLoad, onDisposer: (handle) => { b.geometryHandle = handle; }, setStage: (stage) => { b.loadStage = stage; } });
  if (!engine || isStale()) return; // a newer load may supersede this one between the engine's own stale check and here
  const { geometryProcessor, parserBrowser, globalPlanArmed, willUseWorkerPool } = engine;

  // Allocate (or reuse) a SharedArrayBuffer so the parser worker and
  // the geometry workers read the same memory zero-copy. When
  // `acquireFileBuffer` already streamed the file directly into a SAB
  // (large-file entry path, issue #600), reuse it — no second copy.
  // `WorkerParser.isSupported()` checks COI, SAB and Worker availability.
  // The parser's UTF-8 reader handles SAB-backed views in Firefox too.
  const useParserWorker = parserBrowser?.WorkerParser.isSupported() ?? false;
  let sharedSource: SharedArrayBuffer | null = null;
  if (useParserWorker) {
    if (streamingFileOoc) {
      memoryAccounting.setSourceBytes(b.loadedBufferByteLength);
    } else if (source.buffer instanceof SharedArrayBuffer) {
      sharedSource = source.buffer;
      memoryAccounting.setSourceBytes(source.buffer.byteLength);
    } else {
      sharedSource = new SharedArrayBuffer(source.buffer.byteLength);
      new Uint8Array(sharedSource).set(countCopy('source.sharedSource', new Uint8Array(source.buffer)));
      source.buffer = sharedSource;
      memoryAccounting.setSourceBytes(source.buffer.byteLength);
    }
  }

  // #2183: after a completed load (an after-load job, dropped with the model), compact the store's source and drop this scope's raw-buffer
  // bindings (closures here share one context, so any survivor would pin the whole file).
  const compactSourceAfterLoad = (store: IfcDataStore) => void runAfterModelSettled({ job: 'source-compaction', modelId, store }, () => void compactSource(store.source)
    .then((o) => { if (o === 'compacted') { source.buffer = new ArrayBuffer(0); sharedSource = null; } }));

  // Data model parsing runs IN PARALLEL with geometry streaming.
  // Default path: parser runs in a Web Worker via WorkerParser, both
  // workers + main share the same SharedArrayBuffer source, and the
  // main thread never blocks on parse.
  // Fall back to main-thread parsing when isolation or worker startup fails.
  b.modelCompletion = createModelLoadCompletion(metadataAbort.signal,
    err => console.error('[useIfc] Data model parsing failed:', err));
  const dataStorePromise = b.modelCompletion.metadata, scanOutcome = createStepScanOutcome(file.name);
  if (target.kind === 'primary') void b.appearanceLoad?.finishAfter(dataStorePromise, () => useViewerStore.getState().models.get(modelId));

  // The STEP data-model parse runs beside the stream (ingest/stepDataModelParse.ts).
  const { marks: dataModelMarks, parserEntityIndexHandoff, sourceFingerprint, fastRun, handleBlockedSource, triggerOocParserFallback } = startStepDataModelParse({
    file, target, fileSizeMB, trace, isStale, metadataAbort, streamingFileOoc, oocSession: b.oocSession, geometryKernel, geometryProcessor, geometryHandle: engine.geometryHandle,
    parserBrowser, useParserWorker, loadedBufferByteLength: b.loadedBufferByteLength, willUseWorkerPool, sourceBuffer: () => source.buffer, sharedSource: () => sharedSource, scanOutcome, modelCompletion: b.modelCompletion, setIfcDataStore,
  });

  // The stream's accumulators and publication (ingest/geometryStreamState.ts).
  const streamCtx: GeometryStreamStateContext = {
    file, modelId, targetKind: target.kind, fileSizeMB, trace, isStale, kernelKind: geometryKernel.kind, globalPlanArmed,
    streamingFileOoc, retainForFinalizeOrCache: target.kind === 'federated' || cachePlan.shouldCache || opfsWriteEligible, textureBitmaps, earlyScout, firstPaint, live, setProgress, setGeometryResult, appendGeometryBatch, updateMeshColors, updateCoordinateInfo,
  };
  // At function scope so the catch block can always reach its close.
  const stream: GeometryStreamOutcome = { state: new GeometryStreamState(streamCtx), finalizePromise: null, contentRefused: false, closeIterator: null };
  // #4902: filled in synchronously by the pool with a live getStallPhase()
  // reader, read in the catch block below if the stream watchdog fires —
  // a measured phase instead of a guess.
  const stallPhaseHandle: StallPhaseHandle = {};
  const streamWatchdog = createStreamWatchdogState();

  try {
    b.loadStage = 'geometry-stream';
    memoryAccounting.beginPhase('geometry');
    const geometryView = streamingFileOoc ? new Uint8Array(0) : (sharedSource ? new Uint8Array(sharedSource) : new Uint8Array(source.buffer));
    // The streamed finalize (ingest/streamedModelFinalize.ts): publish, then the cache write.
    const finalizeStreamed = (outcome: GeometryStreamOutcome) => finalizeStreamedModel({
      file, modelId, target, trace, isStale, isCurrent, describeSession, session: () => session.currentSession, dataStorePromise, scanOutcome, facts, live,
      sharedRtcOffset: shared.rtcOffset, cachePlan, copyHeld, cacheKeyFor, saveToCache, sourceBuffer: () => source.buffer, placementIdentity: () => identity.placementIdentity,
      sampledFingerprint: sourceKeyFingerprint.hex, headBuf, mergeLayers: mergeLayersAtLoad, loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
      opfsWriteEligible, opfsCapturedScene: () => opfsCapturedScene, coldCaptureMod, coldSceneCapture, noteCacheTier: (tier) => { resolvedCacheTier = tier; },
      finalize: finalizeModel, compactSourceAfterLoad, updateModel, showLoadError, activity, modelCompletion: b.modelCompletion, appearanceLoad: b.appearanceLoad,
    }, outcome);
    await runGeometryStream({
      ...streamCtx, target, isCurrent, describeSession, geometryKernel, loadedBufferByteLength: b.loadedBufferByteLength, parserEntityIndexHandoff, oocSession: b.oocSession, geometryHandle: b.geometryHandle,
      dataStorePromise, streamWatchdog, facts, setGeometryStreamingActive, triggerOocParserFallback, finalizeStreamed, announceFrame: shared.announceFrame,
      onStreamOpened: (abort) => { b.abortGeometry = abort; },
      request: () => ({
        processor: geometryProcessor, view: geometryView, fileSizeMB, stallPhaseHandle,
        existingSab: sharedSource ?? undefined, sharedRtcOffset: shared.rtcOffset,
        onEntityIndex: parserEntityIndexHandoff,
        sourceFingerprint, trace, modelId, activity, fastRun,
        ...(streamingFileOoc ? { file, onBlockedSource: handleBlockedSource } : {}),
      }),
    }, stream);
  } catch (err) {
    metadataAbort.abort(); // A failed stream has no finalizer to consume the parser result.
    await settleGeometryStreamFailure({ file, modelId, fileSizeMB, isStale, wasHidden, options, loadStage: b.loadStage, oocSession: b.oocSession, geometryHandle: b.geometryHandle, stream, dataStorePromise, stallPhaseHandle,
      streamWatchdog, geometryKernel, tryResourceRetry, updateModel, showLoadError, activity, settleLoadUi: () => settleLoadUi() }, err);
    return;
  }

  if (isStale()) {
    console.warn(`[useIfc] post-stream ABORTED: stale session (${describeSession()})`);
    return;
  }

  // Both callers need a registered model. Primary cache writes stay in
  // the existing background finalizer; federation awaits its alignment.
  b.loadStage = 'finalize';
  if (target.kind === 'federated' && stream.finalizePromise) {
    await stream.finalizePromise;
  } else if (stream.finalizePromise) {
    await b.modelCompletion.modelReady;
  }
  if (isStale()) return; if (stream.contentRefused) { settleLoadUi(); return; } // the error card ends a refused load, not success telemetry

  if (firstPaint.visibleMs === null && firstPaint.appendMs !== null) {
    const how = await nextPaintOrTimeout(250);
    if (firstPaint.visibleMs === null && isCurrent()) {
      firstPaint.visibleMs = trace.milestone('geometry.firstVisible', how === 'paint' ? undefined : firstPaint.appendMs);
      console.log(`[useIfc] First visible geometry for ${file.name}: ${firstPaint.visibleMs.toFixed(0)}ms`);
    }
  }

  captureWasmModelLoaded({ file, format: b.format, target, fileSizeMB, trace, resolvedCacheTier, state: stream.state, fileReadMs, dataModelMarks, firstAppendGeometryBatchMs: firstPaint.appendMs, firstVisibleGeometryMs: firstPaint.visibleMs,
    wasHidden, loadDiagnostics: facts.loadDiagnostics, skippedHungElements: facts.skippedHungElements, loadTessellationTier, skipSmallCutsAtLoad, isResourceRetryLoad, isStale });
  // Normalize progress to a terminal state with the loading / streaming
  // flags. A federated georef model runs finalizeModel AFTER the streaming
  // 'Complete' 100% and re-sets progress to 'Aligning georeferenced model'
  // 90%; without this reset it sticks below 100%, and getPickOptions() then
  // reports isStreaming=true forever, disabling ALL element picking once a
  // second model is loaded (#1570).
  settleLoadUi(LOAD_COMPLETE);
}
