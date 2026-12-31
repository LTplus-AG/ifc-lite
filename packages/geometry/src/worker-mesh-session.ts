/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveBatchSizing, nextAdaptiveBatchJobs, type BatchSizingConfig } from './batch-sizing.js';
import type { InCallHeartbeat } from './in-call-heartbeat.js';
import type { GeometryWorkerProgressMessage, GeometryWorkerSliceDoneMessage } from './geometry-worker-protocol.js';
import { packFlatBatch } from './flat-batch-pack.js'; // one vertex buffer per stream per batch
import { postWorkerMessage } from './worker-post.js';
import { freeWasmInstanceQuietly } from './wasm-instance-free.js';
import { stageMeshCollection } from './wasm-mesh-reader.js';
import { commitSessionCompact, encodeSessionCompact, shiftCompactRefs, tagCompactMesh, takeSessionCompact } from './worker-compact.js';
import { collectSessionGpuParametric, commitSessionGpuParametric, hasSessionGpuParametric, takeSessionGpuParametric } from './worker-gpu-parametric.js';
import type { MeshData } from './types.js';
import type { ProjectUnitLookup } from './project-unit-batches.js';
import {
  mergeGeometryDiagnostics,
  buildGeometryWorkerCompleteMessage,
  type GeometryDiagnostics,
  type GeometryWorkerCompleteMessage,
} from './diagnostics.js';
import {
  extractGeometryFingerprints,
  writeGeometryAabbAt,
  type EntityGeometryFingerprint,
} from './geometry-fingerprints.js';
import type { IfcAPI } from '@ifc-lite/wasm';
import { traceGeometryWorkerMessage } from './worker-trace.js';
import type { GeometryWorkerBatchMessage, GeometryWorkerMemoryMessage, GeometryWorkerStreamStartMessage } from './geometry-worker-protocol.js';

/** Per-load state. Stage the entire collection before publishing any transfers. */
export interface ProcessingSession {
  batchSizing: BatchSizingConfig;
  adaptiveBatchJobs: number;
  sharedBuffer?: ArrayBufferLike;
  localBytes: Uint8Array;
  sabFallbackTaken: boolean;
  unitScale: number;
  rtcX: number; rtcY: number; rtcZ: number;
  needsShift: boolean;
  voidKeys: Uint32Array;
  voidCounts: Uint32Array;
  voidValues: Uint32Array;
  styleIds: Uint32Array;
  styleColors: Uint8Array;
  styleFinishes: Float32Array | undefined;
  planeAngleToRadians: number | undefined;
  projectUnits: ProjectUnitLookup | undefined;
  materialElementIds: Uint32Array | undefined;
  materialColorCounts: Uint32Array | undefined;
  materialColors: Uint8Array | undefined;
  pendingMeshes: MeshData[];
  pendingTransfers: ArrayBuffer[];
  pendingInstancedShards: ArrayBuffer[];
  pendingInstancedOccurrences: number;
  pendingInstancedGeometry: Map<number, EntityGeometryFingerprint>;
  totalMeshesEmitted: number;
  cumulativeMeshBytes: number;
  diagnostics: GeometryDiagnostics | null;
}

export function startSession(input: GeometryWorkerStreamStartMessage, fallback: SharedArrayBuffer | null): ProcessingSession {
  const sharedBuffer = input.sharedBuffer ?? fallback ?? undefined;
  const batchSizing = resolveBatchSizing(input.batchSizing);
  return {
    batchSizing, adaptiveBatchJobs: batchSizing.maxJobs,
    sharedBuffer,
    localBytes: sharedBuffer ? new Uint8Array(sharedBuffer) : new Uint8Array(0),
    sabFallbackTaken: false,
    unitScale: input.unitScale,
    rtcX: input.rtcX, rtcY: input.rtcY, rtcZ: input.rtcZ,
    needsShift: input.needsShift,
    voidKeys: input.voidKeys,
    voidCounts: input.voidCounts,
    voidValues: input.voidValues,
    styleIds: input.styleIds,
    styleColors: input.styleColors,
    styleFinishes: undefined,
    planeAngleToRadians: input.planeAngleToRadians,
    projectUnits: undefined,
    materialElementIds: input.materialElementIds,
    materialColorCounts: input.materialColorCounts,
    materialColors: input.materialColors,
    pendingMeshes: [],
    pendingTransfers: [],
    pendingInstancedShards: [],
    pendingInstancedOccurrences: 0,
    pendingInstancedGeometry: new Map(),
    totalMeshesEmitted: 0,
    cumulativeMeshBytes: 0,
    diagnostics: null,
  };
}

