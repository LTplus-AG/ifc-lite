/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Speculative t=0 progressive prefix scout for local `.ifc` primary loads.
 *
 * Loaded lazily alongside `startFastPath` (and on demand via `earlyScoutSlot`),
 * keeping `@ifc-lite/geometry/scout` and the direct GPU upload wiring out of the
 * viewer's eager startup chunks.
 *
 * Reads only a bounded STEP prefix on one pre-warmed standby geometry worker and
 * meshes strided void-free structural elements using the exact WASM engine,
 * uploading them directly to WebGPU once the load is admitted and waiting until
 * the renderer actually holds and paints them before firing `geometry.firstVisible`.
 *
 * When authoritative Batch #1 (or a cache hit) arrives, provisional geometry is
 * atomically replaced so final meshes, styles, voids, instancing, RTC, and
 * `outputIdentity` remain 100% authoritative and bit-identical.
 */

import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import {
  startPrefixGeometryScout,
  type PrefixScoutHandle,
  type PrefixScoutResult,
} from '@ifc-lite/geometry/scout';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { useViewerStore } from '@/store';
import { resolveLoadTessellationTier } from '@/store/constants';
import { calculateMeshBounds, createCoordinateInfo } from '@/utils/localParsingUtils';
import { clearSceneSupersedingReplays } from '@/components/viewer/geometry-rebuild';
import { runGpuUpload } from '@/components/viewer/gpu-upload-guard';
import { invalidateLandXmlGpuOwnershipAfterSceneClear } from './landXmlGpuOwnership.js';
import { getGlobalRenderer } from '../useBCF.js';
import {
  getGpuUploadState,
  hasDirectUploadedScout,
  hasProvisionalMeshesRef,
  notifyGeometryUploadedToGpu,
  registerEarlyScoutStarter,
  setAuthoritativeScoutReplacement,
  setDirectUploadedScout,
  setProvisionalMeshesRef,
  type EarlyGeometryScout,
  type EarlyScoutAttach,
  type ScoutBounds,
} from './earlyScoutSlot.js';

function tryDirectUploadScout(
  meshes: MeshData[],
  coordinateInfo: CoordinateInfo | undefined,
  trace: LoadTrace,
): boolean {
  const renderer = getGlobalRenderer();
  if (!renderer?.isReady()) return false;
  const device = renderer.getGPUDevice();
  const pipeline = renderer.getPipeline();
  if (!device || !pipeline) return false;
  const scene = renderer.getScene();
  const uploaded = runGpuUpload('scout:direct', () => {
    clearSceneSupersedingReplays(scene);
    invalidateLandXmlGpuOwnershipAfterSceneClear();
    trace.span('scene.flushPending', () => scene.appendToBatches(meshes, device, pipeline, false));
    return true;
  }) ?? false;
  if (!uploaded) return false;
  const sb = coordinateInfo?.shiftedBounds;
  let fittedBounds: ScoutBounds | null = null;
  if (sb) {
    const maxSize = Math.max(sb.max.x - sb.min.x, sb.max.y - sb.min.y, sb.max.z - sb.min.z);
    if (maxSize > 0 && Number.isFinite(maxSize)) {
      const canvas = renderer.getCanvas();
      const canvasShort = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0);
      renderer.getCamera().reset();
      renderer.getCamera().fitBoundsAdaptive(
        { min: sb.min, max: sb.max },
        { viewportShortPx: canvasShort > 0 ? canvasShort : undefined },
      );
      fittedBounds = { min: { ...sb.min }, max: { ...sb.max } };
      renderer.getCamera().setSceneBounds(fittedBounds);
    }
  }
  setDirectUploadedScout({ meshes, bounds: fittedBounds });
  renderer.clearCaches();
  notifyGeometryUploadedToGpu();
  renderer.requestRender();
  return true;
}

