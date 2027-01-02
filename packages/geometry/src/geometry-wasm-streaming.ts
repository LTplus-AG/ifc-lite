/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main-thread Family-A pre-pass + job-batch WASM execution and analytic grid-axis
 * decoding helpers extracted from `GeometryProcessor` (`index.ts`).
 */

import { safeUtf8Decode, yieldForPaint } from '@ifc-lite/data';
import type { IfcLiteBridge } from './ifc-lite-bridge.js';
import type { CoordinateHandler } from './coordinate-handler.js';
import type { GridAxis, MeshData } from './types.js';
import {
  convertMeshCollectionToBatch,
  getStreamingBatchSize,
  withBuildingRotation,
} from './geometry-coordinate.js';
import { resolveRtcFrame, type RtcFrame } from './rtc-frame.js';
import type { ByteStreamingPrePassResult, UnitRefusedEvent } from './byte-streaming-prepass-result.js';
import {
  buildProjectUnitLookup,
  splitJobsByProjectUnits,
} from './project-unit-batches.js';
import { checkEmptyGeometryInput } from './empty-geometry-input.js';
import { reportUnitRefusal } from './unit-refusal.js';
import { buildPrePassWithFinishes, forgetAppliedFinishes } from './style-finishes.js';
import { omittedTypeRecordsField, readOmittedTypeRecords } from './omitted-type-records.js';
import { freeWasmInstanceQuietly } from './wasm-instance-free.js';
import { isWasmRuntimeTrap } from './wasm-runtime-trap.js';
import { configureGpuParametric, extractCollectionGpuParametric } from './worker-gpu-parametric.js';
import { mergeGeometryDiagnostics, type GeometryDiagnostics } from './diagnostics.js';
import type { DynamicBatchConfig, StreamingGeometryEvent } from './geometry-processor-events.js';
import {
  ensureOptionalBlobRasterDecoder,
  isOptionalBlobRasterDecoderLoaded,
} from './blob-raster-extras.js';
import { assertNoWasmStreamOn } from './wasm-streaming-guard.js';

/** Accept only complete GeometryDiagnostics payloads so partial stubs do not break merges. */
function readBatchDiagnostics(raw: unknown): GeometryDiagnostics | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  if (!Array.isArray(d.failuresByReason) || !Array.isArray(d.worstHosts)
    || typeof d.classification !== 'object' || d.classification === null
    || typeof d.rectFast !== 'object' || d.rectFast === null) return undefined;
  return raw as GeometryDiagnostics;
}

/**
 * Surface the world→render metadata (unit scale + applied RTC offset) from
 * a pre-pass result onto the coordinate handler (issue #945). Used by the
 * sync WASM mesh path and the streaming path; the federation-override rule
 * itself lives in `resolveRtcFrame` (rtc-frame.ts), shared with
 * `geometry-parallel.ts`.
 */
export function applyPrePassMetadata(
  coordinateHandler: CoordinateHandler,
  prePass: ByteStreamingPrePassResult,
  sharedRtcOffset?: { x: number; y: number; z: number },
): RtcFrame {
  const frame = resolveRtcFrame(prePass, sharedRtcOffset);
  coordinateHandler.setWasmMetadata(
    prePass.unitScale,
    frame.needsShift ? { x: frame.x, y: frame.y, z: frame.z } : null,
    frame,
    prePass.siteOrigin,
  );
  return frame;
}

interface CollectedMeshes {
  meshes: MeshData[];
  buildingRotation?: number;
  omittedTypeRecords?: number;
  diagnostics?: GeometryDiagnostics;
  refusal?: { frame: RtcFrame; event: UnitRefusedEvent };
}

/** Match the full stream's frame and refusal order on the one-batch path. */
export function* adaptiveRefusalEvents(result: CollectedMeshes, coordinates: CoordinateHandler): Generator<StreamingGeometryEvent, boolean> {
  if (!result.refusal) return false;
  const { frame: { x, y, z, needsShift }, event } = result.refusal;
  yield { type: 'rtcOffset', rtcOffset: { x, y, z }, hasRtc: needsShift };
  yield event;
  if (result.meshes.length) return false;
  const coordinateInfo = withBuildingRotation(coordinates.getFinalCoordinateInfo(), result.buildingRotation);
  yield {
    type: 'complete',
    totalMeshes: 0,
    coordinateInfo,
    ...omittedTypeRecordsField(result.omittedTypeRecords),
    ...(result.diagnostics ? { diagnostics: result.diagnostics } : {}),
  };
  return true;
}

