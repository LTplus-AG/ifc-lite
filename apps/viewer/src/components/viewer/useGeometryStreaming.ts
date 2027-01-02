/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { completeAfterReleasedReplays } from '@/lib/geometry-backing/released-scene-replay';
import { useReleasedRedraws } from '@/lib/geometry-backing/released-redraw';
/**
 * Geometry streaming hook for the 3D viewport.
 *
 * Responsibilities:
 *   1. Detect new / incremental / cleared geometry and manage scene state.
 *   2. During streaming: queue meshes via scene.queueMeshes() (instant, no GPU).
 *      The animation loop drains the queue each frame with a time budget.
 *   3. On streaming complete: time-sliced finalize + bounds refit.
 *   4. Camera fitting (initial + post-stream refit).
 *   5. Color update effects (mesh recolor + lens overlays).
 *
 * This hook NEVER calls renderer.render() directly.  All render scheduling
 * goes through renderer.requestRender(), and the single animation loop
 * issues the actual render() call.
 */

import { useEffect, useRef } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { pruneRemovedInstancedModels, reshapeSceneKeepingPresentInstanced } from './geometry-rebuild';
import { createRobustFitBoundsAccumulator } from './robustFitBoundsAccumulator.js';
import { useColorOverlaySync } from './useColorOverlaySync.js';
import { useMeshEditDrain } from './useMeshEditDrain.js';
import { useMeshPreviewDrain } from './useMeshPreviewDrain.js';
import { clearGpuScoutOwnership, getPrimaryLoadEpoch, isProvisionalScoutGeometry, takeAuthoritativeScoutReplacement, takeScoutDirectUpload } from '@/hooks/ingest/earlyScoutSlot';
import { invalidateLandXmlGpuOwnershipAfterSceneClear } from '../../hooks/ingest/landXmlGpuOwnership.js';
import { adoptedSceneOutlivesEmptyGeometry, directSnapshotOutlivesEmptyGeometry, restoreDirectSnapshotBounds, takeSceneSnapshotGeometry, takeSnapshotModelArrival } from './sceneSnapshotOwnership.js';
import { captureScoutCameraRestore, userMovedCamera, type CameraFitSnapshot } from './streamingBounds.js';
import { noteDrawnGeometry } from '@/lib/geometry-backing/drawn-geometry-version';
import { activeLoadTrace } from '@/lib/perf/activeLoadTrace';

export { applyFederationOffsetToShard } from './instancedFederationOffset.js';

import { fitDirectSnapshotFederation, instanceOnlyLoadPossible } from './streamingInstancedBounds.js';
import { usePlacementMutationDrain } from './usePlacementMutationDrain.js';
import { useInstancedShardDrain } from './useInstancedShardDrain.js';
import { useGpuParametricDrain } from './useGpuParametricDrain.js';
import { useFinalizationRecoveryWake } from './useFinalizationRecoveryWake.js';
import { registerFinalizePending } from '@/lib/scene-settled';
import { rendererExpected } from '@/hooks/ingest/rendererStart';
import type { UseGeometryStreamingParams } from './geometry-streaming-params.js';
export type { UseGeometryStreamingParams } from './geometry-streaming-params.js';
import { fitInitialStreamingCamera } from './streamingCameraFit.js';
import { ensureBackgroundQueuePump, extractAndUploadStreamingMeshes } from './streamingMeshUpload.js';
import { scheduleStreamingFinalize, type PendingFinalizeState } from './streamingFinalizeRunner.js';
import { prepareNewOrReplacedFileScene, resetClearedGeometryState, traceGeometrySync } from './streamingSceneTransitions.js';

