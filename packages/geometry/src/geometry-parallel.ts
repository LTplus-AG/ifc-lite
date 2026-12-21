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
import { postGeometryWorkerInit, acquirePoolWorker, poolWasm, type WorkerWasm } from './geometry-worker-init.js';
import type { CoordinateHandler } from './coordinate-handler.js';
import type { MeshData } from './types.js';
import { processBatchBounds, unpackBatchInstancing, unpackBatchMeshes } from './worker-batch-meshes.js';
import type { StreamingGeometryEvent } from './index.js';
import { mergeGeometryDiagnostics, type GeometryDiagnostics } from './diagnostics.js';
import { omittedTypeRecordsField, parseOmittedTypeRecords } from './omitted-type-records.js';
import { canShareGeometrySource, planLoadWorkerCount } from './worker-count.js';
import { globalInstancingApplies, readOutOfCoreOptOut, readShardScanFlag, readVisibilityFilterOverride } from './perf-flags.js';
import { forwardKeyPlan, globalPlanSkippedField } from './global-instance-plan.js';
import { sparsePoolFor } from './geometry-parallel-sparse.js';
import type { OutOfCoreByteSource } from './out-of-core.js';
import type { SharedSourceBacking } from './blocked-source-types.js';
import { dispatchWorkerShardScans, launchSparsePrepass, readJobRangeFromSource, runWithMaterializedSab, sparseLaunchRestarts } from './geometry-parallel-ooc-dispatch.js';
import { ShardedPrepass, type ShardedPrepassHost } from './sharded-prepass.js';
import { notifyIfWasmAssetUnavailable, notifyIfWorkerScriptUnavailable } from './wasm-asset-error.js';
import { restashWasmPanicLocation } from './wasm-panic-forward.js';
import { PoolSetupBroadcast, holdsPoolUntilPrepassEnds, prepareWholeFileFallback } from './prepass-overlap-gate.js'; // #10264
import { NOOP_LOAD_TRACE, accountWorkerMessages, countCopy, enableWorkerTrace, isTraceSpansMessage } from '@ifc-lite/load-trace';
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
import { createPoolDispatch, type PrepassMeta } from './pool-dispatch.js';
import { createPoolSetup, postStreamingPrepass, entityIndexSetup } from './pool-setup.js';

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
  // The handle must not retain the source, even if startup fails before workers exist.
  const tracker = new GateTracker();
  const handle = options?.stallPhaseHandle;
  if (handle) handle.getStallPhase = tracker.getStallPhase.bind(tracker);
  try {
    yield* runPool(buffer, coordinator, tracker, sharedRtcOffset, existingSab, options);
  } finally {
    if (handle) handle.getStallPhase = frozenStallPhase(tracker.getStallPhase());
  }
}