function waitForRenderedGeometry(
  startUploadEpoch: number,
  isCurrent: () => boolean,
  onRendered: () => void,
): void {
  const step = () => {
    if (!isCurrent()) return;
    const { epoch, lastTime } = getGpuUploadState();
    if (epoch > startUploadEpoch) {
      const renderer = getGlobalRenderer();
      if (renderer?.isReady()) {
        const scene = renderer.getScene();
        const hasGeom =
          scene.getBatchedMeshes().length > 0
          || scene.getMeshes().length > 0;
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

/**
 * Start a read-only speculative prefix scout at t=0 for a primary local `.ifc` file.
 * Mutates zero viewer state until `attach()` is called after admission passes.
 */
export function startEarlyGeometryScout(
  file: File,
  targetKind: 'primary' | 'federated',
  kernelKind: 'exact' | 'retained',
  isRetry: boolean,
): EarlyGeometryScout | null {
  if (targetKind !== 'primary' || kernelKind !== 'exact' || isRetry) return null;
  if (!/\.ifc$/i.test(file.name) || file.size === 0 || typeof Worker === 'undefined') return null;

  const { mergeLayers, geometryMode } = useViewerStore.getState();
  const tier = resolveLoadTessellationTier(file.size / (1024 * 1024), geometryMode) ?? null;
  const handle: PrefixScoutHandle = startPrefixGeometryScout(file, {
    mergeLayers,
    skipSmallCuts: geometryMode === 'fast',
    tessellationQuality: tier,
  });

  let attached: EarlyScoutAttach | null = null;
  let pendingResult: PrefixScoutResult | null = null;
  let superseded = false;
  let provisionalActive = false;

  const tryPublish = () => {
    if (superseded || provisionalActive || !attached || !pendingResult) return;
    if (!attached.isCurrent()) { pendingResult = null; return; }
    const ctx = attached;
    const result = pendingResult;
    pendingResult = null;
    provisionalActive = true;

    const startUploadEpoch = getGpuUploadState().epoch;
    setProvisionalMeshesRef(result.meshes);
    const appendMs = ctx.trace.milestone('geometry.firstAppend');
    ctx.onFirstAppend(appendMs);
    console.log(`[useIfc] First appendGeometryBatch (prefix-scout, ${result.meshes.length} meshes in ${result.elapsedMs.toFixed(0)}ms) for ${ctx.fileName}: ${appendMs.toFixed(0)}ms`);
    tryDirectUploadScout(result.meshes, result.coordinateInfo, ctx.trace);
    useViewerStore.getState().appendGeometryBatch(ctx.modelId, result.meshes, result.coordinateInfo);

    waitForRenderedGeometry(
      startUploadEpoch,
      () => !superseded && ctx.isCurrent(),
      () => {
        const visibleMs = ctx.trace.milestone('geometry.firstVisible');
        ctx.onFirstVisible(visibleMs);
        console.log(`[useIfc] First visible geometry for ${ctx.fileName}: ${visibleMs.toFixed(0)}ms`);
      },
    );
  };

  void handle.promise.then((result) => {
    if (superseded || !result || result.meshes.length === 0) return;
    pendingResult = result;
    tryPublish();
  });

  return {
    attach(ctx) {
      if (superseded) return;
      attached = ctx;
      tryPublish();
    },
    supersede() {
      const wasProvisional = provisionalActive;
      superseded = true;
      pendingResult = null;
      provisionalActive = false;
      setDirectUploadedScout(null);
      setProvisionalMeshesRef(null);
      if (wasProvisional) setAuthoritativeScoutReplacement(true);
      handle.cancel();
    },
    isProvisionalActive: () => provisionalActive,
    replaceWithAuthoritativeBatch(meshes, coordinateInfo, setGeometryResult) {
      superseded = true;
      pendingResult = null;
      provisionalActive = false;
      setDirectUploadedScout(null);
      setProvisionalMeshesRef(null);
      setAuthoritativeScoutReplacement(true);
      handle.cancel();
      let totalVertices = 0;
      let totalTriangles = 0;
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
    clearProvisionalIfActive(setGeometryResult) {
      if (!provisionalActive && !hasDirectUploadedScout() && !hasProvisionalMeshesRef()) return;
      provisionalActive = false;
      setDirectUploadedScout(null);
      setProvisionalMeshesRef(null);
      setAuthoritativeScoutReplacement(false);
      setGeometryResult(null);
      const renderer = getGlobalRenderer();
      if (renderer?.isReady()) {
        clearSceneSupersedingReplays(renderer.getScene());
        invalidateLandXmlGpuOwnershipAfterSceneClear();
        renderer.requestRender();
      }
    },
    cancel() {
      superseded = true;
      pendingResult = null;
      setDirectUploadedScout(null);
      setProvisionalMeshesRef(null);
      handle.cancel();
    },
  };
}

let installed = false;

/** Register the synchronous prefix-scout starter in the eager slot (idempotent). */
export function installEarlyGeometryScout(): void {
  if (installed) return;
  installed = true;
  registerEarlyScoutStarter(startEarlyGeometryScout);
}
