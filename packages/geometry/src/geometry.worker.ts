/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { postWorkerMessage } from './worker-post.js';
import { WorkerPrepass, materialiseSharedBytes } from './worker-prepass.js';
import { buildProjectUnitLookup, splitJobsByProjectUnits } from './project-unit-batches.js';
import { startSession, emitSessionEnd, collectMeshes, consumePartitioned, processSliceStreaming, type ProcessingSession, type PartitionedBatchResult } from './worker-mesh-session.js';
import { setCompactCellSize } from './worker-compact.js';
import { setWorkerGpuParametricFlag } from './worker-gpu-parametric.js';
import { applyStyleFinishes } from './style-finishes.js';
import init, { initSync, IfcAPI } from '@ifc-lite/wasm';
import * as wasmBindings from '@ifc-lite/wasm';
import { createInCallHeartbeat, installInCallHeartbeat, postWorkerHeartbeat } from './in-call-heartbeat.js';
import { initWasmWithRetry } from './wasm-init-retry.js';
import { ensureOptionalBlobRasterDecoder } from './blob-raster-extras.js';
import { largeFilePrepassError } from './huge-file-error.js';
import { isWasmRuntimeTrap } from './wasm-runtime-trap.js';
import { freeWasmInstanceQuietly } from './wasm-instance-free.js';
import { takeWasmPanicStash } from './wasm-panic-forward.js';
import { traceGeometryWorkerMessage, meterTypedArrayArgs } from './worker-trace.js'; // #6956 spans, #6957 counters
import { WorkerApiReplay } from './worker-api-replay.js';
import { handlePrefixScout, runInlineWarmup } from './worker-prefix-scout.js';
import { isBlockedSourceTransfer } from './blocked-source-types.js';
import { SparseSourceError, WorkerSparseSession, type BatchCallArgs, type GeometryWorkerSparseStatsMessage } from './geometry-worker-sparse.js';
import type {
  GeometryWorkerErrorMessage,
  GeometryWorkerRequest,
} from './geometry-worker-protocol.js';

export type {
  GeometryWorkerBatchMessage,
  GeometryWorkerErrorMessage,
  GeometryWorkerFinalizeStylesMessage,
  GeometryWorkerInitMessage,
  GeometryWorkerMemoryMessage,
  GeometryWorkerPrePassMessage,
  GeometryWorkerPrePassShardedMessage,
  GeometryWorkerProgressMessage,
  GeometryWorkerRequest,
  GeometryWorkerResolveStylesShardMessage,
  GeometryWorkerScanShardMessage,
  GeometryWorkerSetComputeGeometryHashesMessage,
  GeometryWorkerSetEntityIndexMessage,
  GeometryWorkerSetInstancingMessage,
  GeometryWorkerSetMergeLayersMessage,
  GeometryWorkerSetPrepassColumnsMessage,
  GeometryWorkerSetSkipSmallCutsMessage,
  GeometryWorkerSetStylesMessage,
  GeometryWorkerSetTessellationQualityMessage,
  GeometryWorkerShardResultMessage,
  GeometryWorkerSliceDoneMessage,
  GeometryWorkerStreamChunkMessage,
  GeometryWorkerStreamEndMessage,
  GeometryWorkerStreamStartMessage,
  GeometryWorkerStylesShardResultMessage,
} from './geometry-worker-protocol.js';

let api: IfcAPI | null = null;
let wasmInstantiated = false;

// Keep the explicit asset URL across lazy re-instantiation after a WASM trap.
const prepass = new WorkerPrepass();
let cachedWasmUrl: string | undefined = undefined;
async function ensureInit(): Promise<IfcAPI> {
  if (api) return api;
  await initWasmWithRetry(() => init(cachedWasmUrl), { label: 'geometry.worker' });
  return installFreshApi();
}

/** Build a fresh IfcAPI on the instantiated engine and replay every cached setting onto it. */
function installFreshApi(): IfcAPI {
  installInCallHeartbeat(wasmBindings, inCallHeartbeat);
  // A prewarmed worker (#7036) is sent `init` again by the load that leases it: free the previous handle rather than leak it in the wasm heap.
  freeWasmInstanceQuietly(api);
  api = meterTypedArrayArgs(new IfcAPI(), 'wasm'); // #6957: bytes copied into wasm (identity unless traced)
  apiReplay.applyTo(api, sparseSession);
  // Recover the whole-file *FromSource path. Sparse batches already have their arena.
  prepass.invalidate();
  if (!sparseSession) prepass.install(api);
  return api;
}

/** Engine switches and content caches replayed onto every fresh IfcAPI. */
const apiReplay = new WorkerApiReplay();

