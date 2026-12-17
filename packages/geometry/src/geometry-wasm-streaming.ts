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
import type { ByteStreamingPrePassResult } from './byte-streaming-prepass-result.js';
import { buildPrePassWithFinishes } from './style-finishes.js';
import { omittedTypeRecordsField, readOmittedTypeRecords } from './omitted-type-records.js';
import { configureGpuParametric, extractCollectionGpuParametric } from './worker-gpu-parametric.js';
import type { DynamicBatchConfig, StreamingGeometryEvent } from './geometry-processor-events.js';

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

/**
 * Collect ALL meshes for a buffer via the Family-A pre-pass + job-batch
 * path — the single synchronous main-thread mesh-production implementation.
 */
export function collectMeshesViaPrePass(
  bridge: IfcLiteBridge | null,
  coordinateHandler: CoordinateHandler,
  buffer: Uint8Array,
  sharedRtcOffset?: { x: number; y: number; z: number },
): { meshes: MeshData[]; buildingRotation?: number; omittedTypeRecords?: number } {
  if (!bridge) {
    throw new Error('WASM bridge not initialized');
  }

  const api = bridge.getApi();
  try {
    const prePass = buildPrePassWithFinishes(api, buffer);
    const omittedTypeRecords = readOmittedTypeRecords(api); // F2 #8341: before the next install resets it
    const rtc = applyPrePassMetadata(coordinateHandler, prePass, sharedRtcOffset);
    const meshes: MeshData[] = [];
    const totalJobs = prePass.totalJobs ?? 0;

    if (prePass.jobs && totalJobs > 0) {
      // One batch over all jobs — synchronous callers want the full set.
      const collection = api.processGeometryBatch(
        buffer,
        prePass.jobs,
        prePass.unitScale,
        rtc.x,
        rtc.y,
        rtc.z,
        rtc.needsShift,
        prePass.voidKeys,
        prePass.voidCounts,
        prePass.voidValues,
        prePass.styleIds,
        prePass.styleColors,
        prePass.planeAngleToRadians,
        prePass.materialElementIds,
        prePass.materialColorCounts,
        prePass.materialColors,
      );
      // Loop, not `push(...batch)`: spreading passes one ARGUMENT per mesh,
      // and past V8's ~65k argument ceiling that throws RangeError "Maximum
      // call stack size exceeded" — Holter Tower (~110k meshes) hits it.
      const batch = convertMeshCollectionToBatch(collection);
      for (let i = 0; i < batch.length; i++) meshes.push(batch[i]);
    }

    return { meshes, buildingRotation: prePass.buildingRotation ?? undefined, omittedTypeRecords };
  } finally {
    // Always release the pre-pass cache — even if processGeometryBatch throws.
    api.clearPrePassCache?.();
  }
}

/**
 * Largest file the main-thread stream holds in wasm across its batches (#13914).
 * The pre-pass still takes its own whole-file copy while the held one exists, and
 * one copy plus pre-pass state already traps around 1.6 GB in wasm32's 4 GiB
 * heap (see huge-file-error.ts); larger files keep the per-batch copy, which is
 * freed between calls.
 */
export const HELD_SOURCE_MAX_BYTES = 512 << 20;

