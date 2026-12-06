/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Speculative t=0 progressive prefix scout for local `.ifc` primary loads.
 *
 * Started on a pre-warmed standby geometry worker BEFORE admission preflight,
 * full-file disk read, cache lookup, or viewer-shell mount. Reads only a
 * 1-1.5 MiB STEP prefix and meshes 10-14 strided void-free structural elements
 * using the exact WASM engine, publishing them provisionally once the load is
 * admitted and waiting until the WebGPU renderer actually holds and paints them
 * before firing `geometry.firstVisible`.
 *
 * When authoritative Batch #1 (or a cache hit) arrives, provisional geometry is
 * atomically replaced so final meshes, styles, voids, instancing, RTC, and
 * `outputIdentity` remain 100% authoritative and bit-identical.
 */

import {
  startPrefixGeometryScout,
  type CoordinateInfo,
  type GeometryResult,
  type MeshData,
  type PrefixScoutHandle,
  type PrefixScoutResult,
} from '@ifc-lite/geometry';
import { meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { useViewerStore } from '@/store';
import { resolveLoadTessellationTier } from '@/store/constants';
import { calculateMeshBounds, createCoordinateInfo } from '@/utils/localParsingUtils';
import { clearSceneSupersedingReplays } from '@/components/viewer/geometry-rebuild';
import { runGpuUpload } from '@/components/viewer/gpu-upload-guard';
import { invalidateLandXmlGpuOwnershipAfterSceneClear } from './landXmlGpuOwnership.js';
import { getGlobalRenderer } from '../useBCF.js';

export interface EarlyScoutAttach {
  modelId: string;
  fileName: string;
  trace: LoadTrace;
  isCurrent: () => boolean;
  onFirstAppend: (ms: number) => void;
  onFirstVisible: (ms: number) => void;
}

export interface EarlyGeometryScout {
  /** Attach viewer publication once `beginLoad()` has committed this primary session. */
  attach(ctx: EarlyScoutAttach): void;
  /** Cancel any in-flight scout worker; authoritative geometry or a cache hit has taken over. */
  supersede(): void;
  /** True while provisional scout meshes are currently displayed in the active slot. */
  isProvisionalActive(): boolean;
  /**
   * Atomically replace provisional scout meshes with authoritative Batch #1 in a
   * single store write (`setGeometryResult` with a fresh array reference so
   * `useFilteredGeometry` bumps `geometryReplacementVersion` with zero blank flash).
   */
  replaceWithAuthoritativeBatch(
    meshes: MeshData[],
    coordinateInfo: CoordinateInfo | undefined,
    setGeometryResult: (result: GeometryResult | null) => void,
  ): void;
  /** Clear provisional meshes if the load ended with 0 authoritative meshes or failed. */
  clearProvisionalIfActive(setGeometryResult: (result: GeometryResult | null) => void): void;
  /** Cancel worker and drop all callbacks (safe to call repeatedly in `finally`). */
  cancel(): void;
}

let gpuUploadEpoch = 0;
let lastGpuUploadTime = 0;
let primaryLoadEpoch = 0;
let provisionalMeshesRef: readonly MeshData[] | null = null;
let authoritativeReplacementPending = false;
let directUploadedScout: { meshes: readonly MeshData[]; bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null } | null = null;

/** Called by geometry-streaming upload sites once new meshes land on the GPU. */
export function notifyGeometryUploadedToGpu(): void {
  gpuUploadEpoch += 1;
  lastGpuUploadTime = performance.now();
}

/** Monotonic counter incremented on every primary load reset (`initializeModel`). */
export function notifyPrimaryLoadReset(): void {
  primaryLoadEpoch += 1;
  directUploadedScout = null;
  provisionalMeshesRef = null;
  authoritativeReplacementPending = false;
}

/** Read current primary-load reset epoch (`useGeometryStreaming` treats a change as a new file). */
export function getPrimaryLoadEpoch(): number {
  return primaryLoadEpoch;
}

function sameMeshList(a: readonly MeshData[], b: readonly MeshData[] | null): boolean {
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** True while `geometry` is the unreplaced provisional scout batch (never arm cold snapshot capture on it). */
export function isProvisionalScoutGeometry(geometry: readonly MeshData[]): boolean {
  return sameMeshList(geometry, provisionalMeshesRef);
}

/** Consume one-shot flag indicating authoritative geometry (stream Batch #1 or cache hit) is replacing scout. */
export function takeAuthoritativeScoutReplacement(): boolean {
  if (!authoritativeReplacementPending) return false;
  authoritativeReplacementPending = false;
  return true;
}

/** Consume direct GPU upload metadata if `geometry` is the exact provisional scout batch already uploaded. */
export function takeScoutDirectUpload(geometry: readonly MeshData[]): { bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null } | null {
  const cur = directUploadedScout;
  if (!cur || !sameMeshList(geometry, cur.meshes)) return null;
  directUploadedScout = null;
  return { bounds: cur.bounds };
}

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
  let fittedBounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null = null;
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
  directUploadedScout = { meshes, bounds: fittedBounds };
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
    if (gpuUploadEpoch > startUploadEpoch) {
      const renderer = getGlobalRenderer();
      if (renderer?.isReady()) {
        const scene = renderer.getScene();
        const hasGeom =
          scene.getBatchedMeshes().length > 0
          || scene.getMeshes().length > 0;
        const stats = renderer.getFrameStats();
        if (hasGeom && stats && stats.timestamp >= lastGpuUploadTime && stats.drawCalls > 0) {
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
export function beginEarlyGeometryScout(
  file: File | undefined,
  targetKind: 'primary' | 'federated',
  kernelKind: 'exact' | 'retained',
  isRetry: boolean,
): EarlyGeometryScout | null {
  if (!file || targetKind !== 'primary' || kernelKind !== 'exact' || isRetry) return null;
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

    const startUploadEpoch = gpuUploadEpoch;
    provisionalMeshesRef = result.meshes;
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
      directUploadedScout = null;
      provisionalMeshesRef = null;
      if (wasProvisional) authoritativeReplacementPending = true;
      handle.cancel();
    },
    isProvisionalActive: () => provisionalActive,
    replaceWithAuthoritativeBatch(meshes, coordinateInfo, setGeometryResult) {
      superseded = true;
      pendingResult = null;
      provisionalActive = false;
      directUploadedScout = null;
      provisionalMeshesRef = null;
      authoritativeReplacementPending = true;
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
      if (!provisionalActive && !directUploadedScout && !provisionalMeshesRef) return;
      provisionalActive = false;
      directUploadedScout = null;
      provisionalMeshesRef = null;
      authoritativeReplacementPending = false;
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
      directUploadedScout = null;
      provisionalMeshesRef = null;
      handle.cancel();
    },
  };
}