// Federated loads disable partitioning so every occurrence remains in the flat stream.
let instancingEnabled: boolean = true;

/** Out-of-core ingest (`?perf.ooc`): when set, batches mesh from a sparse arena fed by range reads and this worker never installs the source or the index. */
let sparseSession: WorkerSparseSession | null = null;
let activeSession: ProcessingSession | null = null;

const inCallHeartbeat = createInCallHeartbeat(postWorkerHeartbeat);
let pendingFallbackSourceBuffer: SharedArrayBuffer | null = null;

/**
 * Narrow wrapper for the optional `*FromSource` batch variants (cold-load lever
 * 1c). Present only on wasm builds that expose `setSourceBytes`; absent ⇒
 * `processBatch` falls back to the legacy `data`-taking variants.
 */
type IfcAPIWithSourceBatch = IfcAPI & {
  processGeometryBatchFromSource?: (...args: unknown[]) => ReturnType<IfcAPI['processGeometryBatch']>;
  processGeometryBatchPartitionedFromSource?: (...args: unknown[]) => PartitionedBatchResult;
};

// Split failing batches recursively, abandoning a corrupted API before retrying.
async function processBatch(
  session: ProcessingSession,
  jobs: Uint32Array,
  unitScale = session.unitScale,
  planeAngleToRadians = session.planeAngleToRadians,
  unitSplitDone = false,
): Promise<void> {
  if (!unitSplitDone && session.projectUnits) {
    for (const sub of splitJobsByProjectUnits(jobs, unitScale, planeAngleToRadians, session.projectUnits)) {
      await processBatch(session, sub.jobs, sub.unitScale, sub.planeAngleToRadians, true);
    }
    return;
  }
  const numJobs = Math.floor(jobs.length / 3);
  if (numJobs === 0) return;

  try {
    const ifcApi = await ensureInit();
    if (!sparseSession) prepass.install(ifcApi, session.localBytes);
    applyStyleFinishes(ifcApi, session.styleIds, session.styleFinishes);

    const sourced = ifcApi as IfcAPIWithSourceBatch;
    const partitionedFromSourceFn = prepass.applied
      ? sourced.processGeometryBatchPartitionedFromSource
      : undefined;
    const batchFromSourceFn = prepass.applied ? sourced.processGeometryBatchFromSource : undefined;
    const partitionedFn = ifcApi.processGeometryBatchPartitioned;

    const args: BatchCallArgs = [
      jobs, unitScale, session.rtcX, session.rtcY, session.rtcZ, session.needsShift,
      session.voidKeys, session.voidCounts, session.voidValues,
      session.styleIds, session.styleColors, planeAngleToRadians,
      session.materialElementIds, session.materialColorCounts, session.materialColors,
    ];
    const wasmSpan = traceGeometryWorkerMessage.begin('worker.batch.wasm');
    try {
    if (sparseSession) {
      const out = sparseSession.mesh(ifcApi, args, instancingEnabled);
      if ('takeShard' in out) consumePartitioned(session, out, wasmSpan); else collectMeshes(session, out, wasmSpan);
    } else if (typeof partitionedFromSourceFn === 'function' && instancingEnabled) {
      consumePartitioned(session, partitionedFromSourceFn.call(ifcApi, ...args), wasmSpan);
    } else if (typeof batchFromSourceFn === 'function') {
      collectMeshes(session, batchFromSourceFn.call(ifcApi, ...args), wasmSpan);
    } else if (typeof partitionedFn === 'function' && instancingEnabled) {
      consumePartitioned(session, partitionedFn.call(ifcApi, session.localBytes, ...args), wasmSpan);
    } else {
      collectMeshes(session, ifcApi.processGeometryBatch(session.localBytes, ...args), wasmSpan);
    }
    } finally { traceGeometryWorkerMessage.end(wasmSpan); }
  } catch (err) {
    const msg = (err as Error).message;
    // The recovery below issues more synchronous WASM work — a SAB-fallback
    // re-decode, two binary-split halves, or a per-entity WASM re-init — none
    // of which feed the host watchdog on their own. A cluster of failing
    // entities could therefore blow the silent-window budget invisibly
    // (#1097, secondary window). Ping liveness before we recurse / re-init.
    postWorkerHeartbeat();
    // (An out-of-core session has its own copy retry, per read: a refused batch goes straight to the split.)
    if (!sparseSession && !isWasmRuntimeTrap(err) && !session.sabFallbackTaken && session.sharedBuffer && typeof SharedArrayBuffer !== 'undefined' && session.localBytes.buffer instanceof SharedArrayBuffer) {
      session.sabFallbackTaken = true;
      console.warn(`[Worker] processGeometryBatch rejected SAB view (${msg}), falling back to copy`);
      session.localBytes = materialiseSharedBytes(session.sharedBuffer);
      // The source was installed (or attempted) from the SAB view; re-install it
      // from the materialised copy on the retry so the *FromSource path reads the
      // exact same bytes (this replaces any partial/failed SAB-view install).
      prepass.invalidate(session.localBytes);
      await processBatch(session, jobs, unitScale, planeAngleToRadians, true);
      return;
    }
    if (numJobs === 1) {
      // Reported as a load error (#15635): the source, not the element, is at fault.
      if (err instanceof SparseSourceError) throw new Error(`entity #${jobs[0]}: ${msg}`, { cause: err });
      console.warn(`[Worker] Skipping entity #${jobs[0]}: ${msg}`);
      // Free the file-sized source before recovering the instance.
      freeWasmInstanceQuietly(api);
      api = null;
      return;
    }
    console.warn(`[Worker] Batch of ${numJobs} entities failed (${msg}), splitting…`);
    freeWasmInstanceQuietly(api); // see the free() rationale above
    api = null;
    const mid = Math.floor(numJobs / 2) * 3;
    await processBatch(session, jobs.slice(0, mid), unitScale, planeAngleToRadians, true);
    await processBatch(session, jobs.slice(mid), unitScale, planeAngleToRadians, true);
  }
}

