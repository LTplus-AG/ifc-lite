/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isTraceSpansMessage, type LoadTrace } from '@ifc-lite/load-trace';
import type { StreamingGeometryEvent } from './index.js';
import type { SparsePool } from './geometry-parallel-sparse.js';
import type { createPoolDispatch } from './pool-dispatch.js';
import type { createPoolSetup } from './pool-setup.js';
import type { ShardedPrepass } from './sharded-prepass.js';
import { notifyIfWasmAssetUnavailable, notifyIfWorkerScriptUnavailable } from './wasm-asset-error.js';
import { restashWasmPanicLocation } from './wasm-panic-forward.js';
import type { CoordinateHandler } from './coordinate-handler.js';
import type { SkippedHungElementsCollector, WorkerJobLedger } from './hung-job-recovery.js';
import type { installPoolPrepass } from './pool-prepass.js';
import type { MeshData } from './types.js';
import { processBatchBounds, unpackBatchInstancing, unpackBatchMeshes } from './worker-batch-meshes.js';
import { mergeGeometryDiagnostics, type GeometryDiagnostics } from './diagnostics.js';
import { omittedTypeRecordsField } from './omitted-type-records.js';
import { globalPlanSkippedField } from './global-instance-plan.js';

interface OutputHost {
  workers: Worker[];
  coordinator: CoordinateHandler;
  ledger: WorkerJobLedger;
  trace: LoadTrace;
  elapsed(): number;
  poolSpan(): number;
  prepassWorker(): Worker;
  sparse: SparsePool | null;
  dispatch: ReturnType<typeof createPoolDispatch>;
  setup: ReturnType<typeof createPoolSetup>;
  shardPrepass: ShardedPrepass;
  terminateWorkerQuietly(worker: Worker, label: string): void;
}

/** One FIFO shared by all workers. Pending events precede a terminal error or load summary. */
export function createPoolOutput(host: OutputHost, eventQueue: StreamingGeometryEvent[], wake: () => void,
  waitForEvent: () => Promise<void>) {
  const { workers, coordinator, ledger, trace, elapsed, sparse, dispatch, setup, shardPrepass, terminateWorkerQuietly } = host;
  let workerError: Error | null = null;
  let workersCompleted = 0;
  let totalMeshes = 0;
  // CSG/opening diagnostics merged across workers for the final load summary.
  let diagnostics: GeometryDiagnostics | null = null;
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
      if (isTraceSpansMessage(msg)) { trace.merge(msg.payload, host.poolSpan()); return; }
      if (msg.type === 'ready') {
        if (trace.enabled) trace.span('geometry.workerReady', () => {}, { worker: workerIndex }, host.poolSpan());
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
        (host.prepassWorker().onmessage as (e: MessageEvent) => void)({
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
        dispatch.onSliceDone(workerIndex);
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
          // Drawn from the shards alone, never as flat meshes: their extent counts here, and they take the flat meshes' shift.
          if (instanced.fields.instancedShards) coordinator.processInstancedShards(instanced.fields.instancedShards);
          if (instanced.fields.gpuParametricBlobs) coordinator.processGpuParametricBlobs(instanced.fields.gpuParametricBlobs);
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


  async function* drain(prepass: ReturnType<typeof installPoolPrepass>, skippedHungElements: SkippedHungElementsCollector,
    isAborted: () => boolean): AsyncGenerator<StreamingGeometryEvent> {
    const prepassWorker = host.prepassWorker();
    while (true) {
      while (eventQueue.length > 0) {
        // The consumer can abort between pulls, even with more events queued.
        if (isAborted()) return;
        yield eventQueue.shift()!;
      }
      if (isAborted()) return;
      if (workerError) {
        for (const w of workers) {
          terminateWorkerQuietly(w, 'process worker');
        }
        terminateWorkerQuietly(prepassWorker, 'pre-pass worker');
        throw workerError;
      }
      if (prepass.error) {
        for (const w of workers) {
          terminateWorkerQuietly(w, 'process worker');
        }
        throw prepass.error;
      }

      // Edge case: pre-pass for a file with zero geometry. The Rust side
      // emits `complete { totalJobs: 0 }`; meta never fired so workers
      // never received stream-start. Tear them down explicitly and yield
      // `complete`. Workers were pre-spawned with `init` so they need an
      // explicit terminate to exit.
      if (prepass.done && !dispatch.started && prepass.totalJobs === 0) {
        for (const w of workers) {
          terminateWorkerQuietly(w, 'process worker');
        }
        const coordinateInfo = coordinator.getFinalCoordinateInfo();
        yield { type: 'complete', totalMeshes: 0, coordinateInfo, ...omittedTypeRecordsField(prepass.omittedTypeRecords), ...globalPlanSkippedField(setup.globalPlanSkipped) };
        return;
      }

      if (
        prepass.done
        && dispatch.started
        && workersCompleted >= workers.length
        && eventQueue.length === 0
      ) {
        break;
      }

      await waitForEvent();
    }

    sparse?.report(elapsed());
    const coordinateInfo = coordinator.getFinalCoordinateInfo();
    // One aggregate per-load summary (only this scope holds the cross-worker
    // total). Counts include batch-summed upper bounds; see the event-type doc.
    const loadDiagnostics = diagnostics;
    if (loadDiagnostics) {
      if (loadDiagnostics.totalCsgFailures > 0) {
        console.warn(
          `[ifc-lite] ${loadDiagnostics.totalCsgFailures} CSG failure(s) across ` +
            `${loadDiagnostics.productsWithFailures} product(s) this load - see ` +
            `diagnostics.failuresByReason; not every reason leaves an opening/void uncut`,
        );
      }
      if ((loadDiagnostics.totalUnsupportedItems ?? 0) > 0) {
        const summary = (loadDiagnostics.unsupportedItemsByType ?? [])
          .map(({ reason, count }) => `${reason}=${count}`)
          .join(', ');
        console.warn(
          `[ifc-lite] ${loadDiagnostics.totalUnsupportedItems} representation item(s) dropped ` +
            `(unsupported type or failed geometry) this load` +
            `${summary ? `: ${summary}` : ''} - see diagnostics.unsupportedItemsByType`,
        );
      }
      if ((loadDiagnostics.totalBudgetRefusals ?? 0) > 0) {
        console.warn(
          `[ifc-lite] ${loadDiagnostics.totalBudgetRefusals} geometry item(s) refused by safety budget ` +
            `this load - see diagnostics.budgetRefusals`,
        );
      }
    }
    const skippedReport = skippedHungElements.report();
    yield {
      type: 'complete',
      totalMeshes,
      coordinateInfo,
      ...(loadDiagnostics ? { diagnostics: loadDiagnostics } : {}),
      ...(skippedReport ? { skippedHungElements: skippedReport } : {}),
      ...omittedTypeRecordsField(prepass.omittedTypeRecords), ...globalPlanSkippedField(setup.globalPlanSkipped),
    };
  }

  return {
    installWorkerHandlers, drain,
    get error() { return workerError; },
    fail(error: Error, preserveFirst: boolean) {
      if (!preserveFirst || !workerError) workerError = error;
      wake();
    },
    record(value: GeometryDiagnostics) { diagnostics = mergeGeometryDiagnostics(diagnostics, value); },
  };
}