function collectMeshesFromPrePass(
  api: ReturnType<IfcLiteBridge['getApi']>,
  coordinateHandler: CoordinateHandler,
  buffer: Uint8Array,
  prePass: ByteStreamingPrePassResult,
  sharedRtcOffset?: { x: number; y: number; z: number },
): CollectedMeshes {
  // The small adaptive path has always emitted an empty batch for zero jobs.
  const refused = prePass.totalJobs ? reportUnitRefusal(prePass) : undefined;
  const omittedTypeRecords = readOmittedTypeRecords(api); // F2 #8341: before the next install resets it
  const rtc = applyPrePassMetadata(coordinateHandler, prePass, sharedRtcOffset);
  const meshes: MeshData[] = [];
  let diagnostics: GeometryDiagnostics | null = null;
  const totalJobs = prePass.totalJobs ?? 0;
  if (!totalJobs) checkEmptyGeometryInput(buffer);

  if (prePass.jobs && totalJobs > 0 && (!refused || refused.partial)) {
    for (const unitBatch of splitJobsByProjectUnits(
      prePass.jobs,
      prePass.unitScale,
      prePass.planeAngleToRadians,
      prePass.projectUnits,
    )) {
      const collection = api.processGeometryBatch(
        buffer,
        unitBatch.jobs,
        unitBatch.unitScale,
        rtc.x,
        rtc.y,
        rtc.z,
        rtc.needsShift,
        prePass.voidKeys,
        prePass.voidCounts,
        prePass.voidValues,
        prePass.styleIds,
        prePass.styleColors,
        unitBatch.planeAngleToRadians,
        prePass.materialElementIds,
        prePass.materialColorCounts,
        prePass.materialColors,
      );
      try {
        diagnostics = mergeGeometryDiagnostics(
          diagnostics,
          readBatchDiagnostics(collection.diagnostics),
        );
      } catch (error) {
        freeWasmInstanceQuietly(collection);
        throw error;
      }
      // Loop, not `push(...batch)`: spreading passes one ARGUMENT per mesh,
      // and past V8's ~65k argument ceiling that throws RangeError "Maximum
      // call stack size exceeded" — Holter Tower (~110k meshes) hits it.
      const batch = convertMeshCollectionToBatch(collection);
      for (let i = 0; i < batch.length; i++) meshes.push(batch[i]);
    }
  }

  return {
    meshes,
    buildingRotation: prePass.buildingRotation ?? undefined,
    omittedTypeRecords,
    ...(diagnostics ? { diagnostics } : {}),
    ...(refused ? { refusal: { frame: rtc, event: refused } } : {}),
  };
}

/**
 * Collect ALL meshes for a buffer via the Family-A pre-pass + job-batch
 * path — the single synchronous main-thread mesh-production implementation.
 */
export function collectMeshesViaPrePass(
  bridge: IfcLiteBridge | null,
  coordinateHandler: CoordinateHandler,
  buffer: Uint8Array,
  sharedRtcOffset?: { x: number; y: number; z: number },
): CollectedMeshes {
  if (!bridge) {
    throw new Error('WASM bridge not initialized');
  }

  const api = bridge.getApi();
  let trapped = false;
  try {
    const prePass = buildPrePassWithFinishes(api, buffer);
    return collectMeshesFromPrePass(api, coordinateHandler, buffer, prePass, sharedRtcOffset);
  } catch (error) {
    trapped = bridge.retireTrappedApi(api, error);
    throw error;
  } finally {
    // Always release the pre-pass cache, even if processGeometryBatch throws. A trap freed it with the handle.
    if (!trapped) {
      forgetAppliedFinishes(api);
      api.clearPrePassCache?.();
    }
  }
}

/**
 * Async counterpart that lazily loads the blob-raster decoder only when the pre-pass saw `IfcBlobTexture`.
 *
 * Never suspends with pre-pass state or style finishes installed on the shared `IfcAPI`: if the
 * optional decoder must be fetched, the initial pre-pass is released in `finally` before awaiting
 * `ensureOptionalBlobRasterDecoder()`, then re-run synchronously in one unbroken turn with its batches.
 */