export function useGeometryStreaming(params: UseGeometryStreamingParams): void {
  const {
    rendererRef, geometryKernel = 'exact',
    isInitialized, gpuRecoveryEpoch = 0,
    geometry, geometryVersion,
    geometryReplacementVersion = 0, fitExcludedIds,
    appearanceSourceGeometry,
    geometryContentVersion,
    coordinateInfo,
    isStreaming,
    modelCount = 0,
    geometryBoundsRef,
    pendingMeshColorUpdates, pendingColorUpdates, pendingMeshRemovals,
    pendingMeshTranslations, pendingMeshRotations,
    currentLevelY,
    modelIdToIndex,
    modelIdToOffset,
    presentInstancedModelIndices,
    clearPendingMeshColorUpdates,
    clearPendingColorUpdates,
    clearPendingMeshRemovals,
    pruneGeometryMeshes,
    clearPendingMeshTranslations,
    clearPendingMeshRotations,
    releaseGeometryAfterFinalize = false,
    onGeometryReleased,
  } = params;

  const [finalizeWake, wakeAfterFailure] = useFinalizationRecoveryWake(gpuRecoveryEpoch);
  const triangleSourceSceneRef = useRef<ReturnType<NonNullable<typeof rendererRef.current>['getScene']> | null>(null);
  const processedMeshIdsRef = useRef<Set<string>>(new Set());
  const lastGeometryLengthRef = useRef(0);
  const lastGeometryRef = useRef<MeshData[] | null>(null);
  const lastReplacementVersionRef = useRef(geometryReplacementVersion);
  const releasedRedraws = useReleasedRedraws(), lastRedrawsRef = useRef(releasedRedraws);
  const cameraFittedRef = useRef(false);
  const robustFitAccRef = useRef(createRobustFitBoundsAccumulator());
  const fitExcludedIdsRef = useRef(fitExcludedIds); fitExcludedIdsRef.current = fitExcludedIds; // read at finalize
  const finalBoundsRefittedRef = useRef(false);
  const cameraSnapshotRef = useRef<CameraFitSnapshot | null>(null);
  // Tracks which fit branch the post-load auto-fit took. Linear models get a
  // one-time status-line hint via the viewer store; the home button can also
  // mirror the same policy on re-press without re-deriving the bbox shape.
  const lastFitPolicyKindRef = useRef<'compact' | 'linear' | null>(null);
  const prevIsStreamingRef = useRef(isStreaming);
  const streamSeenAtRef = useRef(0); // when a load's stream first met a renderer that had not started; 0 = not yet
  const pendingFinalizeRef = useRef<PendingFinalizeState | null>(null);
  // A scheduled drain is not a completed finalization: keep same-load ownership across recovery cleanup, never finalize a replacement.
  useEffect(() => {
    const pending = pendingFinalizeRef.current;
    if (!geometry || (geometry.length === 0 && (pending?.geometry?.length ?? 0) > 0)) {
      pendingFinalizeRef.current = null;
      prevIsStreamingRef.current = isStreaming;
      streamSeenAtRef.current = 0;
      return;
    }
    if (pending && (isStreaming ||
      pending.replacement !== geometryReplacementVersion ||
      pending.renderer !== rendererRef.current || pending.scene !== rendererRef.current?.getScene())) {
      pendingFinalizeRef.current = null;
      prevIsStreamingRef.current = isStreaming;
    } else if (pending && !pending.running) {
      // Same-load array changes retain the drain; explicit replacement rebuilds the Scene.
      pending.geometry = geometry;
    }
  }, [geometry, geometryReplacementVersion, isStreaming, rendererRef, isInitialized, gpuRecoveryEpoch]); // a new renderer first resets isInitialized
  useEffect(() => { const off = registerFinalizePending(() => pendingFinalizeRef.current !== null || (prevIsStreamingRef.current && rendererExpected(rendererRef.current, streamSeenAtRef.current))); return () => { off(); pendingFinalizeRef.current = null; }; }, [rendererRef]); // a seen stream is not settled until it is finalized, also while its renderer still starts (#14598)
  const lastContentVersionRef = useRef(geometryContentVersion ?? 0);
  const lastPrimaryLoadEpochRef = useRef(getPrimaryLoadEpoch());
  const prevModelCountRef = useRef(modelCount);
  const queuePumpTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  const ensureQueuePump = (delayMs = 0) =>
    ensureBackgroundQueuePump({ queuePumpTimerRef, rendererRef, isInitialized, delayMs });

  // Declared BEFORE the main effect: it swaps edited meshes in the scene and
  // advances the refs below past them (see useMeshEditDrain.ts).
  useMeshEditDrain({
    rendererRef, isInitialized, gpuRecoveryEpoch, isStreaming, geometry, pendingMeshRemovals, clearPendingMeshRemovals,
    pruneGeometryMeshes, lastGeometryLengthRef, lastGeometryRef, processedMeshIdsRef,
    geometryReplacementVersion, lastReplacementVersionRef, currentLevelY,
  });

  // ─── Main geometry effect ────────────────────────────────────────────
  // Runs on every geometry change (new file, incremental batch, visibility toggle).
  // During streaming this is hot-path — it must be FAST (no GPU work).
  useEffect(() => {
    const renderer = rendererRef.current;

    // Geometry cleared/null — reset so next load is fresh
    if (!geometry) {
      resetClearedGeometryState({
        renderer, isInitialized, lastGeometryLengthRef, lastGeometryRef, processedMeshIdsRef,
        cameraFittedRef, finalBoundsRefittedRef, cameraSnapshotRef, robustFitAccRef, geometryBoundsRef,
      });
      return;
    }

    if (!renderer || !isInitialized) return;

    const scene = renderer.getScene();
    scene.setTriangleCountReplayComplete?.(false); completeAfterReleasedReplays(null); // a newer pass owns completion
    const device = renderer.getGPUDevice();
    if (!device) return;
    if (triangleSourceSceneRef.current !== scene) {
      triangleSourceSceneRef.current = scene;
      processedMeshIdsRef.current.clear();
      lastGeometryLengthRef.current = 0; lastGeometryRef.current = null;
    }
    const currentLength = geometry.length;

    const primaryEpoch = getPrimaryLoadEpoch(), primaryReset = primaryEpoch !== lastPrimaryLoadEpochRef.current;
    if (primaryReset) { lastPrimaryLoadEpochRef.current = primaryEpoch; processedMeshIdsRef.current.clear(); lastGeometryLengthRef.current = 0; lastGeometryRef.current = null; }
    const scoutDirect = takeScoutDirectUpload(geometry);
    if (scoutDirect) {
      lastGeometryLengthRef.current = currentLength; lastGeometryRef.current = geometry; lastReplacementVersionRef.current = geometryReplacementVersion;
      prevModelCountRef.current = modelCount; lastContentVersionRef.current = geometryContentVersion ?? 0;
      finalBoundsRefittedRef.current = false; robustFitAccRef.current.reset();
      cameraFittedRef.current = true; geometryBoundsRef.current = scoutDirect.bounds;
      cameraSnapshotRef.current = scoutDirect.cameraSnapshot;
      return;
    }

    const contentVersion = geometryContentVersion ?? 0;
    if (contentVersion !== lastContentVersionRef.current) {
      lastContentVersionRef.current = contentVersion;
      if (lastGeometryLengthRef.current > 0) {
        traceGeometrySync(`geometry content version bumped → ${contentVersion}; re-uploading buffers`);
        processedMeshIdsRef.current.clear(); lastGeometryLengthRef.current = 0; lastGeometryRef.current = null;
      }
    }

    // A model was added to the federation — refit the camera to the new
    // combined bounds. Without this, `cameraFittedRef` stays true from the
    // first model's fit, so the newly-added model renders off-screen and only
    // its 2D grid overlay shows. Refit only on an INCREASE (a model added),
    // and never mid-stream (the streaming first-fit + finalize refit handle
    // the active model). The combined bounds come from the merged
    // coordinateInfo (union of all visible models).
    if (modelCount > prevModelCountRef.current && !isStreaming && !takeSnapshotModelArrival()) {
      traceGeometrySync(`model added (${prevModelCountRef.current}→${modelCount}) — refitting camera to combined bounds`);
      cameraFittedRef.current = false;
      finalBoundsRefittedRef.current = false;
      robustFitAccRef.current.reset();
    }
    if (modelCount === 1 && prevModelCountRef.current > 1) restoreDirectSnapshotBounds(renderer, geometryBoundsRef);
    prevModelCountRef.current = modelCount;

    // Read AFTER the optional reset above so the classification below reflects
    // the post-reset state (otherwise an in-place update gets misclassified as
    // "no change" and returns early at currentLength === lastLength).
    const lastLength = lastGeometryLengthRef.current;

    // ── Classify the change ──
    const isReplacement = geometryReplacementVersion !== lastReplacementVersionRef.current || releasedRedraws !== lastRedrawsRef.current;
    lastReplacementVersionRef.current = geometryReplacementVersion; lastRedrawsRef.current = releasedRedraws;
    const isIncremental = !isReplacement && currentLength > lastLength && lastLength > 0;
    const isNewFile = currentLength > 0 && lastLength === 0;
    const isCleared = currentLength === 0;

    if (isCleared && adoptedSceneOutlivesEmptyGeometry(scene)) return;
    if (isCleared && lastLength === 0 && directSnapshotOutlivesEmptyGeometry(scene, { geometryBoundsRef, cameraFittedRef, finalBoundsRefittedRef })) {
      pruneRemovedInstancedModels(scene, presentInstancedModelIndices);
      if (!isStreaming) {
        fitDirectSnapshotFederation({ renderer, geometryBoundsRef, cameraFittedRef, finalBoundsRefittedRef, cameraSnapshotRef, lastFitPolicyKindRef });
        completeAfterReleasedReplays(() => scene.setTriangleCountReplayComplete?.(true));
      }
      renderer.requestRender();
      return;
    }
    const authoritativeScoutReplace = currentLength > 0 ? takeAuthoritativeScoutReplacement() : null;
    const isProvisionalScout = currentLength > 0 && isProvisionalScoutGeometry(geometry);
    const restoreScoutCamera = isProvisionalScout && (isNewFile || !cameraFittedRef.current) ? captureScoutCameraRestore(renderer.getCamera()) : undefined;
    const fit = authoritativeScoutReplace?.fit;
    const keepScoutFit = fit && userMovedCamera(renderer, fit.cameraSnapshot) ? fit : null;
    // A stream that ended before the renderer started is uploaded like one still running: the finalize below follows
    // it, and only queued meshes give that finalize a scene to keep for the next open (#14598).
    const uploadsAsStream = isStreaming || (isNewFile && prevIsStreamingRef.current);
    if ((isNewFile || authoritativeScoutReplace) && !isProvisionalScout && takeSceneSnapshotGeometry(geometry, modelCount, renderer, { lastGeometryLengthRef, lastGeometryRef, cameraFittedRef, finalBoundsRefittedRef, geometryBoundsRef, cameraSnapshotRef }, uploadsAsStream, keepScoutFit !== null)) {
      clearGpuScoutOwnership();
      if (!isStreaming) completeAfterReleasedReplays(() => scene.setTriangleCountReplayComplete?.(true));
      return;
    }

    if (isCleared) {
      clearGpuScoutOwnership();
      reshapeSceneKeepingPresentInstanced(scene, presentInstancedModelIndices, geometry, appearanceSourceGeometry);
      invalidateLandXmlGpuOwnershipAfterSceneClear();
      processedMeshIdsRef.current.clear();
      lastGeometryLengthRef.current = 0;
      // Only preserve ownership established by a shard-only arrival below.
      // A filtered/released flat snapshot must keep its existing reset behavior.
      lastGeometryRef.current = (instanceOnlyLoadPossible(geometryKernel, scene) || Boolean(scene.hasGpuTessellatedBatches?.()))
        && lastGeometryRef.current?.length === 0 && !appearanceSourceGeometry?.length
        && (scene.getInstancedModelIndices().length > 0 || Boolean(scene.hasGpuTessellatedBatches?.())) ? geometry : null;
      if (!isStreaming) completeAfterReleasedReplays(() => scene.setTriangleCountReplayComplete?.(true)); // after pending released replays
      renderer.requestRender();
      return;
    }

    if (isNewFile || isReplacement || currentLength < lastLength || authoritativeScoutReplace) {
      prepareNewOrReplacedFileScene({
        renderer, scene, geometryKernel, isStreaming, geometry, appearanceSourceGeometry, coordinateInfo,
        presentInstancedModelIndices, releaseGeometryAfterFinalize, currentLength, lastLength,
        isNewFile, authoritativeScoutReplace, keepScoutFit,
        processedMeshIdsRef, cameraFittedRef, finalBoundsRefittedRef, cameraSnapshotRef,
        geometryBoundsRef, robustFitAccRef, lastGeometryLengthRef, lastGeometryRef,
      });
    } else if (currentLength === lastLength) {
      // Completion can arrive with unchanged length after the last streaming
      // append. Publish source completion before a camera-only early return.
      if (cameraFittedRef.current || currentLength === 0) {
        if (!isStreaming) completeAfterReleasedReplays(() => scene.setTriangleCountReplayComplete?.(true)); // after pending released replays
        return;
      }
      // Otherwise fall through so the camera-fit block at the bottom of
      // the effect gets a chance to run. ONLY the camera fit: an unchanged
      // length carries no new mesh, and the streaming fast path never records
      // the keys the rebuild scan below consults, so that scan would upload
      // every streamed mesh a second time (a mesh-less scan joining a streamed
      // IFC, or the #859 streaming-complete fit; #6953).
    }
    const unchangedLength = !isReplacement && currentLength === lastLength;

    // Visibility toggle while NOT streaming — array rebuilt from scratch. A
    // federated add appends to the SAME merged array (useFederatedGeometry),
    // so earlier models' meshes are already uploaded; only a new array is
    // rebuilt. Re-uploading everything on each add made N files O(N^2).
    if (isIncremental && !isStreaming && !prevIsStreamingRef.current && geometry !== lastGeometryRef.current) {
      reshapeSceneKeepingPresentInstanced(scene, presentInstancedModelIndices, geometry, appearanceSourceGeometry);
      invalidateLandXmlGpuOwnershipAfterSceneClear();
      processedMeshIdsRef.current.clear();
      lastGeometryLengthRef.current = 0;
      lastGeometryRef.current = geometry;
    }

    if (isIncremental) {
      lastGeometryRef.current = geometry;
    } else if (lastGeometryRef.current === null) {
      lastGeometryRef.current = geometry;
    }

    extractAndUploadStreamingMeshes({
      renderer, scene, device, geometry, currentLength, unchangedLength,
      isStreaming: uploadsAsStream, sourceComplete: !isStreaming, isIncremental, isNewFile, currentLevelY, modelIdToIndex,
      lastGeometryLengthRef, processedMeshIdsRef, ensureQueuePump,
    });

    // A failed append leaves the length uncommitted. Streaming uploads can still be queued.
    if (!uploadsAsStream && lastGeometryLengthRef.current === currentLength && !scene.hasQueuedMeshes()) noteDrawnGeometry(renderer, contentVersion);
    fitInitialStreamingCamera({
      renderer, scene, geometry, coordinateInfo, isStreaming, fitExcludedIds,
      isProvisionalScout, restoreScoutCamera, cameraFittedRef, robustFitAccRef,
      geometryBoundsRef, lastFitPolicyKindRef, cameraSnapshotRef,
    });

    renderer.requestRender();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `ensureQueuePump` is a new function on every render, so following the rule would run this on every render.
  }, [geometryKernel, geometry, geometryVersion, geometryReplacementVersion, releasedRedraws, geometryContentVersion, appearanceSourceGeometry, coordinateInfo, isInitialized, gpuRecoveryEpoch, isStreaming, modelCount, rendererRef.current]);
  useMeshPreviewDrain({
    rendererRef, isInitialized, gpuRecoveryEpoch, isStreaming, geometry, geometryVersion, geometryReplacementVersion, geometryContentVersion, releasedRedraws,
    currentLevelY, pendingChanges: [pendingMeshColorUpdates, pendingMeshTranslations, pendingMeshRotations],
  });

  useEffect(() => {
    return () => {
      if (queuePumpTimerRef.current !== null) {
        globalThis.clearTimeout(queuePumpTimerRef.current);
        queuePumpTimerRef.current = null;
      }
    };
  }, []);

  // ─── Streaming complete: finalize + bounds refit ─────────────────────
  useEffect(() => {
    const renderer = rendererRef.current;
    // A slow renderer init can outlast the stream: remember it was seen so its end still finalizes (#7032).
    if (!renderer || !isInitialized || !renderer.getGPUDevice()) {
      if (!isStreaming) return;
      if (!prevIsStreamingRef.current || streamSeenAtRef.current === 0) streamSeenAtRef.current = performance.now();
      prevIsStreamingRef.current = true;
      return;
    }
    if (!isStreaming && (prevIsStreamingRef.current || pendingFinalizeRef.current)) {
      const pending = pendingFinalizeRef.current ?? { renderer, geometry, replacement: geometryReplacementVersion,
        scene: renderer.getScene(), trace: activeLoadTrace(), running: false, attempts: 0 };
      pendingFinalizeRef.current = pending;
      if (pending.running) return;
      const scene = renderer.getScene();
      traceGeometrySync(
        `stream transition complete geometryLength=${geometry?.length ?? 0} queued=${scene.hasQueuedMeshes()} batches=${scene.getBatchedMeshes().length}`
      );
      renderer.requestRender();

      const cancelFinalize = scheduleStreamingFinalize({
        pending, pendingFinalizeRef, rendererRef, geometryKernel, gpuRecoveryEpoch,
        appearanceSourceGeometry, lastGeometryRef, fitExcludedIdsRef, cameraFittedRef,
        finalBoundsRefittedRef, robustFitAccRef, cameraSnapshotRef, lastFitPolicyKindRef,
        geometryBoundsRef, releaseGeometryAfterFinalize, onGeometryReleased, wakeAfterFailure,
      });

      prevIsStreamingRef.current = isStreaming;
      return cancelFinalize;
    }
    prevIsStreamingRef.current = isStreaming;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- A new appearance source must not cancel a finalize that is already running; the refs never change.
  }, [geometryKernel, isStreaming, isInitialized, gpuRecoveryEpoch, finalizeWake, geometry, geometryReplacementVersion, releaseGeometryAfterFinalize, onGeometryReleased, wakeAfterFailure]);

  // ─── Mesh color updates (style/material deferred colors) ─────────────
  useEffect(() => {
    if (pendingMeshColorUpdates === null || !isInitialized) return;
    const renderer = rendererRef.current;
    if (!renderer) return;

    const device = renderer.getGPUDevice();
    const pipeline = renderer.getPipeline();
    const scene = renderer.getScene();
    if (device && pipeline && pendingMeshColorUpdates.size > 0) {
      scene.updateMeshColors(pendingMeshColorUpdates, device, pipeline);
      renderer.requestRender();
      clearPendingMeshColorUpdates();
    }
  }, [pendingMeshColorUpdates, isInitialized, gpuRecoveryEpoch, clearPendingMeshColorUpdates, rendererRef]);

  // ─── GPU-instancing shards ───────────────────────────────────────────
  // Decoded, re-homed onto each model's express-id space (#1912) and uploaded
  // under its modelIndex by a queue subscription, not a store-driven effect
  // (NEW-1: two store writes and a Viewport render per streamed batch).
  useInstancedShardDrain({ rendererRef, isInitialized, gpuRecoveryEpoch, geometryKernel, geometry,
    appearanceSourceGeometry, currentLevelY, modelIdToIndex, modelIdToOffset, cameraFittedRef,
    cameraSnapshotRef, geometryBoundsRef, finalBoundsRefittedRef, lastFitPolicyKindRef, lastGeometryRef, isStreaming });
  useGpuParametricDrain({ rendererRef, isInitialized, gpuRecoveryEpoch, currentLevelY,
    modelIdToIndex, modelIdToOffset, cameraFittedRef, cameraSnapshotRef, geometryBoundsRef, lastFitPolicyKindRef });

  usePlacementMutationDrain({ rendererRef, isInitialized, gpuRecoveryEpoch,
    kind: 'translations', pending: pendingMeshTranslations, clearPending: clearPendingMeshTranslations });
  usePlacementMutationDrain({ rendererRef, isInitialized, gpuRecoveryEpoch,
    kind: 'rotations', pending: pendingMeshRotations, clearPending: clearPendingMeshRotations });

  // ─── Lens color overlays ─────────────────────────────────────────────
  useColorOverlaySync({
    rendererRef,
    isInitialized, gpuRecoveryEpoch,
    pendingColorUpdates,
    clearPendingColorUpdates,
    geometryVersion,
  });
}