function flushPending(session: ProcessingSession): void {
  const instancedShards = session.pendingInstancedShards;
  session.pendingInstancedShards = [];
  const instancedOccurrences = session.pendingInstancedOccurrences;
  session.pendingInstancedOccurrences = 0;
  const fingerprintEntries = session.pendingInstancedGeometry;
  session.pendingInstancedGeometry = new Map();
  if (session.pendingMeshes.length === 0 && instancedShards.length === 0 && fingerprintEntries.size === 0 && !hasSessionGpuParametric(session)) return;
  const meshes = session.pendingMeshes;
  const transfers = session.pendingTransfers;
  session.pendingMeshes = [];
  session.pendingTransfers = [];
  let instancedGeometryHashIds: Uint32Array | undefined;
  let instancedGeometryHashValues: BigUint64Array | undefined;
  let instancedGeometryAabbValues: Float64Array | undefined;
  let instancedGeometryVolumeValues: Float64Array | undefined;
  if (fingerprintEntries.size > 0) {
    instancedGeometryHashIds = new Uint32Array(fingerprintEntries.size);
    instancedGeometryHashValues = new BigUint64Array(fingerprintEntries.size);
    let k = 0;
    for (const [id, fingerprint] of fingerprintEntries) {
      instancedGeometryHashIds[k] = id;
      instancedGeometryHashValues[k] = fingerprint.hash;
      if (fingerprint.aabb) {
        if (!instancedGeometryAabbValues) {
          instancedGeometryAabbValues = new Float64Array(fingerprintEntries.size * 6).fill(NaN);
        }
        writeGeometryAabbAt(instancedGeometryAabbValues, k, fingerprint.aabb);
      }
      if (fingerprint.volume !== undefined) {
        if (!instancedGeometryVolumeValues) {
          instancedGeometryVolumeValues = new Float64Array(fingerprintEntries.size).fill(NaN);
        }
        instancedGeometryVolumeValues[k] = fingerprint.volume;
      }
      k += 1;
    }
    transfers.push(
      instancedGeometryHashIds.buffer as ArrayBuffer,
      instancedGeometryHashValues.buffer as ArrayBuffer,
    );
    if (instancedGeometryAabbValues) {
      transfers.push(instancedGeometryAabbValues.buffer as ArrayBuffer);
    }
    if (instancedGeometryVolumeValues) {
      transfers.push(instancedGeometryVolumeValues.buffer as ArrayBuffer);
    }
  }
  const gpPayload = takeSessionGpuParametric(session, transfers);
  session.totalMeshesEmitted += meshes.length + instancedOccurrences + (gpPayload.gpuParametricItems ?? 0);
  const postSpan = traceGeometryWorkerMessage.begin('worker.batch.post');
  try {
    const packed = packFlatBatch(meshes, transfers);
    const compact = takeSessionCompact(session, transfers);
    const message: GeometryWorkerBatchMessage = {
      type: 'batch',
      meshes: packed.meshes,
    };
    if (packed.flatVertices) message.flatVertices = packed.flatVertices;
    if (compact.compactBatches) message.compactBatches = compact.compactBatches;
    if (gpPayload.gpuParametricBlobs) message.gpuParametricBlobs = gpPayload.gpuParametricBlobs;
    if (gpPayload.gpuParametricItems !== undefined) message.gpuParametricItems = gpPayload.gpuParametricItems;
    if (instancedShards.length > 0) {
      message.instancedShards = instancedShards;
      for (let i = 0; i < instancedShards.length; i++) transfers.push(instancedShards[i]);
    }
    if (instancedOccurrences > 0) message.instancedOccurrences = instancedOccurrences;
    if (instancedGeometryHashIds) message.instancedGeometryHashIds = instancedGeometryHashIds;
    if (instancedGeometryHashValues) message.instancedGeometryHashValues = instancedGeometryHashValues;
    if (instancedGeometryAabbValues) message.instancedGeometryAabbValues = instancedGeometryAabbValues;
    if (instancedGeometryVolumeValues) message.instancedGeometryVolumeValues = instancedGeometryVolumeValues;
    postWorkerMessage(message, transfers);
  } finally { traceGeometryWorkerMessage.end(postSpan); }
}

