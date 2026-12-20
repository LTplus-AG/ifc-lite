/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy speculative t=0 STEP prefix scout driver for primary local `.ifc` loads.
 * Uploads provisional meshes directly to WebGPU so first paint does not wait on
 * React, then atomically hands off to authoritative Batch #1 or cache hit.
 */

import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import { startPrefixGeometryScout, type PrefixScoutHandle, type PrefixScoutResult } from '@ifc-lite/geometry/scout';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { useViewerStore } from '@/store';
import { resolveLoadTessellationTier } from '@/store/constants';
import { serverUploadsEnabled } from '@/lib/processing-server';
import { calculateMeshBounds, createCoordinateInfo } from '@/utils/localParsingUtils';
import { clearSceneSupersedingReplays, reshapeSceneKeepingPresentInstanced } from '@/components/viewer/geometry-rebuild';
import { fitStreamingBounds } from '@/utils/cityBatching.js';
import { runGpuUpload } from '@/components/viewer/gpu-upload-guard';
import { captureCameraFit, captureScoutCameraRestore, userMovedCamera } from '@/components/viewer/streamingBounds';
import { invalidateLandXmlGpuOwnershipAfterSceneClear } from './landXmlGpuOwnership.js';
import { getGlobalRenderer } from '../useBCF.js';
import {
  clearGpuScoutOwnership,
  clearScoutSlotsForOwner,
  getGpuUploadState,
  getOwnedScoutCamera,
  notifyGeometryUploadedToGpu,
  registerEarlyScoutStarter,
  setAuthoritativeScoutReplacement,
  setDirectUploadedScout,
  setProvisionalMeshesRef,
  type EarlyGeometryScout,
  type EarlyScoutAttach,
} from './earlyScoutSlot.js';

const EMPTY_SCOUT_BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };

function tryDirectUploadScout(owner: object, meshes: MeshData[], coordinateInfo: CoordinateInfo | undefined, trace: LoadTrace): boolean {
  // A direct upload bypasses the viewport's normal new-model camera reset.
  // Use the store path when the scout cannot supply a fit for the new model.
  const bounds = coordinateInfo?.shiftedBounds;
  if (!bounds) return false;
  const maxSize = Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z);
  if (!Number.isFinite(maxSize) || maxSize <= 0) return false;

  const renderer = getGlobalRenderer();
  if (!renderer?.isReady()) return false;
  const device = renderer.getGPUDevice(), pipeline = renderer.getPipeline();
  if (!device || !pipeline) return false;
  const scene = renderer.getScene();
  const uploaded = runGpuUpload('scout:direct', () => {
    // Keep any modelIndex 0 authoritative instanced templates that may have raced ahead;
    // initializeModel() already removed prior models' instanced templates synchronously.
    reshapeSceneKeepingPresentInstanced(scene, undefined, []);
    invalidateLandXmlGpuOwnershipAfterSceneClear();
    trace.span('scene.flushPending', () => scene.appendToBatches(meshes, device, pipeline, false));
    return true;
  }) ?? false;
  if (!uploaded) return false;
  const canvas = renderer.getCanvas();
  const canvasShort = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0);
  const camera = renderer.getCamera();
  const fittedBounds = { min: { ...bounds.min }, max: { ...bounds.max } };
  const restoreCamera = captureScoutCameraRestore(camera);
  camera.reset();
  fitStreamingBounds(renderer, fittedBounds, canvasShort);
  camera.setSceneBounds(fittedBounds);
  setDirectUploadedScout(owner, meshes, { bounds: fittedBounds, cameraSnapshot: captureCameraFit(camera) }, restoreCamera);
  renderer.clearCaches();
  notifyGeometryUploadedToGpu();
  renderer.requestRender();
  return true;
}