/** Stream job batches on the main thread via the Family-A pre-pass + batch WASM entry points. */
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
  // #13914: hand wasm the file once for all batches rather than once per batch
  // (wasm-bindgen copies a `data` argument on every call). It is installed
  // before the pre-pass, which keeps an installed file, so the setter's
  // diagnostics reset cannot erase the pre-pass report. A build without these
  // calls keeps the per-batch copy, and so does a stream that finds a file
  // already held (that one is someone else's) or a file above
  // HELD_SOURCE_MAX_BYTES.
  let held = buffer.byteLength <= HELD_SOURCE_MAX_BYTES
    && typeof api.setSourceBytes === 'function'
    && typeof api.processGeometryBatchFromSource === 'function'
    && typeof api.contentGeneration === 'function'
    && typeof api.sourceToken === 'function'
    && typeof api.releaseSourceBytes === 'function'
    && typeof api.hasSourceBytes === 'function'
    && !api.hasSourceBytes();
  // The content generation after this stream's pre-pass, and the identity of the
  // file it installed. Either moving means someone else changed what a batch
  // would read.
  let generation = Number.NaN;
  let token = Number.NaN;
  // Hand back the held file as soon as this stream stops reading it: when it
  // falls back to the per-call copy, or right before `complete`, so a consumer
  // that stops reading there does not keep it. Only the file: the index and
  // finishes stay until `finally`, exactly as before, because another load may
  // be meshing against them. The token makes wasm drop it only while it is
  // still the file this stream installed.
  const releaseHeldFile = () => {
    if (held) api.releaseSourceBytes(token);
    held = false;
  };
  // try/finally releases the pre-pass cache on every exit: metadata setup throw,
  // totalJobs===0 early return, a streaming throw, or consumer abandonment.
  try {
    if (held) {
      api.setSourceBytes(buffer);
      token = api.sourceToken();
    }
    const prePass = buildPrePassWithFinishes(api, buffer);
    if (held) generation = api.contentGeneration();
    const omitted = omittedTypeRecordsField(readOmittedTypeRecords(api)); // F2 #8341
    const rtc = applyPrePassMetadata(coordinateHandler, prePass, sharedRtcOffset);

    yield { type: 'model-open', modelID: 0 };

    // Always publish the selected frame, including authoritative false/zero.
    yield { type: 'rtcOffset', rtcOffset: { x: rtc.x, y: rtc.y, z: rtc.z }, hasRtc: rtc.needsShift };
    if (prePass.unitRefused) yield { type: 'unitRefused' };

    const buildingRotation = prePass.buildingRotation ?? undefined;
    if (!prePass.jobs || prePass.totalJobs === 0) {
      const coordinateInfo = withBuildingRotation(
        coordinateHandler.getFinalCoordinateInfo(),
        buildingRotation,
      );
      releaseHeldFile();
      yield { type: 'complete', totalMeshes: 0, coordinateInfo, ...omitted };
      return;
    }

    const batchSize = getStreamingBatchSize(buffer, batchConfig);
    // Cap at ~30 batches max to avoid excessive per-batch overhead
    const maxBatches = 30;
    const effectiveBatchSize = Math.max(batchSize, Math.ceil(prePass.totalJobs / maxBatches));
    let totalMeshes = 0;

    for (let startJob = 0; startJob < prePass.totalJobs; startJob += effectiveBatchSize) {
      const endJob = Math.min(startJob + effectiveBatchSize, prePass.totalJobs);
      const jobSlice = prePass.jobs.slice(startJob * 3, endJob * 3);
      let collection: ReturnType<typeof api.processGeometryBatch>;
      // Whoever replaced or cleared this IfcAPI's content or file across a yield
      // (another load, or a caller of `getApi()`): copy per batch from here on,
      // exactly as before #13914.
      if (held && (api.contentGeneration() !== generation || api.sourceToken() !== token)) releaseHeldFile();
      // Scope the shared-api IFGP toggle strictly to the synchronous batch call so
      // no concurrent consumer running across `yield` / `yieldForPaint` observes it.
      if (gpuParametric) configureGpuParametric(api, gpuParametric);
      try {
        const args = [
          jobSlice, prePass.unitScale, rtc.x, rtc.y, rtc.z, rtc.needsShift,
          prePass.voidKeys, prePass.voidCounts, prePass.voidValues, prePass.styleIds, prePass.styleColors,
          prePass.planeAngleToRadians, prePass.materialElementIds, prePass.materialColorCounts, prePass.materialColors,
        ] as const;
        collection = held
          ? api.processGeometryBatchFromSource(...args)
          : api.processGeometryBatch(buffer, ...args);
      } finally {
        if (gpuParametric) configureGpuParametric(api, false);
      }
      const gp = extractCollectionGpuParametric(collection);
      const batch = convertMeshCollectionToBatch(collection);
      if (batch.length === 0 && !gp.gpuParametricBlobs) { await yieldForPaint(); continue; }
      coordinateHandler.processMeshesIncremental(batch);
      totalMeshes += batch.length + (gp.gpuParametricItems ?? 0);
      const currentCoordinateInfo = coordinateHandler.getCurrentCoordinateInfo();
      const coordinateInfo = currentCoordinateInfo ? withBuildingRotation(currentCoordinateInfo, buildingRotation) : null;
      yield { type: 'batch', meshes: batch, totalSoFar: totalMeshes, coordinateInfo: coordinateInfo || undefined, ...gp };
      await yieldForPaint();
    }

    const coordinateInfo = withBuildingRotation(
      coordinateHandler.getFinalCoordinateInfo(),
      buildingRotation,
    );
    releaseHeldFile();
    yield { type: 'complete', totalMeshes, coordinateInfo, ...omitted };
  } finally {
    api.clearPrePassCache?.();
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