/**
 * What one batch call produced, before the session sees any of it. A call that
 * fails anywhere, down to the release of its handle, is split and run again on
 * the same session, so nothing of it may have been added already (#15634).
 * Compact payloads and GPU-parametric items are held under the attempt too.
 */
interface BatchAttempt {
  meshes: MeshData[];
  transfers: ArrayBuffer[];
  cumulativeMeshBytes: number;
  instancedShards: ArrayBuffer[];
  instancedOccurrences: number;
  instancedGeometry: Array<[number, EntityGeometryFingerprint]>;
  diagnostics: GeometryDiagnostics | undefined;
}

function startAttempt(): BatchAttempt {
  return {
    meshes: [], transfers: [], cumulativeMeshBytes: 0, instancedShards: [], instancedOccurrences: 0,
    instancedGeometry: [], diagnostics: undefined,
  };
}

/** Add a finished attempt to the session. Moves references only, so it cannot fail half way. */
function commitAttempt(session: ProcessingSession, attempt: BatchAttempt): void {
  shiftCompactRefs(attempt.meshes, commitSessionCompact(attempt, session));
  commitSessionGpuParametric(attempt, session);
  if (session.pendingMeshes.length === 0) session.pendingMeshes = attempt.meshes;
  else for (let i = 0; i < attempt.meshes.length; i++) session.pendingMeshes.push(attempt.meshes[i]);
  if (session.pendingTransfers.length === 0) session.pendingTransfers = attempt.transfers;
  else for (let i = 0; i < attempt.transfers.length; i++) session.pendingTransfers.push(attempt.transfers[i]);
  if (session.pendingInstancedShards.length === 0) session.pendingInstancedShards = attempt.instancedShards;
  else for (let i = 0; i < attempt.instancedShards.length; i++) session.pendingInstancedShards.push(attempt.instancedShards[i]);
  for (let i = 0; i < attempt.instancedGeometry.length; i++) {
    const entry = attempt.instancedGeometry[i];
    session.pendingInstancedGeometry.set(entry[0], entry[1]);
  }
  session.pendingInstancedOccurrences += attempt.instancedOccurrences;
  session.cumulativeMeshBytes += attempt.cumulativeMeshBytes;
  session.diagnostics = mergeGeometryDiagnostics(session.diagnostics, attempt.diagnostics);
}

/** Read a flat collection into `attempt` and free it. */
function stageCollection(attempt: BatchAttempt, collection: ReturnType<IfcAPI['processGeometryBatch']>): void {
  let collected = false;
  try {
    const geometryFingerprints = extractGeometryFingerprints(collection);
    const compactRows = encodeSessionCompact(attempt, collection); // before any mesh is read: an encoded mesh's arrays come back empty

    const staged = stageMeshCollection(collection, geometryFingerprints, (meshData, i) => {
      tagCompactMesh(meshData, compactRows, i);
    });
    collectSessionGpuParametric(attempt, collection);
    attempt.meshes = staged.meshes;
    attempt.transfers = staged.transfers;
    attempt.cumulativeMeshBytes += staged.meshBytes;
    for (const entry of geometryFingerprints) {
      if (!staged.flatMeshedIds.has(entry[0])) attempt.instancedGeometry.push(entry);
    }
    attempt.diagnostics = collection.diagnostics as GeometryDiagnostics | undefined;
    collected = true;
  } finally {
    // A throwing copy-to-JS getter can leave the collection borrowed (#14132).
    if (collected) collection.free();
    else freeWasmInstanceQuietly(collection);
  }
}

export function collectMeshes(
  session: ProcessingSession,
  collection: ReturnType<IfcAPI['processGeometryBatch']>, wasmSpan = -1,
): void {
  traceGeometryWorkerMessage.end(wasmSpan);
  const collectSpan = traceGeometryWorkerMessage.begin('worker.batch.collect');
  try {
    const attempt = startAttempt();
    stageCollection(attempt, collection);
    commitAttempt(session, attempt);
  } finally { traceGeometryWorkerMessage.end(collectSpan); }
}

export type PartitionedBatchResult = {
  takeMeshes(): ReturnType<IfcAPI['processGeometryBatch']> | undefined;
  takeShard(): Uint8Array;
  readonly instancedOccurrences: number;
  free?(): void;
};