function waitForRenderedGeometry(startUploadEpoch: number, isCurrent: () => boolean, onRendered: () => void): void {
  const step = () => {
    if (!isCurrent()) return;
    const { epoch, lastTime } = getGpuUploadState();
    if (epoch > startUploadEpoch) {
      const renderer = getGlobalRenderer();
      if (renderer?.isReady()) {
        const scene = renderer.getScene();
        const hasGeom = scene.getBatchedMeshes().length > 0 || scene.getMeshes().length > 0;
        const stats = renderer.getFrameStats();
        if (hasGeom && stats && stats.timestamp >= lastTime && stats.drawCalls > 0) {
          onRendered();
          return;
        }
      }
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function startEarlyGeometryScout(
  file: File,
  targetKind: 'primary' | 'federated',
  kernelKind: 'exact' | 'retained',
  isRetry: boolean,
): EarlyGeometryScout | null {
  if (targetKind !== 'primary' || kernelKind !== 'exact' || isRetry || serverUploadsEnabled()) return null;
  if (!/\.ifc$/i.test(file.name) || file.size === 0 || typeof Worker === 'undefined') return null;

  const owner = {};
  const { mergeLayers, geometryMode } = useViewerStore.getState();
  const launch = (tiledCity = false): PrefixScoutHandle => startPrefixGeometryScout(file, {
    ...(tiledCity ? { maxJobs: 384 } : {}),
    mergeLayers,
    skipSmallCuts: geometryMode === 'fast',
    tessellationQuality: resolveLoadTessellationTier(file.size / (1024 * 1024), geometryMode) ?? null,
  });

  let attached: EarlyScoutAttach | null = null;
  let pendingResult: PrefixScoutResult | null = null;
  let lastCoordinateInfo: CoordinateInfo | undefined;
  let superseded = false;
  let provisionalActive = false;
  let uploadedToGpu = false;
  let mirroredToStore = false;
  let authoritativeHandedOff = false;

  const tryPublish = () => {
    if (superseded || provisionalActive || !attached || !pendingResult) return;
    if (!attached.isCurrent()) { pendingResult = null; return; }
    const ctx = attached, result = pendingResult;
    pendingResult = null;
    provisionalActive = true;
    lastCoordinateInfo = result.coordinateInfo;

    const startUploadEpoch = getGpuUploadState().epoch;
    setProvisionalMeshesRef(owner, result.meshes);
    const appendMs = ctx.trace.milestone('geometry.firstAppend');
    ctx.onFirstAppend(appendMs);
    console.log(`[useIfc] First appendGeometryBatch (prefix-scout, ${result.meshes.length} meshes in ${result.elapsedMs.toFixed(0)}ms) for ${ctx.fileName}: ${appendMs.toFixed(0)}ms`);

    const directOk = tryDirectUploadScout(owner, result.meshes, result.coordinateInfo, ctx.trace);
    uploadedToGpu = directOk;
    if (!directOk) {
      mirroredToStore = true;
      useViewerStore.getState().appendGeometryBatch(ctx.modelId, result.meshes, result.coordinateInfo);
    }

    waitForRenderedGeometry(startUploadEpoch, () => !superseded && ctx.isCurrent(), () => {
      const visibleMs = ctx.trace.milestone('geometry.firstVisible');
      ctx.onFirstVisible(visibleMs);
      console.log(`[useIfc] First visible geometry for ${ctx.fileName}: ${visibleMs.toFixed(0)}ms`);
      // Defer store mirror until after the direct-uploaded GPU frame presents so
      // React commit never blocks the first painted frame.
      if (directOk) {
        setTimeout(() => {
          if (!superseded && provisionalActive && ctx.isCurrent()) {
            mirroredToStore = true;
            useViewerStore.getState().appendGeometryBatch(ctx.modelId, result.meshes, result.coordinateInfo);
          }
        }, 0);
      }
    });
  };

  // For gigabyte inputs the existing header probe distinguishes tiled maps
  // before we spend the scout budget. Smaller files start immediately.
  let handle: PrefixScoutHandle | undefined;
  function start(tiledCity = false) {
    handle = launch(tiledCity);
    void handle.promise.then((result) => {
      if (superseded || !result || result.meshes.length === 0) return;
      pendingResult = result;
      tryPublish();
    });
  }
  if (file.size < 1024 ** 3) start();

  return {
    attach(ctx) {
      if (superseded) return;
      attached = ctx;
      if (!handle) start(ctx.tiledCity);
      tryPublish();
    },
    supersede(setGeometryResult) {
      const wasProvisional = provisionalActive || uploadedToGpu || mirroredToStore;
      const isCurrent = attached?.isCurrent() ?? false;
      superseded = true; pendingResult = null; provisionalActive = false; uploadedToGpu = false;
      const clearedSlots = clearScoutSlotsForOwner(owner);
      if (wasProvisional && (isCurrent || clearedSlots)) setAuthoritativeScoutReplacement(true, owner);
      // Clear mirrored store meshes only while this load is still current so a stale load
      // resuming from an awaited cache lookup cannot wipe its replacement's geometry.
      if (mirroredToStore && setGeometryResult && isCurrent) {
        mirroredToStore = false;
        setGeometryResult(null);
      } else {
        mirroredToStore = false;
      }
      handle?.cancel();
    },
    isProvisionalActive: () => provisionalActive,
    replaceWithAuthoritativeBatch(meshes, coordinateInfo, setGeometryResult) {
      superseded = true; pendingResult = null; provisionalActive = false; uploadedToGpu = false; mirroredToStore = false; authoritativeHandedOff = true;
      clearScoutSlotsForOwner(owner);
      setAuthoritativeScoutReplacement(true, owner);
      handle?.cancel();
      let totalVertices = 0, totalTriangles = 0;
      for (let i = 0; i < meshes.length; i++) {
        totalVertices += meshVertexCount(meshes[i]);
        totalTriangles += meshTriangleCount(meshes[i]);
      }
      setGeometryResult({
        meshes: [...meshes],
        totalVertices,
        totalTriangles,
        coordinateInfo: coordinateInfo ?? createCoordinateInfo(calculateMeshBounds(meshes).bounds),
      });
    },
    clearProvisionalIfActive(setGeometryResult, mode) {
      const preserveInstanced = mode !== undefined;
      if (authoritativeHandedOff && preserveInstanced) return;
      const clearedSlots = clearScoutSlotsForOwner(owner);
      const isCurrent = attached?.isCurrent() ?? false;
      const completedScoutCamera = mode === 'instanced-only' && isCurrent ? getOwnedScoutCamera(owner) : null;
      // A shard-only batch removes the scout meshes before the first flat batch can take over its camera fit.
      if (mode === 'shard-batch' && isCurrent && provisionalActive) setAuthoritativeScoutReplacement('shard-batch', owner);
      const clearedGpu = clearGpuScoutOwnership(owner);
      const owned = clearedSlots || clearedGpu;
      if (!isCurrent && !owned) {
        superseded = true; provisionalActive = false; uploadedToGpu = false; mirroredToStore = false; handle?.cancel();
        return;
      }
      if (!provisionalActive && !uploadedToGpu && !mirroredToStore && !owned) return;
      const hadStore = mirroredToStore;
      superseded = true; provisionalActive = false; uploadedToGpu = false; mirroredToStore = false; handle?.cancel();
      if (mode !== 'shard-batch') setAuthoritativeScoutReplacement(false);
      if (preserveInstanced) {
        if (hadStore) {
          setGeometryResult({
            meshes: [],
            totalVertices: 0,
            totalTriangles: 0,
            coordinateInfo: lastCoordinateInfo ?? createCoordinateInfo(EMPTY_SCOUT_BOUNDS),
          });
        }
      } else {
        setGeometryResult(null);
      }
      const renderer = getGlobalRenderer();
      if (renderer?.isReady()) {
        const scene = renderer.getScene();
        // Restoring the pre-scout pose can jump far, so preserve even a small pan away from the scout fit.
        if (completedScoutCamera?.restoreCamera && !scene.hasKeyedTemplates?.() && !userMovedCamera(renderer, completedScoutCamera.fit.cameraSnapshot, 0)) {
          completedScoutCamera.restoreCamera(renderer.getCamera());
        }
        if (preserveInstanced) scene.clearFlatGeometry();
        else clearSceneSupersedingReplays(scene);
        invalidateLandXmlGpuOwnershipAfterSceneClear();
        renderer.requestRender();
      }
    },
    cancel() {
      superseded = true; pendingResult = null;
      clearScoutSlotsForOwner(owner);
      handle?.cancel();
    },
  };
}

let installed = false;
export function installEarlyGeometryScout(): void {
  if (installed) return;
  installed = true;
  registerEarlyScoutStarter(startEarlyGeometryScout, () => {
    const renderer = getGlobalRenderer();
    if (renderer?.isReady()) {
      clearSceneSupersedingReplays(renderer.getScene());
      invalidateLandXmlGpuOwnershipAfterSceneClear();
      renderer.requestRender();
    }
  });
}