export async function collectMeshesViaPrePassAsync(
  bridge: IfcLiteBridge | null,
  coordinateHandler: CoordinateHandler,
  buffer: Uint8Array,
  sharedRtcOffset?: { x: number; y: number; z: number },
): Promise<CollectedMeshes> {
  if (!bridge) {
    throw new Error('WASM bridge not initialized');
  }

  let needsDecoderLoad = false;
  const api = bridge.getApi();
  let trapped = false;
  try {
    const prePass = buildPrePassWithFinishes(api, buffer);
    if (!prePass.hasBlobTexture || isOptionalBlobRasterDecoderLoaded()) {
      return collectMeshesFromPrePass(api, coordinateHandler, buffer, prePass, sharedRtcOffset);
    }
    needsDecoderLoad = true;
  } catch (error) {
    trapped = bridge.retireTrappedApi(api, error);
    throw error;
  } finally {
    if (!trapped) {
      forgetAppliedFinishes(api);
      api.clearPrePassCache?.();
    }
  }

  if (needsDecoderLoad) {
    await ensureOptionalBlobRasterDecoder();
    assertNoWasmStreamOn(bridge, 'synchronous load');
    return collectMeshesViaPrePass(bridge, coordinateHandler, buffer, sharedRtcOffset);
  }
  throw new Error('unreachable');
}

/**
 * Stream job batches on the main thread via the Family-A pre-pass + batch WASM entry points.
 * `GeometryProcessorStreaming.processStreaming` holds `acquireWasmStreamingOperation` for the full
 * generator lifetime (and worker batches serialize via `messageTail`), so awaiting the optional
 * blob-raster decoder here has no unprotected overlap with another load on the same engine.
 */
