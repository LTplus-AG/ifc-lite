/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-worker parallel geometry processing with streaming pre-pass.
 *
 * Architecture:
 *   1. Spawn a single "pre-pass" worker that runs the WASM streaming
 *      scanner. The scanner walks the file once and emits:
 *        - `meta`     once, when RTC + unit are resolved (~1-2 % of scan)
 *        - `jobs`     repeatedly, every ~50 K entities
 *        - `complete` once, when the scan finishes
 *   2. On `meta`: spawn N geometry process workers (memory-budget-aware
 *      count) and send each a `stream-start` so they hold the metadata
 *      before any chunk arrives.
 *   3. On each `jobs` chunk: round-robin the chunk to a worker via
 *      `stream-chunk`. Workers process and emit `batch` messages.
 *   4. On `complete`: send `stream-end` to each worker so they emit
 *      their final `batch`/`memory`/`complete`.
 *
 * Net effect for a 1 GB file: time-to-first-batch drops from ~17 s
 * (full pre-pass + worker spawn + first batch) to ~3-5 s (pre-pass
 * scans first 100 K bytes → meta → first chunk → first batch).
 */

import type { ProcessParallelOptions } from './geometry-parallel-options.js';
import { postGeometryWorkerInit, spawnGeometryWorker } from './geometry-worker-init.js';
import type { CoordinateHandler } from './coordinate-handler.js';
import type { MeshData } from './types.js';
import { processBatchBounds, unpackBatchInstancing, unpackBatchMeshes } from './worker-batch-meshes.js';
import type { ByteStreamingPrePassResult } from './byte-streaming-prepass-result.js';
import type { StreamingGeometryEvent } from './index.js';
import { mergeGeometryDiagnostics, type GeometryDiagnostics } from './diagnostics.js';
import { omittedTypeRecordsField, parseOmittedTypeRecords } from './omitted-type-records.js';
import { planLoadWorkerCount } from './worker-count.js';
import { globalInstancingApplies, readBatchSizingOverride, readOutOfCoreOptOut, readShardScanFlag, readVisibilityFilterOverride } from './perf-flags.js';
import { forwardKeyPlan, globalKeyPlanningField, globalPlanArmed, globalPlanColumns, globalPlanSkip, globalPlanSkippedField, type GlobalPlanSkip } from './global-instance-plan.js';
import { sparsePoolFor } from './geometry-parallel-sparse.js';
import type { OutOfCoreByteSource } from './out-of-core.js';
import { createSparseLocalityQueue, dispatchWorkerShardScans, launchSparsePrepass, readJobRangeFromSource, runWithMaterializedSab, sparseLaunchRestarts, unpackShardResultMessage } from './geometry-parallel-ooc-dispatch.js';
import type { SparseLocalityWorkQueue } from './geometry-parallel-ooc-dispatch.js';
import type { FileShardBlockPiece } from './shard-stitch-index.js';
import { notifyIfWasmAssetUnavailable, notifyIfWorkerScriptUnavailable } from './wasm-asset-error.js';
import { restashWasmPanicLocation } from './wasm-panic-forward.js';
import { mergeShardStyleSlices, type MergedShardStyles, type StylesSlice } from './shard-style-merge.js';
// The compiled-module memo lives in its own module so the main-thread `IfcLiteBridge.init()` path can reuse whatever this pool already compiled
// (and vice versa) instead of fetching the same binary a second time.
import { compileSharedWasmModule } from './wasm-shared-module.js';
import { takeWarmGeometryWorker } from './warm-geometry-standby.js';
import { stitchShards, type ShardColumns } from './shard-stitch.js';
import { PoolSetupBroadcast, holdsPoolUntilPrepassEnds, prepareWholeFileFallback } from './prepass-overlap-gate.js'; // #10264
import { NOOP_LOAD_TRACE, accountWorkerMessages, countCopy, enableWorkerTrace, isTraceSpansMessage } from '@ifc-lite/load-trace';
import { resolveRtcFrame } from './rtc-frame.js';
import {
  emptyStylesPrepassEvent,
  frozenStallPhase,
  GateTracker,
  PhaseBoundTimers,
  preWorkerPhaseFailureDiagnostics,
} from './stall-phase.js';
import {
  SkippedHungElementsCollector,
  startHungJobMonitor,
  WorkerJobLedger,
} from './hung-job-recovery.js';

export {
  PREPASS_CLASS_CODE_MASK, PREPASS_CLASS_STYLED_ITEM, PREPASS_CLASS_INDEXED_COLOUR_MAP, PREPASS_CLASS_MATERIAL_DEF_REPR,
  PREPASS_CLASS_REL_ASSOCIATES_MATERIAL, PREPASS_CLASS_REL_VOIDS, PREPASS_CLASS_REL_FILLS, PREPASS_CLASS_REL_AGGREGATES,
  extractPrepassSpanLists, planAffinityRouting,
} from './prepass-routing.js';
import {
  PREPASS_CLASS_STYLED_ITEM, PREPASS_CLASS_INDEXED_COLOUR_MAP, PREPASS_CLASS_MATERIAL_DEF_REPR,
  PREPASS_CLASS_REL_ASSOCIATES_MATERIAL, PREPASS_CLASS_REL_VOIDS, PREPASS_CLASS_REL_FILLS, PREPASS_CLASS_REL_AGGREGATES,
  extractPrepassSpanLists, planAffinityRouting,
} from './prepass-routing.js';

/**
 * Terminate a pool worker on a teardown path that is already unwinding.
 *
 * `Worker.terminate()` is specified never to throw, and is a no-op on a worker
 * that is already gone — so every one of these teardown calls is expected to
 * succeed and a throw means something unexpected about the host, not a
 * double-terminate. Worth one line; never worth failing a teardown that runs
 * while a real error is on its way to the caller.
 *
 * Bounded by construction: each caller terminates the pool once and then
 * throws, returns, or leaves the generator.
 */
function terminateWorkerQuietly(worker: Worker, label: string): void {
  try {
    worker.terminate();
  } catch (err) {
    console.warn(`[stream] ${label} terminate failed:`, err);
  }
}

/**
 * A recorded `set-entity-index` setup (#4884). Built OUTSIDE `deliverEntityIndex`
 * on purpose: a replay closure created in that scope would keep the pre-pass's
 * transferred id/start/length columns (12 B per entity, ~180 MB on a 1 GB file)
 * alive for the whole load, where before they were collectable right after the
 * copy into the shared buffers. This one captures only its `columns` factory.
 */
function entityIndexSetup(
  columns: () => { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array },
): (w: Worker) => void {
  return (w) => {
    try {
      w.postMessage({ type: 'set-entity-index' as const, ...columns() });
    } catch (err) {
      console.warn('[stream] set-entity-index dispatch failed:', err);
    }
  };
}

interface PrepassMeta extends Pick<ByteStreamingPrePassResult, 'unitRefused' | 'siteOrigin'> {
  /** Prepass-resolved plane-angle→radians scale; seeds worker batch decoders. */
  planeAngleToRadians?: number;
  unitScale: number;
  rtcOffset: Float64Array;
  needsShift: boolean;
  buildingRotation?: number | null;
}

export type { ProcessParallelOptions } from './geometry-parallel-options.js';

let nextSourceSessionId = 0;

