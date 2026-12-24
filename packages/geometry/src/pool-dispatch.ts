/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateHandler } from './coordinate-handler.js';
import type { ByteStreamingPrePassResult } from './byte-streaming-prepass-result.js';
import type { ProcessParallelOptions } from './geometry-parallel-options.js';
import type { SparsePool } from './geometry-parallel-sparse.js';
import type { WorkerJobLedger } from './hung-job-recovery.js';
import type { StreamingGeometryEvent } from './index.js';
import type { PoolSetupBroadcast } from './prepass-overlap-gate.js';
import type { GateTracker } from './stall-phase.js';
import { createSparseLocalityQueue, type SparseLocalityWorkQueue } from './geometry-parallel-ooc-dispatch.js';
import { readBatchSizingOverride } from './perf-flags.js';
import { planAffinityRouting } from './prepass-routing.js';
import { resolveRtcFrame } from './rtc-frame.js';

export interface PrepassMeta extends Pick<ByteStreamingPrePassResult, 'unitRefused' | 'siteOrigin'> {
  /** Prepass-resolved plane-angle→radians scale; seeds worker batch decoders. */
  planeAngleToRadians?: number;
  unitScale: number;
  rtcOffset: Float64Array;
  needsShift: boolean;
  buildingRotation?: number | null;
}

interface DispatchHost {
  workers: Worker[];
  ledger: WorkerJobLedger;
  hungJobTimeoutMs: number;
  setupLog: PoolSetupBroadcast;
  sparse: SparsePool | null;
  coordinator: CoordinateHandler;
  sharedRtcOffset?: { x: number; y: number; z: number };
  sourceSessionId: string;
  source(): ArrayBufferLike | undefined;
  options?: ProcessParallelOptions;
  eventQueue: StreamingGeometryEvent[];
  wake(): void;
  gateTracker: GateTracker;
  fail(error: Error, preserveFirst: boolean): void;
  terminateWorkerQuietly(worker: Worker, label: string): void;
}