export function consumePartitioned(session: ProcessingSession, partitioned: PartitionedBatchResult, wasmSpan: number): void {
  traceGeometryWorkerMessage.end(wasmSpan);
  const collectSpan = traceGeometryWorkerMessage.begin('worker.batch.collect');
  let collected = false;
  try {
    const attempt = startAttempt();
    try {
      const collection = partitioned.takeMeshes();
      if (collection) stageCollection(attempt, collection);
      const shard = partitioned.takeShard();
      if (shard && shard.byteLength > 0) {
        // Only transfer the shard window, never a larger backing allocation.
        const exact =
          shard.byteOffset === 0 && shard.byteLength === shard.buffer.byteLength
            ? (shard.buffer as ArrayBuffer)
            : (shard.slice().buffer as ArrayBuffer);
        attempt.instancedShards.push(exact);
      }
      attempt.instancedOccurrences = partitioned.instancedOccurrences ?? 0;
      collectSessionGpuParametric(attempt, partitioned);
      collected = true;
    } finally {
      // Preserve the inner failure even if the enclosing handle also fails to free.
      if (collected) partitioned.free?.();
      else freeWasmInstanceQuietly({ free: () => partitioned.free?.() });
    }
    commitAttempt(session, attempt);
  } finally { traceGeometryWorkerMessage.end(collectSpan); }
}

export function emitSessionEnd(session: ProcessingSession, api: IfcAPI | null): void {
  flushPending(session); // safety net for tail meshes
  let wasmHeapBytes = 0;
  try {
    const wasmMemory = api?.getMemory() as { buffer?: ArrayBuffer } | undefined;
    wasmHeapBytes = wasmMemory?.buffer?.byteLength ?? 0;
  } catch (err) {
    console.warn('[Worker] wasm heap accounting unavailable; reporting 0 bytes:', err);
  }
  postWorkerMessage(
    { type: 'memory', meshBytes: session.cumulativeMeshBytes, wasmHeapBytes } as GeometryWorkerMemoryMessage,
  );
  postWorkerMessage(
    buildGeometryWorkerCompleteMessage(
      session.totalMeshesEmitted,
      session.diagnostics,
    ) satisfies GeometryWorkerCompleteMessage,
  );
}

/** Run a slice in adaptive-sized chunks, flushing after each chunk. */
export async function processSliceStreaming(
  session: ProcessingSession, inCallHeartbeat: InCallHeartbeat,
  processBatch: (session: ProcessingSession, jobs: Uint32Array) => Promise<void>,
  jobsFlat: Uint32Array, seq?: number, maxBatchJobs = Infinity,
): Promise<void> {
  const { batchSizing } = session;
  const totalJobs = Math.floor(jobsFlat.length / 3);
  let jobOffset = 0;
  while (jobOffset < totalJobs) {
    const adaptive = Math.max(batchSizing.minJobs, Math.min(batchSizing.maxJobs, session.adaptiveBatchJobs));
    const batchJobs = Math.max(1, Math.min(maxBatchJobs, adaptive)); // #4884 cap re-runs a hung call per job
    const start = jobOffset * 3;
    const end = Math.min(start + batchJobs * 3, jobsFlat.length);
    const jobsThisBatch = (end - start) / 3;
    // Liveness heartbeat BEFORE entering the synchronous WASM call: the host
    // forwards it as a `progress` stream event so the consumer's stall
    // watchdog measures "time inside one bounded WASM call", not "time since
    // the last mesh" — a CSG-heavy region can legitimately produce nothing
    // for several seconds while every worker is busy. Also covers batches
    // that produce zero meshes (flushPending no-ops on empty). `seq`/`callJobs`
    // let the host replace this worker if the call never returns (#4884).
    const diagnostics = session.diagnostics ?? undefined;
    session.diagnostics = null;
    postWorkerMessage(
      { type: 'progress', processedJobs: jobOffset, totalJobs, seq, callJobs: jobsThisBatch, diagnostics } as GeometryWorkerProgressMessage,
    );
    const callStart = performance.now();
    await inCallHeartbeat.run(() => processBatch(session, jobsFlat.subarray(start, end)));
    flushPending(session);
    // Resize the next call from this one's measured throughput so the silent
    // window stays near TARGET_BATCH_MS regardless of CSG density (#1097).
    session.adaptiveBatchJobs = nextAdaptiveBatchJobs(
      session.adaptiveBatchJobs,
      jobsThisBatch,
      performance.now() - callStart,
      batchSizing,
    );
    jobOffset += jobsThisBatch;
  }
  if (seq !== undefined) {
    postWorkerMessage({ type: 'slice-done', seq } satisfies GeometryWorkerSliceDoneMessage);
  }
}