export async function* processParallel(
  buffer: Uint8Array,
  coordinator: CoordinateHandler,
  sharedRtcOffset?: { x: number; y: number; z: number },
  /** Optional pre-allocated SAB the caller already shares with another worker. */
  existingSab?: SharedArrayBuffer,
  options?: ProcessParallelOptions,
): AsyncGenerator<StreamingGeometryEvent> {
  const sourceSessionId = `geometry-source-${++nextSourceSessionId}`;
  // #6956: spans for this pool; worker spans hang under `geometry.pool`.
  const trace = options?.trace ?? NOOP_LOAD_TRACE; let poolSpan = -1, tracedWorkers = 0;
  const fileSource = options?.file && buffer.byteLength === 0 ? options.file : undefined;
  const sourceTotalBytes = fileSource ? fileSource.size : buffer.byteLength;
  coordinator.reset();
  yield { type: 'start', totalEstimate: sourceTotalBytes / 1000 };
  yield { type: 'model-open', modelID: 0 };
  const instancing = options?.enableInstancing !== false;
  const globalPlan = instancing && globalInstancingApplies(sourceTotalBytes, options?.globalInstancing);
  if (instancing && !globalPlan) options?.onGlobalInstancingDecision?.(false);
  const wasmModulePromise = compileSharedWasmModule(options?.wasmUrls?.wasm);

  let sharedBuffer: SharedArrayBuffer | null = null;
  if (!fileSource) {
    const inputBuffer = buffer.buffer;
    if (existingSab && existingSab.byteLength === buffer.byteLength) {
      sharedBuffer = existingSab;
    } else if (
      typeof SharedArrayBuffer !== 'undefined' && inputBuffer instanceof SharedArrayBuffer
      && buffer.byteOffset === 0 && buffer.byteLength === inputBuffer.byteLength
    ) {
      sharedBuffer = inputBuffer;
    } else {
      sharedBuffer = new SharedArrayBuffer(buffer.byteLength);
      new Uint8Array(sharedBuffer).set(countCopy('source.geometrySab', buffer));
    }
  }

  // N independent WASM-instance workers, each running
  // `geometry.worker.ts` (one `@ifc-lite/wasm` instance per worker).
  // #6957: `accountWorkerMessages` counts each pool's messages per direction (identity when counters are off).
  const acquireWorker = (role: 'geometry' | 'prepass', thread: string): Worker => enableWorkerTrace(
    accountWorkerMessages(takeWarmGeometryWorker(role === 'prepass', options?.wasmUrls?.wasm) ?? spawnGeometryWorker(), role), trace, thread);
  const makeGeometryWorker = () => acquireWorker('geometry', `geom-${tracedWorkers++}`);
  const makePrepassWorker = () => acquireWorker('prepass', 'prepass');

  // Shared aggregator state used by every worker callback below.
  const eventQueue: StreamingGeometryEvent[] = [];
  let resolveWaiting: (() => void) | null = null;
  const wake = () => {
    if (resolveWaiting) {
      resolveWaiting();
      resolveWaiting = null;
    }
  };

  // Which pre-worker gate is still open (#4902) — see stall-phase.ts.
  const gateTracker = new GateTracker();
  if (options?.stallPhaseHandle) options.stallPhaseHandle.getStallPhase = () => gateTracker.getStallPhase();
  // Bounded waits for those gates (#4902); cleared in the `finally` below so
  // none outlives this load's teardown — see stall-phase.ts.
  const phaseBoundTimers = new PhaseBoundTimers();

  // Pre-pass worker drives the entire pipeline via streaming events.
  let prepassMeta: PrepassMeta | null = null;
  let prepassJobsTotal = 0;
  let omittedTypeRecords: number | undefined, globalPlanSkipped: GlobalPlanSkip | undefined; // F2 #8341, from the prepass worker's `complete`; why the pre-pass skipped the plan (`prepass-columns`)
  let prepassDone = false;
  let prepassError: Error | null = null;

  // Process-worker pool — spawned UP FRONT so their WASM modules compile
  // in parallel with the pre-pass scan. By the time `meta` arrives the
  // workers are usually hot and the first chunk's processing time is
  // dominated by actual geometry work, not WASM startup.
  let workerError: Error | null = null;
  let workersCompleted = 0;
  let totalMeshes = 0;
  let wasmFrameResolved = false;
  // CSG/opening diagnostics merged across workers for the final load summary.
  let diagnostics: GeometryDiagnostics | null = null;
  let endSentToWorkers = false;
  let streamStartSentToWorkers = false;
  /**
   * Chunks held until BOTH `meta` (workers spawned + initialised) AND
   * `styles` (resolved colours from the pre-pass) have arrived. Workers
   * process every chunk with non-empty styles, giving uniform colours
   * across the entire stream — early chunks that were previously
   * processed with empty styles + retroactive colorUpdate didn't recolour
   * geometry-style meshes (geometry-IDs don't match the host's
   * mesh.expressId; only element-material colours did).
   */
  const queuedChunks: { jobs: Uint32Array; affinity: Uint32Array | null }[] = [];
  // Sharded pre-pass: prepass `complete` arrived while chunks were still
  // queued behind the async styles event; stream-end fires on drain instead.
  let streamEndPendingQueueDrain = false;
  let stylesReceived = false;
  let entityIndexReceived = false;

  // ── SPIKE: sharded entity-index scan across the idle geometry workers ──
  // When on, split the file into N byte ranges, have each idle worker scan its
  // shard (`scanEntityIndexShard`), stitch the columns on THIS thread, and
  // deliver the entity index early (instead of waiting for the pre-pass
  // worker's single-threaded post-scan `entity-index` event). Measures the
  // parser-tail-contention blocker from prior art dd56ea9e.
  // Out-of-core ingest (`?perf.ooc`, geometry-parallel-sparse.ts): null on the whole-file path; preamble from the pre-pass.
  const shareIndex = (ids: SharedArrayBuffer, starts: SharedArrayBuffer, lengths: SharedArrayBuffer) => broadcastSetup(entityIndexSetup(() => ({
    ids: new Uint32Array(ids), starts: new Uint32Array(starts), lengths: new Uint32Array(lengths),
  })));
  const sparse = sparsePoolFor(sharedBuffer ?? sourceTotalBytes, {
    broadcast: (setup) => broadcastSetup(setup), shareIndex, onReady: () => drainQueuedChunksIfReady(), onDecision: options?.onOutOfCoreDecision,
  }, { mergeLayers: options?.mergeLayers, globalInstancing: globalPlan, outOfCore: options?.outOfCore ?? (fileSource ? !readOutOfCoreOptOut() : undefined) });
  if (!sparse) options?.onOutOfCoreDecision?.(false); // the arm is what ran: a sparse pool reports once its scan decides
  const shardScanEnabled = readShardScanFlag();
  let entityIndexDeliveredEarly = false;
  let sparsePrepassActive = false; // hand the sparse pool its facts; a refusal while it ran restarts the whole-file pre-pass
  function onSparseFacts(evt: Record<string, unknown>, attachSource = false): void { // every refusal reaches a whole-file setup: size the pool and gate for it first
    const unsupported = typeof evt.unsupported === 'string', restartWholeFile = sparsePrepassActive && unsupported; sparsePrepassActive = false;
    const finish = () => { if (unsupported && sparse?.ready === false) wholeFileFallback(); sparse?.offerFacts(evt); if (restartWholeFile) startPrepass(false); };
    if (unsupported && !sharedBuffer && fileSource) ensureSharedBuffer(finish, attachSource); else finish();
  }
  const shardResults: (ShardColumns | null)[] = [];
  const fileBlockPieces: (FileShardBlockPiece | null)[] = [];
  let pendingPrepassColumnsBroadcast: (() => void) | null = null;
  const sabHungReadSource = (sab: SharedArrayBuffer): Pick<OutOfCoreByteSource, 'size' | 'read'> => ({
    size: sab.byteLength,
    read: (offset, length) => new Uint8Array(sab, offset, length),
  });
  let hungReadSource: Pick<OutOfCoreByteSource, 'size' | 'read'> | null = sharedBuffer ? sabHungReadSource(sharedBuffer) : null;
  let shardResultsRemaining = 0;
  let shardScanDispatchedAt = -1, shardScanSpan = -1;
  // #4902: settles once, normally or via the bounded-wait timeout below.
  let shardScanSettled = false;
  let stylesSlicesSettled = false;
  let finalizeSettled = false;
  // Shard-resolved styled-item slices (see onAllStyleSlicesReceived).
  const stylesSliceResults: (StylesSlice | null)[] = [];
  let stylesSlicesRemaining = 0;
  // Support spans extracted from the shard classes (sharded mode only).
  let supportSpans: {
    colourMapSpans: Uint32Array; materialDefSpans: Uint32Array;
    relMaterialSpans: Uint32Array; voidSpans: Uint32Array;
    fillsSpans: Uint32Array; aggregateSpans: Uint32Array;
  } | null = null;
  // Deferred finalize: needs BOTH the merged style slices and the meta event's
  // planeAngleToRadians (finalize seeds its decoder with it, exactly like the
  // serial styles block).
  let mergedStylesForFinalize: MergedShardStyles | null = null;
  let finalizeDispatched = false;
  // Forward ref: assigned at the pre-pass dispatch site (which executes during
  // synchronous setup, long before any shard result can arrive).
  let startPrepass: (
    sharded: boolean,
    indexColumns?: { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array; classes: Uint8Array },
  ) => void = () => {};

  // Small affinity keys reuse worker-local geometry. Hot keys hand off after
  // bounded runs (#8451); missing affinity still uses the existing id routing.
  const keyToWorker = new Map<number, number>();
  const affinityState = { keyUses: new Map<number, number>(), workerJobs: [] as number[] };
  let nextAffinityWorker = 0;

  // Per-worker first-batch timestamps (filled lazily so we don't need
  // workerCount at this point). The closure indexes by workerIndex.
  const firstBatchByWorker: number[] = [];
  const installWorkerHandlers = (worker: Worker, workerIndex: number) => {
    // True once the worker delivers ANY message — distinguishes an in-worker
    // crash from the worker SCRIPT failing to load (stale-deploy 404, #1251).
    let workerSpoke = false;
    worker.onmessage = (e: MessageEvent) => {
      // A worker replaced after a hang (#4884) may still flush queued messages.
      if (workers[workerIndex] !== worker) return;
      workerSpoke = true;
      ledger.onHeard(workerIndex, performance.now());
      const msg = e.data;
      if (isTraceSpansMessage(msg)) { trace.merge(msg.payload, poolSpan); return; }
      if (msg.type === 'ready') {
        if (trace.enabled) trace.span('geometry.workerReady', () => {}, { worker: workerIndex }, poolSpan);
        console.log(`[stream] worker[${workerIndex}] WASM ready @ ${elapsed()}ms`);
        return;
      }
      if (msg.type === 'shard-result') {
        if (shardScanSettled) return;
        const si = msg.shardIndex as number;
        const unpacked = unpackShardResultMessage(msg);
        shardResults[si] = unpacked.columns;
        fileBlockPieces[si] = unpacked.blockPiece;
        if (trace.enabled) trace.span('geometry.shardScanReceived', () => {}, { worker: workerIndex, shard: si }, shardScanSpan);
        shardResultsRemaining--;
        console.log(`[stream][shard] worker[${workerIndex}] shard ${si} done @ ${elapsed()}ms (${(msg.ids as Uint32Array | undefined)?.length ?? 'no window'} entities, remaining=${shardResultsRemaining})`);
        if (shardResultsRemaining === 0) onAllShardsReceived();
        return;
      }
      if (msg.type === 'styles-final') {
        // A late reply after the #4902 finalize bound already drained with
        // default colours must not reopen that gate.
        if (finalizeSettled) return;
        // Finalized styles payload from worker 0 — feed it through the SAME
        // prepass styles-event path (gates, logging, distribution) by
        // synthesizing a prepass-stream message. The handler is a plain
        // closure; invoking it directly is safe (no `this`).
        (prepassWorker.onmessage as (e: MessageEvent) => void)({
          data: { type: 'prepass-stream', event: { type: 'styles', ...(msg.payload as Record<string, unknown>) } },
        } as MessageEvent);
        return;
      }
      if (msg.type === 'styles-shard-result') {
        const si = msg.sliceIndex as number;
        stylesSliceResults[si] = {
          orphanIds: msg.orphanIds as Uint32Array,
          orphanColors: msg.orphanColors as Float32Array,
          geomIds: msg.geomIds as Uint32Array,
          geomColors: msg.geomColors as Float32Array,
          geomFinishes: msg.geomFinishes as Float32Array | undefined, // #5582
          error: msg.error as string | undefined,
        };
        stylesSlicesRemaining--;
        console.log(`[stream][shard] worker[${workerIndex}] style slice ${si} done @ ${elapsed()}ms (${(msg.geomIds as Uint32Array).length} geometry styles, remaining=${stylesSlicesRemaining})`);
        if (stylesSlicesRemaining === 0) {
          onAllStyleSlicesReceived();
        }
        return;
      }
      if (msg.type === 'sparse-stats') { sparse?.stats.push(msg.stats); return; }
      if (msg.type === 'memory') {
        eventQueue.push({
          type: 'workerMemory',
          workerIndex,
          wasmHeapBytes: msg.wasmHeapBytes,
          meshBytes: msg.meshBytes,
        });
        wake();
        return;
      }
      if (msg.type === 'progress') {
        // Worker liveness heartbeat, posted before each bounded WASM call.
        // Forward it so the consumer's stall watchdog measures "one WASM
        // call went silent", not "no meshes lately" — a CSG-heavy stretch
        // can keep every worker busy past the watchdog with nothing to show.
        if (typeof msg.seq === 'number') {
          ledger.onCallStart(workerIndex, msg.seq, msg.processedJobs, msg.callJobs ?? 1, performance.now());
        }
        if (msg.diagnostics) diagnostics = mergeGeometryDiagnostics(diagnostics, msg.diagnostics);
        // An in-call heartbeat (no seq) past the absolute call bound no longer
        // counts as liveness, so with recovery off the consumer watchdog still
        // bounds a call that reports progress forever (MAX_GEOMETRY_CALL_MS).
        if (typeof msg.seq !== 'number' && ledger.callOverCap(workerIndex, performance.now())) return;
        eventQueue.push({ type: 'progress', phase: 'workers' });
        wake();
        return;
      }
      if (msg.type === 'slice-done') {
        ledger.onSliceDone(workerIndex, msg.seq, performance.now());
        sparseWorkQueue?.onSliceDone(workerIndex);
        return;
      }
      if (msg.type === 'batch') {
        if (firstBatchByWorker[workerIndex] === undefined) {
          firstBatchByWorker[workerIndex] = elapsed();
          trace.milestone('geometry.firstBatch');
          console.log(`[stream] worker[${workerIndex}] first batch @ ${elapsed()}ms (${msg.meshes?.length ?? 0} meshes)`);
        }
        // The worker already emits `MeshData`-shaped objects (see the worker's
        // `meshData` construction: typed arrays ride the transfer list, optional
        // fields are conditionally spread there). Structured clone preserves
        // typed-array types, so re-mapping every mesh here only re-allocated
        // ~one wrapper object per mesh (~110k per large load) on the main
        // thread. Pass the transferred objects straight through.
        const meshes: MeshData[] = unpackBatchMeshes(msg);
        const instanced = unpackBatchInstancing(msg);
        if (meshes.length > 0 || instanced.present) {
          if (!wasmFrameResolved) {
            workerError ??= new Error('Geometry worker emitted a batch before the RTC frame was resolved');
            workersCompleted++;
            worker.terminate();
            wake();
            return;
          }
          if (meshes.length > 0) {
            totalMeshes += meshes.length;
            processBatchBounds(coordinator, meshes);
          }
          // Count rendered instanced occurrences omitted from the flat array.
          totalMeshes += instanced.occurrences;
          const coordinateInfo = coordinator.getCurrentCoordinateInfo();
          eventQueue.push({ type: 'batch', meshes, totalSoFar: totalMeshes, coordinateInfo: coordinateInfo || undefined, ...instanced.fields });
          wake();
        }
        return;
      }
      if (msg.type === 'complete') {
        // Don't add msg.totalMeshes here — batches above already
        // updated `totalMeshes += meshes.length` per batch, so the
        // running sum is already correct. msg.totalMeshes is the
        // worker's per-session count; if it disagrees with the sum
        // of batch lengths we observed, a batch was lost — log but
        // trust our observed count to keep totalSoFar consistent
        // with what consumers actually rendered.
        diagnostics = mergeGeometryDiagnostics(diagnostics, msg.diagnostics);
        workersCompleted++;
        worker.terminate();
        wake();
        return;
      }
      if (msg.type === 'error') {
        // A rotated/missing engine binary after a redeploy (#1363) surfaces
        // here as the worker's wasm-init failure — let the host reload.
        notifyIfWasmAssetUnavailable(msg.message);
        // #2527 follow-up: re-plant the worker realm's panic-location stash
        // (if this error was a wasm trap) on THIS realm's global, before the
        // error below is thrown/captured, so `attachWasmPanicLocation` in
        // analytics-scrub.ts sees it exactly as it would a main-thread trap.
        restashWasmPanicLocation(globalThis, msg.wasmPanicLocation, msg.wasmPanicAt, msg.message);
        workerError = new Error(`Geometry worker error: ${msg.message}`);
        workersCompleted++;
        worker.terminate();
        wake();
        return;
      }
    };
    worker.onerror = (err) => {
      if (workers[workerIndex] !== worker) return;
      // A hard worker crash (e.g. the wasm thread aborting under memory
      // pressure) fires an ErrorEvent with an empty `message`. Emitting the
      // literal "undefined" produced a cryptic, unclassifiable error in tracking
      // ("Geometry worker failed: undefined"). Synthesise a meaningful message
      // from whatever the ErrorEvent carries, defaulting to the most common
      // cause so the error classifier can bucket it.
      const detail =
        (err?.message && String(err.message)) ||
        (err?.filename ? `at ${err.filename}:${err.lineno ?? 0}` : '') ||
        (workerSpoke
          ? 'worker terminated unexpectedly'
          : 'worker script failed to load (possibly a stale deployment)');
      // Covers both the wasm-binary 404 (message present, #1363) and the
      // worker SCRIPT 404 after a redeploy (empty message, never spoke).
      notifyIfWorkerScriptUnavailable(err, workerSpoke);
      workerError = new Error(`Geometry worker failed: ${detail}`);
      workersCompleted++;
      worker.terminate();
      wake();
    };
  };

  // Pick worker count and pre-spawn them now. `computeWorkerCount` needs a
  // totalJobs estimate; use file-size proxy. The memory-budget cap in
  // `computeWorkerCount` keeps an over-estimate harmless, and still bounds an
  // explicit `workerCountOverride` so the A/B knob can't OOM the tab.
  const fileSizeMB = sourceTotalBytes / (1024 * 1024);
  const { cores, ...workerCountResult } = planLoadWorkerCount(
    fileSizeMB,
    options?.workerCountOverride,
    sparse !== null,
    sparse ? sparse.budgetBytes / (1024 * 1024) : undefined,
  );
  const workerCount = workerCountResult.count;
  const wholeFileFallback = () => { const plan = planLoadWorkerCount(fileSizeMB, options?.workerCountOverride).count; // the whole-file plan, without outOfCore
    if (prepareWholeFileFallback(workers, setupLog, sourceTotalBytes, plan, (w) => terminateWorkerQuietly(w, 'process worker (whole-file fallback)'))) trace.setAttrs({ workerCount: workers.length }); };

  const workers: Worker[] = [];
  const hungJobTimeoutMs = Math.max(0, options?.hungJobTimeoutMs ?? 0);
  const ledger = new WorkerJobLedger(workerCount, performance.now(), hungJobTimeoutMs > 0);
  const setupLog = new PoolSetupBroadcast(workers, holdsPoolUntilPrepassEnds(sourceTotalBytes, workerCount, sparse !== null));
  const broadcastSetup = (setup: (w: Worker) => void) => setupLog.broadcast(setup); // held until the pre-pass ends on large 1-worker loads (#10264)
  let heldPlanReport: boolean | null = null;
  let prepassColumnsFailed = false;
  // Spawn workers BEFORE awaiting wasmModulePromise so Worker thread creation
  // and JS bundle load overlap the shared WASM download/compile.
  let sharedWasmModule: WebAssembly.Module | null = null;
  const postInitMessages = (worker: Worker) => postGeometryWorkerInit(worker, options, sharedWasmModule);
  const freezeStallPhase = () => { if (options?.stallPhaseHandle) options.stallPhaseHandle.getStallPhase = frozenStallPhase(gateTracker.getStallPhase()); };
  const abortInit = () => { freezeStallPhase(); for (const w of workers) terminateWorkerQuietly(w, 'process worker (abort)'); };
  let initDone = false;
  options?.signal?.addEventListener('abort', abortInit, { once: true });
  try {
    if (options?.signal?.aborted) return;
    for (let i = 0; i < workerCount; i++) {
      const worker = makeGeometryWorker();
      workers.push(worker);
      installWorkerHandlers(worker, i);
    }
    sharedWasmModule = await new Promise<WebAssembly.Module | null>((resolve, reject) => {
      const sig = options?.signal;
      if (sig?.aborted) { resolve(null); return; }
      const onSigAbort = () => resolve(null);
      sig?.addEventListener('abort', onSigAbort, { once: true });
      wasmModulePromise.then(
        (m) => { sig?.removeEventListener('abort', onSigAbort); resolve(m); },
        (e) => { sig?.removeEventListener('abort', onSigAbort); reject(e); },
      );
    });
    if (options?.signal?.aborted) return;
    if (sharedWasmModule) console.log('[stream] shared wasm module compiled once — workers initSync (no per-worker recompile)');
    setupLog.record(postInitMessages);
    for (const worker of workers) postInitMessages(worker);
    initDone = true;
  } finally {
    options?.signal?.removeEventListener('abort', abortInit);
    if (!initDone) abortInit();
  }

  /**
   * Terminate and replace pool worker `index` (#4902 review). A silent
   * `scan-shard` / `resolve-styles-shard` / `finalize-styles` reply means
   * that worker is wedged inside ONE synchronous WASM call —
   * `geometry.worker.ts` serializes every message behind its tail promise, so
   * continuing the fallback without replacing it would queue the fallback's
   * own `stream-start`/chunks/`stream-end` forever behind the stuck call, and
   * `workersCompleted` would never reach `workers.length`. None of the three
   * bounds fires after any `stream-chunk` has reached a worker (they all sit
   * strictly before `dispatchJobsChunk`'s gate can open), so there is no
   * in-flight slice to replay — replaying the setup log alone brings the
   * replacement to the same state every other worker is in.
   */
  function replacePreWorkerPhaseWorker(index: number, reason: string): void {
    const hung = workers[index];
    const replacement = makeGeometryWorker();
    workers[index] = replacement; // swap first — the stale-worker guard then drops anything the hung one flushes
    terminateWorkerQuietly(hung, `process worker (${reason})`);
    installWorkerHandlers(replacement, index);
    setupLog.replayTo(replacement); // released setups only; held ones arrive with release() (#10264)
    if (endSentToWorkers) replacement.postMessage({ type: 'stream-end' });
    console.warn(`[stream] worker[${index}] replaced: silent past its #4902 ${reason} bound`);
  }

  let sparseWorkQueue: SparseLocalityWorkQueue | null = null;
  const sendStreamEnd = () => {
    if (endSentToWorkers) return;
    if (sparseWorkQueue?.deferStreamEnd()) return;
    endSentToWorkers = true;
    for (const w of workers) {
      try {
        w.postMessage({ type: 'stream-end' });
      } catch (err) {
        // A structured-clonable payload posted to a terminated worker is a
        // no-op, not a throw — so this means the port is in a state we did
        // not expect. That worker will never flush its tail: `complete` is
        // posted ONLY from `emitSessionEnd` in geometry.worker.ts, which
        // fires ONLY in response to `stream-end`. The drain loop below waits
        // for a `complete` from every worker (`workersCompleted >=
        // workers.length`), so leaving this as a log would make the load
        // hang forever instead of failing loudly — the same "swallowed
        // failure" shape as the fixes already on this branch, just a stall
        // instead of a false success. Surface it as a load error and
        // terminate the unreachable worker so it isn't left dangling.
        console.warn('[stream] stream-end postMessage failed; failing the load instead of hanging on that worker:', err);
        workerError = workerError ?? new Error(
          `Geometry worker failed: stream-end could not be delivered (${err instanceof Error ? err.message : String(err)})`,
        );
        terminateWorkerQuietly(w, 'process worker');
        wake();
      }
    }
  };

  const sendStreamStartIfReady = () => {
    if (streamStartSentToWorkers || !prepassMeta) return;
    streamStartSentToWorkers = true;

    // The federation-override rule (shared offset wins, and forces needsShift)
    // is shared with the sync and streaming paths in index.ts — see rtc-frame.ts.
    const frame = resolveRtcFrame(prepassMeta, sharedRtcOffset);
    const { x: rtcX, y: rtcY, z: rtcZ, needsShift: effectiveNeedsShift } = frame;

    // Publish the exact producer frame and legacy applied offset for
    // georeferencing and externally-resolved geometry consumers.
    coordinator.setWasmMetadata(
      prepassMeta.unitScale,
      effectiveNeedsShift ? { x: rtcX, y: rtcY, z: rtcZ } : null,
      frame, prepassMeta.siteOrigin,
    );
    wasmFrameResolved = true;

    eventQueue.push({ type: 'rtcOffset', rtcOffset: { x: rtcX, y: rtcY, z: rtcZ }, hasRtc: effectiveNeedsShift });
    if (prepassMeta.unitRefused) eventQueue.push({ type: 'unitRefused' });
    wake();

    const emptyU32 = new Uint32Array(0);
    const emptyU8 = new Uint8Array(0);
    const batchSizing = options?.batchSizing ?? readBatchSizingOverride();
    const frameMeta = prepassMeta;
    broadcastSetup((worker) => {
      worker.postMessage({
        type: 'stream-start' as const, sourceSessionId,
        ...(sharedBuffer ? { sharedBuffer } : {}),
        unitScale: frameMeta.unitScale,
        planeAngleToRadians: frameMeta.planeAngleToRadians,
        rtcX, rtcY, rtcZ,
        needsShift: effectiveNeedsShift,
        voidKeys: emptyU32,
        voidCounts: emptyU32,
        voidValues: emptyU32,
        styleIds: emptyU32,
        styleColors: emptyU8,
        ...(batchSizing ? { batchSizing } : {}),
      });
    });

    // Don't drain queued chunks here — wait for the `styles` event so
    // every chunk gets processed with resolved colours. The styles
    // handler does the drain after posting set-styles.
  };

  /**
   * Group a chunk's jobs by the worker each job's affinity key maps to, then
   * post one contiguous slice per worker. Small keys remain sticky across the stream; hot keys
   * reconsider their owner after a bounded run so repeated geometry cannot
   * monopolize one worker. New keys retain their round-robin assignment.
   */
  function dispatchByAffinity(jobs: Uint32Array, affinity: Uint32Array): void {
    const n = workers.length;
    const totalSubJobs = Math.floor(jobs.length / 3);
    const { buckets, nextWorker } = planAffinityRouting(
      affinity,
      totalSubJobs,
      n,
      keyToWorker,
      nextAffinityWorker,
      affinityState,
    );
    nextAffinityWorker = nextWorker;
    for (let i = 0; i < n; i++) {
      const idxs = buckets[i];
      if (idxs.length === 0) continue;
      const sub = new Uint32Array(idxs.length * 3);
      for (let k = 0, o = 0; k < idxs.length; k++, o += 3) {
        const src = idxs[k] * 3;
        sub[o] = jobs[src];
        sub[o + 1] = jobs[src + 1];
        sub[o + 2] = jobs[src + 2];
      }
      postChunk(i, sub);
    }
  }

  /** Record a slice in the ledger, then transfer it to worker `i` (#4884). */
  function postChunk(i: number, jobs: Uint32Array, maxBatchJobs?: number): void {
    const seq = ledger.recordDispatch(i, jobs, maxBatchJobs);
    workers[i].postMessage(
      { type: 'stream-chunk' as const, jobsFlat: jobs, seq, ...(maxBatchJobs !== undefined ? { maxBatchJobs } : {}) },
      [jobs.buffer],
    );
  }

  function dispatchJobsChunkInternal(jobs: Uint32Array, affinity: Uint32Array | null): void {
    if (workers.length === 0 || jobs.length === 0) return;
    const totalSubJobs = Math.floor(jobs.length / 3);
    if (totalSubJobs === 0) return;
    try {
      // Preferred path: content-affinity routing so each unique geometry is
      // meshed once per model rather than once per worker (#1130 follow-up).
      if (affinity && affinity.length === totalSubJobs) {
        dispatchByAffinity(jobs, affinity);
        return;
      }
      if (sparse && sparse.refused === null) {
        sparseWorkQueue ??= createSparseLocalityQueue(workers.length, postChunk, sendStreamEnd, (err) => { workerError ??= new Error(`Failed to dispatch jobs chunk: ${err instanceof Error ? err.message : String(err)}`); wake(); });
        sparseWorkQueue.enqueue(jobs);
        return;
      }
      // Fallback (no affinity array): INTERLEAVED split — worker i takes jobs i,
      // i+N, i+2N, …. Geometric complexity clusters by file region, so striding
      // spreads any hot region across the pool instead of handing one worker the
      // entire heavy cluster while the rest go idle.
      for (let i = 0; i < workers.length; i++) {
        const subJobs = Math.floor((totalSubJobs - i + workers.length - 1) / workers.length);
        if (subJobs === 0) continue;
        // New ArrayBuffer per piece so each can be in its own transfer
        // list. Cheap relative to the WASM work that follows.
        const sub = new Uint32Array(subJobs * 3);
        for (let j = 0, src = i * 3; j < subJobs * 3; j += 3, src += workers.length * 3) {
          sub[j] = jobs[src];
          sub[j + 1] = jobs[src + 1];
          sub[j + 2] = jobs[src + 2];
        }
        postChunk(i, sub);
      }
    } catch (err) {
      workerError = new Error(`Failed to dispatch jobs chunk: ${err instanceof Error ? err.message : String(err)}`);
      wake();
    }
  }

  const dispatchJobsChunk = (jobs: Uint32Array, affinity: Uint32Array | null) => {
    if (!streamStartSentToWorkers || !stylesReceived || !entityIndexReceived || sparse?.ready === false || setupLog.holding) {
      // Hold until stream-start AND styles AND entity-index have all
      // been posted to workers. Without styles the meshes would render
      // with default per-type colours; without the pre-built entity
      // index, the worker's first WASM call would re-scan the file
      // (~5 s on 1 GB) to rebuild the index inside Rust.
      //
      // NB: the `prepass-columns` event (referenced-repmaps / instantiated-
      // type-ids / material-layer index, #957/#563) is deliberately NOT gated
      // here: the pre-pass emits it BEFORE the first jobs chunk and workers
      // apply messages FIFO, so it always lands before any batch. An older
      // engine binary that never emits it simply falls back to the worker's
      // byte-identical lazy rebuild — gating would turn that into a hang.
      queuedChunks.push({ jobs, affinity });
      return;
    }
    dispatchJobsChunkInternal(jobs, affinity);
  };

  /** Drain queued chunks once all gating conditions are met. */
  const drainQueuedChunksIfReady = () => {
    if (!streamStartSentToWorkers || !stylesReceived || !entityIndexReceived || sparse?.ready === false || setupLog.holding) return;
    if (pendingPrepassColumnsBroadcast) { const fn = pendingPrepassColumnsBroadcast; pendingPrepassColumnsBroadcast = null; fn(); }
    while (queuedChunks.length > 0) {
      const c = queuedChunks.shift()!;
      dispatchJobsChunkInternal(c.jobs, c.affinity);
    }
    // Sharded pre-pass: the prepass can COMPLETE while chunks are still queued
    // behind the (asynchronously finalized) styles event. stream-end was
    // deferred in onPrepassComplete for that case — release it now that the
    // queue is empty, or workers would never see these jobs (measured: a run
    // completed with ZERO meshes).
    if (streamEndPendingQueueDrain) {
      streamEndPendingQueueDrain = false;
      sendStreamEnd();
    }
    // Every pre-worker gate is open, so no #4902 phase-bound timeout can still
    // need the setup log to replace a worker (each of the three settles at or
    // before this point — see stall-phase.ts). With #4884 in-call recovery
    // OFF, nothing else ever replays it either: release the closures (styles/
    // prepass-columns retain the large prepass arrays) instead of holding them
    // for the rest of the load. Recovery ON still needs the full log to bring
    // a LATER in-call replacement up to date, so it is left alone.
    if (!(hungJobTimeoutMs > 0)) setupLog.clear();
  };

  // Step-by-step timing so we can tell exactly where time goes.
  const t0 = performance.now();
  const elapsed = () => Math.round(performance.now() - t0);
  trace.setAttrs({ workerCount }); poolSpan = trace.begin('geometry.pool', { workerCount });
  const overrideNote = options?.workerCountOverride != null
    ? ` (override=${options.workerCountOverride}, bound=${workerCountResult.reason})`
    : ` (cores=${cores}, bound=${workerCountResult.reason})`;
  console.log(`[stream] processParallel start, fileSizeMB=${fileSizeMB.toFixed(1)} workerCount=${workerCount}${overrideNote}${setupLog.holding ? ' pool held until pre-pass ends (#10264)' : ''}`);

  /**
   * Deliver a built entity index to every geometry worker (via a shared SAB
   * triple) + the parser worker (`onEntityIndex`), then open the entity-index
   * gate and drain. Shared by the pre-pass path and the SPIKE sharded-early
   * path so both distribute the index identically.
   */
  const deliverEntityIndex = (
    ids: Uint32Array,
    starts: Uint32Array,
    lengths: Uint32Array,
    source: 'prepass' | 'sharded',
    oversizedIdCount: number,
    malformedRecordCount: number | undefined,
    typeIndices?: Uint16Array,
    typeStrings?: string[],
  ) => {
    console.log(`[stream] entity-index (${source}) @ ${elapsed()}ms (${ids.length} entries)`);
    trace.milestone('geometry.entityIndex');
    if (typeof SharedArrayBuffer !== 'undefined') {
      let sabIds: SharedArrayBuffer;
      let sabStarts: SharedArrayBuffer;
      let sabLengths: SharedArrayBuffer;
      if (
        ids.buffer instanceof SharedArrayBuffer &&
        starts.buffer instanceof SharedArrayBuffer &&
        lengths.buffer instanceof SharedArrayBuffer
      ) {
        sabIds = ids.buffer;
        sabStarts = starts.buffer;
        sabLengths = lengths.buffer;
      } else {
        sabIds = new SharedArrayBuffer(ids.byteLength);
        sabStarts = new SharedArrayBuffer(starts.byteLength);
        sabLengths = new SharedArrayBuffer(lengths.byteLength);
        new Uint32Array(sabIds).set(ids);
        new Uint32Array(sabStarts).set(starts);
        new Uint32Array(sabLengths).set(lengths);
      }
      if (!sparse) shareIndex(sabIds, sabStarts, sabLengths);
      else if (source === 'prepass') sparse.offerIndex(sabIds, sabStarts, sabLengths); // else the sharded pre-pass sorts it
      if (options?.onEntityIndex) {
        try {
          options.onEntityIndex(
            new Uint32Array(sabIds),
            new Uint32Array(sabStarts),
            new Uint32Array(sabLengths),
            oversizedIdCount,
            malformedRecordCount,
            typeIndices,
            typeStrings,
          );
        } catch (err) {
          console.warn('[stream] onEntityIndex callback failed:', err);
        }
      }
    } else {
      const copyIds = ids, copyStarts = starts, copyLengths = lengths;
      broadcastSetup(entityIndexSetup(() => ({
        ids: copyIds.slice(), starts: copyStarts.slice(), lengths: copyLengths.slice(),
      })));
      if (options?.onEntityIndex) {
        try {
          options.onEntityIndex(
            ids.slice(), starts.slice(), lengths.slice(), oversizedIdCount, malformedRecordCount, typeIndices, typeStrings,
          );
        } catch (err) {
          console.warn('[stream] onEntityIndex callback failed:', err);
        }
      }
    }
    entityIndexReceived = true;
    gateTracker.markEntityIndexReceived();
    drainQueuedChunksIfReady();
  };

  const visibilityFilter = options?.visibilityFilter ?? readVisibilityFilterOverride();
  if (visibilityFilter?.disabledTypes?.length || visibilityFilter?.skipTypeGeometry) {
    console.log(`[stream] load-time visibility filter: disabledTypes=[${visibilityFilter.disabledTypes?.join(',') ?? ''}] skipTypeGeometry=${visibilityFilter.skipTypeGeometry === true}`);
  }

  /**
   * All shards are in — stitch, deliver the index early, fan the styled-item
   * slices out for parallel style resolution, and start the SHARDED pre-pass
   * (its start was deferred; it receives the stitched index so it skips its
   * own index build, resolves meta against the full index, and leaves styles
   * to the shards; out of core it resolves them itself). On a stitch miss (rare handoff-not-found), fall back to
   * the serial pre-pass path — identical to flag-off behaviour.
   */
  const ensureSharedBuffer = (onReady: (sab: SharedArrayBuffer) => void, updateSparse = true) => {
    runWithMaterializedSab(fileSource, sharedBuffer, (sab) => {
      if (aborted) return;
      const fresh = sharedBuffer !== sab;
      sharedBuffer = sab;
      hungReadSource = sabHungReadSource(sab);
      if (fresh) {
        if (updateSparse) sparse?.setSource(sab);
        broadcastSetup((w) => w.postMessage({ type: 'set-source-buffer' as const, sharedBuffer: sab }));
      }
      onReady(sab);
    }, (err) => { if (!aborted) { prepassError = err; prepassDone = true; wake(); } }, (sab) => { if (!aborted) options?.onBlockedSource?.(sab, undefined); }, () => aborted);
  };
  const onAllShardsReceived = () => {
    // A late straggler shard result may land after the #4902 bound already fell back.
    if (shardScanSettled) return;
    shardScanSettled = true;
    gateTracker.markShardScanDone();
    trace.end(shardScanSpan);
    const shards = shardResults.every(Boolean) ? shardResults as ShardColumns[] : null; // null: a window refused
    const pieces = fileSource && fileBlockPieces.length === shardResults.length && fileBlockPieces.every(Boolean)
      ? fileBlockPieces.slice() as FileShardBlockPiece[]
      : null;
    const stitched = shards && trace.span('shard.stitch', () => stitchShards(shards), undefined, poolSpan);
    // Release per-shard raw arrays & compressed pieces (~200-600 MiB on 1 GB+ files) before meshing.
    shardResults.length = 0;
    fileBlockPieces.length = 0;
    if (!stitched || stitched.ids.length === 0) {
      console.warn(`[stream][shard] stitch fallback (${stitched ? 'no entities' : shards ? 'handoff not found' : 'unconfirmed window'}) — serial pre-pass`);
      startPrepass(false);
      return;
    }
    console.log(`[stream][shard] stitched ${stitched.ids.length} entities @ ${elapsed()}ms (shard scan started @ ${shardScanDispatchedAt}ms)`);
    const ids = stitched.ids, starts = stitched.starts, lengths = stitched.lengths;
    entityIndexDeliveredEarly = true;
    const oversizedIdCount = stitched.oversizedIdCount, malformedRecordCount = stitched.malformedRecordCount;
    if (sparse && !sharedBuffer && stitched.typeIndices && stitched.typeStrings) { // File-backed only: sparse jobs carry no affinity, which per-batch instancing needs
      sparsePrepassActive = true;
      let sourceReady = false, indexReady = false;
      void launchSparsePrepass({
        stitched, filePieces: pieces, fileSize: sourceTotalBytes, sharedBuffer, sparse,
        visibilityFilter, options, prepassWorker, isAborted: () => aborted,
        onSourceReady: (source) => { hungReadSource = source; sourceReady = true; },
        onIndexReady: () => { indexReady = entityIndexReceived = true; gateTracker.markEntityIndexReceived(); drainQueuedChunksIfReady(); },
      }).catch((err: Error) => { // a refusal the whole-file pre-pass absorbs restarts it; anything else fails as before
        if (aborted) return;
        if (!sparseLaunchRestarts(err, sharedBuffer !== null)) { prepassError = err; prepassDone = true; wake(); return; }
        if (!indexReady) entityIndexDeliveredEarly = false; // the restarted pre-pass delivers the index
        onSparseFacts({ type: 'sparse-facts', unsupported: `sparse pre-pass failed: ${err.message}` }, !sourceReady);
      });
      return;
    }
    deliverEntityIndex(ids, starts, lengths, 'sharded', oversizedIdCount, malformedRecordCount, stitched.typeIndices, stitched.typeStrings);
    if (sparse) return startPrepass(true, { ids, starts, lengths, classes: stitched.classes });
    ensureSharedBuffer((sab) => {
      const classes = stitched.classes;
      const spanLists = extractPrepassSpanLists(classes, ids, starts, lengths);
      supportSpans = {
        colourMapSpans: spanLists.get(PREPASS_CLASS_INDEXED_COLOUR_MAP)!,
        materialDefSpans: spanLists.get(PREPASS_CLASS_MATERIAL_DEF_REPR)!,
        relMaterialSpans: spanLists.get(PREPASS_CLASS_REL_ASSOCIATES_MATERIAL)!,
        voidSpans: spanLists.get(PREPASS_CLASS_REL_VOIDS)!,
        fillsSpans: spanLists.get(PREPASS_CLASS_REL_FILLS)!,
        aggregateSpans: spanLists.get(PREPASS_CLASS_REL_AGGREGATES)!,
      };
      const styledSpans = spanLists.get(PREPASS_CLASS_STYLED_ITEM)!;
      const styledCount = styledSpans.length / 3;
      const sliceCount = workers.length * 2;
      console.log(`[stream][shard] ${styledCount} styled items -> ${sliceCount} style slices @ ${elapsed()}ms`);
      stylesSliceResults.length = sliceCount;
      stylesSlicesRemaining = sliceCount;
      for (let i = 0; i < sliceCount; i++) {
        const from = Math.floor((i * styledCount) / sliceCount) * 3;
        const to = i + 1 === sliceCount ? styledCount * 3 : Math.floor(((i + 1) * styledCount) / sliceCount) * 3;
        const slice = styledSpans.slice(from, to);
        workers[i % workers.length].postMessage(
          { type: 'resolve-styles-shard' as const, sourceSessionId, sharedBuffer: sab, sliceIndex: i, spans: slice },
          [slice.buffer],
        );
      }
      phaseBoundTimers.arm(fileSizeMB, () => stylesSlicesSettled, () => {
        console.warn(`[stream][shard] ${stylesSlicesRemaining}/${sliceCount} style slice(s) silent — proceeding with the slices that answered (#4902)`);
        diagnostics = mergeGeometryDiagnostics(diagnostics, preWorkerPhaseFailureDiagnostics('style-slice-timeout'));
        const hungWorkers = new Set<number>();
        for (let i = 0; i < sliceCount; i++) if (!stylesSliceResults[i]) hungWorkers.add(i % workers.length);
        for (const idx of hungWorkers) replacePreWorkerPhaseWorker(idx, 'style-slice-timeout');
        stylesSlicesRemaining = 0;
        onAllStyleSlicesReceived();
      });
      startPrepass(true, { ids, starts, lengths, classes });
    }, false);
  };

  /**
   * Merge the shard-resolved style maps IN SLICE ORDER with first-wins per id
   * (reproducing the serial resolver's file-order precedence) and queue the
   * finalize call on the pre-pass worker. FIFO on that worker guarantees the
   * stash from the sharded pre-pass call is present when finalize runs; the
   * canonical flatten emits the styles event through the same channel.
   */
  const onAllStyleSlicesReceived = () => {
    // A late straggler slice may land after the #4902 bound already merged.
    if (stylesSlicesSettled) return;
    stylesSlicesSettled = true;
    mergedStylesForFinalize = mergeShardStyleSlices(stylesSliceResults);
    console.log(`[stream][shard] styles merged: ${mergedStylesForFinalize.geomIds.length} geometry + ${mergedStylesForFinalize.orphanIds.length} orphan @ ${elapsed()}ms`);
    maybeDispatchFinalize();
  };

  /**
   * Dispatch the styles finalize to geometry worker 0 once BOTH the merged
   * style slices and the meta event (for planeAngleToRadians) are in. Worker 0
   * already holds the entity index (set-entity-index preceded the style
   * slices, FIFO), and is idle until the first jobs drain — which itself
   * waits on the styles event this call produces.
   */
  const maybeDispatchFinalize = () => {
    if (finalizeDispatched || !mergedStylesForFinalize || !supportSpans || !prepassMeta) return;
    finalizeDispatched = true;
    const m = mergedStylesForFinalize;
    workers[0].postMessage(
      {
        type: 'finalize-styles' as const, sourceSessionId,
        sharedBuffer: sharedBuffer!,
        orphanIds: m.orphanIds,
        orphanColors: m.orphanColors,
        geomIds: m.geomIds,
        geomColors: m.geomColors,
        geomFinishes: m.geomFinishes,
        ...supportSpans,
        planeAngleToRadians: prepassMeta.planeAngleToRadians ?? 1,
      },
      [m.orphanIds.buffer, m.orphanColors.buffer, m.geomIds.buffer, m.geomColors.buffer, m.geomFinishes.buffer],
    );
    console.log(`[stream][shard] styles finalize dispatched to worker[0] @ ${elapsed()}ms`);
    // #4902 bound: replay the empty-styles event (stall-phase.ts) so every
    // held chunk drains with default colours instead of never draining.
    phaseBoundTimers.arm(fileSizeMB, () => finalizeSettled, () => {
      finalizeSettled = true;
      console.warn('[stream][shard] styles finalize silent — draining with default colours (#4902)');
      diagnostics = mergeGeometryDiagnostics(diagnostics, preWorkerPhaseFailureDiagnostics('styles-finalize-timeout'));
      // worker[0] is the sole target of `finalize-styles`; replace it before
      // the fallback drains chunks, or its still-wedged FIFO queue would
      // never consume the `stream-chunk`/`stream-end` the drain sends it.
      replacePreWorkerPhaseWorker(0, 'styles-finalize-timeout');
      (prepassWorker.onmessage as (e: MessageEvent) => void)({ data: emptyStylesPrepassEvent() } as MessageEvent);
    });
  };

  // SPIKE: kick off the shard scans on the idle workers NOW (before the pre-pass
  // worker's single scan). Gated: flag on, SAB available, file big enough, ≥2
  // workers. The workers' tail-promise serialiser runs these after their `init`.
  const SHARD_MIN_BYTES = 8 * 1024 * 1024;
  const shardActive = shardScanEnabled // the kill switch holds for File inputs too: they then read one whole-file buffer
    && typeof SharedArrayBuffer !== 'undefined'
    && sourceTotalBytes >= SHARD_MIN_BYTES
    && workers.length >= 2;
  if (shardActive) {
    const len = sourceTotalBytes;
    shardScanDispatchedAt = elapsed();
    const dispatched = dispatchWorkerShardScans(workers, len, fileSource, sharedBuffer, Boolean(sparse), sourceSessionId);
    shardResults.length = dispatched;
    fileBlockPieces.length = dispatched;
    fileBlockPieces.fill(null);
    shardResultsRemaining = dispatched;
    shardScanSpan = trace.begin('geometry.shardScan', { shards: dispatched }, poolSpan);
    gateTracker.markShardScanStarted();
    console.log(`[stream][shard] dispatching ${dispatched} ${fileSource ? 'file-' : ''}shard scans over ${(len / (1024 * 1024)).toFixed(1)}MB @ ${shardScanDispatchedAt}ms`);
    // #4902 bound: falls back to the serial pre-pass, same as an unresolved
    // stitch (`onAllShardsReceived`'s `!stitched` branch) — see stall-phase.ts.
    phaseBoundTimers.arm(fileSizeMB, () => shardScanSettled, () => {
      shardScanSettled = true;
      gateTracker.markShardScanDone();
      console.warn(`[stream][shard] ${shardResultsRemaining}/${dispatched} shard scan(s) silent — falling back to the serial pre-pass (#4902)`);
      trace.end(shardScanSpan, { fallback: true });
      diagnostics = mergeGeometryDiagnostics(diagnostics, preWorkerPhaseFailureDiagnostics('shard-scan-timeout'));
      for (let i = 0; i < dispatched; i++) {
        if (shardResults[i] === undefined) replacePreWorkerPhaseWorker(i, 'shard-scan-timeout'); // null: a refused window answered
      }
      shardResults.length = 0;
      fileBlockPieces.length = 0;
      startPrepass(false);
    });
  }

  const prepassWorker = makePrepassWorker();

  // Wrap the rest of the pipeline so worker teardown runs not only on
  // normal completion / error / zero-jobs branches, but also when the
  // consumer abandons the generator via `.return()` / `.throw()` while it
  // is suspended at a `yield` or the `resolveWaiting` await. The viewer's
  // `watchedGeometryStream` relies on this `finally` to tear down workers
  // on break / abort / watchdog (see boundedIteratorReturn). The existing
  // Abandonment and hung-call recovery (#4884). `return()` cannot reach this
  // `finally` while the loop is parked on a silent worker, so a stalled load
  // leaked its pool (hung worker included) into the retry: abort terminates it.
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    shardScanSettled = true;
    shardResults.length = 0;
    fileBlockPieces.length = 0;
    for (const w of workers) terminateWorkerQuietly(w, 'process worker (abort)');
    terminateWorkerQuietly(prepassWorker, 'pre-pass worker (abort)');
    wake();
  };
  const skippedHungElements = new SkippedHungElementsCollector();
  let stopHungJobMonitor = () => {};
  try {
  if (options?.signal?.aborted) onAbort();
  else options?.signal?.addEventListener('abort', onAbort, { once: true });
  stopHungJobMonitor = startHungJobMonitor({
    workers, ledger, makeWorker: makeGeometryWorker,
    installHandlers: (w, idx) => { sparseWorkQueue?.resetWorkerInFlight(idx); installWorkerHandlers(w, idx); },
    replaySetup: (w) => setupLog.replayTo(w),
    postChunk: (idx, sub, maxBatchJobs) => { sparseWorkQueue?.noteExternalDispatch(idx); postChunk(idx, sub, maxBatchJobs); },
    streamEndSent: () => endSentToWorkers,
    terminate: terminateWorkerQuietly, source: sharedBuffer ? new Uint8Array(sharedBuffer) : new Uint8Array(0),
    readJobRange: (start, end) => readJobRangeFromSource(hungReadSource, start, end),
    skipped: skippedHungElements,
    isLive: () => !aborted && !workerError && !prepassError,
    onLiveness: () => { sparseWorkQueue?.pump(); eventQueue.push({ type: 'progress', phase: 'workers' }); wake(); },
    onFailed: (error) => { workerError ??= error; wake(); },
  }, hungJobTimeoutMs);
  // Forward the consumer-supplied wasm URL to the pre-pass worker so it
  // doesn't fall back to wasm-bindgen's `import.meta.url` default. The
  // pre-pass worker uses the same `geometry.worker.ts` bundle and the
  // legacy (non-threaded) wasm, so `wasmUrls.wasm` is the right key.
  // Skipped entirely when no URL was provided — keeps Vite/webpack
  // consumers on the bundler-native resolution path.
  // The pre-pass worker runs the same bundle + legacy wasm, so give it the ONE
  // shared compiled module too (else it independently compiles the binary, the
  // 4th/5th parallel compile that fed the cold-start stagger). Falls back to the
  // explicit URL, then to wasm-bindgen's `import.meta.url` default.
  if (sharedWasmModule) {
    prepassWorker.postMessage({ type: 'init', wasmModule: sharedWasmModule });
  } else if (options?.wasmUrls?.wasm) {
    prepassWorker.postMessage({ type: 'init', wasmUrl: options.wasmUrls.wasm });
  }
  let chunkArrivals = 0;
  let totalDispatchedJobs = 0;
  let firstChunkAt = -1;
  // True once the pre-pass worker delivers ANY message — distinguishes an
  // in-worker failure from the worker SCRIPT failing to load (a stale-deploy
  // 404 is served as text/plain; the browser blocks the worker and fires
  // onerror with an EMPTY message, so the wasm matcher alone never fires).
  let prepassSpoke = false;
  prepassWorker.onmessage = (e: MessageEvent) => {
    prepassSpoke = true;
    const data = e.data;
    if (isTraceSpansMessage(data)) { trace.merge(data.payload, poolSpan); return; }
    if (data.type === 'prepass-progress') {
      eventQueue.push({ type: 'progress', phase: 'prepass' });
      wake();
      return;
    }
    if (data.type === 'prepass-stream') {
      const evt = data.event as { type: string; [k: string]: unknown };
      if (evt.type === 'meta') {
        prepassMeta = {
          unitScale: evt.unitScale as number, unitRefused: evt.unitRefused === true,
          planeAngleToRadians: (evt.planeAngleToRadians as number | undefined) ?? undefined,
          rtcOffset: evt.rtcOffset as Float64Array,
          needsShift: evt.needsShift as boolean,
          buildingRotation: (evt.buildingRotation as number | null | undefined) ?? null, siteOrigin: (evt.siteOrigin as Float64Array | null | undefined) ?? null,
        };
        console.log(`[stream] meta @ ${elapsed()}ms unitScale=${prepassMeta.unitScale} rtc=[${(prepassMeta.rtcOffset[0]).toFixed(0)},${(prepassMeta.rtcOffset[1]).toFixed(0)},${(prepassMeta.rtcOffset[2]).toFixed(0)}]`);
        maybeDispatchFinalize();
        sendStreamStartIfReady();
        wake();
      } else if (evt.type === 'jobs') {
        const jobsArr = evt.jobs as Uint32Array;
        // Parallel per-job affinity keys (#1130 follow-up). Absent on older
        // pre-pass builds → dispatcher falls back to interleaving.
        const affinityArr = (evt.affinity as Uint32Array | undefined) ?? null;
        const jobCount = Math.floor(jobsArr.length / 3);
        chunkArrivals++;
        totalDispatchedJobs += jobCount;
        if (firstChunkAt < 0) {
          firstChunkAt = elapsed();
          console.log(`[stream] first jobs chunk @ ${firstChunkAt}ms (${jobCount} jobs, affinity=${affinityArr ? 'on' : 'off'})`);
        }
        if (chunkArrivals % 10 === 1 || jobCount < 1000) {
          console.log(`[stream] chunk #${chunkArrivals} @ ${elapsed()}ms (+${jobCount} jobs, total ${totalDispatchedJobs})`);
        }
        forwardKeyPlan(broadcastSetup, jobsArr, evt.planIndex); // global instance plan: before the chunk, FIFO
        dispatchJobsChunk(jobsArr, affinityArr);
      } else if (evt.type === 'styles') {
        // Streaming pre-pass resolved styles + voids after its main scan.
        // Push them into every worker, then drain any chunks that were
        // held waiting for styles. Workers will process every chunk with
        // resolved colors — uniform shading across the whole stream.
        const styleIds = evt.styleIds as Uint32Array;
        const styleColors = evt.styleColors as Uint8Array;
        // #5582: absent from an older wasm ⇒ empty ⇒ no finishes.
        const styleFinishes = (evt.styleFinishes as Float32Array | undefined) ?? new Float32Array(0);
        const voidKeys = evt.voidKeys as Uint32Array;
        const voidCounts = evt.voidCounts as Uint32Array;
        const voidValues = evt.voidValues as Uint32Array;
        const materialElementIds = (evt.materialElementIds as Uint32Array | undefined) ?? new Uint32Array(0);
        const materialColorCounts = (evt.materialColorCounts as Uint32Array | undefined) ?? new Uint32Array(0);
        const materialColors = (evt.materialColors as Uint8Array | undefined) ?? new Uint8Array(0);
        console.log(`[stream] styles @ ${elapsed()}ms (${styleIds.length} styled, ${voidKeys.length} void hosts), draining ${queuedChunks.length} queued chunks`);
        trace.milestone('prepass.styles');

        broadcastSetup((w) => {
          // Slice each typed array per-worker so each can be in its own
          // transfer list without conflict. The slice cost is bounded by
          // `styleIds.length * 4` bytes — under 1 MB for ~250K styles.
          try {
            const sIds = styleIds.slice();
            const sColors = styleColors.slice();
            const sFinishes = styleFinishes.slice();
            const vKeys = voidKeys.slice();
            const vCounts = voidCounts.slice();
            const vValues = voidValues.slice();
            const mIds = materialElementIds.slice();
            const mCounts = materialColorCounts.slice();
            const mColors = materialColors.slice();
            w.postMessage(
              {
                type: 'set-styles' as const,
                styleIds: sIds,
                styleColors: sColors,
                styleFinishes: sFinishes,
                voidKeys: vKeys,
                voidCounts: vCounts,
                voidValues: vValues,
                materialElementIds: mIds,
                materialColorCounts: mCounts,
                materialColors: mColors,
              },
              [
                sIds.buffer, sColors.buffer, sFinishes.buffer, vKeys.buffer, vCounts.buffer, vValues.buffer,
                mIds.buffer, mCounts.buffer, mColors.buffer,
              ],
            );
          } catch (err) {
            console.warn('[stream] set-styles dispatch failed:', err);
          }
        });

        stylesReceived = true;
        finalizeSettled = true; // reached via the real path — the #4902 bound is moot now
        gateTracker.markStylesReceived();
        // Drain only when ALL gates are open (entity-index too). The
        // worker's tail-promise serialiser ensures any set-* runs
        // before any subsequent stream-chunk.
        drainQueuedChunksIfReady();
      } else if (evt.type === 'entity-index') {
        // Pre-pass exported its built entity_index. In the SPIKE sharded path
        // the stitched index was already delivered early — here we only run the
        // byte-identical assertion against the pre-pass's single-scan columns
        // (the hard correctness gate) and skip the redundant re-delivery.
        // Otherwise (baseline), deliver it to workers + the parser worker so
        // they skip the ~5 s Rust file re-scan.
        const ids = evt.ids as Uint32Array;
        const starts = evt.starts as Uint32Array;
        const lengths = evt.lengths as Uint32Array;
        if (entityIndexDeliveredEarly) {
          // Out of core the sharded pre-pass sends its sorted index (the shards' stitch is in file order);
          // once `sparse.ready` is set (e.g. restarted whole-file pre-pass), skip redundant SAB copies.
          if (sparse && !sparse.ready) sparse.offerSortedIndex(ids, starts, lengths);
          else console.log(`[stream] pre-pass entity-index arrived @ ${elapsed()}ms (already delivered via shards; ignoring)`);
        } else {
          // TODO(#3699): the Rust pre-pass emits no malformed count yet, so
          // this is undefined ("nothing reported"), carried as such.
          deliverEntityIndex(ids, starts, lengths, 'prepass',
            (evt.oversizedIdCount as number | undefined) ?? 0,
            evt.malformedRecordCount as number | undefined);
        }
      } else if (evt.type === 'global-key-plan-complete') { // the pre-pass's staged content-key plan finished (profile only)
        trace.milestone('prepass.keyPlan'); console.log(`[stream] global-key-plan-complete @ ${elapsed()}ms (${evt.keys} keys, ${evt.plannedJobs} planned jobs, first wave ${Math.round(Number(evt.firstWaveMs))} ms, all stages ${Math.round(Number(evt.planMs))} ms)`);
      } else if (evt.type === 'sparse-facts') {
        onSparseFacts(evt);
      } else if (evt.type === 'prepass-columns') {
        // Pre-pass computed the referenced-repmaps + instantiated-type-id sets
        // and the material-layer index ONCE (issue #957 / #563). Forward to
        // every worker so its first batch skips the per-worker full-file
        // rebuild. Small (id sets + one record per material-associated element),
        // so a per-worker structured-clone slice is cheap; each slice goes in
        // its own transfer list. Must reach workers AFTER set-entity-index
        // (whose setter clears these caches) — the pre-pass emits this event
        // after `entity-index` and workers handle messages FIFO, so it holds.
        const referencedRepmaps = evt.referencedRepmaps as Uint32Array;
        const instantiatedTypeIds = evt.instantiatedTypeIds as Uint32Array;
        // #1623 Phase 3 don't-bake plan (RepresentationMap ids repeated >= 2x).
        // Absent on older pre-pass builds -> empty, so the batch never arms.
        const mappedInstancePlan = (evt.mappedInstancePlan as Uint32Array | undefined) ?? new Uint32Array(0);
        const mliElementIds = evt.mliElementIds as Uint32Array;
        const mliAxis = evt.mliAxis as Uint32Array;
        const mliLayerCounts = evt.mliLayerCounts as Uint32Array;
        const mliDirectionSense = evt.mliDirectionSense as Float64Array;
        const mliOffset = evt.mliOffset as Float64Array;
        const mliLayerMaterialIds = evt.mliLayerMaterialIds as Uint32Array;
        const mliLayerThicknesses = evt.mliLayerThicknesses as Float64Array;
        console.log(`[stream] prepass-columns @ ${elapsed()}ms (${referencedRepmaps.length} repmaps, ${instantiatedTypeIds.length} inst-types, ${mliElementIds.length} layer-elems)`);
        const postPrepassColumns = () => {
          broadcastSetup((w) => {
            try {
              const rRepmaps = referencedRepmaps.slice(), rTypeIds = instantiatedTypeIds.slice();
              const rMappedPlan = mappedInstancePlan.slice(), mIds = mliElementIds.slice();
              const mAxis = mliAxis.slice(), mCounts = mliLayerCounts.slice();
              const mDir = mliDirectionSense.slice(), mOff = mliOffset.slice();
              const mMatIds = mliLayerMaterialIds.slice(), mThick = mliLayerThicknesses.slice();
              w.postMessage(
                {
                  type: 'set-prepass-columns' as const,
                  referencedRepmaps: rRepmaps, instantiatedTypeIds: rTypeIds,
                  mappedInstancePlan: rMappedPlan, ...globalPlanColumns(evt, globalPlan),
                  mliElementIds: mIds, mliAxis: mAxis, mliLayerCounts: mCounts,
                  mliDirectionSense: mDir, mliOffset: mOff, mliLayerMaterialIds: mMatIds, mliLayerThicknesses: mThick,
                },
                [rRepmaps.buffer, rTypeIds.buffer, rMappedPlan.buffer, mIds.buffer, mAxis.buffer, mCounts.buffer, mDir.buffer, mOff.buffer, mMatIds.buffer, mThick.buffer],
              );
            } catch (err) {
              prepassColumnsFailed = true;
              console.warn('[stream] set-prepass-columns dispatch failed:', err);
            }
          });
          if (globalPlan) { // armed, or counts that do not match the plan, or skipped past the job cap; a held pool hears it when the columns are released
            globalPlanSkipped = globalPlanSkip(evt); if (globalPlanSkipped) { trace.milestone('prepass.keyPlanSkipped'); console.log(`[stream] global instance plan skipped (${globalPlanSkipped}) @ ${elapsed()}ms: per-batch instancing, as off`); }
            const armed = globalPlanArmed(evt);
            heldPlanReport = setupLog.holding ? armed : null;
            if (!setupLog.holding) options?.onGlobalInstancingDecision?.(armed && !prepassColumnsFailed);
          }
        };
        if (sparse?.ready === false) pendingPrepassColumnsBroadcast = postPrepassColumns;
        else postPrepassColumns();

        // Not a dispatch gate (see dispatchJobsChunk); the pre-pass emits this before the first jobs chunk, so drain
        // here only for symmetry with the other post-scan events in case chunks were queued behind styles/index.
        drainQueuedChunksIfReady();
      } else if (evt.type === 'complete') {
        prepassJobsTotal = evt.totalJobs as number;
        omittedTypeRecords = parseOmittedTypeRecords(evt.omittedTypeRecords);
        console.log(`[stream] prepass complete @ ${elapsed()}ms totalJobs=${prepassJobsTotal} chunks=${chunkArrivals}`);
        trace.milestone('prepass.complete');
        // Unconditionally drive the prepass-complete handler here.
        // The outer loop's `prepassJobsTotal > 0` gate would skip
        // zero-geometry files (no IFC geometry entities), causing
        // the generator to wait forever. Calling here ensures
        // prepassDone flips even when totalJobs === 0.
        if (!prepassCompleteSeen) {
          prepassCompleteSeen = true;
          onPrepassComplete();
        }
      }
      return;
    }
    if (data.type === 'error') {
      // The streaming pre-pass is the first thing to touch the engine binary,
      // so a stale-deploy 404 of the wasm (#1363) lands here — let the host
      // reload onto the current deployment.
      notifyIfWasmAssetUnavailable(data.message);
      // #2527 follow-up: re-plant the worker realm's panic-location stash
      // (if this error was a wasm trap) on THIS realm's global, before the
      // error below is thrown, so `attachWasmPanicLocation` in
      // analytics-scrub.ts sees it exactly as it would a main-thread trap.
      // This is the SAME `geometry.worker.ts` as the main process-worker
      // pool below, so it forwards the same `wasmPanicLocation`/`wasmPanicAt`
      // fields on its `{type:'error'}` message — this handler previously
      // dropped them on the floor.
      restashWasmPanicLocation(globalThis, data.wasmPanicLocation, data.wasmPanicAt, data.message);
      // Wrapped like the process-worker pool's `Geometry worker error: …`
      // (#8246): a bare "unreachable" carries no geometry marker, so the
      // viewer's classifier filed pre-pass traps on 1.6+ GB files as
      // `unknown` and showed the raw trap text instead of memory guidance.
      prepassError = new Error(`Pre-pass worker error: ${data.message}`);
      prepassDone = true;
      prepassWorker.terminate();
      wake();
      return;
    }
    // The streaming variant doesn't emit `prepass-result` — the streaming
    // worker exits naturally after the JS callback returns from
    // `buildPrePassStreaming`. We treat unknown messages as no-ops.
  };
  prepassWorker.onerror = (e) => {
    const detail =
      (e?.message && String(e.message)) ||
      (prepassSpoke
        ? 'worker terminated unexpectedly'
        : 'worker script failed to load (possibly a stale deployment)');
    // Covers both the wasm-binary 404 (message present, #1363) and the worker
    // SCRIPT 404 after a redeploy (empty message, never spoke) — either way
    // the host reloads once onto the current deployment.
    notifyIfWorkerScriptUnavailable(e, prepassSpoke);
    prepassError = new Error(`Pre-pass worker failed: ${detail}`);
    prepassDone = true;
    prepassWorker.terminate();
    wake();
  };

  // Track when the pre-pass worker finishes by listening for either a
  // synthesized "complete" event from the Rust side OR a worker exit. The
  // Rust side currently doesn't post anything after `complete` (it returns
  // from JS), so we close the worker via terminate-on-complete in the host.
  // After we see the Rust `complete` event we can sendStreamEnd.
  const onPrepassComplete = () => {
    prepassDone = true;
    gateTracker.markPrepassDone();
    prepassWorker.terminate(); // first: a held pool (#10264) starts only after this; its heap is freed asynchronously
    if (setupLog.holding) {
      setupLog.release();
      if (heldPlanReport !== null) options?.onGlobalInstancingDecision?.(heldPlanReport && !prepassColumnsFailed); // the held posts ran in release()
      drainQueuedChunksIfReady();
    }
    // Only signal stream-end to workers if they actually got
    // stream-start (which gates on `meta`). Zero-geometry files
    // never trigger meta → workers never start → no stream-end
    // needed. The dedicated zero-jobs branch in the outer loop
    // handles their teardown.
    if (streamStartSentToWorkers) {
      if (queuedChunks.length > 0 || (shardActive && !stylesReceived) || sparse?.ready === false) {
        streamEndPendingQueueDrain = true;
      } else {
        sendStreamEnd();
      }
    }
    wake();
  };

  // Dispatch the streaming pre-pass.
  // chunk_size = 50K is a deliberate compromise:
  //   • small enough that the FIRST chunk (always a tiny one — bounded by
  //     META_EMIT_JOB_THRESHOLD ≈ 50 jobs from the Rust side) reaches workers
  //     within ~1.5 s for fast TTFG;
  //   • large enough that subsequent chunks make few Rust→JS callbacks
  //     and few worker postMessages — each call into processGeometryBatch
  //     has fixed setup cost that compounds badly when invoked 30+ times.
  // Per-chunk fan-out (see `dispatchJobsChunkInternal`) splits each chunk
  // evenly across all workers so parallelism is preserved at every chunk.
  startPrepass = (
    sharded: boolean,
    indexColumns?: { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array; classes: Uint8Array },
  ) => {
    if (!sharedBuffer && fileSource) {
      ensureSharedBuffer(() => startPrepass(sharded, indexColumns));
      return;
    }
    if (sharded && indexColumns) {
      // The id/start/length columns are SharedArrayBuffer-backed (two-phase
      // stitch): they CANNOT go on the transfer list (transferring a SAB
      // throws) and don't need to — postMessage shares the SAB for free.
      // `classes` is a plain exact-size buffer and is the pre-pass worker's
      // alone from here, so it still transfers (a structured clone would
      // double its transient memory).
      const transfers: ArrayBuffer[] = [];
      for (const column of [
        indexColumns.ids.buffer,
        indexColumns.starts.buffer,
        indexColumns.lengths.buffer,
        indexColumns.classes.buffer,
      ]) {
        if (typeof SharedArrayBuffer === 'undefined' || !(column instanceof SharedArrayBuffer)) {
          transfers.push(column as ArrayBuffer);
        }
      }
      prepassWorker.postMessage({
        type: 'prepass-streaming-sharded',
        sourceFingerprint: options?.sourceFingerprint, ...globalKeyPlanningField(globalPlan),
        sharedBuffer: sharedBuffer!,
        chunkSize: 50_000,
        ...(visibilityFilter?.disabledTypes ? { disabledTypes: visibilityFilter.disabledTypes } : {}),
        ...(visibilityFilter?.skipTypeGeometry ? { skipTypeGeometry: true } : {}),
        indexIds: indexColumns.ids,
        indexStarts: indexColumns.starts,
        indexLengths: indexColumns.lengths,
        indexClasses: indexColumns.classes, ...(sparse && !sparse.ready ? { emitSparseFacts: true } : {}),
      }, transfers);
    } else {
      prepassWorker.postMessage({
        type: 'prepass-streaming',
        sourceFingerprint: options?.sourceFingerprint, ...globalKeyPlanningField(globalPlan),
        sharedBuffer: sharedBuffer!,
        chunkSize: 50_000,
        ...(sparse && !sparse.ready ? { emitSparseFacts: true } : {}),
        ...(visibilityFilter?.disabledTypes ? { disabledTypes: visibilityFilter.disabledTypes } : {}),
        ...(visibilityFilter?.skipTypeGeometry ? { skipTypeGeometry: true } : {}),
      });
    }
  };
  // Sharded mode DEFERS the pre-pass start until the stitched index is ready
  // (onAllShardsReceived) — racing the serial scan against N shard scans of
  // the same bytes just contends for memory bandwidth and slows BOTH (measured
  // +2.7s on meta for an 883MB model).
  if (!shardActive) {
    startPrepass(false);
  }

  // Drain the event queue until the pre-pass and all process workers complete.
  // The pre-pass `complete` event is captured inside the message handler
  // (we set prepassJobsTotal there) but the worker stays alive briefly
  // while the JS callback returns. Detect end-of-stream by:
  //   a) `prepassJobsTotal > 0` (or zero-jobs file): pre-pass emitted complete
  //   b) all workers reported `complete`
  let prepassCompleteSeen = false;

  while (true) {
    if (aborted) return;
    while (eventQueue.length > 0) {
      yield eventQueue.shift()!;
    }
    if (aborted) return;
    if (workerError) {
      for (const w of workers) {
        terminateWorkerQuietly(w, 'process worker');
      }
      terminateWorkerQuietly(prepassWorker, 'pre-pass worker');
      throw workerError;
    }
    if (prepassError) {
      for (const w of workers) {
        terminateWorkerQuietly(w, 'process worker');
      }
      throw prepassError;
    }

    // Edge case: pre-pass for a file with zero geometry. The Rust side
    // emits `complete { totalJobs: 0 }`; meta never fired so workers
    // never received stream-start. Tear them down explicitly and yield
    // `complete`. Workers were pre-spawned with `init` so they need an
    // explicit terminate to exit.
    if (prepassDone && !streamStartSentToWorkers && prepassJobsTotal === 0) {
      for (const w of workers) {
        terminateWorkerQuietly(w, 'process worker');
      }
      const coordinateInfo = coordinator.getFinalCoordinateInfo();
      yield { type: 'complete', totalMeshes: 0, coordinateInfo, ...omittedTypeRecordsField(omittedTypeRecords), ...globalPlanSkippedField(globalPlanSkipped) };
      return;
    }

    if (
      prepassDone
      && streamStartSentToWorkers
      && workersCompleted >= workers.length
      && eventQueue.length === 0
    ) {
      break;
    }

    await new Promise<void>((resolve) => { resolveWaiting = resolve; });
  }

  sparse?.report(elapsed());
  const coordinateInfo = coordinator.getFinalCoordinateInfo();
  // One aggregate per-load summary (only this scope holds the cross-worker
  // total). Counts include batch-summed upper bounds; see the event-type doc.
  // `diagnostics` is only reassigned inside the message-handler closure; restore
  // its declared union type at this yield via a cast (a bare reference compiled to
  // an unhelpful narrowed type under the generator's control-flow analysis).
  const loadDiagnostics = diagnostics as GeometryDiagnostics | null;
  if (loadDiagnostics && loadDiagnostics.totalCsgFailures > 0) {
    console.warn(
      `[ifc-lite] ${loadDiagnostics.totalCsgFailures} CSG failure(s) across ` +
        `${loadDiagnostics.productsWithFailures} product(s) this load - see ` +
        `diagnostics.failuresByReason; not every reason leaves an opening/void uncut`,
    );
  }
  const skippedReport = skippedHungElements.report();
  yield {
    type: 'complete',
    totalMeshes,
    coordinateInfo,
    ...(loadDiagnostics ? { diagnostics: loadDiagnostics } : {}),
    ...(skippedReport ? { skippedHungElements: skippedReport } : {}),
    ...omittedTypeRecordsField(omittedTypeRecords), ...globalPlanSkippedField(globalPlanSkipped),
  };
  } finally {
    trace.end(poolSpan);
    phaseBoundTimers.clearAll();
    // Re-seat the caller's handle to a frozen snapshot (#4979 review): the
    // live reader closes over `gateTracker`, and transitively this whole
    // generator's scope (including `sharedBuffer`) — the caller may still
    // hold the handle long after this teardown runs.
    freezeStallPhase();
    stopHungJobMonitor();
    hungReadSource = null; aborted = true; // closed: async setup still pending (a File fallback read) stops as on abort
    options?.signal?.removeEventListener('abort', onAbort);
    for (const w of workers) {
      terminateWorkerQuietly(w, 'process worker');
    }
    terminateWorkerQuietly(prepassWorker, 'pre-pass worker');
  }
}