export async function* processStreamingBytes(
  bridge: IfcLiteBridge | null,
  coordinateHandler: CoordinateHandler,
  gpuParametric: boolean | number | undefined,
  buffer: Uint8Array,
  batchConfig: number | DynamicBatchConfig,
  sharedRtcOffset?: { x: number; y: number; z: number },
): AsyncGenerator<StreamingGeometryEvent> {
  if (!bridge) {
    throw new Error('WASM bridge not initialized');
  }

  const api = bridge.getApi();
  // try/finally releases the pre-pass cache on every exit: metadata setup throw,
  // totalJobs===0 early return, a streaming throw, or consumer abandonment.
  let trapped = false;
  try {
    const prePass = buildPrePassWithFinishes(api, buffer);
    if (prePass.hasBlobTexture) await ensureOptionalBlobRasterDecoder();
    const omitted = omittedTypeRecordsField(readOmittedTypeRecords(api)); // F2 #8341
    const rtc = applyPrePassMetadata(coordinateHandler, prePass, sharedRtcOffset);

    yield { type: 'model-open', modelID: 0 };

    // Always publish the selected frame, including authoritative false/zero.
    yield { type: 'rtcOffset', rtcOffset: { x: rtc.x, y: rtc.y, z: rtc.z }, hasRtc: rtc.needsShift };
    const refusal = reportUnitRefusal(prePass);
    if (refusal) yield refusal;
    else if (prePass.totalJobs === 0) checkEmptyGeometryInput(buffer);

    const buildingRotation = prePass.buildingRotation ?? undefined;
    if (!prePass.jobs || prePass.totalJobs === 0 || (refusal && !refusal.partial)) {
      const coordinateInfo = withBuildingRotation(
        coordinateHandler.getFinalCoordinateInfo(),
        buildingRotation,
      );
      yield { type: 'complete', totalMeshes: 0, coordinateInfo, ...omitted };
      return;
    }

    const batchSize = getStreamingBatchSize(buffer, batchConfig);
    // Cap at ~30 batches max to avoid excessive per-batch overhead
    const maxBatches = 30;
    const effectiveBatchSize = Math.max(batchSize, Math.ceil(prePass.totalJobs / maxBatches));
    const projectUnitLookup = buildProjectUnitLookup(prePass.projectUnits);
    let totalMeshes = 0;
    let diagnostics: GeometryDiagnostics | null = null;

    for (let startJob = 0; startJob < prePass.totalJobs; startJob += effectiveBatchSize) {
      const endJob = Math.min(startJob + effectiveBatchSize, prePass.totalJobs);
      const jobSlice = prePass.jobs.slice(startJob * 3, endJob * 3);
      for (const unitBatch of splitJobsByProjectUnits(
        jobSlice,
        prePass.unitScale,
        prePass.planeAngleToRadians,
        projectUnitLookup,
      )) {
        let collection: ReturnType<typeof api.processGeometryBatch>;
        // Scope the shared-api IFGP toggle strictly to the synchronous batch call so
        // no concurrent consumer running across `yield` / `yieldForPaint` observes it.
        if (gpuParametric) configureGpuParametric(api, gpuParametric);
        try {
          collection = api.processGeometryBatch(
            buffer, unitBatch.jobs, unitBatch.unitScale, rtc.x, rtc.y, rtc.z, rtc.needsShift,
            prePass.voidKeys, prePass.voidCounts, prePass.voidValues, prePass.styleIds, prePass.styleColors,
            unitBatch.planeAngleToRadians, prePass.materialElementIds, prePass.materialColorCounts, prePass.materialColors,
          );
        } catch (error) {
          // After a trap the handle is dropped; another call on it could throw over the trap.
          if (gpuParametric && !isWasmRuntimeTrap(error)) configureGpuParametric(api, false);
          throw error;
        }
        let gp: ReturnType<typeof extractCollectionGpuParametric>;
        try {
          if (gpuParametric) configureGpuParametric(api, false);
          gp = extractCollectionGpuParametric(collection);
          diagnostics = mergeGeometryDiagnostics(
            diagnostics,
            readBatchDiagnostics(collection.diagnostics),
          );
        } catch (error) {
          freeWasmInstanceQuietly(collection); // the conversion below frees it otherwise
          throw error;
        }
        const batch = convertMeshCollectionToBatch(collection);
        if (batch.length === 0 && !gp.gpuParametricBlobs) { await yieldForPaint(); continue; }
        coordinateHandler.processMeshesIncremental(batch);
        if (gp.gpuParametricBlobs) coordinateHandler.processGpuParametricBlobs(gp.gpuParametricBlobs);
        totalMeshes += batch.length + (gp.gpuParametricItems ?? 0);
        const currentCoordinateInfo = coordinateHandler.getCurrentCoordinateInfo();
        const coordinateInfo = currentCoordinateInfo ? withBuildingRotation(currentCoordinateInfo, buildingRotation) : null;
        yield { type: 'batch', meshes: batch, totalSoFar: totalMeshes, coordinateInfo: coordinateInfo || undefined, ...gp };
        await yieldForPaint();
      }
    }

    const coordinateInfo = withBuildingRotation(
      coordinateHandler.getFinalCoordinateInfo(),
      buildingRotation,
    );
    yield { type: 'complete', totalMeshes, coordinateInfo, ...omitted, ...(diagnostics ? { diagnostics } : {}) };
  } catch (error) {
    trapped = bridge.retireTrappedApi(api, error);
    throw error;
  } finally {
    if (!trapped) {
      forgetAppliedFinishes(api);
      api.clearPrePassCache?.();
    }
  }
}

/**
 * Decode structured `IfcGrid` / `IfcGridAxis` handles from WASM into plain
 * {@link GridAxis} records while deterministically freeing each native handle.
 */
export function parseGridAxesViaBridge(
  bridge: IfcLiteBridge | null,
  buffer: Uint8Array,
  frame?: RtcFrame,
): GridAxis[] | null {
  if (!bridge || !bridge.isInitialized()) {
    return null;
  }
  const content = safeUtf8Decode(buffer);
  // GridAxisCollection and each GridAxisJs from getAxis are wasm-bindgen
  // handles owning WASM memory — free them deterministically (AGENTS.md §7).
  const collection = bridge.parseGridAxes(content, frame);
  try {
    const axes: GridAxis[] = [];
    for (let i = 0; i < collection.length; i++) {
      const a = collection.getAxis(i);
      if (!a) continue;
      try {
        const start = a.start;
        const end = a.end;
        axes.push({
          gridId: a.gridId,
          axisId: a.axisId,
          tag: a.tag,
          points: a.points,
          start: [start[0], start[1], start[2]],
          end: [end[0], end[1], end[2]],
        });
      } finally {
        a.free();
      }
    }
    return axes;
  } finally {
    collection.free();
  }
}
