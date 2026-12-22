/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scene clear / new-file / replacement transition helpers for `useGeometryStreaming`.
 */

import type { MutableRefObject } from 'react';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { clearSceneSupersedingReplays, reshapeSceneKeepingPresentInstanced } from './geometry-rebuild';
import type { Bounds, RobustFitBoundsAccumulator } from './robustFitBoundsAccumulator.js';
import { clearGpuScoutOwnership, hasDirectUploadedScout, hasGpuScoutOwner } from '@/hooks/ingest/earlyScoutSlot';
import { invalidateLandXmlGpuOwnershipAfterSceneClear } from '../../hooks/ingest/landXmlGpuOwnership.js';
import {
  adoptedSceneOutlivesEmptyGeometry,
  DEFAULT_STREAMING_BOUNDS,
  directSnapshotOutlivesEmptyGeometry,
  resetFitForNewGeometry,
} from './sceneSnapshotOwnership.js';
import { userMovedCamera, type CameraFitSnapshot } from './streamingBounds.js';
import { keepShardPartialFit } from './streamingInstancedBounds.js';

export function traceGeometrySync(message: string): void {
  console.log(`[GeomSync] ${message}`);
}

export interface ResetClearedGeometryArgs {
  renderer: Renderer | null;
  isInitialized: boolean;
  lastGeometryLengthRef: MutableRefObject<number>;
  lastGeometryRef: MutableRefObject<MeshData[] | null>;
  processedMeshIdsRef: MutableRefObject<Set<string>>;
  cameraFittedRef: MutableRefObject<boolean>;
  finalBoundsRefittedRef: MutableRefObject<boolean>;
  cameraSnapshotRef: MutableRefObject<CameraFitSnapshot | null>;
  robustFitAccRef: MutableRefObject<RobustFitBoundsAccumulator>;
  geometryBoundsRef: MutableRefObject<Bounds>;
}

/**
 * Reset streaming refs and scene/camera state when `geometry` becomes null.
 */
export function resetClearedGeometryState(args: ResetClearedGeometryArgs): void {
  const {
    renderer,
    isInitialized,
    lastGeometryLengthRef,
    lastGeometryRef,
    processedMeshIdsRef,
    cameraFittedRef,
    finalBoundsRefittedRef,
    cameraSnapshotRef,
    robustFitAccRef,
    geometryBoundsRef,
  } = args;

  if (lastGeometryLengthRef.current <= 0 && lastGeometryRef.current === null) return;
  traceGeometrySync(`geometry cleared lastLength=${lastGeometryLengthRef.current}`);
  lastGeometryLengthRef.current = 0;
  lastGeometryRef.current = null;
  processedMeshIdsRef.current.clear();
  cameraFittedRef.current = false;
  finalBoundsRefittedRef.current = false;
  cameraSnapshotRef.current = null;
  robustFitAccRef.current.reset();
  if (
    renderer
    && isInitialized
    && !hasDirectUploadedScout()
    && !hasGpuScoutOwner()
    && !adoptedSceneOutlivesEmptyGeometry(renderer.getScene())
    && !directSnapshotOutlivesEmptyGeometry(renderer.getScene())
  ) {
    clearSceneSupersedingReplays(renderer.getScene());
    invalidateLandXmlGpuOwnershipAfterSceneClear();
    renderer.getCamera().reset();
    geometryBoundsRef.current = { ...DEFAULT_STREAMING_BOUNDS };
    if (!useViewerStore.getState().loading) renderer.requestRender();
  }
}

export interface PrepareNewOrReplacedFileArgs {
  renderer: Renderer;
  scene: ReturnType<Renderer['getScene']>;
  geometryKernel: 'exact' | 'retained';
  isStreaming: boolean;
  geometry: MeshData[];
  appearanceSourceGeometry: readonly MeshData[] | undefined;
  coordinateInfo: CoordinateInfo | null | undefined;
  presentInstancedModelIndices: ReadonlySet<number> | undefined;
  releaseGeometryAfterFinalize: boolean;
  currentLength: number;
  lastLength: number;
  isNewFile: boolean;
  authoritativeScoutReplace: unknown;
  keepScoutFit: { bounds: Bounds; cameraSnapshot: CameraFitSnapshot } | null;
  processedMeshIdsRef: MutableRefObject<Set<string>>;
  cameraFittedRef: MutableRefObject<boolean>;
  finalBoundsRefittedRef: MutableRefObject<boolean>;
  cameraSnapshotRef: MutableRefObject<CameraFitSnapshot | null>;
  geometryBoundsRef: MutableRefObject<Bounds>;
  robustFitAccRef: MutableRefObject<RobustFitBoundsAccumulator>;
  lastGeometryLengthRef: MutableRefObject<number>;
  lastGeometryRef: MutableRefObject<MeshData[] | null>;
}

/**
 * Reshape scene and reset fit/upload tracking for a new file or full replacement.
 */
export function prepareNewOrReplacedFileScene(args: PrepareNewOrReplacedFileArgs): void {
  const {
    renderer,
    scene,
    geometryKernel,
    isStreaming,
    geometry,
    appearanceSourceGeometry,
    coordinateInfo,
    presentInstancedModelIndices,
    releaseGeometryAfterFinalize,
    currentLength,
    lastLength,
    isNewFile,
    authoritativeScoutReplace,
    keepScoutFit,
    processedMeshIdsRef,
    cameraFittedRef,
    finalBoundsRefittedRef,
    cameraSnapshotRef,
    geometryBoundsRef,
    robustFitAccRef,
    lastGeometryLengthRef,
    lastGeometryRef,
  } = args;

  clearGpuScoutOwnership();
  traceGeometrySync(
    isNewFile
      ? `new file currentLength=${currentLength} lastLength=${lastLength} releaseAfterFinalize=${releaseGeometryAfterFinalize}`
      : `geometry rebuilt after replacement/shrink currentLength=${currentLength} lastLength=${lastLength}`,
  );
  reshapeSceneKeepingPresentInstanced(scene, presentInstancedModelIndices, geometry, appearanceSourceGeometry);
  invalidateLandXmlGpuOwnershipAfterSceneClear();
  scene.setEphemeralStreamingMode(releaseGeometryAfterFinalize);
  processedMeshIdsRef.current.clear();

  if (isNewFile) {
    if (keepScoutFit) {
      cameraFittedRef.current = true;
      finalBoundsRefittedRef.current = false;
      cameraSnapshotRef.current = keepScoutFit.cameraSnapshot;
      geometryBoundsRef.current = keepScoutFit.bounds;
    } else if (
      !keepShardPartialFit({
        renderer,
        geometryKernel,
        isStreaming,
        geometry,
        shiftedBounds: coordinateInfo?.shiftedBounds,
        cameraFittedRef,
        finalBoundsRefittedRef,
        geometryBoundsRef,
      })
    ) {
      resetFitForNewGeometry(renderer, { cameraFittedRef, finalBoundsRefittedRef, cameraSnapshotRef, geometryBoundsRef });
    }
  } else if (authoritativeScoutReplace && !keepScoutFit && !userMovedCamera(renderer, cameraSnapshotRef.current)) {
    cameraFittedRef.current = false;
  }

  robustFitAccRef.current.reset();
  lastGeometryLengthRef.current = 0;
  lastGeometryRef.current = geometry;
}