/** One load's dispatch gates and worker-local job routing, including replacement workers. */
export function createPoolDispatch(host: DispatchHost) {
  const { workers, ledger, hungJobTimeoutMs, setupLog, sparse, coordinator, sharedRtcOffset,
    sourceSessionId, options, eventQueue, wake, gateTracker, terminateWorkerQuietly } = host;
  let wasmFrameResolved = false;
  let endSentToWorkers = false;
  /** The meta the workers were started with, as one comparable string; `null` before the first. */
  let startedWith: string | null = null;
  let jobsPosted = false;
  /** Whether the latest meta refuses the length unit; reported once no later meta can change it. */
  let unitRefused = false;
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
  let pendingPrepassColumnsBroadcast: (() => void) | null = null;
  // Small affinity keys reuse worker-local geometry. Hot keys hand off after
  // bounded runs (#8451); missing affinity still uses the existing id routing.
  const keyToWorker = new Map<number, number>();
  const affinityState = { keyUses: new Map<number, number>(), workerJobs: [] as number[] };
  let nextAffinityWorker = 0;

  let sparseWorkQueue: SparseLocalityWorkQueue | null = null;
  const postStreamEndToWorker = (w: Worker) => {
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
      host.fail(new Error(
        `Geometry worker failed: stream-end could not be delivered (${err instanceof Error ? err.message : String(err)})`,
      ), true);
      terminateWorkerQuietly(w, 'process worker');
    }
  };
  const sendStreamEnd = () => {
    if (endSentToWorkers) return;
    if (sparseWorkQueue?.deferStreamEnd()) return;
    endSentToWorkers = true;
    for (const w of workers) postStreamEndToWorker(w);
  };

  /**
   * Start every worker in the pre-pass's frame. A file whose projects use different units sends a second meta once
   * the whole file is read (#14634), before any job: the workers then start again in the corrected frame.
   */
  const sendStreamStartIfReady = (prepassMeta: PrepassMeta) => {
    const meta = [prepassMeta.unitScale, prepassMeta.planeAngleToRadians, ...prepassMeta.rtcOffset, prepassMeta.needsShift,
      prepassMeta.unitRefused, prepassMeta.buildingRotation, ...(prepassMeta.siteOrigin ?? [])].join();
    if (jobsPosted || startedWith === meta) return;
    startedWith = meta;
    unitRefused = prepassMeta.unitRefused === true;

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
    wake();

    const emptyU32 = new Uint32Array(0);
    const emptyU8 = new Uint8Array(0);
    const batchSizing = options?.batchSizing ?? readBatchSizingOverride();
    const frameMeta = prepassMeta;
    setupLog.broadcast((worker) => {
      const buffer = host.source();
      worker.postMessage({
        type: 'stream-start' as const, sourceSessionId,
        ...(buffer ? { sharedBuffer: buffer } : {}),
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

  /** The meta the load works with is final at its first job, or at the end of a pre-pass without jobs. */
  const reportRefusedUnit = () => {
    if (!unitRefused) return;
    unitRefused = false;
    eventQueue.push({ type: 'unitRefused' });
    wake();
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
      if (sparseWorkQueue) {
        sparseWorkQueue.enqueueForWorker(i, sub);
      } else {
        postChunk(i, sub);
      }
    }
  }

  function ensureSparseWorkQueue(): SparseLocalityWorkQueue {
    return (sparseWorkQueue ??= createSparseLocalityQueue(
      workers.length,
      postChunk,
      sendStreamEnd,
      (err) => {
        host.fail(new Error(`Failed to dispatch jobs chunk: ${err instanceof Error ? err.message : String(err)}`), true);
      },
      (workerIndex) => {
        const w = workers[workerIndex];
        if (endSentToWorkers && w) postStreamEndToWorker(w);
      },
    ));
  }

  /** Record a slice in the ledger, then transfer it to worker `i` (#4884). */
  function postChunk(i: number, jobs: Uint32Array, maxBatchJobs?: number): void {
    jobsPosted = true;
    reportRefusedUnit();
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
      // Sparse hybrid routing: non-zero mapped-item affinity keys stay sticky
      // per worker (preserving per-batch instancing), while 0-affinity unique
      // jobs stream through the contiguous file-order locality queue.
      if (sparse && sparse.refused === null && affinity && affinity.length === totalSubJobs) {
        let zeroCount = 0;
        for (let j = 0; j < totalSubJobs; j++) if (affinity[j] === 0) zeroCount++;
        if (zeroCount === totalSubJobs) {
          ensureSparseWorkQueue().enqueue(jobs);
          return;
        }
        if (zeroCount === 0) {
          ensureSparseWorkQueue();
          dispatchByAffinity(jobs, affinity);
          return;
        }
        if (zeroCount > 0) {
          const queue = ensureSparseWorkQueue();
          const mappedCount = totalSubJobs - zeroCount;
          const mappedJobs = new Uint32Array(mappedCount * 3);
          const mappedAffinity = new Uint32Array(mappedCount);
          const localJobs = new Uint32Array(zeroCount * 3);
          for (let j = 0, mj = 0, lj = 0; j < totalSubJobs; j++) {
            const key = affinity[j], src = j * 3;
            if (key !== 0) {
              const dst = mj * 3;
              mappedJobs[dst] = jobs[src]; mappedJobs[dst + 1] = jobs[src + 1]; mappedJobs[dst + 2] = jobs[src + 2];
              mappedAffinity[mj++] = key;
            } else {
              const dst = lj * 3;
              localJobs[dst] = jobs[src]; localJobs[dst + 1] = jobs[src + 1]; localJobs[dst + 2] = jobs[src + 2];
              lj++;
            }
          }
          dispatchByAffinity(mappedJobs, mappedAffinity);
          queue.enqueue(localJobs);
          return;
        }
      }
      // Preferred path: content-affinity routing so each unique geometry is
      // meshed once per model rather than once per worker (#1130 follow-up).
      if (affinity && affinity.length === totalSubJobs) {
        dispatchByAffinity(jobs, affinity);
        return;
      }
      if (sparse && sparse.refused === null) {
        ensureSparseWorkQueue().enqueue(jobs);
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
      host.fail(new Error(`Failed to dispatch jobs chunk: ${err instanceof Error ? err.message : String(err)}`), false);
    }
  }

  function ready(): boolean {
    return startedWith !== null && stylesReceived && entityIndexReceived && sparse?.ready !== false && !setupLog.holding;
  }

  const dispatchJobsChunk = (jobs: Uint32Array, affinity: Uint32Array | null) => {
    if (!ready()) {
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
    if (!ready()) return;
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

  function finish(shardActive: boolean) {
    // Only signal stream-end to workers if they actually got
    // stream-start (which gates on `meta`). Zero-geometry files
    // never trigger meta → workers never start → no stream-end
    // needed. The dedicated zero-jobs branch in the outer loop
    // handles their teardown.
    if (startedWith !== null) {
      reportRefusedUnit();
      if (queuedChunks.length > 0 || (shardActive && !stylesReceived) || sparse?.ready === false) {
        streamEndPendingQueueDrain = true;
      } else {
        sendStreamEnd();
      }
    }
  }

  return {
    start: sendStreamStartIfReady,
    enqueue: dispatchJobsChunk,
    drain: drainQueuedChunksIfReady,
    finish,
    postChunk,
    get started() { return startedWith !== null; },
    get frameResolved() { return wasmFrameResolved; },
    get ended() { return endSentToWorkers; },
    get queued() { return queuedChunks.length; },
    get sparseQueue() { return sparseWorkQueue; },
    deferColumns(post: () => void) { pendingPrepassColumnsBroadcast = post; },
    indexReady() {
      entityIndexReceived = true;
      gateTracker.markEntityIndexReceived();
      drainQueuedChunksIfReady();
    },
    stylesReady() {
      stylesReceived = true;
      gateTracker.markStylesReceived();
      drainQueuedChunksIfReady();
    },
  };
}
