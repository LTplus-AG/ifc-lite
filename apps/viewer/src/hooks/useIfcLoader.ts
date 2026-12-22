/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hook for loading and processing IFC files (single-model path)
 * Handles format detection, WASM geometry streaming, IFC parsing,
 * cache management, and server-side parsing delegation
 *
 */
import { gpuOnlyRequested, installGpuOnlyResidency } from '@/lib/geometry-backing/gpu-only-mode';
import { useCallback, useEffect, useRef } from 'react';
import { attachCapturedLoad } from '@/lib/error-reports/correlation';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { gpuParametricGeneration, gpuParametricModelGeneration, resetGpuParametricForPrimaryLoad } from '@/store/gpuParametricQueue';
import { getGpuTessellationAdmission } from '../utils/gpuTessellationConfig.js';
import { resolveLoadTessellationTier, isMeshOnlyCacheEnabled } from '../store/constants.js';
import { createModelLoadActivity, handOffToRetry, installModelLoadCanceller, LOAD_COMPLETE, settleOwnedLoadUi, watchLoadSupersession } from './modelLoadCanceller.js';
import type { ModelLoadOptions } from './modelLoadOptions.js';
import { assertWorkflowOwner } from '@/lib/flow/run-session';
import { buildModelLoadedGeometryProps } from './modelLoadedGeometryProps.js';
import { planCacheWrite } from './cacheTier.js';
import { createStreamWatchdogState, geometryFailureCaptureProps } from './ingest/geometryStreamWatchdog.js';
import { startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { IfcParser, detectFormat, unwrapIfcZipWithResources, type IfcDataStore } from '@ifc-lite/parser';
import type { TextureBitmapStore } from '../utils/textureResources.js';
import { modelAppearanceAssets } from '../lib/appearance/model-assets.js';
import type { WorkerParser } from '@ifc-lite/parser/browser';
import { createModelLoadCompletion } from './ingest/modelLoadCompletion.js';
import { pendingPrimarySession, waitForPrimaryInitialization } from './ingest/pendingPrimarySession.js';
import { beginGeometryKernel, runPickStart, claimFastGeometry, ADAPTIVE_SYNC_THRESHOLD_BYTES } from './ingest/geometryEventSource.js';
import { beginEarlyGeometryScout, notifyPrimaryLoadReset } from './ingest/earlyScoutSlot.js';
import { canStreamFileOutOfCore, createStreamingFileOocSession, type StreamingFileOocSession } from './ingest/streamingFileOoc.js';
import { memoryAccounting } from '../lib/perf/memoryAccounting.js';
import { loadTracer, nextPaintOrTimeout } from '../lib/perf/loadTrace.js';
import { countCopy } from '@ifc-lite/load-trace'; // #6957 full source-copy counters
import { FORMAT_HEAD_BYTES, headIsZip, NO_ARCHIVE_IMAGES, sourceArrayBuffer } from './ingest/sourceBuffers.js';
import { compactSource } from '../lib/source-compaction/source-compaction.js';
import { runAfterModelSettled } from '../lib/perf/afterLoad.js';
import { GeometryProcessor, canRunWorkerPool, prewarmSharedWasmModule, type TessellationQuality, type GeometryDiagnostics, type SkippedHungElements, type StallPhaseHandle } from '@ifc-lite/geometry';
import { notifyResourceRetry, resolveResourceRetryTier } from '../lib/resource-retry.js';
import { publishLoadTrace } from '../lib/perf/activeLoadTrace.js';
import { acquireFileBuffer, type AcquiredBuffer } from '../utils/acquireFileBuffer.js';
import { buildGeometryCacheKey } from './geometryCacheKey.js';
import type { ColdSceneCapture } from './coldSceneCapture.js';
import { clearDirectSnapshotOwner } from '../components/viewer/sceneSnapshotOwnership.js';
import { getOpfsFastReopen, isOpfsCacheEnabled } from './opfsReopenBridge.js';
import { importOptionalChunk } from '../lib/chunk-version-skew.js';
import { forwardEntityIndexTo, createSourceFingerprintCell, type EntityIndexSink } from './entityIndexHandoff.js';
import { computeSourceFingerprint, computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { contextModelFormat } from './ingest/contextJson';
import type { FiledProcessedModelRequest } from '../lib/processed-model.js';
import { serverUploadsEnabled } from '../lib/processing-server.js';
import { CACHE_SIZE_THRESHOLD, CACHE_MAX_SOURCE_SIZE, CACHE_MESH_ONLY_MAX_SIZE } from '../utils/ifcConfig.js';
import { calculateStoreyHeights } from '../utils/localParsingUtils.js';
import { createModelFinalizer, type LiveLoadFacts, type LoadBranchContext } from './ingest/modelFinalize.js';
import { GeometryStreamState, type FirstPaintMarks, type GeometryStreamStateContext, type StreamFacts } from './ingest/geometryStreamState.js';
import { runGeometryStream, type GeometryStreamOutcome } from './ingest/geometryStreamLoop.js';
import { finalizeStreamedModel } from './ingest/streamedModelFinalize.js';
import { loadFromLocalCache } from './ingest/localCacheLoad.js';
import { useIfcCache } from './useIfcCache.js';
import { useIfcServer } from './useIfcServer.js';
import { handleServerLoadAttempt } from './ingest/serverLoadAttempt.js';
import { normalizedProcessedModel, type ModelLoadSource } from './ingest/processedModel.js';
import { runProcessedModelLoad, servedModelParts, type ServedModelSink } from './ingest/processedModelLoad.js';
import { getViewerSchemaVersion } from './ingest/viewerModelIngest.js';
import { isLandXmlFileName } from './ingest/landXmlSniff.js';
import { drapeIfGeoRaster } from './ingest/drapeIfGeoRaster.js';
import { createLocalIfcLoadAdmission } from './ingest/confirmLocalIfcAdmission.js';
import { clearLandXmlRefusalPrompts, publishLandXmlRefusalPrompts } from './ingest/landXmlRefusalPrompts.js';
import { createGeometryProcessorDisposer, type GeometryProcessorDisposer } from './ingest/geometryHandleDisposal.js';
import { inspectGaussianAdmission } from './ingest/gaussianAdmission.js';
import { loadGaussianCapture } from './ingest/gaussianLoad.js';
import { detectPointCloudFormat } from './ingest/pointCloudFormat.js';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { toast } from '../components/ui/toast.js';
import { posthog } from '../lib/analytics.js';
import { failedPlaceholderDiscard, loadFailureReporter, settleKernelRefusal } from './ingest/loadFailureReport.js';
import { revalidateServedCache, type ServedCacheHit } from './ingest/cacheRevalidation.js';
import { createStepScanOutcome } from './ingest/stepScanOutcome.js'; import { reportRenderStats } from '../utils/renderStatsReport.js';
import { configureOutOfCore, resetOutOfCoreArm } from '../utils/outOfCoreConfig.js';
import { compactCellSizeOnce, compactGeometryExpected } from '../utils/compactGeometryLoad.js'; import { configureGlobalInstancing, resetGlobalInstancingArm } from '../utils/gpuInstancingConfig.js';
import { isCompactCellSize } from '@ifc-lite/geometry/compact';
import { visibilityWitness } from '../utils/visibilityWitness.js';
import { buildModelLoadedPayload, captureModelLoaded, clearModelLoadedSnapshot, snapshotFromGeometry } from '../utils/loadTelemetry.js';
import { classifyLoadError, errorCaptureProps, type LoadErrorKind } from '../lib/load-errors.js';
import { formatLoadError } from '../lib/load-error-message.js';
import { beginResumableLoad, noteStaleDeploymentLoadFailure } from '@/lib/reload-resume'; import { captureReplacedScene, planReplacedSceneRestore } from './ingest/primaryReplacement.js';
import { surfaceStaleDeployment } from '../lib/stale-deployment.js';
import { localStreamingMode } from './ingest/unboundedEligibility.js';
import { hasUnboundedStreamingModel, UNBOUNDED_FEDERATION_REFUSAL_MESSAGE } from '../store/unboundedStreaming.js';

function hydrateMutations(): void {
  void ensureMutationAuthoringRuntime().catch((error: unknown) => console.warn('[useIfcLoader] mutation runtime:', error));
}
// Fast mode can skip small boolean cuts and lower tessellation (#1286).
// Measurements and exports use that mesh too. Reload in exact mode for
// full fidelity. Both flags belong in the cache key.

/**
 * A primary replaces the scene after admission. A federated addition uses its
 * allocated model ID and shared RTC. Ordinary loads share finalizeModel for
 * georeferencing and saved edits. Local streaming requires an exclusive scene.
 */
export type LoadTarget =
  | { kind: 'primary'; modelId?: string }
  | {
      kind: 'federated';
      modelId: string;
      name?: string;
      visible?: boolean;
      collapsed?: boolean;
      loadedAt?: number;
      /** Shared RTC offset from the earliest existing model (IFC Z-up). */
      sharedRtcOffset?: { x: number; y: number; z: number };
    };

/**
 * Hook providing file loading operations for single-model path
 * Includes binary cache support for fast subsequent loads
 */
export function useIfcLoader() {
  // Guard against stale async writes when user loads a new file before previous completes.
  // Committed model sessions and pending admission attempts have separate ownership.
  const loadSessionRef = useRef(0);
  const admissionSessionRef = useRef(0);
  const pendingPrimarySessionRef = useRef<ReturnType<typeof pendingPrimarySession> | null>(null);

  const {
    setLoading,
    setGeometryStreamingActive,
    setError,
    setProgress,
    setGeometryProgress,
    setMetadataProgress,
    setIfcDataStore,
    setGeometryResult,
    setBoundedGeometryMode,
    appendGeometryBatch,
    updateMeshColors,
    updateCoordinateInfo,
    upsertModel,
    updateModel,
    registerModelOffset,
  } = useViewerStore(useShallow((s) => ({
    setLoading: s.setLoading,
    setGeometryStreamingActive: s.setGeometryStreamingActive,
    setError: s.setError,
    setProgress: s.setProgress,
    setGeometryProgress: s.setGeometryProgress,
    setMetadataProgress: s.setMetadataProgress,
    setIfcDataStore: s.setIfcDataStore,
    setGeometryResult: s.setGeometryResult,
    setBoundedGeometryMode: s.setBoundedGeometryMode,
    appendGeometryBatch: s.appendGeometryBatch,
    updateMeshColors: s.updateMeshColors,
    updateCoordinateInfo: s.updateCoordinateInfo,
    upsertModel: s.upsertModel,
    updateModel: s.updateModel,
    registerModelOffset: s.registerModelOffset,
  })));

  // Cache operations from extracted hook
  const { loadFromCache, loadFederatedFromCache, saveToCache } = useIfcCache();

  // Server operations from extracted hook
  const { loadFromServer } = useIfcServer();

  // Break the dependency cycle between the file loader and cache revalidation.
  const loadFileRef = useRef<((file: File, target?: LoadTarget, options?: ModelLoadOptions) => Promise<void>) | null>(null);

  // Background revalidation of a SERVED cache hit (#4269): `ingest/cacheRevalidation.ts`.
  const revalidateServedCacheHit = useCallback((hit: ServedCacheHit) => revalidateServedCache(hit, {
    reload: (file, target) => loadFileRef.current?.(file, target),
  }), []);

  const loadModel = useCallback(async (
    source: ModelLoadSource,
    target: LoadTarget = { kind: 'primary' },
    options?: ModelLoadOptions,
  ): Promise<void> => {
    assertWorkflowOwner(options?.workflowOwner);
    const { file } = source;
    const fileName = source.file !== undefined ? source.file.name : source.name;
    const draping = file && drapeIfGeoRaster(file); if (draping) return draping; // #5942: imagery, never a model
    const geometryKernel = beginGeometryKernel(file, target, () => { if (file) void loadFileRef.current?.(file, target, options); }, { hasSourceBytes: file !== undefined, exact: options?.exactKernel }); if (geometryKernel.refused) return settleKernelRefusal(geometryKernel.refused, options?.onLoadError); // #7955 M2: out-of-scope retained requests stop before any work
    const { resetViewerState, clearAllModels } = useViewerStore.getState();
    // An unadmitted primary supersedes pending admissions, not the displayed model's hydration.
    const admissionSession = target.kind === 'primary' ? ++admissionSessionRef.current : admissionSessionRef.current;
    const primarySession = target.kind === 'primary' ? pendingPrimarySession(loadSessionRef.current) : null;
    const joiningPrimary = primarySession ? null : pendingPrimarySessionRef.current;
    const sessionOwner = primarySession ?? joiningPrimary ?? { value: loadSessionRef.current };
    if (primarySession) pendingPrimarySessionRef.current = primarySession;
    let currentSession = sessionOwner.value;
    const modelId = target.modelId ?? crypto.randomUUID();
    const processedModel = source.processedModel && normalizedProcessedModel(source.processedModel); // one hash spelling for the record and the server
    let cancelled = false;
    const isCurrent = () => !cancelled && (target.kind === 'primary' && !primaryCommitted
      ? admissionSessionRef.current === admissionSession : loadSessionRef.current === sessionOwner.value);
    const isStale = () => !isCurrent();
    let abortGeometry: (() => void) | null = null; // set once the geometry pool starts
    let cancelOwnedStream: (() => void) | null = null;
    const metadataAbort = new AbortController();
    const activity = createModelLoadActivity(fileName);
    let modelCompletion: ReturnType<typeof createModelLoadCompletion> | undefined;
    let initialized = false, primaryCommitted = false;
    const releaseCanceller = installModelLoadCanceller(target.kind, () => {
      cancelled = true; primarySession?.settle(false);
      if (target.kind === 'primary' && primaryCommitted && loadSessionRef.current === currentSession) loadSessionRef.current += 1;
      metadataAbort.abort();
      abortGeometry?.();
    }, () => cancelOwnedStream, activity, () => initialized, target.kind === 'primary', options?.supersessionExempt); // #5849: federated cancellation preserves loaded models
    const settleLoadUi = (progress: Parameters<typeof settleOwnedLoadUi>[1] = null) => settleOwnedLoadUi(releaseCanceller, progress, modelId);

    const { retryOperation: retryThisLoad = () => { void loadModel(source, target, { ...options, replacedScene: undefined, supersessionExempt: undefined, freedBefore: undefined }); } } = options ?? {}; // a Retry records the scene open then, and is a load the user started
    const showLoadError = loadFailureReporter(file, activity, retryThisLoad, options?.onLoadError);
    const localAdmission = file && createLocalIfcLoadAdmission(file, { isCurrent, signal: metadataAbort.signal, onCancel: () => { activity.cancelled = true; primarySession?.settle(false); settleLoadUi(); },
      onFailure: error => {
        const candidate = useViewerStore.getState().models.get(modelId);
        if (!initialized && candidate?.sourceFile === file && candidate.loadState === 'pending' && !candidate.geometryResult) updateModel(modelId, { sourceReadRefused: true });
        const message = formatLoadError(error, file.name, 'ifc_model_load');
        if (initialized) updateModel(modelId, { loadState: 'error', loadError: message });
        if (surfaceStaleDeployment(error) && !options?.ifcxOverlays) noteStaleDeploymentLoadFailure(file); // a composition is not resumed: it gets the card
        else showLoadError(message, classifyLoadError(error, 'ifc_model_load'));
        settleLoadUi();
      },
      finish: () => { primarySession?.settle(false); metadataAbort.abort(); releaseCanceller(); } });
    if (target.kind === 'federated' && hasUnboundedStreamingModel(useViewerStore.getState().models)) { showLoadError(UNBOUNDED_FEDERATION_REFUSAL_MESSAGE, 'unbounded_federation_unsupported', null); settleLoadUi(); return; }
    setLoading(true);
    useViewerStore.getState().setLoadingFileName(fileName);
    setError(null);

    // Capture visibility before admission and the federated cold-tier drain.
    const wasHidden = visibilityWitness();
    const federatedHead = target.kind === 'federated' ? await localAdmission?.preflight() : undefined;
    if (federatedHead === null || isStale()) return;
    if (joiningPrimary && (!await waitForPrimaryInitialization(joiningPrimary.ready, metadataAbort.signal) || isStale())) { activity.cancelled = true; settleLoadUi(); return; }
    if (target.kind === 'federated' && hasUnboundedStreamingModel(useViewerStore.getState().models)) { showLoadError(UNBOUNDED_FEDERATION_REFUSAL_MESSAGE, 'unbounded_federation_unsupported', null); settleLoadUi(); return; }

    {
      const scene = target.kind === 'federated' ? getGlobalRenderer()?.getScene() : undefined;
      if (scene) {
        if (target.kind === 'federated') {
          await scene.drainColdTier().catch((err) =>
            console.warn('[useIfc] cold-tier drain before federated add failed:', err));
          if (isStale()) { releaseCanceller(); return; }
        }
        if (target.kind === 'federated') scene.setColdGeometryProvider(null);
      }
    }

    const totalStartTime = performance.now();
    const trace = loadTracer.startLoad(modelId, { journey: target.kind === 'federated' ? 'J4' : 'J1', modelKind: target.kind }, totalStartTime); // #6956
    publishLoadTrace(modelId, trace); // #6979: streaming upload, finalize, BVH and search spans land on this load
    const streamingMode = localStreamingMode({
      file, primary: target.kind === 'primary', exact: geometryKernel.kind === 'exact',
      merging: useViewerStore.getState().mergeLayers, overlays: !!options?.ifcxOverlays, allowOptional: !options?.disableOptionalStreaming,
    });
    const earlyScout = streamingMode !== 'off' ? null : beginEarlyGeometryScout(file, target.kind, geometryKernel.kind, options?.isResourceRetry === true);
    let firstAppendGeometryBatchMs: number | null = null, firstVisibleGeometryMs: number | null = null;

    // Records the tier the WASM tessellation path actually ran at, for the
    // resource-retry decision in the catch. Declared out here (not in the try)
    // so the catch can read it. Stays `null` until that path runs (a GLB /
    // point-cloud / server / cache load never sets it), so a lower IFC tier is
    // never pointlessly retried for a load it cannot help.
    let attemptedTessellationTier: TessellationQuality | null | undefined = null;
    // Geometry diagnostics from the stream's `complete` event, hoisted so the
    // `ifc_model_loaded` capture below can attribute a triangle-count anomaly
    // to CSG fallbacks instead of guessing (#2388). `null` = no producer sent
    // any, which the capture reports as absent rather than as a zero.
    let loadDiagnostics: GeometryDiagnostics | null = null;
    let skippedHungElements: SkippedHungElements | undefined; // hung geometry calls (#4884)
    let omittedTypeRecords: number | undefined; // undecodable type records, unknown when absent (#8341)

    // #1903: a stable, file-name-free stage makes outer load failures attributable;
    // fetch TypeErrors otherwise share one context and have no useful stack.
    let loadStage:
      | 'read-file' | 'cache-lookup' | 'server-fetch' | 'engine-init'
      | 'parse' | 'geometry-stream' | 'finalize' = 'read-file';

    /**
     * Frees the geometry processor's WASM handle (#1959). Declared at function
     * scope so the outer `finally` reaches it from every exit — the cache,
     * server and error paths above return before a processor exists, and it
     * stays null for those.
     */
    let geometryHandle: GeometryProcessorDisposer | null = null;
    let appearanceLoad: ReturnType<typeof modelAppearanceAssets.begin> | undefined;

    /**
     * Resource-limit recovery, shared by BOTH failure paths.
     *
     * The geometry-streaming loop has its own inner catch (it must close the
     * WASM iterator and swallow the orphaned parser promise), and it RETURNS
     * rather than rethrowing — so the stall / worker-crash failures this
     * recovery exists for never reach the outer catch. Both call sites go
     * through here so the policy lives in one place.
     *
     * Returns true when a retry was started, in which case the caller must
     * return immediately: the retry owns the model's terminal state.
     */
    const tryResourceRetry = async (
      err: unknown,
      kind: LoadErrorKind,
      context: string,
      failureProps: Record<string, unknown> = {},
    ): Promise<boolean> => {
      if (!file) return false;
      const retryTier = resolveResourceRetryTier({
        kind,
        attemptedTier: attemptedTessellationTier,
        isPrimary: target.kind === 'primary',
        alreadyRetried: options?.isResourceRetry === true,
      });
      if (retryTier === null) return false;
      // Still report the original failure so the memory wall stays visible in
      // analytics — the retry only gives the user a shot at a result first.
      posthog.captureException(err, {
        context,
        ...errorCaptureProps(err, context),
        load_stage: loadStage,
        is_retry: options?.isResourceRetry === true,
        resource_retry: retryTier,
        ...failureProps, // the first attempt carries what the terminal capture does
      });
      notifyResourceRetry(file.name);
      setGeometryStreamingActive(false);
      // Wait for the replacement, whose own job reports the terminal result.
      const retryLoad = loadFileRef.current;
      await handOffToRetry(activity, retryLoad ? () => retryLoad(file, target, {
        ...options,
        tierOverride: retryTier,
        isResourceRetry: true, replacedScene, freedBefore: Promise.all([options?.freedBefore, geometryHandle?.disposed]), // a failed retry still reopens the replaced scene, once every attempt's processor is freed
      }) : undefined);
      return true;
    };

    const settleResumable = file && !options?.ifcxOverlays ? beginResumableLoad(file) : undefined; const discardPhantom = failedPlaceholderDiscard(modelId); // a stack does not resume as its base alone; discard before this load's shards
    let replacedScene = options?.replacedScene, placeholderSourceFile = file; // what a failed primary reopens (ingest/primaryReplacement.ts) and the row sourceFile this load owns
    let oocSession: StreamingFileOocSession = createStreamingFileOocSession(false);
    try {
      const fileSize = processedModel?.bytes ?? file?.size ?? 0;
      if (target.kind === 'primary' && gpuOnlyRequested(fileSize)) {
        await installGpuOnlyResidency();
        if (isStale()) return;
      }
      const fileSizeMB = fileSize / (1024 * 1024);
      // LandXML finalizes before the full-buffer detector below; a processed model is IFC.
      let format: ReturnType<typeof detectFormat> | NonNullable<ReturnType<typeof detectPointCloudFormat>> | 'landxml' | 'cityjson' | 'citygml' = processedModel ? 'ifc' : isLandXmlFileName(fileName) ? 'landxml' : 'unknown';
      let loadedBufferByteLength = fileSize;
      let modelSourceIdentity = ''; let finalizedSourceFile = file;
      let placementIdentity: Promise<string | undefined> = Promise.resolve(undefined); // #7022: one hash for publication/cache.
      let shardGeneration = instancedShardSupplyToken(modelId); let gpuParamGen = gpuParametricGeneration(); let gpuParamModelGen = gpuParametricModelGeneration(modelId);
      const commitPrimarySession = () => {
        if (target.kind !== 'primary' || primaryCommitted) return;
        options?.beforePrimaryReset?.();
        releaseCanceller.commit(); currentSession = ++loadSessionRef.current; sessionOwner.value = currentSession; primaryCommitted = true;
        clearDirectSnapshotOwner(); // release the old GPU scene only after admitting the replacement
      };
      const initializeModel = (mode?: 'unbounded') => {
        if (initialized) return;
        commitPrimarySession();
        initialized = true;
        // Reset all viewer state before loading new file — PRIMARY ONLY. A
        // federated add must never wipe model #1; it joins the existing map.
        if (target.kind === 'primary') {
          const st = useViewerStore.getState();
          replacedScene ??= captureReplacedScene(st.models); clearModelLoadedSnapshot(); resetGlobalInstancingArm(); // the plan's telemetry arm starts at the default
          getGlobalRenderer()?.getScene()?.setColdGeometryProvider(null);
          resetViewerState({ preserveLoading: true });
          clearAllModels(); resetOutOfCoreArm(); notifyPrimaryLoadReset(); // out-of-core telemetry + scout reset
          options?.onPrimaryReset?.();
          const prevScene = getGlobalRenderer()?.isReady() ? getGlobalRenderer()!.getScene() : null;
          if (prevScene) for (const idx of prevScene.getInstancedModelIndices()) prevScene.removeInstancedTemplatesForModel(idx);
          resetGpuParametricForPrimaryLoad(prevScene);
          if (useViewerStore.getState().layerStack.length > 0) useViewerStore.getState().clearLayerStack();
        }
        primarySession?.settle(true);
        shardGeneration = instancedShardSupplyToken(modelId); gpuParamGen = gpuParametricGeneration(); gpuParamModelGen = gpuParametricModelGeneration(modelId);

        // Reset memory accounting so per-load summaries don't accumulate across files.
        memoryAccounting.reset();
        memoryAccounting.recordPhase({ phase: 'load-start' });
        {
          const st = useViewerStore.getState();
          if (!st.loading) setLoading(true);
          if (st.loadingFileName !== fileName) st.setLoadingFileName(fileName); // #5849: the loading card's title
          if (st.error !== null) setError(null);
        }
        // #5175: a fresh load attempt (including the retry a refusal prompt
        // triggers) always supersedes whatever refusal prompted it.
        clearLandXmlRefusalPrompts();
        setProgress({ phase: 'Loading file', percent: 0 });

        // Primary creates its placeholder; federation registers atomically at finalize
        // so existing active-model/UI slots and collapsed defaults remain untouched.
        if (target.kind === 'primary') {
          const st = useViewerStore.getState();
          if (st.geometryStreamingActive) setGeometryStreamingActive(false);
          if (st.boundedGeometryMode) setBoundedGeometryMode(false);
          if (st.geometryProgress !== null) setGeometryProgress(null);
          if (st.metadataProgress !== null) setMetadataProgress(null);

          upsertModel({
            id: modelId,
            name: fileName,
            ifcDataStore: null,
            geometryResult: null,
            visible: true,
            collapsed: false,
            schemaVersion: 'IFC4',
            loadedAt: Date.now(),
            fileSize,
            // Never expose the streaming File to whole-buffer subscribers, even during insertion.
            ...(mode === 'unbounded' ? { isUnboundedStreaming: true }
              : processedModel ? { processedModel } : options?.ifcxOverlays ? {} : { sourceFile: file }), // a composition's source is its whole stack, not the base file (#12217)
            sourceHandle: options?.sourceHandle,
            idOffset: 0,
            maxExpressId: 0,
            loadState: 'streaming-geometry',
            geometryLoadState: 'opening',
            metadataLoadState: 'idle',
            interactiveReady: false,
            cacheState: 'none',
            loadError: null,
          });
        }

      };

      const live: LiveLoadFacts = {
        get placementIdentity() { return placementIdentity; }, get modelSourceIdentity() { return modelSourceIdentity; },
        get loadedBufferByteLength() { return loadedBufferByteLength; }, get loadDiagnostics() { return loadDiagnostics; },
        get format() { return format; }, get omittedTypeRecords() { return omittedTypeRecords; },
        get shardGeneration() { return shardGeneration; }, get gpuParamGen() { return gpuParamGen; },
        get gpuParamModelGen() { return gpuParamModelGen; }, get modelCompletion() { return modelCompletion; },
      };
      // One finalizer owns publication and georeference alignment for every load (ingest/modelFinalize.ts).
      const finalizeModel = createModelFinalizer({ modelId, fileName, target, get file() { return finalizedSourceFile; }, processedModel, options, trace, activity, isStale, isCurrent, setProgress, registerModelOffset, updateModel, live });
      const prepareContextSource = (prepared: File, bytes: Uint8Array): void => {
        if (isStale()) return;
        modelSourceIdentity = `${prepared.name}:${computeSourceFingerprint(bytes).hex}`;
        finalizedSourceFile = prepared; placeholderSourceFile = prepared; loadedBufferByteLength = prepared.size;
        updateModel(modelId, { sourceFile: prepared, sourceFingerprint: modelSourceIdentity });
        placementIdentity = startLoadSourceIdentity(modelId, prepared, () => isStale(), bytes);
      };
      const isResourceRetryLoad = options?.isResourceRetry === true;
      // Ends every server load, upload or processed model: the geometry is in the active slot, or a federated slot's `served`.
      const completeServerLoad = async (served?: ServedModelSink) => {
        if (file && !modelSourceIdentity) {
          const fingerprint = await computeSourceFingerprintFromBlob(file);
          if (isStale()) return;
          modelSourceIdentity = `${file.name}:${fingerprint.hex}`;
          updateModel(modelId, { sourceFingerprint: modelSourceIdentity });
          placementIdentity = startLoadSourceIdentity(modelId, file, () => isStale());
        } else if (file && oocSession.active) {
          oocSession.resolveServerIdentity(() => placementSourceIdentity(file, () => isStale()));
        }
        const state = useViewerStore.getState();
        const parts = served ? await servedModelParts(served, metadataAbort.signal, isStale, modelId) : { ifcDataStore: state.ifcDataStore, geometryResult: state.geometryResult, instancedShards: [] };
        if (!parts) return; // a primary's shards were queued live; a federated slot's go after `addModel` (#11861)
        await finalizeModel(parts.ifcDataStore, parts.geometryResult, getViewerSchemaVersion(parts.ifcDataStore), { loadPath: 'server' }, parts.instancedShards);
        if (isStale()) return;
        const serverTotalMs = trace.finish({ loadPath: 'server' });
        console.log(`[useIfc] TOTAL LOAD TIME (server): ${serverTotalMs.toFixed(0)}ms`);
        // Geometry attribution (#2388), server row: `is_resource_retry`, never the two fidelity fields.
        // A resource retry re-enters `loadFile` and can land here after a WASM attempt failed, so the
        // flag tells that row apart. `tessellation_tier` / `skip_small_cuts` describe LOCAL-WASM
        // tessellation, which the server never applies (it caches canonical full-fidelity geometry
        // under its own key): reporting them would fabricate exactly the attribution #2388 prevents.
        captureModelLoaded({ format, file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'server', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden(), is_resource_retry: isResourceRetryLoad, processed_model: processedModel !== undefined }, snapshotFromGeometry(fileSizeMB, parts.geometryResult), trace);
        settleLoadUi(LOAD_COMPLETE);
      };
      if (processedModel) { // no source bytes here: nothing below (sniffing, local cache, WASM fallback) applies
        initializeModel(); loadStage = 'server-fetch';
        await runProcessedModelLoad({ federated: target.kind === 'federated' && { name: target.name ?? fileName, visible: target.visible, loadedAt: target.loadedAt },
          modelId, processedModel, isStale, load: sink => loadFromServer(processedModel, new ArrayBuffer(0), () => isStale(), metadataAbort.signal, modelId, undefined, sink),
          complete: completeServerLoad, showLoadError, settleLoadUi: () => settleLoadUi(), upsertModel, updateModel });
        return; // awaited above: the finally must not release this load while it runs
      }
      if (!file || !localAdmission) throw new Error('Local model loading requires a source file');
      let serverAttempted = false;
      const tryServer = async (source: Pick<ArrayBuffer, 'byteLength'>): Promise<boolean> => {
        if (isStale() || !localAdmission.allowsServer()) return false;
        earlyScout?.clearProvisionalIfActive(setGeometryResult);
        earlyScout?.supersede();
        serverAttempted = true;
        setLoading(true);
        useViewerStore.getState().setLoadingFileName(file.name);
        loadedBufferByteLength = source.byteLength;
        loadStage = 'server-fetch';
        return handleServerLoadAttempt(() => loadFromServer(file, source, () => isStale(), metadataAbort.signal, modelId, initialized ? undefined : initializeModel), isStale, completeServerLoad);
      };
      localAdmission.setServer(async parsedBytes => !serverAttempted && target.kind === 'primary' && !useViewerStore.getState().mergeLayers && serverUploadsEnabled() && geometryKernel.serverEnabled
        ? tryServer({ byteLength: parsedBytes }) : false);
      const beginLoad = (skipPickStart = false) => { // normal admission or a decoded snapshot may start the primary
        commitPrimarySession(); // supersede old work before the new pick starter installs its own watchers
        if (!skipPickStart) runPickStart({ file, target, kernel: geometryKernel, retry: options?.isResourceRetry === true || options?.tierOverride !== undefined, isCurrent });
        initializeModel();
      };
      if (streamingMode !== 'off') {
        const head = await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
        if (isStale()) return;
        if (!headIsZip(head) && detectFormat(head) === 'ifc') {
          const { loadUnboundedIfc } = await import('./ingest/unboundedIfcLoad.js');
          if (isStale()) return;
          const outcome = await loadUnboundedIfc({
            file, modelId, signal: metadataAbort.signal, isCurrent, onError: showLoadError, settle: () => settleLoadUi(),
            fallbackAllowed: streamingMode === 'optional', begin: () => initializeModel('unbounded'),
            publish: () => { activity.published = true; trace.finish({ loadPath: 'wasm' }); settleLoadUi(LOAD_COMPLETE); },
          });
          if (outcome === 'handled') return;
        }
      }
      // Try OPFS first. Replacing an open model shares the ordinary fallback's preflight decision.
      const opfsSizeEligible = (bytes: number) => bytes >= 4096 && bytes <= (isMeshOnlyCacheEnabled() ? CACHE_MESH_ONLY_MAX_SIZE : CACHE_MAX_SOURCE_SIZE);
      if (isOpfsCacheEnabled() && geometryKernel.kind === 'exact' && target.kind === 'primary' && !options?.ifcxOverlays && opfsSizeEligible(file.size)
        && typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function' && typeof Worker === 'function') {
        let opfsBeginThrew = false, opfsBeginErr: unknown;
        try {
          const fastReopen = getOpfsFastReopen() ?? (await importOptionalChunk(() => import('./opfsReopen.js'), error => console.warn('[OPFS Cache] Reopen chunk unavailable:', error)))?.tryOpfsFastReopen;
          const opfsOutcome = await fastReopen?.({
            file, target, modelId, fileSizeMB, options, totalStartTime, wasHidden, isResourceRetryLoad, isStale, trace,
            preflightReplacement: async () => (await localAdmission.preflight()) !== null,
            beginLoad: (skip = false) => { try { beginLoad(skip); } catch (e) { opfsBeginThrew = true; opfsBeginErr = e; throw e; } },
            setProgress, setGeometryResult, updateModel, finalizeModel, settleLoadUi, revalidateServedCacheHit, watchLoadSupersession,
          });
          if (opfsOutcome === 'served' || opfsOutcome === 'stale') { if (opfsOutcome === 'stale' && !isStale()) { activity.cancelled = true; settleLoadUi(); } return; }
        } catch (err) { if (opfsBeginThrew) throw opfsBeginErr; console.warn('[OPFS Cache] fast reopen unavailable; falling back to cold parse:', err); }
        if (opfsBeginThrew) throw opfsBeginErr;
      }
      // A refused snapshot uses normal admission and pick starters. initializeModel is idempotent if adoption already began.
      const preflightHead = target.kind === 'federated' ? federatedHead : await localAdmission.preflight();
      if (preflightHead === null || isStale()) return;
      const headBuf = preflightHead ?? await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer(); if (isStale()) return;
      const headFormat = detectFormat(headBuf);
      const gaussianAdmission = headFormat === 'ifc' ? ({ kind: 'ordinary' } as const) : await inspectGaussianAdmission(file, headBuf); if (isStale()) return;
      if (gaussianAdmission.kind !== 'ordinary') { // #8565: every entry reaches this one admission decision
        const outcome = await loadGaussianCapture({ file, admission: gaussianAdmission, target, modelId, options,
          signal: metadataAbort.signal, isCurrent, begin: beginLoad, showLoadError, settleLoadUi, finalize: finalizeModel });
        options?.onGaussianLoadSettled?.(isCurrent() ? outcome : 'cancelled'); return;
      }
      const contextFormat = await contextModelFormat(file, headBuf); if (isStale()) return;
      if (contextFormat && (!await localAdmission.admit(file.size) || isStale())) return;
      const pointCloudFormat = detectPointCloudFormat(file.name, headBuf), landXmlCandidate = format === 'landxml';
      const mergeLayersAtLoad = useViewerStore.getState().mergeLayers;
      oocSession = createStreamingFileOocSession(!landXmlCandidate && canStreamFileOutOfCore({
        fileSize: file.size, headBuf, pointCloudFormat, mergeLayers: mergeLayersAtLoad, kernel: geometryKernel, primary: target.kind === 'primary', serverFirst: !serverAttempted && serverUploadsEnabled() && geometryKernel.serverEnabled, retry: isResourceRetryLoad || options?.tierOverride !== undefined, allowStreaming: true,
      }), metadataAbort.signal);
      const streamingFileOoc = oocSession.active;
      let fileReadStart = performance.now();
      const earlyReadPromise = !contextFormat && !pointCloudFormat && !landXmlCandidate && !headIsZip(headBuf) && !streamingFileOoc ? acquireFileBuffer(file, headFormat !== 'ifcx') : null;
      earlyReadPromise?.catch(() => { /* swallow-ok: re-awaited or dropped if superseded */ });
      beginLoad();

      if (landXmlCandidate && !pointCloudFormat) {
        // A .xml file is handed to the authoritative LandXML parser, which
        // validates its root/namespace while streaming. This keeps legal
        // long XML prologs from forcing a whole-file detection read.
        const [landXml, sourceKeyFingerprint] = await Promise.all([
          import('./ingest/landXmlLoad.js'), computeSourceFingerprintFromBlob(file),
        ]);
        if (isStale()) return;
        modelSourceIdentity = `${file.name}:${sourceKeyFingerprint.hex}`;
        placementIdentity = startLoadSourceIdentity(modelId, file, () => isStale());
        if (target.kind === 'primary') updateModel(modelId, { sourceFingerprint: modelSourceIdentity });
        await landXml.loadLandXmlModel({ file, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace,
          assumedLinearUnit: options?.assumedLinearUnit, landXmlAssumptions: options?.landXmlAssumptions ?? useViewerStore.getState().landXmlGeorefAssumptionSettings,
          isCurrent: () => isCurrent(), setProgress, settleLoadUi,
          openProvisional: target.kind === 'primary' ? (preflight) => landXml.openPrimaryLandXmlProvisional(modelId, preflight) : undefined,
          openFederatedStreamingPlan: target.kind === 'federated'
            ? (preflight, sourceCoordinateInfo, spatialReference, declaredCrs, assumptions) => landXml.openFederatedLandXmlStreamingPlan(modelId, preflight, sourceCoordinateInfo, spatialReference, declaredCrs, () => isCurrent(), assumptions)
            : undefined,
          onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel,
          onError: (message, error) => {
            updateModel(modelId, { loadState: 'error', loadError: message });
            showLoadError(`LandXML parsing failed: ${message}`, 'landxml_parse_failed');
            // A units (#5175) or georef-assumption prompt, only for the failure its choice can fix.
            publishLandXmlRefusalPrompts(message, error, file.name, (retry) => { void loadFileRef.current?.(file, target, { ...options, replacedScene: undefined, supersessionExempt: undefined, freedBefore: undefined, ...retry }); }); // the user's choice starts a fresh load, as Retry does
          },
        });
        return;
      }

      if (contextFormat) {
        format = contextFormat === 'context-source' ? 'glb' : contextFormat;
        await (await import('./ingest/cityModelLoad.js')).runContextModelBranch({ file, contentKind: contextFormat, onSourcePrepared: prepareContextSource, onIdentity: (id, pi) => { modelSourceIdentity = id; placementIdentity = pi; if (target.kind === 'primary') updateModel(modelId, { sourceFingerprint: id }); }, signal: metadataAbort.signal, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, loadSibling: (sibling, name) => { void loadFileRef.current?.(sibling, { kind: 'federated', modelId: crypto.randomUUID(), name, loadedAt: Date.now() }); }, onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `city_model_${code.replace(/-/g, '_')}`); }, ...(options?.siteContextArrival ? { arrival: options.siteContextArrival } : {}) }); return;
      }

      if (!pointCloudFormat && (headFormat === 'ifc' || headIsZip(headBuf))) {
        format = 'ifc';
        if (headFormat === 'ifc') earlyScout?.attach({ modelId, fileName: file.name, trace, isCurrent, onFirstAppend: (ms) => { firstAppendGeometryBatchMs ??= ms; }, onFirstVisible: (ms) => { firstVisibleGeometryMs ??= ms; } });
        else { if (!await localAdmission.admit(file.size)) return; earlyScout?.cancel(); }
      } else { earlyScout?.cancel(); }
      const acquired: AcquiredBuffer = pointCloudFormat
        ? { buffer: headBuf, view: new Uint8Array(headBuf), isShared: false }
        : streamingFileOoc
          ? { buffer: new ArrayBuffer(0), view: new Uint8Array(0), isShared: false }
          : await (earlyReadPromise ?? (fileReadStart = performance.now(), acquireFileBuffer(file, headFormat !== 'ifcx'))); // IFCX is JSON: never a SAB (#647)
      // The one source buffer; ArrayBuffer-only APIs copy at their call site (ingest/sourceBuffers.ts).
      let buffer: ArrayBuffer | SharedArrayBuffer = acquired.buffer;
      const fileReadMs = performance.now() - fileReadStart;
      trace.record('file.read', fileReadStart, fileReadStart + fileReadMs);
      const oocIdentity = oocSession.bindPlacementIdentity((identity) => {
        if (useViewerStore.getState().models.get(modelId)?.sourceFile === file) updateModel(modelId, { sourceContentHash: identity });
      }, isStale);
      if (oocIdentity) {
        placementIdentity = oocIdentity.finally(() => trace.milestone('placement.identityReady'));
      } else if (!pointCloudFormat) {
        placementIdentity = startLoadSourceIdentity(modelId, file, () => isStale(), acquired.view)
          .finally(() => trace.milestone('placement.identityReady'));
      }
      console.log(
        `[useIfc] File: ${file.name}, size: ${fileSizeMB.toFixed(2)}MB` +
          (pointCloudFormat
            ? ` — point cloud, streaming from Blob (no whole-file read)`
            : streamingFileOoc
              ? ` — streaming out-of-core from File (no contiguous SAB)`
              : `, read in ${fileReadMs.toFixed(0)}ms${acquired.isShared ? ' (streamed→SAB)' : ''}`),
      );

      let textureBitmaps: TextureBitmapStore | null = null;
      if (!pointCloudFormat && !streamingFileOoc) {
        // Only an archive pays the ArrayBuffer copy; the magic check reads `headBuf`.
        const zipContents = headIsZip(headBuf) ? await trace.span('source.unwrap', () => unwrapIfcZipWithResources(sourceArrayBuffer(buffer, 'source.zipInput'), localAdmission.archiveModelLimit())) : null;
        if (zipContents) buffer = zipContents.model;
        appearanceLoad = modelAppearanceAssets.begin(modelId);
        textureBitmaps = await appearanceLoad.decode(zipContents ?? NO_ARCHIVE_IMAGES);
      }

      loadedBufferByteLength = streamingFileOoc ? file.size : buffer.byteLength;
      const sourceKeyFingerprint = streamingFileOoc
        ? await trace.span('source.fingerprint', () => computeSourceFingerprintFromBlob(file))
        : trace.span('source.fingerprint', () => computeSourceFingerprint(new Uint8Array(buffer)));
      if (isStale()) return;
      modelSourceIdentity = `${file.name}:${sourceKeyFingerprint.hex}`;
      if (target.kind === 'primary' && !options?.ifcxOverlays) updateModel(modelId, { sourceFingerprint: modelSourceIdentity });
      format = pointCloudFormat ?? (streamingFileOoc ? 'ifc' : detectFormat(buffer instanceof ArrayBuffer ? buffer : headBuf));

      if (!serverUploadsEnabled() && format === 'ifc' && !await localAdmission.admit(loadedBufferByteLength)) return;
      if (geometryKernel.refuseSource(format, loadedBufferByteLength, { modelId, activity, onLoadError: options?.onLoadError })) { settleLoadUi(); return; }

      // The branches below share one context (`LoadBranchContext`, ingest/modelFinalize.ts).
      const branch: LoadBranchContext = { file, modelId, targetKind: target.kind, fileSizeMB, totalStartTime, wasHidden, trace, isStale, isCurrent,
        showLoadError, settleLoadUi, setProgress, updateModel, setGeometryResult, setIfcDataStore, finalize: finalizeModel };
      // LAS / LAZ point clouds: stream chunks straight to the renderer (ingest/pointCloudModelLoad.ts).
      if (format === 'las' || format === 'laz' || format === 'ply' || format === 'pcd' || format === 'e57' || format === 'pts' || format === 'xyz') {
        const { loadPointCloudModel } = await import('./ingest/pointCloudModelLoad.js'); if (isStale()) return; // lazy, like the IFCX and GLB branches: keeps their ingest code off the boot path
        await loadPointCloudModel({ ...branch, format, activity, setError, ownStreamCanceller: (cancel) => { cancelOwnedStream = cancel; } });
        return;
      }

      // IFCX files must be parsed client-side (server only supports IFC4 STEP)
      if (format === 'ifcx') {
        const { loadIfcxModel } = await import('./ingest/ifcxModelLoad.js'); if (isStale()) return;
        await loadIfcxModel({ ...branch, buffer, overlays: target.kind === 'primary' ? options?.ifcxOverlays : undefined, describeSession: () => `mine=${currentSession}, current=${loadSessionRef.current}` });
        return;
      }

      if (format === 'glb' && (await import('../lib/site-context/site-context-glb.js')).isSiteContextGlbHead(headBuf)) { await (await import('./ingest/siteContextLoad.js')).loadSiteContextModel({ buffer, onSourcePrepared: prepareContextSource, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, loadSibling: (sibling, name) => { void loadFileRef.current?.(sibling, { kind: 'federated', modelId: crypto.randomUUID(), name, loadedAt: Date.now() }); }, ...(options?.siteContextArrival ? { arrival: options.siteContextArrival } : {}), onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `site_context_${code.replace(/-/g, '_')}`); } }); return; } // before the generic GLB branch: a site-context GLB carries its own frame and semantics
      if (format === 'glb') { const { loadGlbModel } = await import('./ingest/glbModelLoad.js'); if (isStale()) return; await loadGlbModel({ ...branch, buffer, appearanceLoad }); return; } // GLB files: parse directly to MeshData (no data model, geometry only)
      if (format === '3dm') { await (await import('./ingest/rhinoLoad.js')).loadRhino3dmModel({ buffer, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, signal: metadataAbort.signal, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `rhino3dm_${code.replace(/-/g, '_')}`); } }); return; }  // awaited, never returned as a promise: the `finally` below aborts `metadataAbort`, which would cancel the read mid-flight.

      // Snapshot load-time tessellation inputs (#540/#1107) so the cache key and GeometryProcessor agree.
      const geometryModeAtLoad = useViewerStore.getState().geometryMode;
      const skipSmallCutsAtLoad = geometryModeAtLoad === 'fast';
      // Tier override wins (resource retry / `?geomTier=`); else fast-mode size tier or default medium.
      const loadTessellationTier = options?.tierOverride ?? resolveLoadTessellationTier(fileSizeMB, geometryModeAtLoad);
      // Filename-safe cache key pinned to FORMAT_VERSION; compact rows (v29) live under `-cg`.
      const cacheKeyFor = (compactRecords: boolean) => buildGeometryCacheKey(loadedBufferByteLength, sourceKeyFingerprint.hex, mergeLayersAtLoad, undefined, skipSmallCutsAtLoad, loadTessellationTier, compactRecords);
      const compactKey = compactGeometryExpected(target.kind, loadedBufferByteLength);
      const cacheKey = cacheKeyFor(compactKey);
      const compactSizeForLoad = compactCellSizeOnce(target.kind, loadedBufferByteLength);
      console.log(`[useIfc] loadFile "${file.name}" session=${currentSession} mergeLayers=${mergeLayersAtLoad} geomMode=${geometryModeAtLoad} tier=${loadTessellationTier ?? 'medium'} cacheKey=${cacheKey}`);

      const cachePlan = streamingFileOoc ? { tier: 'none' as const, shouldCache: false } : geometryKernel.cachePlan(planCacheWrite(loadedBufferByteLength, {
        meshOnlyEnabled: isMeshOnlyCacheEnabled(),
        minSize: CACHE_SIZE_THRESHOLD,
        maxSourceSize: CACHE_MAX_SOURCE_SIZE,
        maxMeshOnlySize: CACHE_MESH_ONLY_MAX_SIZE,
      }));

      // Texture-carrying .ifcZIPs bypass the cache READ (#1781): the format
      // cannot persist UVs/textures, so any existing entry — including one
      // written before texture support shipped — would serve the model
      // permanently untextured. Mirrors the cache-write skip below.
      if (cachePlan.shouldCache && !textureBitmaps) {
        loadStage = 'cache-lookup';
        if (await loadFromLocalCache({ ...branch, target, buffer, dropSourceBuffer: () => { buffer = new ArrayBuffer(0); }, format, compactKey, cacheKeyFor, compactSizeForLoad,
          cacheTier: cachePlan.tier, loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad, isResourceRetryLoad, activity, earlyScout,
          placementIdentity: () => placementIdentity, loadFromCache, loadFederatedFromCache, revalidateServedCacheHit }) || isStale()) return;
      }

      if (target.kind === 'primary' && format === 'ifc' && !mergeLayersAtLoad && !textureBitmaps && serverUploadsEnabled() && geometryKernel.serverEnabled) {
        if (!serverAttempted && await tryServer({ byteLength: loadedBufferByteLength })) return;
      }
      if (format === 'ifc' && !await localAdmission.admit(loadedBufferByteLength)) return;
      setProgress({ phase: 'Starting geometry streaming', percent: 10 });
      let opfsCapturedScene: import('./sceneSnapshotWrite.js').CapturedScene | null = null;
      let resolvedCacheTier: string = cachePlan.tier;
      const opfsWriteEligible = !streamingFileOoc && isOpfsCacheEnabled() && geometryKernel.kind === 'exact' && target.kind === 'primary' && !textureBitmaps && !headIsZip(headBuf) && !options?.ifcxOverlays
        && typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function' && typeof Worker === 'function'
        && opfsSizeEligible(buffer.byteLength);
      const coldCaptureMod = (target.kind === 'primary' && !textureBitmaps && (cachePlan.shouldCache || opfsWriteEligible))
        ? await importOptionalChunk(() => import('./coldSceneCapture.js'), error => console.warn('[useIfc] Optional scene capture unavailable:', error)) : null;
      if (isStale()) return;
      const coldSceneCapture: ColdSceneCapture | null = coldCaptureMod
        ? coldCaptureMod.armColdSceneCapture(isStale, trace, modelId, opfsWriteEligible ? { onCaptured: (c) => { opfsCapturedScene = c; }, skipLegacyWrite: true } : undefined)
        : null;
      if (target.kind === 'primary') setGeometryStreamingActive(true);

      // From here the WASM tessellation path runs, so a resource-limit failure
      // downstream (stall / worker crash / OOM) is one a lower tier can help —
      // record the tier we attempted for the retry decision in the catch.
      attemptedTessellationTier = geometryKernel.kind === 'exact' ? loadTessellationTier : null;

      // Initialize geometry processor first (WASM init is fast if already loaded)
      // Reuses the merge-layers snapshot taken above for the cache key so the
      // key and the WASM tessellation always agree (issues #540, #1107).
      let globalPlanArmed = false; // the pool armed the global instance plan for this load (exact kernel)
      const geometryProcessor = new GeometryProcessor({
        // Auto-low vertex density for heavy models (or `?geomTier=` override);
        // `undefined` keeps the engine default (medium, full-density curves).
        // Must match the tier folded into `cacheKey` above so the cached bytes
        // and the live tessellation agree (issues #540, #1107).
        tessellationQuality: loadTessellationTier,
        // Skip tiny detail boolean cuts in `fast` mode for quick first paint
        // (#1286); `exact` mode keeps every cut. Must match the flag folded into
        // `cacheKey` above so cached bytes and live tessellation agree (#540, #1107).
        skipSmallCuts: skipSmallCutsAtLoad,
        preferNative: false,
        // Issue #540: snapshot at load time so the WASM bridge applies
        // the flag before the first parseMeshes* call.
        mergeLayers: mergeLayersAtLoad,
        // GPU instancing (#1912 step 2): enabled for every load, primary and
        // federated. It used to be primary-only — the scene's instanced
        // templates were untagged, so a federated model's opaque repeated
        // occurrences would land in shards the federated path never consumed
        // and silently dropped. `addInstancedShard` now takes an owning
        // `modelIndex` (#2172) and the federated finalize branch below
        // forwards its collected shards with that model's index + its
        // express-id offset, so the shards this produces have somewhere to
        // go.
        enableInstancing: true, deferMainThreadInit: true,
        gpuParametricClassMask: getGlobalRenderer()?.isGpuTessellationEnabled() === false ? undefined : getGpuTessellationAdmission() || undefined,
      }); configureGlobalInstancing(geometryProcessor, { recordArm: target.kind === 'primary', onDecision: (ran) => { globalPlanArmed = ran; } }); // the plan's flag incl. its PostHog ramp, for this load's pool only
      // Armed BEFORE init() so an engine-init failure still frees whatever the
      // partially-initialised bridge allocated (dispose() is a no-op when it
      // allocated nothing).
      geometryHandle = createGeometryProcessorDisposer(() => geometryProcessor.dispose()); configureOutOfCore(geometryProcessor, { primary: target.kind === 'primary', retry: isResourceRetryLoad || options?.tierOverride !== undefined, isCurrent }); // out-of-core incl. its PostHog ramp, for this load's pool only
      if (streamingFileOoc) { geometryProcessor.outOfCore = true; geometryProcessor.globalInstancing = false; } // a streamed load read no whole file: keep the arm it streamed under
      loadStage = 'engine-init';
      // Preserve the File-based prewarm threshold. Charge private copies for the unwrapped source.
      const willUseWorkerPool = geometryKernel.kind === 'exact' && fileSize >= ADAPTIVE_SYNC_THRESHOLD_BYTES
        && canRunWorkerPool(loadedBufferByteLength);
      // Fetch load-only parser code beside the engine. A failed chunk load
      // still leaves the main-thread parser available for this request.
      const [, , parserBrowser] = await trace.span('engine.init', () => Promise.all([
        willUseWorkerPool ? (void prewarmSharedWasmModule(), Promise.resolve()) : geometryProcessor.init(),
        compactSizeForLoad().then((size) => { geometryProcessor.compactCellSize = size; }),
        import('@ifc-lite/parser/browser').catch((error: unknown) => {
          console.warn('[useIfc] Parser worker code unavailable:', error);
          return null;
        }),
      ]));
      if (isStale()) return;
      loadStage = 'parse';
      // #924: RTC-invariant per-entity geometry fingerprints for model-compare.
      geometryProcessor.enableGeometryHashes();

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
          memoryAccounting.setSourceBytes(loadedBufferByteLength);
        } else if (buffer instanceof SharedArrayBuffer) {
          sharedSource = buffer;
          memoryAccounting.setSourceBytes(buffer.byteLength);
        } else {
          sharedSource = new SharedArrayBuffer(buffer.byteLength);
          new Uint8Array(sharedSource).set(countCopy('source.sharedSource', new Uint8Array(buffer)));
          buffer = sharedSource;
          memoryAccounting.setSourceBytes(buffer.byteLength);
        }
      }

      // #2183: after a completed load (an after-load job, dropped with the model), compact the store's source and drop this scope's raw-buffer
      // bindings (closures here share one context, so any survivor would pin the whole file).
      const compactSourceAfterLoad = (store: IfcDataStore) => void runAfterModelSettled({ job: 'source-compaction', modelId, store }, () => void compactSource(store.source)
        .then((o) => { if (o === 'compacted') { buffer = new ArrayBuffer(0); sharedSource = null; } }));

      // Data model parsing runs IN PARALLEL with geometry streaming.
      // Default path: parser runs in a Web Worker via WorkerParser, both
      // workers + main share the same SharedArrayBuffer source, and the
      // main thread never blocks on parse.
      // Fall back to main-thread parsing when isolation or worker startup fails.
      modelCompletion = createModelLoadCompletion(metadataAbort.signal,
        err => console.error('[useIfc] Data model parsing failed:', err));
      const dataStorePromise = modelCompletion.metadata, scanOutcome = createStepScanOutcome(file.name);
      if (target.kind === 'primary') void appearanceLoad?.finishAfter(dataStorePromise, () => useViewerStore.getState().models.get(modelId));

      const onPartialDataStore = (partialStore: IfcDataStore) => {
        if (isStale()) return;
        if (spatialReadyMs === null) {
          spatialReadyMs = trace.milestone('parser.spatialReady');
          console.log(`[useIfc] Spatial tree ready for ${file.name} at ${spatialReadyMs.toFixed(0)}ms`);
        }
        if (partialStore.spatialHierarchy && partialStore.spatialHierarchy.storeyHeights.size === 0 && partialStore.spatialHierarchy.storeyElevations.size > 1) {
          const calculatedHeights = calculateStoreyHeights(partialStore.spatialHierarchy.storeyElevations);
          for (const [storeyId, height] of calculatedHeights) {
            partialStore.spatialHierarchy.storeyHeights.set(storeyId, height);
          }
        }
        // PRIMARY only: setIfcDataStore writes the ACTIVE model. A federated
        // add must not touch model #1's store — it wires its own via
        // finalizeModel → addModel once dataStorePromise resolves.
        if (target.kind === 'primary') setIfcDataStore(partialStore);
      };

      const onFullDataStore = (dataStore: IfcDataStore) => {
        if (isStale()) return;
        metadataCompleteMs = trace.milestone('parser.complete');
        if (dataStore.spatialHierarchy && dataStore.spatialHierarchy.storeyHeights.size === 0 && dataStore.spatialHierarchy.storeyElevations.size > 1) {
          const calculatedHeights = calculateStoreyHeights(dataStore.spatialHierarchy.storeyElevations);
          for (const [storeyId, height] of calculatedHeights) {
            dataStore.spatialHierarchy.storeyHeights.set(storeyId, height);
          }
        }
        // PRIMARY only (active-model write); federated wires via finalizeModel.
        if (target.kind === 'primary') setIfcDataStore(dataStore);
        console.log(`[useIfc] Data model parsing complete for ${file.name}: ${metadataCompleteMs.toFixed(0)}ms`);
        memoryAccounting.endPhase('parser-worker');
        memoryAccounting.recordPhase({ phase: 'parser-complete' });
        modelCompletion?.setMetadata(dataStore);
      };

      const runMainThreadParser = async (): Promise<IfcDataStore> => {
        if (!geometryProcessor.getApi()) await geometryProcessor.init();
        if (metadataAbort.signal.aborted || isStale()) throw new DOMException('Metadata load cancelled', 'AbortError');
        const parserWasmApi = geometryProcessor.getApi();
        const source = streamingFileOoc ? await oocSession.resolveMainThreadSource(file) : buffer;
        if (metadataAbort.signal.aborted || isStale()) throw new DOMException('Metadata load cancelled', 'AbortError');
        return trace.span('parser.mainThread', () => new IfcParser().parseColumnar(source, {
          wasmApi: parserWasmApi ?? undefined, preScannedEntityIndex: parserEntityIndexHandoff.getLatest(),
          onSpatialReady: onPartialDataStore, onDiagnostic: scanOutcome.onDiagnostic,
        }));
      };

      let workerParserInstance: (WorkerParser & EntityIndexSink) | null = null;
      const parserWaitBudgetMs = Math.min(10_000, Math.max(1_000, fileSizeMB * 8));
      // File geometry can publish an index before it hands over the shared source.
      const parserEntityIndexHandoff = forwardEntityIndexTo(() => workerParserInstance, streamingFileOoc || (useParserWorker && fileSizeMB >= 32), streamingFileOoc ? null : parserWaitBudgetMs);
      const sourceFingerprint = createSourceFingerprintCell(sharedSource, useParserWorker);
      const fastRun = geometryKernel.kind === 'exact' && !streamingFileOoc ? claimFastGeometry(file, geometryProcessor.meshingSettings(), { target: target.kind, sourceIsFile: loadedBufferByteLength === file.size, compactRecords: isCompactCellSize(geometryProcessor.compactCellSize) }) : null;
      if (fastRun) trace.milestone('geometry.fastPathClaim'); // the benchmark's fast-path wait starts here
      const geometryWillEmitEntityIndex = !fastRun && useParserWorker && willUseWorkerPool;

      const startDataModelParsing = () => {
        if (metadataAbort.signal.aborted || isStale()) { geometryHandle?.parseSettled(); return; }
        metadataStartMs = trace.milestone('parser.start');
        console.log(`[useIfc] Data model parsing start for ${file.name}: ${metadataStartMs.toFixed(0)}ms (${useParserWorker ? 'worker' : 'main-thread'})`);
        memoryAccounting.beginPhase('parser-worker');
        memoryAccounting.recordPhase({ phase: 'parser-start' });

        const workerAttempt = (): Promise<IfcDataStore> => {
          const parserSource = oocSession.getBlockedSource() ?? sharedSource;
          if (!useParserWorker || !parserSource || !parserBrowser) return Promise.reject(new Error('parser worker disabled (no SAB / native file)'));
          // Keep the existing non-deferred atom policy while qualifying source ownership.
          const worker = new parserBrowser.WorkerParser();
          workerParserInstance = worker;
          if (streamingFileOoc) parserEntityIndexHandoff.release();
          return worker.parseColumnar(parserSource, {
            signal: metadataAbort.signal,
            trace,
            sourceFingerprint, lazyIndexes: geometryProcessor.outOfCore === true, // lazy parser indexes only where out-of-core is armed
            onSpatialReady: onPartialDataStore, onDiagnostic: scanOutcome.onDiagnostic,
            waitForEntityIndex: geometryWillEmitEntityIndex,
            onMemorySnapshot: (snapshot) => {
              if (snapshot.jsHeapBytes !== undefined) {
                memoryAccounting.recordWorkerMemory('parser', snapshot.jsHeapBytes);
              }
              memoryAccounting.recordPhase({
                phase: 'parser-transport',
                transportBytes: snapshot.transportBytes,
              });
            },
          });
        };

        workerAttempt()
          .catch((err) => {
            if (metadataAbort.signal.aborted || isStale()) throw err;
            console.warn('[useIfc] Parser worker failed, falling back to main-thread parse:', err);
            memoryAccounting.recordPhase({ phase: 'parser-worker-fallback' });
            return runMainThreadParser();
          })
          .then(dataStore => { if (!isStale()) scanOutcome.settle(dataStore, toast.info); onFullDataStore(dataStore); })
          .catch((err) => {
            if (metadataAbort.signal.aborted || isStale()) return;
            metadataFailedMs = trace.milestone('parser.failed');
            console.log(`[useIfc] Data model parsing failed for ${file.name}: ${metadataFailedMs.toFixed(0)}ms`);
            memoryAccounting.recordPhase({ phase: 'parser-failed' });
            modelCompletion?.failMetadata(err);
          })
          .finally(() => { parserEntityIndexHandoff.clear(); geometryHandle?.parseSettled(); });
      };

      const fallbackIdentity = () => placementSourceIdentity(file, () => isStale());
      const handleBlockedSource = (blocked: Parameters<StreamingFileOocSession['onBlockedSource']>[0], identity: string | undefined) => { if (!isStale() && !metadataAbort.signal.aborted) oocSession.onBlockedSource(blocked, identity, fallbackIdentity, startDataModelParsing); };
      const triggerOocParserFallback = () => { if (streamingFileOoc && !isStale() && !metadataAbort.signal.aborted && oocSession.isParserPending()) oocSession.onFallbackToDirectFile(fallbackIdentity, startDataModelParsing); };

      geometryHandle.parseScheduled();
      if (!streamingFileOoc) setTimeout(startDataModelParsing, 0);

      let metadataStartMs: number | null = null, spatialReadyMs: number | null = null, metadataCompleteMs: number | null = null, metadataFailedMs: number | null = null;
      // The stream's accumulators and publication (ingest/geometryStreamState.ts); the scout may set the first-paint marks too.
      const firstPaint: FirstPaintMarks = {
        get appendMs() { return firstAppendGeometryBatchMs; }, set appendMs(ms) { firstAppendGeometryBatchMs = ms; },
        get visibleMs() { return firstVisibleGeometryMs; }, set visibleMs(ms) { firstVisibleGeometryMs = ms; },
      };
      const streamCtx: GeometryStreamStateContext = {
        file, modelId, targetKind: target.kind, fileSizeMB, trace, isStale, kernelKind: geometryKernel.kind, globalPlanArmed: () => globalPlanArmed,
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
        loadStage = 'geometry-stream';
        memoryAccounting.beginPhase('geometry');
        const geometryView = streamingFileOoc ? new Uint8Array(0) : (sharedSource ? new Uint8Array(sharedSource) : new Uint8Array(buffer));
        const describeSession = () => `mine=${currentSession}, current=${loadSessionRef.current}`;
        const facts: StreamFacts = {
          get loadDiagnostics() { return loadDiagnostics; }, set loadDiagnostics(d) { loadDiagnostics = d; },
          get skippedHungElements() { return skippedHungElements; }, set skippedHungElements(s) { skippedHungElements = s; },
          get omittedTypeRecords() { return omittedTypeRecords; }, set omittedTypeRecords(n) { omittedTypeRecords = n; },
        };
        // The streamed finalize (ingest/streamedModelFinalize.ts): publish, then the cache write.
        const finalizeStreamed = (outcome: GeometryStreamOutcome) => finalizeStreamedModel({
          file, modelId, target, trace, isStale, isCurrent, describeSession, session: () => currentSession, dataStorePromise, scanOutcome, facts, live,
          cachePlan, cacheKeyFor, saveToCache, sourceBuffer: () => buffer, placementIdentity: () => placementIdentity,
          sampledFingerprint: sourceKeyFingerprint.hex, headBuf, mergeLayers: mergeLayersAtLoad, loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
          opfsWriteEligible, opfsCapturedScene: () => opfsCapturedScene, coldCaptureMod, coldSceneCapture, noteCacheTier: (tier) => { resolvedCacheTier = tier; },
          finalize: finalizeModel, compactSourceAfterLoad, updateModel, showLoadError, activity, modelCompletion, appearanceLoad,
        }, outcome);
        await runGeometryStream({
          ...streamCtx, target, isCurrent, describeSession, geometryKernel, loadedBufferByteLength, parserEntityIndexHandoff, oocSession, geometryHandle,
          dataStorePromise, streamWatchdog, facts, setGeometryStreamingActive, triggerOocParserFallback, finalizeStreamed,
          onStreamOpened: (abort) => { abortGeometry = abort; },
          request: () => ({
            processor: geometryProcessor, view: geometryView, fileSizeMB, stallPhaseHandle,
            existingSab: sharedSource ?? undefined, sharedRtcOffset: target.kind === 'federated' ? target.sharedRtcOffset : undefined,
            onEntityIndex: parserEntityIndexHandoff,
            sourceFingerprint, trace, modelId, activity, fastRun,
            ...(streamingFileOoc ? { file, onBlockedSource: handleBlockedSource } : {}),
          }),
        }, stream);
      } catch (err) {
        oocSession.cleanup(() => geometryHandle?.parseSettled());
        if (stream.closeIterator) {
          await stream.closeIterator();
        }
        // The parser worker may be parked in `waitForEntityIndex` (the aborted
        // geometry pre-pass would have unblocked it); it self-terminates on its
        // own watchdog. Swallow the now-orphaned dataStorePromise rejection so
        // it doesn't surface as an unhandled rejection.
        void dataStorePromise.catch(() => {});
        if (isStale()) return;
        console.error('[useIfc] Error in processing:', err);
        // A WASM engine-load failure (e.g. the geometry binary 404'd) surfaces
        // here as a cryptic `compile on 'WebAssembly'` TypeError — humanise it
        // and tag the captured exception so it is filterable in error tracking.
        const kind = classifyLoadError(err, 'geometry_processing');
        // The stall / worker-crash / OOM failures land HERE, not in the outer
        // catch — retry once at lower detail before surfacing a dead end.
        const failureProps = geometryFailureCaptureProps({ fileSizeMB, stallPhaseHandle, watchdog: streamWatchdog, wasHidden: wasHidden() });
        if (await tryResourceRetry(err, kind, 'geometry_processing', failureProps)) return;
        // A stale deployment gets the reload notice, not a generic error (#5609). #7955: a retained run out of memory words its own, and retries exact.
        const kernelFailure = geometryKernel.loadFailure?.(err), geometryError = kernelFailure?.message ?? formatLoadError(err, file.name, 'geometry_processing');
        // Terminal, like the outer catch: a model left 'streaming-geometry' reads as still loading (and resumable).
        updateModel(modelId, { loadState: 'error', loadError: geometryError });
        if (surfaceStaleDeployment(err)) noteStaleDeploymentLoadFailure(file); // resumed after the reload
        else showLoadError(geometryError, kind, kernelFailure?.retry);
        activity.error = geometryError;
        // Flat properties: posthog-js spreads this object onto the event, so a
        // wrapper key would bury `error_kind` in an unfilterable nested blob.
        attachCapturedLoad(file, posthog.captureException(err, {
          context: 'geometry_processing',
          ...errorCaptureProps(err, 'geometry_processing'),
          load_stage: loadStage,
          is_retry: options?.isResourceRetry === true,
          ...failureProps,
        }));
        settleLoadUi();
        return;
      }

      if (isStale()) {
        console.warn(`[useIfc] post-stream ABORTED: stale session (mine=${currentSession}, current=${loadSessionRef.current})`);
        return;
      }

      // Both callers need a registered model. Primary cache writes stay in
      // the existing background finalizer; federation awaits its alignment.
      loadStage = 'finalize';
      if (target.kind === 'federated' && stream.finalizePromise) {
        await stream.finalizePromise;
      } else if (stream.finalizePromise) {
        await modelCompletion.modelReady;
      }
      if (isStale()) return; if (stream.contentRefused) { settleLoadUi(); return; } // the error card ends a refused load, not success telemetry
      const { seenMeshCount, seenVertexCount, seenTriangleCount, streamCompleteMs, finalCsgFailures, compactRecords } = stream.state;

      if (firstVisibleGeometryMs === null && firstAppendGeometryBatchMs !== null) {
        const how = await nextPaintOrTimeout(250);
        if (firstVisibleGeometryMs === null && isCurrent()) {
          firstVisibleGeometryMs = trace.milestone('geometry.firstVisible', how === 'paint' ? undefined : firstAppendGeometryBatchMs);
          console.log(`[useIfc] First visible geometry for ${file.name}: ${firstVisibleGeometryMs.toFixed(0)}ms`);
        }
      }

      const totalElapsedMs = trace.finish({ loadPath: 'wasm', cacheTier: resolvedCacheTier });
      const totalVertices = seenVertexCount;
      console.log(`[ifc-lite] ${file.name} (${fileSizeMB.toFixed(1)}MB) → ${seenMeshCount} meshes, ${(totalVertices / 1000).toFixed(0)}k verts in ${(totalElapsedMs / 1000).toFixed(1)}s`);
      const totalTriangles = seenTriangleCount;
      // Single home for this payload — see `utils/loadTelemetry.ts` for why
      // `was_hidden: false` and `total_csg_failures: 0` must survive to the
      // wire. captureModelLoaded also retains the snapshot for the device-loss
      // report (#2624): if the GPU device later dies, its capture can say how
      // big the model on the device was.
      captureModelLoaded(
        {
          ...buildModelLoadedPayload({
            format,
            fileSizeMB,
            loadTarget: target.kind,
            loadPath: 'wasm',
            meshCount: seenMeshCount,
            totalElapsedMs,
            totalVertices,
            totalTriangles,
            fileReadMs,
            metadataCompleteMs,
            firstGeometryBatchMs: firstAppendGeometryBatchMs,
            firstVisibleGeometryMs,
            streamCompleteMs,
            totalCsgFailures: finalCsgFailures,
            wasHidden: wasHidden(), compactRecords: compactRecords.produced(),
          }),
          // Geometry attribution (#2388): the CSG-failure counts this load
          // actually recorded, plus the two fidelity inputs (tier + small-cut
          // skip) that change triangle counts WITHOUT changing the mesh roster
          // and that no failure counter can see. Without these, a repeat of
          // #2388 is unattributable from telemetry. `total_csg_failures` here
          // is the same value `buildModelLoadedPayload` already put on the
          // payload (both read the streaming `complete` event's diagnostics),
          // so the spread below is a same-value overwrite, not a conflicting one.
          ...buildModelLoadedGeometryProps({
            diagnostics: loadDiagnostics,
            skippedHungElements,
            tessellationTier: loadTessellationTier,
            skipSmallCuts: skipSmallCutsAtLoad,
            isResourceRetry: isResourceRetryLoad,
          }),
        },
        { fileSizeMB, totalTriangles, meshCount: seenMeshCount }, trace,
      );
      // Steady-state draw-call/GPU-memory telemetry (issue #1682) — fired
      // separately from ifc_model_loaded because it must wait for the scene
      // to settle (queue drain + fragment finalize), which happens after this
      // summary on large models. Fire-and-forget by design; the stale guard
      // hands off to the newer load's reporter when a load supersedes this one.
      void reportRenderStats({
        fileName: file.name,
        fileSizeMB,
        isStale: () => isStale(),
      });
      // Normalize progress to a terminal state with the loading / streaming
      // flags. A federated georef model runs finalizeModel AFTER the streaming
      // 'Complete' 100% and re-sets progress to 'Aligning georeferenced model'
      // 90%; without this reset it sticks below 100%, and getPickOptions() then
      // reports isStreaming=true forever, disabling ALL element picking once a
      // second model is loaded (#1570).
      settleLoadUi(LOAD_COMPLETE);
    } catch (err) {
      console.error(`[useIfc] loadFile THREW (session=${currentSession}, current=${loadSessionRef.current}):`, err);
      if (isStale()) return;
      const kind = classifyLoadError(err, 'ifc_model_load');

      // Resource-limit recovery — see tryResourceRetry. A failure that reaches
      // this outer catch (rather than the streaming loop's inner one) still
      // qualifies, e.g. an allocation failure outside the stream.
      if (await tryResourceRetry(err, kind, 'ifc_model_load')) return;

      const friendly = formatLoadError(err, fileName, 'ifc_model_load');
      activity.error = friendly;
      if (target.kind === 'federated' || initialized) updateModel(modelId, { // a primary that failed before its reset left the open model alone
        loadState: 'error',
        loadError: friendly,
      });
      if (file && surfaceStaleDeployment(err) && !options?.ifcxOverlays) noteStaleDeploymentLoadFailure(file); // resumed after the reload; a composition is not, so it gets the card
      else showLoadError(friendly, kind);
      // Flat, and enough to identify the failure WITHOUT a stack: a fetch
      // rejection ("Load failed" / "Failed to fetch") carries no frames of
      // ours, so `load_stage` + `error_type` + `online` are all the triage
      // signal there is. See errorCaptureProps in ../lib/load-errors.ts.
      const capture = posthog.captureException(err, {
        context: 'ifc_model_load',
        ...errorCaptureProps(err, 'ifc_model_load'),
        load_stage: loadStage,
        is_retry: options?.isResourceRetry === true,
      });
      if (file) attachCapturedLoad(file, capture);
      settleLoadUi();
    } finally {
      if (!activity.published && isCurrent()) earlyScout?.clearProvisionalIfActive(setGeometryResult);
      earlyScout?.cancel();
      settleResumable?.(); primarySession?.settle(false);
      if (target.kind === 'primary' && pendingPrimarySessionRef.current === sessionOwner) pendingPrimarySessionRef.current = null;
      metadataAbort.abort();
      releaseCanceller(); // #1959: every exit releases its ownership; freeing waits for the parser's raw handle (geometryHandleDisposal)
      try { appearanceLoad?.finishForModel(useViewerStore.getState().models.get(modelId)); }
      finally { oocSession.cleanup(() => geometryHandle?.parseSettled(), true); geometryHandle?.release(); const restore = target.kind === 'primary' ? planReplacedSceneRestore(replacedScene, { initialized, current: isCurrent(), cancelled, modelId, file, freed: Promise.all([options?.freedBefore, geometryHandle?.disposed]) }, (source, reopen, kept) => loadModel(source, reopen, { ...kept, workflowOwner: options?.workflowOwner })) : undefined;
        if (target.kind === 'primary') discardPhantom(file, placeholderSourceFile); if (restore) void restore(); } // decided before discardPhantom drops the failed row; the restore defers itself, so this load's caller reads the failure first
    }
  }, [setLoading, setGeometryStreamingActive, setGeometryProgress, setMetadataProgress, setBoundedGeometryMode, registerModelOffset, upsertModel, updateModel, loadFederatedFromCache, setError, setProgress, setIfcDataStore, setGeometryResult, appendGeometryBatch, updateMeshColors, updateCoordinateInfo, loadFromCache, saveToCache, loadFromServer, revalidateServedCacheHit]);

  const loadFile = useCallback((file: File, target?: LoadTarget, options?: ModelLoadOptions) => { hydrateMutations(); return loadModel({ file }, target, options); }, [loadModel]);
  const loadProcessedModel = useCallback(({ name, ...processedModel }: FiledProcessedModelRequest, target?: LoadTarget, options?: ModelLoadOptions) => {
    hydrateMutations();
    return loadModel({ name, processedModel }, target, options);
  }, [loadModel]);

  useEffect(() => { loadFileRef.current = loadFile; }, [loadFile]);
  return { loadFile, loadProcessedModel };
}

export default useIfcLoader;