// Serialize messages so a chunk never overtakes an awaited stream-start.
let messageTail: Promise<void> = Promise.resolve();

self.onmessage = (rawEvent: MessageEvent<GeometryWorkerRequest>) => {
  messageTail = messageTail.then(() => traceGeometryWorkerMessage(rawEvent.data, () => handleMessage(rawEvent))).catch((err) => {
    // #2527 follow-up: forward this realm's panic-location stash (if the
    // failure was a wasm trap) so the main thread can re-plant it on ITS
    // global for `attachWasmPanicLocation`. Read AFTER the throw, so a panic
    // synchronous with this catch has already had its hook run.
    const panic = takeWasmPanicStash(self);
    postWorkerMessage(
      {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        ...(panic ? { wasmPanicLocation: panic.location, wasmPanicAt: panic.at } : {}),
      } as GeometryWorkerErrorMessage,
    );
  });
};

// A rejected offline binary must not let queued work fetch a different engine.
let initFailed = false;
async function handleMessage(e: MessageEvent<GeometryWorkerRequest>): Promise<void> {
  if (e.data.type === 'init') initFailed = false; else if (initFailed) return;
  try {
    if (e.data.type === 'resolve-styles-shard') {
      prepass.resolve(await ensureInit(), e.data);
      return;
    }
    if (e.data.type === 'prepass-streaming-sharded' || e.data.type === 'prepass-streaming') {
      prepass.stream(await ensureInit(), e.data);
      return;
    }
    if (e.data.type === 'finalize-styles') {
      prepass.finalize(await ensureInit(), e.data);
      return;
    }
    if (e.data.type === 'prepass-streaming-sparse') {
      await prepass.sparse(await ensureInit(), e.data);
      return;
    }
    if (e.data.type === 'scan-file-shard') {
      await prepass.scanFile(await ensureInit(), e.data);
      return;
    }
    if (e.data.type === 'scan-shard') {
      prepass.scan(await ensureInit(), e.data);
      return;
    }
    if (e.data.type === 'set-source-buffer') {
      pendingFallbackSourceBuffer = e.data.sharedBuffer;
      if (activeSession) {
        activeSession.sharedBuffer = e.data.sharedBuffer;
        activeSession.localBytes = new Uint8Array(e.data.sharedBuffer);
      }
      return;
    }

    if (e.data.type === 'init') {
      if (e.data.wasmUrl) cachedWasmUrl = e.data.wasmUrl;
      if (e.data.wasmModule) {
        if (!wasmInstantiated) {
          initSync({ module: e.data.wasmModule });
          wasmInstantiated = true;
        }
        installFreshApi();
      } else { await ensureInit(); }
      postWorkerMessage({ type: 'ready' });
      return;
    }
    if (e.data.type === 'warmup-inline') {
      const ifcApi = await ensureInit();
      runInlineWarmup(ifcApi);
      installFreshApi();
      postWorkerMessage({ type: 'warmed' });
      return;
    }
    if (e.data.type === 'prefix-scout') {
      await handlePrefixScout(await ensureInit(), e.data);
      return;
    }

    if (e.data.type === 'stream-start') {
      await ensureInit();
      prepass.start(e.data.sourceSessionId);
      activeSession = startSession(e.data, pendingFallbackSourceBuffer);
      return;
    }

    if (e.data.type === 'stream-chunk') {
      if (!activeSession) {
        throw new Error('stream-chunk received before stream-start');
      }
      await processSliceStreaming(activeSession, inCallHeartbeat, processBatch, e.data.jobsFlat, e.data.seq, e.data.maxBatchJobs);
      return;
    }

    if (e.data.type === 'set-project-units') {
      if (activeSession) activeSession.projectUnits = buildProjectUnitLookup(e.data.projectUnits);
      return;
    }
    if (e.data.type === 'ensure-blob-raster') { await ensureOptionalBlobRasterDecoder(); return; }

    if (e.data.type === 'set-styles') {
      // Update the active session in place. The streaming pre-pass posts
      // this AFTER its main scan completes, so workers may have already
      // processed several chunks with empty styles (default per-type
      // colors). The host emits a `colorUpdate` event on the receive side
      // to retroactively fix already-emitted meshes.
      if (!activeSession) return;
      activeSession.styleIds = e.data.styleIds;
      activeSession.styleColors = e.data.styleColors;
      activeSession.styleFinishes = e.data.styleFinishes;
      activeSession.voidKeys = e.data.voidKeys;
      activeSession.voidCounts = e.data.voidCounts;
      activeSession.voidValues = e.data.voidValues;
      activeSession.materialElementIds = e.data.materialElementIds;
      activeSession.materialColorCounts = e.data.materialColorCounts;
      activeSession.materialColors = e.data.materialColors;
      return;
    }

    if (e.data.type === 'set-entity-index') {
      // Install the pre-pass worker's index so processGeometryBatch never
      // re-scans the whole file (the dominant time-to-first-geometry cost).
      apiReplay.installEntityIndex(e.data, await ensureInit());
      return;
    }

    if (e.data.type === 'set-sparse-source') {
      const ifcApi = await ensureInit();
      const backing = e.data.sharedBuffer;
      sparseSession = new WorkerSparseSession(e.data, isBlockedSourceTransfer(backing) ? (await import('./blocked-source.js')).byteSourceFromBacking(backing) : undefined);
      apiReplay.installSparseContent(sparseSession, ifcApi);
      return;
    }

    if (e.data.type === 'set-prepass-columns') {
      apiReplay.setPrepassColumns(e.data, await ensureInit());
      return;
    }

    if (e.data.type === 'add-key-plan') { // global instance plan: planned jobs of the next chunk
      apiReplay.recordKeyPlan(e.data, api);
      return;
    }

    if (e.data.type === 'set-merge-layers') {
      apiReplay.setMergeLayers(e.data.enabled === true, api);
      return;
    }
    if (e.data.type === 'set-compact-geometry') { setCompactCellSize(e.data.cellSize); return; }
    if (e.data.type === 'set-gpu-parametric') { setWorkerGpuParametricFlag(e.data.enabled, api); return; }
    if (e.data.type === 'set-instancing-enabled') {
      instancingEnabled = e.data.enabled === true;
      return;
    }

    if (e.data.type === 'set-compute-geometry-hashes') {
      apiReplay.setGeometryHashTolerance(e.data.tolerance, api);
      return;
    }

    if (e.data.type === 'set-tessellation-quality') {
      apiReplay.setTessellationQuality(e.data.level ?? null, api);
      return;
    }

    if (e.data.type === 'set-skip-small-cuts') {
      apiReplay.setSkipCuts(e.data.enabled === true, e.data.skipVoids === true, api);
      return;
    }

    if (e.data.type === 'stream-end') {
      if (!activeSession) {
        throw new Error('stream-end received before stream-start');
      }
      // Before `complete`: the host terminates this worker when it sees that.
      if (sparseSession) postWorkerMessage({ type: 'sparse-stats', stats: sparseSession.stats } satisfies GeometryWorkerSparseStatsMessage);
      emitSessionEnd(activeSession, api);
      activeSession = null;
      if (sparseSession) { api?.sparseEnd(); sparseSession = null; }
      pendingFallbackSourceBuffer = null;
      apiReplay.endLoad();
      prepass.clear();
      return;
    }
  } catch (caught) {
    if (e.data.type === 'init') initFailed = true;
    const err = e.data.type === 'scan-shard' ? largeFilePrepassError(caught, e.data.sharedBuffer.byteLength) ?? caught : caught;
    // Same #2527 follow-up forward as the top-level catch above.
    const panic = takeWasmPanicStash(self);
    postWorkerMessage(
      {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        ...(panic ? { wasmPanicLocation: panic.location, wasmPanicAt: panic.at } : {}),
      } as GeometryWorkerErrorMessage,
    );
  }
}
