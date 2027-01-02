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
import { viteAssetError } from './wasm-shared-module.js';
import { postGeometryWorkerInit, acquirePoolWorker, poolWasm, type WorkerWasm } from './geometry-worker-init.js';
import type { CoordinateHandler } from './coordinate-handler.js';
import type { StreamingGeometryEvent } from './index.js';
import { createPoolOutput } from './pool-output.js';
import { installPoolPrepass } from './pool-prepass.js';
import { canShareGeometrySource, planLoadWorkerCount } from './worker-count.js';
import { globalInstancingApplies, readOutOfCoreOptOut, readShardScanFlag, readVisibilityFilterOverride } from './perf-flags.js';
import { sparsePoolFor } from './geometry-parallel-sparse.js';
import type { OutOfCoreByteSource } from './out-of-core.js';
import { dispatchWorkerShardScans, readJobRangeFromSource, runWithMaterializedSab } from './geometry-parallel-ooc-dispatch.js';
import { ShardedPrepass } from './sharded-prepass.js';
import { PoolSetupBroadcast, holdsPoolUntilPrepassEnds, prepareWholeFileFallback } from './prepass-overlap-gate.js'; // #10264
import { NOOP_LOAD_TRACE, accountWorkerMessages, countCopy, enableWorkerTrace } from '@ifc-lite/load-trace';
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
import { createPoolDispatch } from './pool-dispatch.js';
import { createPoolSetup, entityIndexSetup } from './pool-setup.js';
import { writeGeometryLog } from './stderr-log.js';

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
  } catch (error) {
    throw options?.workerFactory ? error : viteAssetError(error, 'worker');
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

  // Out-of-core ingest (`?perf.ooc`, geometry-parallel-sparse.ts): null on the whole-file path; preamble from the pre-pass.
  const shareIndex = (ids: SharedArrayBuffer, starts: SharedArrayBuffer, lengths: SharedArrayBuffer) => broadcastSetup(entityIndexSetup(() => ({
    ids: new Uint32Array(ids), starts: new Uint32Array(starts), lengths: new Uint32Array(lengths),
  })));
  const sparse = sparsePoolFor(sharedBuffer ?? sourceTotalBytes, {
    broadcast: (setup) => broadcastSetup(setup), shareIndex, onReady: () => dispatch.drain(), onDecision: options?.onOutOfCoreDecision,
  }, { mergeLayers: options?.mergeLayers, globalInstancing: globalPlan, outOfCore: shared ? options?.outOfCore ?? (fileSource ? !readOutOfCoreOptOut() : undefined) : false });
  if (!sparse) options?.onOutOfCoreDecision?.(false); // the arm is what ran: a sparse pool reports once its scan decides
  const shardScanEnabled = readShardScanFlag();
  const hungSource = (sab: ArrayBufferLike): Pick<OutOfCoreByteSource, 'size' | 'read'> => ({ size: sab.byteLength, read: (offset, length) => new Uint8Array(sab, offset, length) });
  const source = sharedBuffer ?? snapshot;
  let hungReadSource: Pick<OutOfCoreByteSource, 'size' | 'read'> | null = source ? hungSource(source) : null;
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
  let prepass: ReturnType<typeof installPoolPrepass>;
  const shardPrepass = new ShardedPrepass({
    workers, sourceSessionId, fileSizeMB, fromFile: Boolean(fileSource),
    trace, gateTracker, phaseBoundTimers,
    elapsed: () => elapsed(),
    onStitched: (stitched, pieces) => prepass.onStitched(stitched, pieces),
    poolSpan: () => poolSpan,
    sharedBuffer: () => sharedBuffer,
    meta: () => prepass?.meta ?? null,
    replaceWorker: replacePreWorkerPhaseWorker,
    noteFailure(reason) {
      output.record(preWorkerPhaseFailureDiagnostics(reason));
    },
    startSerialPrepass: () => prepass.startPrepass(false),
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
    fail: (error, preserveFirst) => output.fail(error, preserveFirst),
  });
  const setup = createPoolSetup({
    dispatch, setupLog, sparse, shared, globalPlan, trace, elapsed: () => elapsed(), shardPrepass, options, shareIndex,
  });

  // Start workers while the shared WASM module is still loading.
  let sharedWasmModule: WorkerWasm | null = null;
  let prepassWorker: Worker;
  const output = createPoolOutput({
    workers, coordinator, ledger, trace, elapsed: () => elapsed(), poolSpan: () => poolSpan,
    prepassWorker: () => prepassWorker, sparse, dispatch, setup, shardPrepass, terminateWorkerQuietly,
  }, eventQueue, wake, () => new Promise<void>((resolve) => { resolveWaiting = resolve; }));
  const { installWorkerHandlers } = output;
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
    if (sharedWasmModule && !options?.workerWasm) writeGeometryLog('[stream] shared wasm module compiled once — workers initSync (no per-worker recompile)');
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
    dispatch.resetWorkerInFlight(index);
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
  writeGeometryLog(`[stream] processParallel start, fileSizeMB=${fileSizeMB.toFixed(1)} workerCount=${workerCount}${overrideNote}${setupLog.holding ? ' pool held until pre-pass ends (#10264)' : ''}`);

  const visibilityFilter = options?.visibilityFilter ?? readVisibilityFilterOverride();
  if (visibilityFilter?.disabledTypes?.length || visibilityFilter?.skipTypeGeometry) {
    writeGeometryLog(`[stream] load-time visibility filter: disabledTypes=[${visibilityFilter.disabledTypes?.join(',') ?? ''}] skipTypeGeometry=${visibilityFilter.skipTypeGeometry === true}`);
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
    }, (err) => { if (!aborted) { prepass.fail(err); } }, (sab) => { if (!aborted) options?.onBlockedSource?.(sab, undefined); }, () => aborted);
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
    prepass?.dropPendingSource();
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
      installHandlers: (w, idx) => { recoveringWorker = idx; dispatch.resetWorkerInFlight(idx); installWorkerHandlers(w, idx); },
      replaySetup: (w) => setupLog.replayTo(w),
      postChunk: (idx, sub, maxBatchJobs) => dispatch.sparseQueue ? dispatch.sparseQueue.enqueueReplay(idx, sub, maxBatchJobs) : dispatch.postChunk(idx, sub, maxBatchJobs),
      streamEndSent: () => dispatch.ended && !(recoveringWorker >= 0 && dispatch.sparseQueue?.deferWorkerStreamEnd(recoveringWorker)),
      terminate: terminateWorkerQuietly, source: source ? new Uint8Array(source) : new Uint8Array(0),
      readJobRange: (start, end) => readJobRangeFromSource(hungReadSource, start, end),
      skipped: skippedHungElements,
      isLive: () => !aborted && !output.error && !prepass?.error,
      onLiveness: () => { dispatch.sparseQueue?.pump(); eventQueue.push({ type: 'progress', phase: 'workers' }); wake(); },
      onFailed: (error) => { output.fail(error, true); },
    }, hungJobTimeoutMs);
    // Use the same binary as the geometry workers. Otherwise the bundled
    // worker initializes lazily from the explicit URL or its default asset.
    if (sharedWasmModule) {
      prepassWorker.postMessage({ type: 'init', wasmModule: sharedWasmModule });
    } else if (options?.wasmUrls?.wasm) {
      prepassWorker.postMessage({ type: 'init', wasmUrl: options.wasmUrls.wasm });
    }
    prepass = installPoolPrepass({
      prepassWorker, trace, poolSpan, elapsed, wake, eventQueue, sparse, shardActive, shardPrepass,
      gateTracker, dispatch, setup, options, shared, globalPlan, visibilityFilter, sourceTotalBytes,
      fileSource, snapshot, ensureSharedBuffer, broadcastSetup, wholeFileFallback,
      sharedBuffer: () => sharedBuffer,
      setReadSource: source => { hungReadSource = source; },
      isAborted: () => aborted,
    });
    if (!shardActive) prepass.startPrepass(false);
    yield* output.drain(prepass, skippedHungElements, () => aborted);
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
