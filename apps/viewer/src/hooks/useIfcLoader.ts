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
import { type FederatedModel, useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { completeInstancedShardSupply, enqueueInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { enqueueGpuParametricBlobs, gpuParametricGeneration, gpuParametricModelGeneration, resetGpuParametricForPrimaryLoad } from '@/store/gpuParametricQueue';
import { getGpuTessellationAdmission } from '../utils/gpuTessellationConfig.js';
import { resolveLoadTessellationTier, isMeshOnlyCacheEnabled } from '../store/constants.js';
import { createModelLoadActivity, handOffToRetry, installModelLoadCanceller, LOAD_COMPLETE, settleOwnedLoadUi, watchLoadSupersession } from './modelLoadCanceller.js';
import type { ModelLoadOptions } from './modelLoadOptions.js';
import { assertWorkflowOwner } from '@/lib/flow/run-session';
import { buildModelLoadedGeometryProps, reportOmittedTypeRecords, reportRefusedLengthUnit, reportSkippedHungElements, warnGeometryDiagnostics } from './modelLoadedGeometryProps.js';
import { planCacheWrite, decideCacheHit, decideCacheLoadOutcome } from './cacheTier.js';
import { createStreamWatchdogState, geometryFailureCaptureProps, pullWithStallWatchdog } from './ingest/geometryStreamWatchdog.js';
import { buildModelLoadReportPatch, type ModelLoadReportFields } from '../lib/loadReport';
import { identifyLoadedPlacementSource, startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { IfcParser, detectFormat, unwrapIfcZipWithResources, type IfcDataStore } from '@ifc-lite/parser';
import { attachTextureBitmaps, type TextureBitmapStore } from '../utils/textureResources.js';
import { modelAppearanceAssets } from '../lib/appearance/model-assets.js';
import type { WorkerParser } from '@ifc-lite/parser/browser';
import { createModelLoadCompletion } from './ingest/modelLoadCompletion.js';
import { pendingPrimarySession, waitForPrimaryInitialization } from './ingest/pendingPrimarySession.js';
import { beginGeometryKernel, runPickStart, claimFastGeometry, ADAPTIVE_SYNC_THRESHOLD_BYTES } from './ingest/geometryEventSource.js';
import { beginEarlyGeometryScout, notifyPrimaryLoadReset } from './ingest/earlyScoutSlot.js';
import { createGeometryStreamScope } from './ingest/geometryStreamScope.js';
import { canStreamFileOutOfCore, createStreamingFileOocSession, type StreamingFileOocSession } from './ingest/streamingFileOoc.js';
import { memoryAccounting } from '../lib/perf/memoryAccounting.js';
import { loadTracer, nextPaintOrTimeout } from '../lib/perf/loadTrace.js';
import { countCopy } from '@ifc-lite/load-trace'; // #6957 full source-copy counters
import { FORMAT_HEAD_BYTES, headIsZip, NO_ARCHIVE_IMAGES, sourceArrayBuffer } from './ingest/sourceBuffers.js';
import { compactSource } from '../lib/source-compaction/source-compaction.js';
import { runAfterModelSettled } from '../lib/perf/afterLoad.js';
import {
  GeometryProcessor,
  canRunWorkerPool,
  prewarmSharedWasmModule,
  geometryAabbAt,
  geometryVolumeAt,
  getGeometryStreamWatchdogMs as getGeometryStreamWatchdogMsImpl,
  type MeshData,
  type CoordinateInfo,
  type EntityWorldAabb,
  type GeometryResult,
  type TessellationQuality,
  type GeometryDiagnostics,
  type SkippedHungElements,
  type StallPhaseHandle,
  type ModelSpatialReference,
} from '@ifc-lite/geometry';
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
import {
  calculateMeshBounds,
  createCoordinateInfo,
  getRenderIntervalMs,
  calculateStoreyHeights,
} from '../utils/localParsingUtils.js';
import { applyColorUpdatesToMeshes } from './meshColorUpdates.js';
// Cache hook
import { useIfcCache, getCached, deleteCached } from './useIfcCache.js';

// Server hook
import { useIfcServer } from './useIfcServer.js';
import { handleServerLoadAttempt } from './ingest/serverLoadAttempt.js';
import { normalizedProcessedModel, type ModelLoadSource } from './ingest/processedModel.js';
import { runProcessedModelLoad, servedModelParts, type ServedModelSink } from './ingest/processedModelLoad.js';

import { prepareGlbViewerModel } from './ingest/glbTextureValidation.js';
import { getMaxExpressId, getViewerSchemaVersion, parseIfcxViewerModel } from './ingest/viewerModelIngest.js';
import { composeIfcxViewerModel, publishIfcxLayerStack } from './ingest/federatedIfcxComposition.js';
import { isLandXmlFileName } from './ingest/landXmlSniff.js';
import { drapeIfGeoRaster } from './ingest/drapeIfGeoRaster.js';
import { createLocalIfcLoadAdmission } from './ingest/confirmLocalIfcAdmission.js';
import { clearLandXmlRefusalPrompts, publishLandXmlRefusalPrompts } from './ingest/landXmlRefusalPrompts.js';
import { applyFederationOffsetToMesh, offsetInstanceKeys } from './ingest/federationOffset.js';
import {
  createGeometryProcessorDisposer,
  type GeometryProcessorDisposer,
} from './ingest/geometryHandleDisposal.js';
import { inspectGaussianAdmission } from './ingest/gaussianAdmission.js';
import { loadGaussianCapture } from './ingest/gaussianLoad.js';
import { detectPointCloudFormat } from './ingest/pointCloudFormat.js';
import { bindPointCloudIdentity } from './ingest/pointCloudIdentity.js';
import { pointCloudSpatialReferenceFromMetadata, preparePointCloudSpatialLoad, settlePointCloudLoadFailure } from './ingest/pointCloudSpatialLoad.js';
import { removePointCloudScanCache } from './ingest/pointCloudScanCache.js';
import { stopCopcLodStream } from './ingest/copc/copcLodStream.js';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import type { FederatedLandXmlStreamingFinalization } from './ingest/federatedLandXmlStreaming.js';
import { extractModelSpatialPlacement, findReferenceSpatialModel } from './ingest/federationAlign.js';
import { finalizeFederatedSpatialPlacement } from './ingest/federatedSpatialFinalize.js';
import { computePointCloudAlignment, unregisterPointCloudAlignment, hasRegisteredPointCloudAlignment, type PointCloudSourceUnit } from './ingest/pointCloudAlignment.js';
import { realignPointCloudsToAnchor } from './ingest/pointCloudAlignmentRealign.js';
import { toast } from '../components/ui/toast.js';
import { posthog } from '../lib/analytics.js';
import { failedPlaceholderDiscard, loadFailureReporter, settleKernelRefusal } from './ingest/loadFailureReport.js';
import { revalidateServedCache, type ServedCacheHit } from './ingest/cacheRevalidation.js';
import { createStepScanOutcome } from './ingest/stepScanOutcome.js'; import { reportRenderStats } from '../utils/renderStatsReport.js';
import { nextFrameOrTimeout } from '../utils/frameWait.js'; import { configureOutOfCore, resetOutOfCoreArm } from '../utils/outOfCoreConfig.js';
import { compactCellSizeOnce, compactGeometryExpected, findServableCacheEntry } from '../utils/compactGeometryLoad.js'; import { configureGlobalInstancing, resetGlobalInstancingArm } from '../utils/gpuInstancingConfig.js';
import { isCompactCellSize, meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import { visibilityWitness } from '../utils/visibilityWitness.js';
import { buildModelLoadedPayload, captureModelLoaded, clearModelLoadedSnapshot, compactRecordsSeen, snapshotFromGeometry } from '../utils/loadTelemetry.js';
import { classifyLoadError, errorCaptureProps, type LoadErrorKind } from '../lib/load-errors.js';
import { formatLoadError } from '../lib/load-error-message.js';
import { beginResumableLoad, noteStaleDeploymentLoadFailure } from '@/lib/reload-resume'; import { captureReplacedScene, planReplacedSceneRestore } from './ingest/primaryReplacement.js';
import { surfaceStaleDeployment } from '../lib/stale-deployment.js';
import { wantsLocalStreaming } from './ingest/unboundedEligibility.js';
import { whenSceneSettled } from '@/lib/scene-settled'; import { hasUnboundedStreamingModel, UNBOUNDED_FEDERATION_REFUSAL_MESSAGE } from '../store/unboundedStreaming.js';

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
 * Upper bound on the "let the last batch paint" frame wait at stream complete.
 * Generous on purpose: on a heavy final batch a *visible* tab's next frame can
 * be several hundred ms out, and this budget exists to bound a HIDDEN tab
 * (where no frame ever arrives), not to cut a real frame short. (#2385)
 */
const COMPLETE_FRAME_WAIT_MS = 1000;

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
    const streaming = wantsLocalStreaming({
      file, primary: target.kind === 'primary', exact: geometryKernel.kind === 'exact',
      merging: useViewerStore.getState().mergeLayers, overlays: !!options?.ifcxOverlays,
    });
    const earlyScout = streaming ? null : beginEarlyGeometryScout(file, target.kind, geometryKernel.kind, options?.isResourceRetry === true);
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
    let replacedScene = options?.replacedScene; // what a failed primary reopens (ingest/primaryReplacement.ts)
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
      let modelSourceIdentity = '';
      let finalizedSourceFile = file;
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

      // One finalizer owns publication and georeference alignment for every load.
      const finalizeModel = async (
        dataStore: IfcDataStore | null,
        geometryResult: GeometryResult | null,
        schemaVersion: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5',
        patch?: { loadState?: 'pending' | 'streaming-geometry' | 'hydrating-metadata' | 'complete' | 'error'; cacheState?: 'none' | 'hit' | 'miss' | 'writing'; loadError?: string | null; pointCloudHandleId?: number; gaussianSplat?: import('./ingest/gaussianIngest.js').GaussianSplatModel; landXmlDocument?: import('./ingest/landXmlSemantics.js').LandXmlTinDocument; sourceSchema?: import('./ingest/landXmlSemantics.js').LandXmlSchema; spatialReference?: ModelSpatialReference; postAlignmentReframe?: boolean; federatedLandXmlStreamingPlan?: FederatedLandXmlStreamingFinalization; landXmlAssumptions?: import('./ingest/landXmlGeorefAssumptions.js').LandXmlGeorefAssumptions } & Pick<ModelLoadReportFields, 'loadPath' | 'tessellationTier' | 'skipSmallCuts'>, // #3927, per-call-site like buildModelLoadReportPatch's doc explains
        // Explicit shard/IFGP arguments keep non-WASM finalizes independent of the streaming locals.
        instancedShards: ArrayBuffer[] = [],
        gpuParametricBlobs: ArrayBuffer[] = [],
      ): Promise<void> => {
        // A complete model carries its identity (#7022); the pass ran beside the load.
        const sourceContentHash = await trace.span('finalize.identityWait', () => placementIdentity);
        if (isStale()) return;
        // Ordering notice (issue #1804): alignment is baked into a scan at
        // ITS load time (an f64 decode-time offset — it cannot be applied
        // retroactively to already-quantised f32 GPU positions). If this
        // IFC model brings a usable IfcMapConversion while scans are
        // already loaded WITHOUT any alignment, tell the user the fix is
        // to reload the scan — silently leaving it misplaced looks like
        // the feature doesn't work. Skipped for point-cloud finalizes
        // (patch.pointCloudHandleId) — those never carry a georef.
        if (patch?.pointCloudHandleId === undefined && dataStore && geometryResult) {
          const st = useViewerStore.getState();
          if (st.pointCloudAssetCount > 0 && !hasRegisteredPointCloudAlignment()) {
            const ownPlacement = extractModelSpatialPlacement(
              dataStore,
              geometryResult.coordinateInfo,
              st.georefMutations.get(modelId),
            );
            if (ownPlacement && computePointCloudAlignment(ownPlacement)) {
              toast.info(
                'Point clouds loaded before this model keep their raw coordinates — '
                + 'reload the scan to align it with the model georeference.',
              );
            }
          }
        }
        if (target.kind === 'federated') {
          if (!dataStore || !geometryResult) {
            throw new Error('Federated model is missing its data store or geometry');
          }
          const spatialFinalize = await finalizeFederatedSpatialPlacement({
            dataStore, geometry: geometryResult, modelId, fileName,
            spatialReference: patch?.spatialReference, landXmlDocument: patch?.landXmlDocument,
            postAlignmentReframe: patch?.postAlignmentReframe, landXmlAssumptions: patch?.landXmlAssumptions,
            federatedLandXmlStreamingPlan: patch?.federatedLandXmlStreamingPlan,
            isCurrent: () => isCurrent(), setProgress,
          });
          if (!spatialFinalize) return;
          const { preAlignment, federationAlignmentStatus, alignmentReference, landXmlAssumptionsApplied, ifcSharedVerticalDatumAssumed } = spatialFinalize;

          // Federation registry: transform expressIds to globally-unique ids.
          const maxExpressId = getMaxExpressId(dataStore, geometryResult.meshes, geometryResult.pointClouds, geometryResult.instancedGeometryAabbs);
          const idOffset = registerModelOffset(modelId, maxExpressId);
          if (idOffset > 0) {
            // Every express id the mesh carries — the element, its texture ref
            // (#1781) and its source representation item (#2985) — moves to the
            // global space together. See `applyFederationOffsetToMesh` for why a
            // partly-shifted mesh resolves to a WRONG entity rather than to none.
            for (const mesh of geometryResult.meshes) {
              applyFederationOffsetToMesh(mesh, idOffset);
            }
            for (const mesh of patch?.landXmlDocument?.rendering.meshProvenance ?? []) mesh.meshExpressId += idOffset;
            for (const asset of geometryResult.pointClouds ?? []) asset.expressId = asset.expressId + idOffset;
            // #924/#1912: instanced-ONLY entities (no flat mesh, so the loop
            // above never touches them) carry the same RAW ids the worker
            // parsed with — re-home them too, or compare's
            // `buildEntityFingerprints` (which subtracts idOffset from every
            // key expecting it to already be global) would derive the wrong
            // localId for every one of them.
            if (geometryResult.instancedGeometryHashes) {
              geometryResult.instancedGeometryHashes = offsetInstanceKeys(geometryResult.instancedGeometryHashes, idOffset);
            }
            if (geometryResult.instancedGeometryAabbs) {
              geometryResult.instancedGeometryAabbs = offsetInstanceKeys(geometryResult.instancedGeometryAabbs, idOffset);
            }
            // Restoring the source frame changes coordinates, never the owning model.
            if (preAlignment?.instancedGeometryAabbs) {
              preAlignment.instancedGeometryAabbs = offsetInstanceKeys(preAlignment.instancedGeometryAabbs, idOffset);
            }
            if (geometryResult.instancedGeometryVolumes) {
              geometryResult.instancedGeometryVolumes = offsetInstanceKeys(geometryResult.instancedGeometryVolumes, idOffset);
            }
          }
          const federatedModel: FederatedModel = {
            id: modelId,
            name: target.name ?? fileName,
            sourceFingerprint: modelSourceIdentity, sourceContentHash,
            ifcDataStore: dataStore,
            landXmlDocument: patch?.landXmlDocument,
            sourceSchema: patch?.sourceSchema,
            geometryResult,
            visible: target.visible ?? true,
            collapsed: target.collapsed ?? (useViewerStore.getState().models.size > 0),
            schemaVersion,
            loadedAt: target.loadedAt ?? Date.now(),
            fileSize: loadedBufferByteLength,
            ...(processedModel ? { processedModel } : { sourceFile: finalizedSourceFile }),
            sourceHandle: options?.sourceHandle,
            idOffset,
            maxExpressId,
            pointCloudHandleId: patch?.pointCloudHandleId, gaussianSplat: patch?.gaussianSplat,
            ...(patch?.spatialReference ? { spatialReference: patch.spatialReference } : {}),
            preAlignment, ...(alignmentReference ? { alignmentReference } : {}),
            federationAlignmentStatus, ifcSharedVerticalDatumAssumed, ...(landXmlAssumptionsApplied ? { landXmlAssumptionsApplied } : {}),
            ...buildModelLoadReportPatch(loadDiagnostics, format, patch, omittedTypeRecords),
          };
          trace.span('finalize.publish', () => useViewerStore.getState().addModel(federatedModel));
          activity.published = true;
          options?.onModelRegistered?.();
          // The registry also holds scans that arrived before any compatible
          // anchor. Once this model is visible to `findReferenceSpatialModel`,
          // recompute all scan matrices atomically against the live anchor.
          // A renderer failure is contained to the scan operation: its registry
          // transaction restores every prior GPU transform, while this valid
          // IFC model remains loaded and the user gets an actionable warning.
          try {
            realignPointCloudsToAnchor(getGlobalRenderer(), findReferenceSpatialModel()?.placement ?? null);
            useViewerStore.getState().setPointCloudAlignmentAvailable(hasRegisteredPointCloudAlignment());
          } catch (error) {
            console.error('[useIfc] point-cloud anchor realignment failed:', error);
            toast.error('Point-cloud realignment failed; existing scan transforms were restored.');
          }
          // GPU-instancing (#1912): forward this model's shards now — NOT during
          // streaming — because the renderer drain re-homes each occurrence's raw
          // entity id by `idOffset`, only known now (registerModelOffset ran above).
          // AFTER addModel: the drain runs in a later task, once React committed it,
          // so Viewport.tsx's `modelIdToIndex` / `modelIdToOffset` see this model.
          if (instancedShards.length > 0) enqueueInstancedShards(modelId, instancedShards, shardGeneration);
          if (gpuParametricBlobs.length > 0) enqueueGpuParametricBlobs(modelId, gpuParametricBlobs, gpuParamGen, gpuParamModelGen);
          completeInstancedShardSupply(modelId, instancedShards.length, shardGeneration); // the whole set, zero included
          return;
        }

        // PRIMARY. Registration needs only `geometryResult`, not `dataStore` (a primary GLB keeps `dataStore: null`).
        let idOffset = 0;
        let maxExpressId = 0;
        if (geometryResult) {
          maxExpressId = getMaxExpressId(dataStore, geometryResult.meshes, geometryResult.pointClouds, geometryResult.instancedGeometryAabbs);
          idOffset = registerModelOffset(modelId, maxExpressId);
        }

        trace.span('finalize.publish', () => updateModel(modelId, {
          ifcDataStore: dataStore,
          landXmlDocument: patch?.landXmlDocument,
          sourceSchema: patch?.sourceSchema,
          geometryResult,
          schemaVersion,
          idOffset,
          maxExpressId,
          loadState: patch?.loadState ?? 'complete',
          cacheState: patch?.cacheState ?? 'none',
          loadError: patch?.loadError ?? null,
          pointCloudHandleId: patch?.pointCloudHandleId, gaussianSplat: patch?.gaussianSplat,
          ...(patch?.spatialReference ? { spatialReference: patch.spatialReference } : {}),
          ...buildModelLoadReportPatch(loadDiagnostics, format, patch, omittedTypeRecords),
        }));
        activity.published = true;
        modelCompletion?.settleModel();
      };
      const prepareContextSource = (prepared: File, bytes: Uint8Array): void => {
        finalizedSourceFile = prepared; loadedBufferByteLength = prepared.size;
        modelSourceIdentity = `${prepared.name}:${computeSourceFingerprint(bytes).hex}`;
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
      if (streaming) {
        const head = await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
        if (isStale()) return;
        if (!headIsZip(head) && detectFormat(head) === 'ifc') {
          const { loadUnboundedIfc } = await import('./ingest/unboundedIfcLoad.js');
          if (isStale()) return;
          await loadUnboundedIfc({
            file, modelId, signal: metadataAbort.signal, isCurrent, onError: showLoadError,
            begin: () => initializeModel('unbounded'),
            publish: () => {
              activity.published = true; trace.finish({ loadPath: 'wasm' });
              settleLoadUi(LOAD_COMPLETE);
            },
          });
          return;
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
        fileSize: file.size, headBuf, pointCloudFormat, mergeLayers: mergeLayersAtLoad, kernel: geometryKernel, primary: target.kind === 'primary', serverFirst: !serverAttempted && serverUploadsEnabled() && geometryKernel.serverEnabled, retry: isResourceRetryLoad || options?.tierOverride !== undefined,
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
        const fingerprint = await computeSourceFingerprintFromBlob(file); if (isStale()) return;
        modelSourceIdentity = `${file.name}:${fingerprint.hex}`;
        placementIdentity = startLoadSourceIdentity(modelId, file, () => isStale());
        if (target.kind === 'primary') updateModel(modelId, { sourceFingerprint: modelSourceIdentity });
        format = contextFormat === 'context-source' ? 'glb' : contextFormat;
        await (await import('./ingest/cityModelLoad.js')).loadCityModel({ file, contentKind: contextFormat, onSourcePrepared: prepareContextSource, signal: metadataAbort.signal, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, loadSibling: (sibling, name) => { void loadFileRef.current?.(sibling, { kind: 'federated', modelId: crypto.randomUUID(), name, loadedAt: Date.now() }); }, onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `city_model_${code.replace(/-/g, '_')}`); }, ...(options?.siteContextArrival ? { arrival: options.siteContextArrival } : {}) }); return;
      }

      if (!pointCloudFormat && (headFormat === 'ifc' || headIsZip(headBuf))) {
        format = 'ifc';
        if (headFormat === 'ifc' && streamingFileOoc) earlyScout?.cancel(); // a streamed load was qualified without the prefix scout
        else if (headFormat === 'ifc') earlyScout?.attach({ modelId, fileName: file.name, trace, isCurrent, onFirstAppend: (ms) => { firstAppendGeometryBatchMs ??= ms; }, onFirstVisible: (ms) => { firstVisibleGeometryMs ??= ms; } });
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

      // LAS / LAZ point clouds: stream chunks straight to the renderer.
      // No on-disk cache, no server upload — the data goes worker → GPU.
      if (format === 'las' || format === 'laz' || format === 'ply' || format === 'pcd' || format === 'e57' || format === 'pts' || format === 'xyz') {
        const renderer = getGlobalRenderer();
        if (!renderer) {
          showLoadError('Renderer not initialised — try again after the viewer mounts.', 'renderer_not_ready');
          updateModel(modelId, { loadState: 'error', loadError: 'renderer-missing' });
          settleLoadUi();
          return;
        }
        // A point cloud dropped before IFC still waits for async WebGPU initialization.
        //
        // The wait REJECTS for two reasons, and they read differently to a
        // user. `RendererDestroyedError`: the viewport unmounted underneath it
        // — `Viewport` builds a new Renderer per mount, so the instance
        // captured above is gone for good and no readiness will ever be
        // published on it (a layout swap, or a StrictMode remount in dev).
        // `RendererDeviceLostError`: the GPU device died mid-drop, which the
        // device-loss toast already reports; the drop still has to stop, since
        // nothing can be streamed into a dead device. Neither is a
        // decode/stream failure, so both are handled here rather than by the
        // outer catch — which would file them as load errors and capture an
        // exception for something that is not one.
        try {
          await renderer.whenReady();
        } catch (err) {
          console.warn('[useIfc] renderer was not usable while waiting for readiness:', err);
          if (isStale()) return;
          const deviceLost = err instanceof Error && err.name === 'RendererDeviceLostError';
          showLoadError(deviceLost
            ? 'The graphics device was lost during the load — reload the page and drop the point cloud again.'
            : 'Viewer was reinitialised during the load — drop the point cloud again.', deviceLost ? 'renderer_device_lost' : 'renderer_destroyed');
          updateModel(modelId, {
            loadState: 'error',
            loadError: deviceLost ? 'renderer-device-lost' : 'renderer-destroyed',
          });
          settleLoadUi();
          return;
        }
        setProgress({ phase: `Streaming ${format.toUpperCase()}`, percent: 5 });
        const blob = file;
        const incCount = useViewerStore.getState().incrementPointCloudAssetCount;
        const setClassCounts = useViewerStore.getState().setPointCloudClassCounts;
        // IfcMapConversion alignment (issue #1804): reuse the SAME
        // reference-model georef federated IFC loads already align to
        // (`findReferenceSpatialModel`) — a point cloud aligns to whichever
        // model is the federation anchor, not necessarily the one just
        // dropped. `null` (no loaded model has a usable IfcMapConversion)
        // leaves the scan at its raw native coordinates, unchanged from
        // before this feature existed. Every format's decoder now consumes
        // the decode-time offset (originally LAS/LAZ-only; extended to
        // E57/PLY/PCD/PTS/XYZ), so alignment applies uniformly — no
        // per-format gate or "unsupported format" toast needed.
        //
        // PR #2623 review: the offset and the aligned matrix's linear
        // factor must agree on a UNIT, and that unit is per-format, not
        // universal (see `pointCloudAlignment.ts`'s module doc). LAS/LAZ
        // coordinates are natively `IfcProjectedCRS.MapUnit`; E57 is
        // metres by spec (ASTM E2807) and PCD/PLY/PTS/XYZ have no format
        // convention so metres is the documented assumption here too.
        const sourceUnit: PointCloudSourceUnit = format === 'las' || format === 'laz' ? 'mapUnit' : 'metre';
        const onPointCloudCancelled = () => {
          activity.cancelled = true;
          useViewerStore.getState().noteLoadCancelled();
          setError(null);
        };
        const updatePointCloudError = (loadError: string) => updateModel(modelId, { loadState: 'error', loadError });
        let spatialLoad: Awaited<ReturnType<typeof preparePointCloudSpatialLoad>>;
        try {
          spatialLoad = await preparePointCloudSpatialLoad(file, format, sourceUnit, () => isCurrent());
        } catch (err) {
          settlePointCloudLoadFailure(err, {
            format, fileName: file.name, modelId, stage: 'preflight', isStale,
            onCancelled: onPointCloudCancelled, updateModelError: updatePointCloudError, showLoadError, settleLoadUi,
          });
          return;
        }
        let { sourceSpatialReference } = spatialLoad;
        const { alignment } = spatialLoad;
        // Publish alignment metadata only while this load owns the session.
        if (isStale()) return;
        const setAlignmentAvailable = useViewerStore.getState().setPointCloudAlignmentAvailable;
        const alignmentEnabled = useViewerStore.getState().pointCloudAlignmentEnabled;
        const [{ ingestPointCloud }] = await Promise.all([import('./ingest/pointCloudIngest.js'), import('@ifc-lite/renderer')]);
        if (isStale()) return;
        const ingest = ingestPointCloud({
          format,
          blob,
          fileName: file.name,
          fileSize: file.size,
          renderer,
          onProgress: setProgress,
          onAssetCountDelta: incCount,
          alignment,
          alignmentEnabled,
          spatialReference: sourceSpatialReference,
          onSpatialMetadata: (metadata) => {
            sourceSpatialReference ??= pointCloudSpatialReferenceFromMetadata(format, metadata);
          },
          // A superseded stream may publish counts until `done` settles.
          onClassCounts: (handleId, counts) => {
            if (isCurrent()) {
              setClassCounts(handleId, counts);
            }
          },
        });
        // Availability is derived from the live registry AFTER ingest
        // (registration is synchronous inside ingestPointCloud): the
        // panel's toggle shows iff at least one loaded scan actually has
        // an alignment registered — never for e.g. a PLY-only session or
        // after a sync ingest failure already rolled the registration back.
        setAlignmentAvailable(hasRegisteredPointCloudAlignment());
        // Expose cancellation to the UI (StatusBar shows a Cancel
        // button while this is non-null). Cleared via the
        // `clearOwnedCanceller` helper below so a later load that
        // installed its own canceller never gets clobbered by our
        // cleanup paths — the helper only nulls the store when the
        // stored function is still ours.
        const { setActiveStreamCanceller } = useViewerStore.getState();
        const cancelStream = () => ingest.streamHandle.cancel();
        cancelOwnedStream = cancelStream;
        setActiveStreamCanceller(cancelStream);
        const clearOwnedCanceller = () => {
          if (useViewerStore.getState().activeStreamCanceller === cancelStream) {
            setActiveStreamCanceller(null);
          }
        };
        // ingestPointCloud's onError callback already runs renderer cleanup
        // + incCount(-1); the outer catch must NOT repeat them or the
        // pointCloudAssetCount will go negative.
        try {
          await ingest.done;
        } catch (err) {
          settlePointCloudLoadFailure(err, {
            format, fileName: file.name, modelId, stage: 'ingest', handleId: ingest.rendererHandle.id, isStale,
            onStale: () => {
              renderer.removePointCloudAsset(ingest.rendererHandle);
              setClassCounts(ingest.rendererHandle.id, null);
              unregisterPointCloudAlignment(ingest.rendererHandle.id);
              setAlignmentAvailable(hasRegisteredPointCloudAlignment());
              removePointCloudScanCache(ingest.rendererHandle.id); stopCopcLodStream(ingest.rendererHandle.id);
              clearOwnedCanceller();
            },
            onCancelled: onPointCloudCancelled, updateModelError: updatePointCloudError,
            showLoadError, onSettled: clearOwnedCanceller, settleLoadUi,
          });
          return;
        }
        clearOwnedCanceller();
        if (isStale()) {
          // A newer load already began. Drop our streamed asset and
          // skip every store/UI mutation so we don't overwrite the
          // newer model's state. The completed stream already published
          // its histogram under this handle and no model was registered
          // for the lifecycle hook to clean up, so drop the counts too.
          renderer.removePointCloudAsset(ingest.rendererHandle);
          setClassCounts(ingest.rendererHandle.id, null);
          unregisterPointCloudAlignment(ingest.rendererHandle.id);
          setAlignmentAvailable(hasRegisteredPointCloudAlignment());
          removePointCloudScanCache(ingest.rendererHandle.id); stopCopcLodStream(ingest.rendererHandle.id);
          return;
        }
        // Primary owns the active-model slots; a federated add must not touch
        // them (finalizeModel's federated branch wires via addModel instead).
        if (target.kind === 'primary') {
          setGeometryResult(ingest.geometryResult);
          setIfcDataStore(ingest.dataStore);
        }
        await finalizeModel(ingest.dataStore, ingest.geometryResult, ingest.schemaVersion, {
          pointCloudHandleId: ingest.rendererHandle.id, loadPath: 'point-cloud',
          ...(sourceSpatialReference ? { spatialReference: sourceSpatialReference } : {}),
        });
        // Every streamed format, primary or federated: the asset takes the
        // global id and model index the model was registered under (#6887).
        bindPointCloudIdentity(renderer, ingest.rendererHandle, modelId, useViewerStore.getState().models);
        // finalizeModel may await federated alignment. Its completion belongs
        // to this session only; do not publish completion telemetry/UI state
        // into a newer load after that await.
        if (isStale()) return;
        void identifyLoadedPlacementSource(modelId, file);
        // Snapshot: points, not meshes - the ingest GeometryResult's zero
        // triangle/mesh totals are placeholders, not measurements, so only the
        // file size is recorded (absent != 0, see ModelLoadedSnapshot).
        captureModelLoaded({ format, file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'point-cloud', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden() }, { fileSizeMB }, trace);
        settleLoadUi(LOAD_COMPLETE);
        return;
      }

      // IFCX files must be parsed client-side (server only supports IFC4 STEP)
      if (format === 'ifcx') {
        setProgress({ phase: 'Parsing IFCX (client-side)', percent: 10 });
        const overlays = target.kind === 'primary' ? options?.ifcxOverlays : undefined; // a composed stack whose base is this file; it replaces the scene, so primary only (#12217)
        try {
          const source = sourceArrayBuffer(buffer, 'source.arrayBuffer');
          const composed = overlays ? await composeIfcxViewerModel([{ buffer: source, name: file.name }, ...overlays], (progress) => { if (isCurrent()) setProgress(progress); }, isCurrent) : null;
          const result = composed ?? await parseIfcxViewerModel(source, setProgress, { isCurrent });
          // Stale-guard-after-await sweep: a newer load (or model removal) may
          // have superseded this one during the parse. IFCX acquires no
          // renderer/registry resource before this point: write nothing.
          if (isStale()) {
            console.warn(`[useIfc] IFCX finalize ABORTED: stale session (mine=${currentSession}, current=${loadSessionRef.current}) — result discarded`);
            return;
          }
          if (target.kind === 'primary') {
            setGeometryResult(result.geometryResult);
            setIfcDataStore(result.dataStore);
          }
          await finalizeModel(result.dataStore, result.geometryResult, result.schemaVersion, { loadPath: 'wasm' });
          if (composed && useViewerStore.getState().models.get(modelId)?.ifcDataStore === result.dataStore) publishIfcxLayerStack(composed, modelId); // whenever the model registered
          if (isStale()) return;
          captureModelLoaded({ format: 'ifcx', file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'wasm', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden() }, snapshotFromGeometry(fileSizeMB, result.geometryResult), trace);
          settleLoadUi(LOAD_COMPLETE);
          return;
        } catch (err: unknown) {
          // Same guard on the error path (#stale-guard sweep): a superseded
          // load's OWN parse failure must not clobber the newer load's model
          // record with an `error` state it never had.
          if (isStale()) {
            console.warn(`[useIfc] IFCX parse failed on an already-stale session (mine=${currentSession}, current=${loadSessionRef.current}) — error discarded:`, err);
            return;
          }
          if (err instanceof Error && err.message === 'overlay-only-ifcx') {
            console.warn(`[useIfc] IFCX file "${file.name}" has no geometry - this appears to be an overlay file that adds properties to a base model.`);
            console.warn('[useIfc] To use this file, load it together with a base IFCX file (select both files at once).');
            showLoadError(`"${file.name}" is an overlay file with no geometry. Please load it together with a base IFCX file (select all files at once).`, 'ifcx_overlay_only');
            updateModel(modelId, { loadState: 'error', loadError: 'overlay-only-ifcx' });
            settleLoadUi();
            return;
          }
          console.error('[useIfc] IFCX parsing failed:', err);
          const message = err instanceof Error ? err.message : String(err);
          updateModel(modelId, { loadState: 'error', loadError: message });
          showLoadError(`${overlays ? 'Federated IFCX loading failed: ' : ''}${classifyLoadError(err) === 'invalid_input' ? formatLoadError(err) : `${overlays ? '' : 'IFCX parsing failed: '}${message}`}`, overlays ? 'ifcx_federated_load_failed' : 'ifcx_parse_failed');
          settleLoadUi();
          return;
        }
      }

      if (format === 'glb' && (await import('../lib/site-context/site-context-glb.js')).isSiteContextGlbHead(headBuf)) { await (await import('./ingest/siteContextLoad.js')).loadSiteContextModel({ buffer, onSourcePrepared: prepareContextSource, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, loadSibling: (sibling, name) => { void loadFileRef.current?.(sibling, { kind: 'federated', modelId: crypto.randomUUID(), name, loadedAt: Date.now() }); }, ...(options?.siteContextArrival ? { arrival: options.siteContextArrival } : {}), onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `site_context_${code.replace(/-/g, '_')}`); } }); return; } // before the generic GLB branch: a site-context GLB carries its own frame and semantics
      if (format === 'glb') { // GLB files: parse directly to MeshData (no data model, geometry only)
        setProgress({ phase: 'Parsing GLB', percent: 10 });

        try {
          const result = await prepareGlbViewerModel(sourceArrayBuffer(buffer, 'source.arrayBuffer'), appearanceLoad!.decode, () => isStale());
          if (!result) return;
          if (target.kind === 'primary') {
            setGeometryResult(result.geometryResult);
            setIfcDataStore(null);
          }
          // Primary keeps the historical null data store (GLB has no entities);
          // a federated add needs the minimal store so finalizeModel can offset
          // ids + register the model (matches the old addModel GLB path).
          await finalizeModel(
            target.kind === 'federated' ? result.dataStore : null,
            result.geometryResult, result.schemaVersion, { loadPath: 'wasm' },
          );

          if (isStale()) return;
          appearanceLoad?.finish(useViewerStore.getState().models.has(modelId));
          captureModelLoaded({ format: 'glb', file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'wasm', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden() }, snapshotFromGeometry(fileSizeMB, result.geometryResult), trace);
          settleLoadUi(LOAD_COMPLETE);
          return;
        } catch (err: unknown) {
          if (isStale()) return;
          console.error('[useIfc] GLB parsing failed:', err);
          const message = err instanceof Error ? err.message : String(err);
          updateModel(modelId, { loadState: 'error', loadError: message });
          showLoadError(`GLB parsing failed: ${message}`, 'glb_parse_failed');
          settleLoadUi();
          return;
        }
      }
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

      // Server is PRIMARY-ONLY; the cache serves both roles (a federated hit
      // registers through finalizeModel like a fresh federated parse).
      // Texture-carrying .ifcZIPs also bypass the cache READ (#1781): the format
      // cannot persist UVs/textures, so any existing entry — including one
      // written before texture support shipped — would serve the model
      // permanently untextured. Mirrors the cache-write skip below.
      if (cachePlan.shouldCache && !textureBitmaps) {
        setProgress({ phase: 'Checking cache', percent: 5 });
        loadStage = 'cache-lookup';
        const lookupEpoch = instancedShardSupplyToken(modelId).epoch; // before the lookups' awaits: a removal during them supersedes the load
        // One guard for a hit and a miss: the model's removal since the lookup began (reads, a compact-code wait) supersedes the load. `loadFromCache`
        // checks its own epoch too; the federated read through `isStale`. A compact entry `loadFromCache` rejected (corrupt; deleted) after the source check
        // passed sends the lookup on to the f32 one behind it; a failed source check does not (the file changed: a legacy f32 entry would serve stale geometry).
        const removedSinceLookup = () => instancedShardSupplyToken(modelId).epoch !== lookupEpoch;
        for (let rejectedKey = '', loadRejected = false; ; loadRejected = false) {
          const { entry: cacheResult, key: servedKey } = await trace.span('cache.lookup', () => findServableCacheEntry(compactKey, cacheKeyFor, getCached, compactSizeForLoad, rejectedKey));
          if (removedSinceLookup()) { if (!isStale()) { activity.cancelled = true; settleLoadUi(); } return; } // parse nothing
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
                ? await loadFederatedFromCache(cacheResult, servedKey, buffer, () => isStale() || removedSinceLookup(), trace, (hit) => {
                  federatedHitStore = hit.dataStore;
                  return finalizeModel(hit.dataStore, hit.geometry, getViewerSchemaVersion(hit.dataStore), { loadState: 'complete', cacheState: 'hit',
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
                return;
              }
              if (cacheOutcome === 'serve') {
                const state = useViewerStore.getState();
                if (target.kind === 'primary' && cacheLoadResult.meshCount === 0 && !state.geometryResult?.meshes.length) earlyScout?.clearProvisionalIfActive(setGeometryResult, 'instanced-only');
                if (target.kind === 'primary') await trace.span('load.finalize', () => finalizeModel(state.ifcDataStore, state.geometryResult, getViewerSchemaVersion(state.ifcDataStore), {
                  loadState: 'complete', cacheState: 'hit',
                  loadPath: 'cache', tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
                }));
                const servedGeometry = target.kind === 'primary' ? state.geometryResult : useViewerStore.getState().models.get(modelId)?.geometryResult ?? null;
                if (isStale()) return;
                const cacheTotalMs = trace.finish({ journey: 'J2', loadPath: 'cache', cacheTier: cachePlan.tier });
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
                const restoredStore = target.kind === 'federated' ? federatedHitStore : state.ifcDataStore;
                if (restoredStore) runAfterModelSettled({ job: 'source-compaction', modelId, store: restoredStore }, () => void compactSource(restoredStore.source).then((o) => { if (o === 'compacted') buffer = new ArrayBuffer(0); }));
                // Belt-and-suspenders for BOTH tiers (#4269): revalidate the
                // full-content hash (this load's identity pass) and, if the source
                // changed with its mtime preserved, purge + auto-reload.
                // Fire-and-forget so the instant hit above is never delayed.
                if (revalidateAgainst) {
                  void revalidateServedCacheHit({
                    file,
                    target,
                    modelId,
                    identity: placementIdentity,
                    cacheKey: servedKey,
                    expectedHash: revalidateAgainst,
                    supersession: watchLoadSupersession('any'),
                  });
                }
                return;
              }
              loadRejected = true; // passed the source check, then not adopted: the next servable entry may serve
            }
          }
          if (!loadRejected || servedKey !== cacheKeyFor(true)) break; // only a compact entry has one behind it
          rejectedKey = servedKey;
        }
        trace.milestone('cache.miss'); // Looked up, not served. Gap to geometry.pool includes server, init and source copy.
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
        const parserWasmApi = geometryProcessor.getApi();
        const source = streamingFileOoc ? await oocSession.resolveMainThreadSource(file) : buffer;
        if (metadataAbort.signal.aborted || isStale()) throw new DOMException('Metadata load cancelled', 'AbortError');
        return trace.span('parser.mainThread', () => new IfcParser().parseColumnar(source, {
          wasmApi: parserWasmApi ?? undefined,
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
          .finally(() => { geometryHandle?.parseSettled(); });
      };

      const fallbackIdentity = () => placementSourceIdentity(file, () => isStale());
      const handleBlockedSource = (blocked: Parameters<StreamingFileOocSession['onBlockedSource']>[0], identity: string | undefined) => { if (!isStale() && !metadataAbort.signal.aborted) oocSession.onBlockedSource(blocked, identity, fallbackIdentity, startDataModelParsing); };
      const triggerOocParserFallback = () => { if (streamingFileOoc && !isStale() && !metadataAbort.signal.aborted && oocSession.isParserPending()) oocSession.onFallbackToDirectFile(fallbackIdentity, startDataModelParsing); };

      geometryHandle.parseScheduled();
      if (!streamingFileOoc) setTimeout(startDataModelParsing, 0);

      // Use adaptive processing: sync for small files, streaming for large files
      let estimatedTotal = 0;
      let totalMeshes = 0;
      const retainForFinalizeOrCache = !streamingFileOoc; // a streamed load (primary, never cached) keeps no mesh or shard copies
      const allMeshes: MeshData[] = []; // Collect all meshes for finalize, the cache write and load stats
      let seenMeshCount = 0, seenVertexCount = 0, seenTriangleCount = 0;
      let hasTexturedMeshes = false;
      const compactRecords = compactRecordsSeen(); // the records the workers returned: the cache write's key and `compact_records`
      const allInstancedShards: ArrayBuffer[] = [], allGpuParametricBlobs: ArrayBuffer[] = []; let totalInstancedShardCount = 0;
      // #924 compare parity: geometry-diff hashes for instanced-ONLY entities
      // (their meshes never enter `allMeshes`). Folded onto the GeometryResult so
      // buildEntityFingerprints can still diff repeated opaque geometry.
      const allInstancedGeometryHashes = new Map<number, bigint>();
      // #1891: and their world boxes, so the diff's positional tiers reach the
      // repeated components instancing exists for. A separate map because an
      // entity can be hashed with no box (NaN span on the wire).
      const allInstancedGeometryAabbs = new Map<number, EntityWorldAabb>();
      // #1993: and their proved enclosed volumes, so the split/merge detector
      // can weigh one element against several without an IFC quantity set. A
      // third map for the same reason the boxes are a second one: an entity can
      // be hashed and boxed with no proved volume, and absence must stay
      // distinguishable from "no fingerprint at all".
      const allInstancedGeometryVolumes = new Map<number, number>();
      let finalCoordinateInfo: CoordinateInfo | null = null;
      // Kept at function scope so the load telemetry below can report it. Two
      // loads of the SAME file on the SAME build have been observed emitting
      // different `total_triangles` with an identical mesh roster; a CSG
      // void-cut that failed and fell back on one run and not the other is the
      // leading explanation, and without this counter the field data cannot
      // distinguish that from a genuine determinism defect. (#2385)
      let finalCsgFailures: number | null = null;
      // Capture RTC offset from WASM for proper multi-model alignment
      // Track all deferred style updates so cache data always uses final colors.
      const cumulativeColorUpdates = new Map<number, [number, number, number, number]>();
      let streamCompleteMs: number | null = null, metadataStartMs: number | null = null, spatialReadyMs: number | null = null, metadataCompleteMs: number | null = null, metadataFailedMs: number | null = null;
      if (target.kind === 'primary' && !earlyScout?.isProvisionalActive()) setGeometryResult(null);

      // Timing instrumentation
      let batchCount = 0;
      let lastTotalMeshes = 0;

      // OPTIMIZATION: Accumulate meshes and batch state updates
      // First batch renders immediately, then accumulate for throughput
      // Adaptive interval: larger files get less frequent updates to reduce React re-render overhead
      let pendingMeshes: MeshData[] = [];
      let publishedAuthoritativeBatch = false; // the scout can record firstAppend before any authoritative batch
      let lastRenderTime = -Infinity; // the first non-empty batch never waits
      const RENDER_INTERVAL_MS = getRenderIntervalMs(fileSizeMB);
      const markFirstVisibleGeometry = () => {
        if (firstVisibleGeometryMs !== null) return;
        requestAnimationFrame(() => {
          if (firstVisibleGeometryMs !== null || isStale()) return;
          firstVisibleGeometryMs = trace.milestone('geometry.firstVisible');
          console.log(`[useIfc] First visible geometry for ${file.name}: ${firstVisibleGeometryMs.toFixed(0)}ms`);
        });
      };

      const publishMeshes = (now: number, coordinateInfo?: CoordinateInfo, final = false) => {
        if (!pendingMeshes.length || isStale()) return;
        if (firstAppendGeometryBatchMs === null) {
          firstAppendGeometryBatchMs = trace.milestone('geometry.firstAppend');
          console.log(`[useIfc] First appendGeometryBatch for ${file.name}: ${firstAppendGeometryBatchMs.toFixed(0)}ms`);
        }
        if (earlyScout?.isProvisionalActive()) earlyScout.replaceWithAuthoritativeBatch(pendingMeshes, coordinateInfo, setGeometryResult);
        else { earlyScout?.supersede(); appendGeometryBatch(modelId, pendingMeshes, coordinateInfo); }
        publishedAuthoritativeBatch = true;
        pendingMeshes = [];
        lastRenderTime = now;
        markFirstVisibleGeometry();
        if (!final) setProgress({
          phase: `Partial model (${totalMeshes} ${totalMeshes === 1 ? 'mesh' : 'meshes'})`,
          percent: 50 + Math.min(45, (totalMeshes / Math.max(estimatedTotal / 10, totalMeshes, 1)) * 45),
        });
      };
      const publishPending = () => publishMeshes(performance.now(), finalCoordinateInfo ?? undefined);

      // Declare at function scope so the catch block can always reach it.
      let closeGeometryIterator: (() => Promise<void>) | null = null;
      // #4902: filled in synchronously by the pool with a live getStallPhase()
      // reader, read in the catch block below if the stream watchdog fires —
      // a measured phase instead of a guess.
      const stallPhaseHandle: StallPhaseHandle = {};
      const streamWatchdog = createStreamWatchdogState();
      // The background finalize (cache for primary; align +
      // addModel for federated). Primary leaves it running in the background
      // for a fast first frame; federated MUST await it so the model is
      // registered before loadFile resolves (loadFilesSequentially relies on it).
      let finalizePromise: Promise<void> | null = null, contentRefused = false; // the parser refused the content (no entity)

      try {
        loadStage = 'geometry-stream';
        memoryAccounting.beginPhase('geometry');
        const geometryView = streamingFileOoc ? new Uint8Array(0) : (sharedSource ? new Uint8Array(sharedSource) : new Uint8Array(buffer));
        const stream = createGeometryStreamScope(geometryKernel, () => {
          parserEntityIndexHandoff.release();
          if (!finalizePromise || isStale()) oocSession.cleanup(() => geometryHandle?.parseSettled()); // successful finalization still needs the identity
        });
        abortGeometry = stream.abort;
        closeGeometryIterator = stream.close;
        const admission = stream.admit(loadedBufferByteLength, isStale);
        if (admission) await admission; // Queue time is outside the geometry stall watchdog.
        const geometryIterator = stream.open({
          processor: geometryProcessor, view: geometryView, fileSizeMB, stallPhaseHandle,
          existingSab: sharedSource ?? undefined, sharedRtcOffset: target.kind === 'federated' ? target.sharedRtcOffset : undefined,
          onEntityIndex: parserEntityIndexHandoff,
          sourceFingerprint, trace, modelId, activity, fastRun,
          ...(streamingFileOoc ? { file, onBlockedSource: handleBlockedSource } : {}),
        });

        while (true) {
          const watchdogMs = getGeometryStreamWatchdogMsImpl({ desktopStableWasm: false, batchCount, fileSizeMB });
          // A slow worker can leave a batch buffered for seconds. Heartbeats
          // restart the watchdog, but must never push back the paint deadline.
          const afterMs = pendingMeshes.length ? lastRenderTime + RENDER_INTERVAL_MS - performance.now() : 0;
          if (pendingMeshes.length && afterMs <= 0) publishPending();
          const nextResult = await pullWithStallWatchdog(
            geometryIterator.next(), watchdogMs, lastTotalMeshes, streamWatchdog, undefined,
            pendingMeshes.length ? { afterMs, publish: publishPending } : undefined,
          );

          if (nextResult.done) {
            await closeGeometryIterator();
            break;
          }

          const event = nextResult.value;
          const eventReceived = performance.now();

          // A primary replacement stales all earlier loads; Cancel stales only
          // its own load. Primary streams must stop before writing meshes into
          // the replacement model. Federated streams must stop before writing
          // shared progress or consuming workers, even though their geometry
          // is not registered until finalize. Closing the iterator releases
          // its WASM reader and is idempotent with the post-loop cleanup.
          if (isStale()) {
            console.warn(`[useIfc] ${target.kind} stream ABORTED: stale session (mine=${currentSession}, current=${loadSessionRef.current}) - superseded by a newer load`);
            await closeGeometryIterator();
            // 'complete' never ran, so nothing is chained on dataStorePromise.
            // The orphaned parser worker self-terminates on its own watchdog
            // and may reject it — swallow that so the abort doesn't surface as
            // an unhandled rejection (mirrors the catch path below).
            void dataStorePromise.catch(() => {});
            break;
          }

          switch (event.type) {
            case 'start':
              estimatedTotal = event.totalEstimate;
              break;
            case 'model-open':
              setProgress({ phase: 'Processing geometry', percent: 50 });
              break;
            case 'progress':
              // Liveness heartbeat from the parallel pipeline. Receiving
              // any event resets the watchdog implicitly because the next
              // loop iteration re-creates the timer; nothing to do here.
              break;
            case 'colorUpdate': {
              // Accumulate color updates locally during streaming.
              // We apply them in a single pass at 'complete' instead of
              // calling updateMeshColors() per event (which triggers a
              // React reconciliation each time + O(n) scan over all meshes).
              for (const [expressId, color] of event.updates) {
                cumulativeColorUpdates.set(expressId, color);
              }
              // Keep local mesh snapshots in sync for cache serialization.
              applyColorUpdatesToMeshes(allMeshes, event.updates);
              applyColorUpdatesToMeshes(pendingMeshes, event.updates);
              break;
            }
            case 'rtcOffset': {
              // CoordinateInfo now carries the exact producer frame. Keep the
              // event as the early streaming announcement; do not reconstruct
              // a second, true-only authority here.
              break;
            }
            case 'unitRefused':
              reportRefusedLengthUnit(file.name, toast.error);
              break;
            case 'workerMemory': {
              if (!streamingFileOoc) parserEntityIndexHandoff.release(); // File handoff waits for source delivery.
              // Aggregated by memoryAccounting for per-load summaries.
              memoryAccounting.recordWorkerMemory(`geom-${event.workerIndex}`, event.wasmHeapBytes);
              memoryAccounting.addGeometryBytes(event.meshBytes);
              break;
            }
            case 'batch': {
              batchCount++;

              // #1781: resolve external texture references against the decoded
              // .ifcZIP sibling images BEFORE the meshes fan out to the
              // renderer / geometryResult / cache — all share these
              // same objects.
              attachTextureBitmaps(event.meshes, textureBitmaps);

              // Collect meshes for federated finalize or cache persistence (skip on non-cacheable primary loads).
              seenMeshCount += event.meshes.length;
              for (let i = 0; i < event.meshes.length; i++) {
                const m = event.meshes[i];
                seenVertexCount += meshVertexCount(m);
                seenTriangleCount += meshTriangleCount(m);
                if (retainForFinalizeOrCache) allMeshes.push(m);
                if (!hasTexturedMeshes && (m.texture || m.textureRef)) hasTexturedMeshes = true;
              }
              compactRecords.add(event.meshes);
              // #924: fold instanced-only entity geometry hashes (no flat mesh
              // carries them) into the model map so compare can diff them.
              if (event.instancedGeometryHashIds && event.instancedGeometryHashValues) {
                const hashIds = event.instancedGeometryHashIds;
                const hashVals = event.instancedGeometryHashValues;
                // #1891: six values per id, NaN span = no box for that entity.
                // Absent array (older wasm / no box in the batch) leaves the
                // aabb map empty and compare falls back to a bare `moved`.
                const aabbVals = event.instancedGeometryAabbValues;
                // One value per id, NaN = volume not proved for that entity.
                const volumeVals = event.instancedGeometryVolumeValues;
                const hashN = Math.min(hashIds.length, hashVals.length);
                for (let i = 0; i < hashN; i++) {
                  allInstancedGeometryHashes.set(hashIds[i], hashVals[i]);
                  const aabb = geometryAabbAt(aabbVals, i);
                  if (aabb) allInstancedGeometryAabbs.set(hashIds[i], aabb);
                  const volume = geometryVolumeAt(volumeVals, i);
                  if (volume !== undefined) allInstancedGeometryVolumes.set(hashIds[i], volume);
                }
              }
              finalCoordinateInfo = event.coordinateInfo ?? null;
              totalMeshes = event.totalSoFar;
              lastTotalMeshes = event.totalSoFar;

              // Primary loads queue shards live. Cache writes and federated finalize need the retained bytes.
              if (event.instancedShards?.length) {
                totalInstancedShardCount += event.instancedShards.length;
                if (retainForFinalizeOrCache) for (const shard of event.instancedShards) allInstancedShards.push(shard);
              }
              if (retainForFinalizeOrCache && event.gpuParametricBlobs?.length) for (const blob of event.gpuParametricBlobs) allGpuParametricBlobs.push(blob);

              if (target.kind === 'primary') {
                if (event.instancedShards?.length) { if (!earlyScout?.isProvisionalActive()) earlyScout?.supersede(); enqueueInstancedShards(modelId, event.instancedShards, shardGeneration); }
                if (event.gpuParametricBlobs?.length) { if (!earlyScout?.isProvisionalActive()) earlyScout?.supersede(); enqueueGpuParametricBlobs(modelId, event.gpuParametricBlobs, gpuParamGen, gpuParamModelGen); }
                // Accumulate meshes for batched rendering
                for (let i = 0; i < event.meshes.length; i++) pendingMeshes.push(event.meshes[i]);

                if (eventReceived - lastRenderTime >= RENDER_INTERVAL_MS) publishMeshes(eventReceived, event.coordinateInfo);
                // #7955: retained shard-only batches publish bounds and a first frame here. Under the
                // global instance plan an exact load publishes its first one, before any flat mesh: an
                // all-instanced scene has no flat batch to do it. Exact keeps its flat-batch throttle after.
                if (event.meshes.length === 0 && ((event.instancedShards?.length ?? 0) > 0 && (geometryKernel.kind === 'retained'
                  || (globalPlanArmed && !publishedAuthoritativeBatch && pendingMeshes.length === 0))
                  || ((event.gpuParametricBlobs?.length ?? 0) > 0 && !publishedAuthoritativeBatch && pendingMeshes.length === 0))) {
                  if (earlyScout?.isProvisionalActive()) earlyScout.clearProvisionalIfActive(setGeometryResult, 'shard-batch');
                  if (firstAppendGeometryBatchMs === null) {
                    firstAppendGeometryBatchMs = trace.milestone('geometry.firstAppend');
                  }
                  publishedAuthoritativeBatch = true;
                  appendGeometryBatch(modelId, [], event.coordinateInfo);
                  markFirstVisibleGeometry();
                }
              } else if (batchCount === 1 || eventReceived - lastRenderTime >= RENDER_INTERVAL_MS) {
                // Federated add: accumulate into allMeshes only (done above) and
                // surface progress at the flat throttle's cadence — it paints atomically at
                // completion via finalizeModel's addModel, never touching the active slot.
                lastRenderTime = eventReceived;
                setProgress({
                  phase: `Processing geometry (${totalMeshes} meshes)`,
                  percent: 10 + Math.min(80, (allMeshes.length / 1000) * 0.8),
                });
              }

              break;
            }
            case 'complete':
              if (!streamingFileOoc) parserEntityIndexHandoff.release();
              streamCompleteMs = trace.milestone('geometry.streamComplete');
              if (target.kind === 'primary') publishMeshes(eventReceived, event.coordinateInfo, true);
              finalCoordinateInfo = event.coordinateInfo ?? null;

              // Geometry diagnostics (the typed GeometryDiagnostics contract on the
              // streaming `complete` event). Both warnings live in
              // modelLoadedGeometryProps.ts; the full object stays on
              // `event.diagnostics` for any UI/telemetry consumer.
              if (event.diagnostics) {
                const d = event.diagnostics;
                loadDiagnostics = event.diagnostics;
                finalCsgFailures = d.totalCsgFailures;
                warnGeometryDiagnostics(file.name, d);
              }
              skippedHungElements = event.skippedHungElements;
              if (skippedHungElements) reportSkippedHungElements(file.name, skippedHungElements, toast.info);
              omittedTypeRecords = event.omittedTypeRecords;
              reportOmittedTypeRecords(file.name, omittedTypeRecords, toast.info);

              if (target.kind === 'primary') { if (seenMeshCount === 0) earlyScout?.clearProvisionalIfActive(setGeometryResult, 'instanced-only');
                // Finalize the primary slot; federated geometry is published by addModel.
                if (cumulativeColorUpdates.size > 0) {
                  updateMeshColors(cumulativeColorUpdates);
                }
                // Empty models still need the exact producer metadata for authoring.
                if (!useViewerStore.getState().geometryResult && finalCoordinateInfo) appendGeometryBatch(modelId, [], finalCoordinateInfo);
                updateCoordinateInfo(finalCoordinateInfo);
                // #924 compare parity: the streamed geometryResult holds flat
                // meshes only, so fold the instanced-only entity hashes onto it
                // before finalize reads it (no-op when hashing is off / nothing
                // was fully instanced).
                if (allInstancedGeometryHashes.size > 0) {
                  const gr = useViewerStore.getState().geometryResult;
                  if (gr) {
                    setGeometryResult({
                      ...gr,
                      instancedGeometryHashes: allInstancedGeometryHashes,
                      ...(allInstancedGeometryAabbs.size > 0
                        ? { instancedGeometryAabbs: allInstancedGeometryAabbs }
                        : {}),
                      ...(allInstancedGeometryVolumes.size > 0
                        ? { instancedGeometryVolumes: allInstancedGeometryVolumes }
                        : {}),
                    });
                  }
                }
              }

              setProgress({ phase: 'Finalizing model', percent: 100, indeterminate: true }); // 'Complete' only once metadata is accepted (#12226 review)
              memoryAccounting.endPhase('geometry');
              memoryAccounting.recordPhase({ phase: 'geometry-complete' });
              console.log(memoryAccounting.formatSummary());
              // Let the final geometry batch paint before flipping the streaming
              // flag — but BOUNDED. `requestAnimationFrame` never fires while the
              // tab is hidden, and everything that completes this load sits after
              // this await: `setGeometryStreamingActive(false)`, the whole
              // `finalizePromise` (finalizeModel → spatial index → cache write),
              // `closeGeometryIterator()` (which frees the WASM handles), and
              // `setLoading(false)`. An unbounded wait here therefore left a
              // tabbed-away load permanently unfinalized with its WASM handles
              // pinned, and inflated `total_elapsed_ms` by the entire hidden
              // duration — which is what poisoned the load-time telemetry. (#2385)
              //
              // Primary only: the wait exists so the last streamed batch is on
              // screen before the streaming flag drops, and a federated add
              // never streamed into the active slot — it paints atomically at
              // finalize. Waiting for a frame it does not need is pure latency
              // on the one path that also blocks `loadFilesSequentially`.
              if (target.kind === 'primary') {
                await nextFrameOrTimeout(COMPLETE_FRAME_WAIT_MS);
              }
              if (isCurrent() && target.kind === 'primary') {
                setGeometryStreamingActive(false);
              }
              console.log(`[useIfc] Geometry streaming complete: ${batchCount} batches, ${lastTotalMeshes} meshes`);
              console.log(`[useIfc] Stream complete for ${file.name}: ${streamCompleteMs.toFixed(0)}ms`);

              triggerOocParserFallback();
              // Finalize once the data model is ready (parses in parallel).
              finalizePromise = dataStorePromise.then(async dataStore => {
                // Guard: skip if user loaded a new file since this load started
                if (!dataStore || isStale()) {
                  console.warn(`[useIfc] finalize ABORTED: stale session (mine=${currentSession}, current=${loadSessionRef.current}) — model will blank`);
                  return;
                }
                console.log(`[useIfc] finalizing: session=${currentSession} meshes=${useViewerStore.getState().geometryResult?.meshes?.length ?? 0} dataStore=${!!dataStore}`);

                // Neither cache format carries surface textures (#1781) or generated IFGP batches (#13182).
                // Incomplete loads must reprocess so their recovery notices are preserved (#4884, #8341).
                if (hasTexturedMeshes) console.log('[useIfc] Skipping cache write: model carries surface textures the cache format does not persist yet (#1781)');
                const cacheCoordinateInfo = finalCoordinateInfo;
                const boundedPrimary = target.kind === 'primary' && useViewerStore.getState().boundedGeometryMode;
                const cacheableGeometry = !hasTexturedMeshes && allGpuParametricBlobs.length === 0 && !boundedPrimary
                  && !skippedHungElements && !omittedTypeRecords && !scanOutcome.droppedRecords() && allMeshes.length > 0 && !!cacheCoordinateInfo;
                const cacheable = cachePlan.shouldCache && cacheableGeometry;
                const writeCache = (meshes: MeshData[]) => cacheCoordinateInfo && trace.span('cache.write', () => saveToCache(cacheKeyFor(compactRecords.produced()), dataStore, {
                  meshes, coordinateInfo: cacheCoordinateInfo,
                  // A compact mesh is stored as its records (cache v29): counted from its row, never decoded.
                  totalVertices: meshes.reduce((sum, m) => sum + meshVertexCount(m), 0),
                  totalTriangles: meshes.reduce((sum, m) => sum + meshTriangleCount(m), 0),
                  // Persist the GPU-instancing shards too, else a cache reload would
                  // restore the flat meshes only and drop all instanced occurrences.
                  ...(allInstancedShards.length > 0 ? { instancedShards: allInstancedShards } : {}),
                }, buffer, file.name, {
                  // mtime guard plus the load's identity as the full-content
                  // validation hash (#7022: no second pass in the write).
                  lastModified: file.lastModified, fullSourceHash: placementIdentity,
                }));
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
                  if (cacheMeshes && !isStale()) void whenSceneSettled(isCurrent).then((settled) => settled ? writeCache(cacheMeshes) : undefined).finally(() => compactSourceAfterLoad(dataStore));
                  else compactSourceAfterLoad(dataStore);
                  return;
                }

                completeInstancedShardSupply(modelId, totalInstancedShardCount, shardGeneration); // every streamed shard is queued
                const opfsCacheable = opfsWriteEligible && cacheableGeometry;
                const setCacheTier = (tier: string) => { resolvedCacheTier = tier; trace.setAttrs({ cacheTier: tier }); };
                resolvedCacheTier = opfsCacheable ? 'opfs' : cacheable ? cachePlan.tier : 'none';
                try {
                  await trace.span('load.finalize', () => finalizeModel(dataStore, useViewerStore.getState().geometryResult, getViewerSchemaVersion(dataStore), {
                    loadState: 'complete',
                    cacheState: (opfsCacheable || cacheable) ? 'writing' : 'none', loadPath: 'wasm', tessellationTier: loadTessellationTier, skipSmallCuts: skipSmallCutsAtLoad,
                  }, allInstancedShards));
                  if (isStale()) return; // finalize awaited the identity pass (#7022)

                  if ((opfsCacheable || cacheable) && await whenSceneSettled(isCurrent)) {
                    applyColorUpdatesToMeshes(allMeshes, cumulativeColorUpdates);
                    let opfsWritten = false;
                    if (opfsCacheable && opfsCapturedScene && coldCaptureMod) {
                      const tv = allMeshes.reduce((s, m) => s + meshVertexCount(m), 0), tt = allMeshes.reduce((s, m) => s + meshTriangleCount(m), 0);
                      opfsWritten = (await coldCaptureMod.writeOpfsCapturedScene({ captured: opfsCapturedScene, cacheKey: cacheKeyFor(compactRecords.produced()), sampledFingerprint: sourceKeyFingerprint.hex, file, headBuf, modelId, dataStore, allMeshes, totalVertices: tv, totalTriangles: tt, coordinateInfo: cacheCoordinateInfo, maxExpressId: getMaxExpressId(dataStore, allMeshes, undefined, allInstancedGeometryAabbs), instancedShards: allInstancedShards, instancedEvidence: { instancedGeometryHashes: allInstancedGeometryHashes, instancedGeometryAabbs: allInstancedGeometryAabbs, instancedGeometryVolumes: allInstancedGeometryVolumes }, placementIdentity, mergeLayers: mergeLayersAtLoad, skipSmallCuts: skipSmallCutsAtLoad, tessellationTier: loadTessellationTier, compact: compactRecords.produced(), isStale, trace })) === 'written';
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
                const refused = contentRefused = classifyLoadError(err, 'geometry_processing') === 'invalid_input';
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
              break;
          }
        }
        await closeGeometryIterator?.();
      } catch (err) {
        oocSession.cleanup(() => geometryHandle?.parseSettled());
        if (closeGeometryIterator) {
          await closeGeometryIterator();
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
      if (target.kind === 'federated' && finalizePromise) {
        await finalizePromise;
      } else if (finalizePromise) {
        await modelCompletion.modelReady;
      }
      if (isStale()) return; if (contentRefused) { settleLoadUi(); return; } // the error card ends a refused load, not success telemetry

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
        if (target.kind === 'primary') discardPhantom(file); if (restore) void restore(); } // decided before discardPhantom drops the failed row; the restore defers itself, so this load's caller reads the failure first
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