async function* runPool(
  buffer: Uint8Array, coordinator: CoordinateHandler, gateTracker: GateTracker,
  sharedRtcOffset?: { x: number; y: number; z: number },
  existingSab?: SharedArrayBuffer, options?: ProcessParallelOptions,
): AsyncGenerator<StreamingGeometryEvent> {
  const sourceSessionId = `geometry-source-${++nextSourceSessionId}`;
  const trace = options?.trace ?? NOOP_LOAD_TRACE; let poolSpan = -1, tracedWorkers = 0;
  const fileSource = options?.file && buffer.byteLength === 0 ? options.file : undefined;
  const sourceTotalBytes = fileSource ? fileSource.size : buffer.byteLength;
  coordinator.reset();
  yield { type: 'start', totalEstimate: sourceTotalBytes / 1000 };
  yield { type: 'model-open', modelID: 0 };
  const instancing = options?.enableInstancing !== false;
  const globalPlan = instancing && globalInstancingApplies(sourceTotalBytes, options?.globalInstancing);
  if (instancing && !globalPlan) options?.onGlobalInstancingDecision?.(false);
  if (options?.signal?.aborted) return;
  // Keep an exact snapshot for the pre-pass, process workers and replacement
  // workers. Posting without a transfer list clones it without detaching it.
  const shared = canShareGeometrySource();
  const fileSizeMB = sourceTotalBytes / (1024 * 1024);
  const privatePlan = shared ? undefined : planLoadWorkerCount(fileSizeMB, options?.workerCountOverride);
  if (privatePlan?.count === 0) throw new RangeError('Private pool cannot fit. Use GeometryProcessor for streaming fallback.');
  const snapshot = shared ? undefined : fileSource ? await fileSource.arrayBuffer() : new Uint8Array(buffer).buffer;
  if (options?.signal?.aborted) return;
  const wasmModulePromise = poolWasm(options);

  let sharedBuffer: SharedArrayBuffer | null = null;
  if (shared && !fileSource) {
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

  // Each dedicated worker runs its own WASM instance.
  const acquireWorker = (role: 'geometry' | 'prepass', thread: string): Worker => enableWorkerTrace(
    accountWorkerMessages(acquirePoolWorker(role, options), role), trace, thread);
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

  // Bounded waits for those gates (#4902); cleared in the `finally` below so
  // none outlives this load's teardown — see stall-phase.ts.
  const phaseBoundTimers = new PhaseBoundTimers();

  // Pre-pass worker drives the entire pipeline via streaming events.
  let prepassMeta: PrepassMeta | null = null;
  let prepassJobsTotal = 0;
  let omittedTypeRecords: number | undefined;
  let prepassDone = false;
  let prepassError: Error | null = null;

  // Process-worker pool — spawned UP FRONT so their WASM modules compile
  // in parallel with the pre-pass scan. By the time `meta` arrives the
  // workers are usually hot and the first chunk's processing time is
  // dominated by actual geometry work, not WASM startup.
  let workerError: Error | null = null;
  let workersCompleted = 0;
  let totalMeshes = 0;
  // CSG/opening diagnostics merged across workers for the final load summary.
  let diagnostics: GeometryDiagnostics | null = null;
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
    broadcast: (setup) => broadcastSetup(setup), shareIndex, onReady: () => dispatch.drain(), onDecision: options?.onOutOfCoreDecision,
  }, { mergeLayers: options?.mergeLayers, globalInstancing: globalPlan, outOfCore: shared ? options?.outOfCore ?? (fileSource ? !readOutOfCoreOptOut() : undefined) : false });
  if (!sparse) options?.onOutOfCoreDecision?.(false); // the arm is what ran: a sparse pool reports once its scan decides
  const shardScanEnabled = readShardScanFlag();
  let entityIndexDeliveredEarly = false, sparsePrepassActive = false;
  let pendingBlockedSource: { source: SharedSourceBacking; placementIdentity: string | undefined } | null = null;
  function onSparseFacts(evt: Record<string, unknown>, attachSource = false): void { // drop compressed backing before fallback SAB; deliver only on acceptance
    const unsupported = typeof evt.unsupported === 'string', restartWholeFile = sparsePrepassActive && unsupported; sparsePrepassActive = false;
    if (unsupported) { pendingBlockedSource = null; if (!sharedBuffer) { hungReadSource = null; sparse?.clearSource(); } }
    else if (pendingBlockedSource) { const p = pendingBlockedSource; pendingBlockedSource = null; try { options?.onBlockedSource?.(p.source, p.placementIdentity); } catch (err) { console.warn('[stream][ooc] onBlockedSource callback failed:', err); } if (aborted) return; }
    const finish = () => { if (unsupported && sparse?.ready === false) wholeFileFallback(); sparse?.offerFacts(evt); if (restartWholeFile) startPrepass(false); };
    if (unsupported && !sharedBuffer && fileSource) ensureSharedBuffer(finish, attachSource); else finish();
  }
  const hungSource = (sab: ArrayBufferLike): Pick<OutOfCoreByteSource, 'size' | 'read'> => ({ size: sab.byteLength, read: (offset, length) => new Uint8Array(sab, offset, length) });
  const source = sharedBuffer ?? snapshot;
  let hungReadSource: Pick<OutOfCoreByteSource, 'size' | 'read'> | null = source ? hungSource(source) : null;
  // Forward ref: assigned at the pre-pass dispatch site before any shard result can arrive.
  let startPrepass: (sharded: boolean, indexColumns?: { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array; classes: Uint8Array }) => void = () => {};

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
        shardPrepass.onShardResult(msg, workerIndex);
        return;
      }
      if (msg.type === 'styles-final') {
        // A late reply after the #4902 finalize bound already drained with
        // default colours must not reopen that gate.
        if (shardPrepass.finalizeSettled) return;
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
        shardPrepass.onStyleSlice(msg, workerIndex);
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
        dispatch.sparseQueue?.onSliceDone(workerIndex);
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
          if (!dispatch.frameResolved) {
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

  // Only shared loads need to wait for the sparse arena budget to plan the pool.
  const { cores, ...workerCountResult } = privatePlan ?? planLoadWorkerCount(
    fileSizeMB,
    options?.workerCountOverride,
    sparse !== null,
    sparse ? sparse.budgetBytes / (1024 * 1024) : undefined,
  );
  const workerCount = workerCountResult.count;
  const wholeFileFallback = () => { const plan = planLoadWorkerCount(fileSizeMB, options?.workerCountOverride).count; // the whole-file plan, without outOfCore
    if (prepareWholeFileFallback(workers, setupLog, sourceTotalBytes, plan, (w) => terminateWorkerQuietly(w, 'process worker (whole-file fallback)'))) trace.setAttrs({ workerCount: workers.length }); };

  const workers: Worker[] = [];
  const shardPrepass = new ShardedPrepass({
    workers, sourceSessionId, fileSizeMB, fromFile: Boolean(fileSource),
    trace, gateTracker, phaseBoundTimers,
    elapsed: () => elapsed(),
    onStitched: (stitched, pieces) => onStitched(stitched, pieces),
    poolSpan: () => poolSpan,
    sharedBuffer: () => sharedBuffer,
    meta: () => prepassMeta,
    replaceWorker: replacePreWorkerPhaseWorker,
    noteFailure(reason) {
      diagnostics = mergeGeometryDiagnostics(diagnostics, preWorkerPhaseFailureDiagnostics(reason));
    },
    startSerialPrepass: () => startPrepass(false),
    replayEmptyStyles() {
      (prepassWorker.onmessage as (e: MessageEvent) => void)({ data: emptyStylesPrepassEvent() } as MessageEvent);
    },
  });

  const hungJobTimeoutMs = Math.max(0, options?.hungJobTimeoutMs ?? 0);
  const ledger = new WorkerJobLedger(workerCount, performance.now(), hungJobTimeoutMs > 0);
  const setupLog = new PoolSetupBroadcast(workers, holdsPoolUntilPrepassEnds(sourceTotalBytes, workerCount, sparse !== null));
  const broadcastSetup = (setup: (w: Worker) => void) => setupLog.broadcast(setup); // held until the pre-pass ends on large 1-worker loads (#10264)
  const dispatch = createPoolDispatch({
    workers, ledger, hungJobTimeoutMs, setupLog, sparse, coordinator, sharedRtcOffset,
    sourceSessionId, source: () => sharedBuffer ?? snapshot, options, eventQueue, wake, gateTracker,
    terminateWorkerQuietly,
    fail(error, preserveFirst) {
      if (!preserveFirst || !workerError) workerError = error;
      wake();
    },
  });
  const setup = createPoolSetup({
    dispatch, setupLog, sparse, shared, globalPlan, trace, elapsed: () => elapsed(), shardPrepass, options, shareIndex,
  });

  // Start workers while the shared WASM module is still loading.
  let sharedWasmModule: WorkerWasm | null = null;
  let prepassWorker: Worker;
  const postInitMessages = (worker: Worker) => postGeometryWorkerInit(worker, options, sharedWasmModule);
  const abortInit = () => { for (const w of workers) terminateWorkerQuietly(w, 'process worker (abort)'); };
  let initDone = false;
  options?.signal?.addEventListener('abort', abortInit, { once: true });
  try {
    if (options?.signal?.aborted) return;
    for (let i = 0; i < workerCount; i++) {
      const worker = makeGeometryWorker();
      workers.push(worker);
      installWorkerHandlers(worker, i);
    }
    sharedWasmModule = await new Promise<WorkerWasm | null>((resolve, reject) => {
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
    if (sharedWasmModule && !options?.workerWasm) console.log('[stream] shared wasm module compiled once — workers initSync (no per-worker recompile)');
    setupLog.record(postInitMessages);
    for (const worker of workers) postInitMessages(worker);
    prepassWorker = makePrepassWorker();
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
    if (dispatch.ended) replacement.postMessage({ type: 'stream-end' });
    console.warn(`[stream] worker[${index}] replaced: silent past its #4902 ${reason} bound`);
  }

  // Step-by-step timing so we can tell exactly where time goes.
  const t0 = performance.now();
  const elapsed = () => Math.round(performance.now() - t0);
  trace.setAttrs({ workerCount }); poolSpan = trace.begin('geometry.pool', { workerCount });
  const overrideNote = options?.workerCountOverride != null
    ? ` (override=${options.workerCountOverride}, bound=${workerCountResult.reason})`
    : ` (cores=${cores}, bound=${workerCountResult.reason})`;
  console.log(`[stream] processParallel start, fileSizeMB=${fileSizeMB.toFixed(1)} workerCount=${workerCount}${overrideNote}${setupLog.holding ? ' pool held until pre-pass ends (#10264)' : ''}`);

  const visibilityFilter = options?.visibilityFilter ?? readVisibilityFilterOverride();
  if (visibilityFilter?.disabledTypes?.length || visibilityFilter?.skipTypeGeometry) {
    console.log(`[stream] load-time visibility filter: disabledTypes=[${visibilityFilter.disabledTypes?.join(',') ?? ''}] skipTypeGeometry=${visibilityFilter.skipTypeGeometry === true}`);
  }

  const ensureSharedBuffer = (onReady: (sab: SharedArrayBuffer) => void, updateSparse = true) => {
    runWithMaterializedSab(fileSource, sharedBuffer, (sab) => {
      if (aborted) return;
      const fresh = sharedBuffer !== sab;
      sharedBuffer = sab;
      hungReadSource = hungSource(sab);
      if (fresh) {
        if (updateSparse) sparse?.setSource(sab);
        broadcastSetup((w) => w.postMessage({ type: 'set-source-buffer' as const, sharedBuffer: sab }));
      }
      onReady(sab);
    }, (err) => { if (!aborted) { prepassError = err; prepassDone = true; wake(); } }, (sab) => { if (!aborted) options?.onBlockedSource?.(sab, undefined); }, () => aborted);
  };
  // A sparse launch needs the pool's source and index gates. Otherwise deliver
  // the index early and fan out styles before starting the sharded pre-pass.
  const onStitched: ShardedPrepassHost['onStitched'] = (stitched, pieces) => {
    const ids = stitched.ids, starts = stitched.starts, lengths = stitched.lengths;
    entityIndexDeliveredEarly = true;
    const oversizedIdCount = stitched.oversizedIdCount, malformedRecordCount = stitched.malformedRecordCount;
    if (sparse && !sharedBuffer && stitched.typeIndices && stitched.typeStrings) {
      sparsePrepassActive = true;
      let sourceReady = false, indexReady = false;
      void launchSparsePrepass({
        stitched, filePieces: pieces, fileSize: sourceTotalBytes, sharedBuffer, sparse,
        visibilityFilter, options, prepassWorker, isAborted: () => aborted,
        onPendingBlockedSource: (blocked, placementIdentity) => { pendingBlockedSource = { source: blocked, placementIdentity }; },
        onSourceReady: (source) => { hungReadSource = source; sourceReady = true; },
        onIndexReady: () => { indexReady = true; dispatch.indexReady(); },
      }).catch((err: Error) => { // a refusal the whole-file pre-pass absorbs restarts it; anything else fails as before
        if (aborted) return;
        if (!sparseLaunchRestarts(err, sharedBuffer !== null)) { prepassError = err; prepassDone = true; wake(); return; }
        if (!indexReady) entityIndexDeliveredEarly = false; // the restarted pre-pass delivers the index
        onSparseFacts({ type: 'sparse-facts', unsupported: `sparse pre-pass failed: ${err.message}` }, !sourceReady);
      });
      return;
    }
    setup.deliverEntityIndex(ids, starts, lengths, 'sharded', oversizedIdCount, malformedRecordCount, stitched.typeIndices, stitched.typeStrings);
    if (sparse) return startPrepass(true, { ids, starts, lengths, classes: stitched.classes });
    ensureSharedBuffer((sab) => {
      shardPrepass.fanOutStyleSlices(sab, stitched);
      startPrepass(true, { ids, starts, lengths, classes: stitched.classes });
    }, false);
  };

  // SPIKE: kick off the shard scans on the idle workers NOW (before the pre-pass
  // worker's single scan). Gated: flag on, SAB available, file big enough, ≥2
  // workers. The workers' tail-promise serialiser runs these after their `init`.
  const SHARD_MIN_BYTES = 8 * 1024 * 1024;
  const shardActive = shardScanEnabled // the kill switch holds for File inputs too: they then read one whole-file buffer
    && shared
    && sourceTotalBytes >= SHARD_MIN_BYTES
    && workers.length >= 2;

  // Abort wakes a stalled generator so finally can terminate the pool.
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    pendingBlockedSource = null;
    shardPrepass.abort();
    for (const w of workers) terminateWorkerQuietly(w, 'process worker (abort)');
    terminateWorkerQuietly(prepassWorker, 'pre-pass worker (abort)');
    wake();
  };
  const skippedHungElements = new SkippedHungElementsCollector();
  let stopHungJobMonitor = () => {};
  try {
  if (options?.signal?.aborted) return;
  options?.signal?.addEventListener('abort', onAbort, { once: true });
  if (shardActive) {
    shardPrepass.start(sourceTotalBytes, () =>
      dispatchWorkerShardScans(workers, sourceTotalBytes, fileSource, sharedBuffer, Boolean(sparse), sourceSessionId));
  }
  if (aborted) return;
  let recoveringWorker = -1;
  stopHungJobMonitor = startHungJobMonitor({
    workers, ledger, makeWorker: makeGeometryWorker,
    installHandlers: (w, idx) => { recoveringWorker = idx; dispatch.sparseQueue?.resetWorkerInFlight(idx); installWorkerHandlers(w, idx); },
    replaySetup: (w) => setupLog.replayTo(w),
    postChunk: (idx, sub, maxBatchJobs) => dispatch.sparseQueue ? dispatch.sparseQueue.enqueueReplay(idx, sub, maxBatchJobs) : dispatch.postChunk(idx, sub, maxBatchJobs),
    streamEndSent: () => dispatch.ended && !(recoveringWorker >= 0 && dispatch.sparseQueue?.deferWorkerStreamEnd(recoveringWorker)),
    terminate: terminateWorkerQuietly, source: source ? new Uint8Array(source) : new Uint8Array(0),
    readJobRange: (start, end) => readJobRangeFromSource(hungReadSource, start, end),
    skipped: skippedHungElements,
    isLive: () => !aborted && !workerError && !prepassError,
    onLiveness: () => { dispatch.sparseQueue?.pump(); eventQueue.push({ type: 'progress', phase: 'workers' }); wake(); },
    onFailed: (error) => { workerError ??= error; wake(); },
  }, hungJobTimeoutMs);
  // Use the same binary as the geometry workers. Otherwise the bundled
  // worker initializes lazily from the explicit URL or its default asset.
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
    if (aborted || prepassError) return;
    try { handlePrepass(e); } catch (err) {
      prepassError = err instanceof Error ? err : new Error(String(err));
      wake();
    }
  };
  const handlePrepass = (e: MessageEvent) => {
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
        shardPrepass.maybeDispatchFinalize();
        dispatch.start(prepassMeta);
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
        dispatch.enqueue(jobsArr, affinityArr);
      } else if (evt.type === 'styles') {
        setup.styles(evt);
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
          setup.deliverEntityIndex(ids, starts, lengths, 'prepass',
            (evt.oversizedIdCount as number | undefined) ?? 0,
            evt.malformedRecordCount as number | undefined);
        }
      } else if (evt.type === 'global-key-plan-complete') { // the pre-pass's staged content-key plan finished (profile only)
        trace.milestone('prepass.keyPlan'); console.log(`[stream] global-key-plan-complete @ ${elapsed()}ms (${evt.keys} keys, ${evt.plannedJobs} planned jobs, first wave ${Math.round(Number(evt.firstWaveMs))} ms, all stages ${Math.round(Number(evt.planMs))} ms)`);
      } else if (evt.type === 'sparse-facts') {
        onSparseFacts(evt);
      } else if (evt.type === 'prepass-columns') {
        setup.columns(evt);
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
    setup.finish(shardActive);
    wake();
  };

  startPrepass = (
    sharded: boolean,
    indexColumns?: { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array; classes: Uint8Array },
  ) => {
    if (!sharedBuffer && !snapshot && fileSource) {
      ensureSharedBuffer(() => startPrepass(sharded, indexColumns));
      return;
    }
    postStreamingPrepass({
      prepassWorker, options, shared, sharedBuffer, snapshot, sparse, globalPlan, visibilityFilter,
    }, sharded ? indexColumns : undefined);
  };
  // Sharded mode DEFERS the pre-pass start until the stitched index is ready
  // (onStitched) — racing the serial scan against N shard scans of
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
    if (prepassDone && !dispatch.started && prepassJobsTotal === 0) {
      for (const w of workers) {
        terminateWorkerQuietly(w, 'process worker');
      }
      const coordinateInfo = coordinator.getFinalCoordinateInfo();
      yield { type: 'complete', totalMeshes: 0, coordinateInfo, ...omittedTypeRecordsField(omittedTypeRecords), ...globalPlanSkippedField(setup.globalPlanSkipped) };
      return;
    }

    if (
      prepassDone
      && dispatch.started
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
    ...omittedTypeRecordsField(omittedTypeRecords), ...globalPlanSkippedField(setup.globalPlanSkipped),
  };
  } finally {
    trace.end(poolSpan);
    phaseBoundTimers.clearAll();
    stopHungJobMonitor();
    hungReadSource = null; aborted = true; // closed: async setup still pending (a File fallback read) stops as on abort
    options?.signal?.removeEventListener('abort', onAbort);
    for (const w of workers) {
      terminateWorkerQuietly(w, 'process worker');
    }
    terminateWorkerQuietly(prepassWorker, 'pre-pass worker');
  }
}
