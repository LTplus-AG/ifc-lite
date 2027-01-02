/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isTraceSpansMessage, type LoadTrace } from '@ifc-lite/load-trace';
import type { StreamingGeometryEvent } from './index.js';
import type { SparsePool } from './geometry-parallel-sparse.js';
import type { createPoolDispatch, PrepassMeta } from './pool-dispatch.js';
import type { createPoolSetup } from './pool-setup.js';
import type { ShardedPrepass, ShardedPrepassHost } from './sharded-prepass.js';
import { notifyIfWasmAssetUnavailable, notifyIfWorkerScriptUnavailable } from './wasm-asset-error.js';
import { restashWasmPanicLocation } from './wasm-panic-forward.js';
import type { ProcessParallelOptions } from './geometry-parallel-options.js';
import type { GateTracker } from './stall-phase.js';
import { parseOmittedTypeRecords } from './omitted-type-records.js';
import { forwardKeyPlan } from './global-instance-plan.js';
import { launchSparsePrepass, sparseLaunchRestarts } from './geometry-parallel-ooc-dispatch.js';
import { postStreamingPrepass } from './pool-setup.js';
import { unitRefusal } from './unit-refusal.js';
import { writeGeometryLog } from './stderr-log.js';
import { hasPrepassClass, PREPASS_CLASS_BLOB_TEXTURE } from './prepass-routing.js';
import type { OutOfCoreByteSource } from './out-of-core.js';
import type { SharedSourceBacking } from './blocked-source-types.js';

interface PrepassHost {
  prepassWorker: Worker;
  trace: LoadTrace;
  poolSpan: number;
  elapsed(): number;
  wake(): void;
  eventQueue: StreamingGeometryEvent[];
  sparse: SparsePool | null;
  shardActive: boolean;
  shardPrepass: ShardedPrepass;
  gateTracker: GateTracker;
  dispatch: ReturnType<typeof createPoolDispatch>;
  setup: ReturnType<typeof createPoolSetup>;
  options?: ProcessParallelOptions;
  shared: boolean;
  globalPlan: boolean;
  visibilityFilter?: ProcessParallelOptions['visibilityFilter'];
  sourceTotalBytes: number;
  fileSource?: ProcessParallelOptions['file'];
  snapshot?: ArrayBuffer;
  sharedBuffer(): SharedArrayBuffer | null;
  ensureSharedBuffer(onReady: (sab: SharedArrayBuffer) => void, updateSparse?: boolean): void;
  broadcastSetup(setup: (worker: Worker) => void): void;
  wholeFileFallback(): void;
  setReadSource(source: Pick<OutOfCoreByteSource, 'size' | 'read'> | null): void;
  isAborted(): boolean;
}

/** Own the pre-pass worker protocol through sparse launch, whole-file fallback and completion. */
export function installPoolPrepass(host: PrepassHost) {
  const { prepassWorker, trace, poolSpan, elapsed, wake, eventQueue, sparse, shardActive, shardPrepass,
    gateTracker, dispatch, setup, options, shared, globalPlan, visibilityFilter, sourceTotalBytes,
    fileSource, snapshot, ensureSharedBuffer, broadcastSetup, wholeFileFallback } = host;
  // Pre-pass worker drives the entire pipeline via streaming events.
  let prepassMeta: PrepassMeta | null = null;
  let refusal: ReturnType<typeof unitRefusal>;
  let prepassJobsTotal = 0;
  let omittedTypeRecords: number | undefined;
  let prepassDone = false;
  let prepassError: Error | null = null;
  let prepassCompleteSeen = false;
  let entityIndexDeliveredEarly = false;
  let sparsePrepassActive = false; // hand the sparse pool its facts; a refusal while it ran restarts the whole-file pre-pass
  let pendingBlockedSource: { source: SharedSourceBacking; placementIdentity: string | undefined } | null = null;
  function onSparseFacts(evt: Record<string, unknown>, attachSource = false): void { // drop compressed backing before fallback SAB; deliver only on acceptance
    const unsupported = typeof evt.unsupported === 'string', restartWholeFile = sparsePrepassActive && unsupported; sparsePrepassActive = false;
    if (unsupported) {
      pendingBlockedSource = null;
      if (!host.sharedBuffer()) { host.setReadSource(null); sparse?.clearSource(); }
    } else if (pendingBlockedSource) {
      const p = pendingBlockedSource; pendingBlockedSource = null;
      try { options?.onBlockedSource?.(p.source, p.placementIdentity); } catch (err) { console.warn('[stream][ooc] onBlockedSource callback failed:', err); }
      if (host.isAborted()) return;
    }
    const finish = () => { if (unsupported && sparse?.ready === false) wholeFileFallback(); sparse?.offerFacts(evt); if (restartWholeFile) startPrepass(false); };
    if (unsupported && !host.sharedBuffer() && fileSource) ensureSharedBuffer(finish, attachSource); else finish();
  }
  // A sparse launch needs the pool's source and index gates. Otherwise deliver
  // the index early and fan out styles before starting the sharded pre-pass.
  const onStitched: ShardedPrepassHost['onStitched'] = (stitched, pieces) => {
    if (hasPrepassClass(stitched.classes, PREPASS_CLASS_BLOB_TEXTURE)) setup.noteBlobTexture();
    const ids = stitched.ids, starts = stitched.starts, lengths = stitched.lengths;
    const sharedBuffer = host.sharedBuffer();
    entityIndexDeliveredEarly = true;
    const oversizedIdCount = stitched.oversizedIdCount, malformedRecordCount = stitched.malformedRecordCount;
    if (sparse && !sharedBuffer && stitched.typeIndices && stitched.typeStrings) {
      sparsePrepassActive = true;
      let sourceReady = false, indexReady = false;
      void launchSparsePrepass({
        stitched, filePieces: pieces, fileSize: sourceTotalBytes, sharedBuffer, sparse,
        visibilityFilter, options, prepassWorker, isAborted: host.isAborted,
        onPendingBlockedSource: (blocked, placementIdentity) => { pendingBlockedSource = { source: blocked, placementIdentity }; },
        onSourceReady: (source) => { host.setReadSource(source); sourceReady = true; },
        onIndexReady: () => { indexReady = true; dispatch.indexReady(); },
      }).catch((err: Error) => { // a refusal the whole-file pre-pass absorbs restarts it; anything else fails as before
        if (host.isAborted()) return;
        if (!sparseLaunchRestarts(err, host.sharedBuffer() !== null)) { prepassError = err; prepassDone = true; wake(); return; }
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
  let chunkArrivals = 0;
  let totalDispatchedJobs = 0;
  let firstChunkAt = -1;
  // True once the pre-pass worker delivers ANY message — distinguishes an
  // in-worker failure from the worker SCRIPT failing to load (a stale-deploy
  // 404 is served as text/plain; the browser blocks the worker and fires
  // onerror with an EMPTY message, so the wasm matcher alone never fires).
  let prepassSpoke = false;
  prepassWorker.onmessage = (e: MessageEvent) => {
    if (host.isAborted() || prepassError) return;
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
        refusal = unitRefusal(prepassMeta.unitRefused);
        writeGeometryLog(`[stream] meta @ ${elapsed()}ms unitScale=${prepassMeta.unitScale} rtc=[${(prepassMeta.rtcOffset[0]).toFixed(0)},${(prepassMeta.rtcOffset[1]).toFixed(0)},${(prepassMeta.rtcOffset[2]).toFixed(0)}]`);
        shardPrepass.maybeDispatchFinalize();
        dispatch.start(prepassMeta);
        wake();
      } else if (evt.type === 'jobs') {
        const jobsArr = evt.jobs as Uint32Array;
        const event = refusal?.add(jobsArr);
        if (event) {
          eventQueue.push(event);
          wake();
        }
        // Parallel per-job affinity keys (#1130 follow-up). Absent on older
        // pre-pass builds → dispatcher falls back to interleaving.
        const affinityArr = (evt.affinity as Uint32Array | undefined) ?? null;
        const jobCount = Math.floor(jobsArr.length / 3);
        chunkArrivals++;
        totalDispatchedJobs += jobCount;
        if (firstChunkAt < 0) {
          firstChunkAt = elapsed();
          writeGeometryLog(`[stream] first jobs chunk @ ${firstChunkAt}ms (${jobCount} jobs, affinity=${affinityArr ? 'on' : 'off'})`);
        }
        if (chunkArrivals % 10 === 1 || jobCount < 1000) {
          writeGeometryLog(`[stream] chunk #${chunkArrivals} @ ${elapsed()}ms (+${jobCount} jobs, total ${totalDispatchedJobs})`);
        }
        forwardKeyPlan(broadcastSetup, jobsArr, evt.planIndex); // global instance plan: before the chunk, FIFO
        dispatch.enqueue(jobsArr, affinityArr);
      } else if (evt.type === 'styles') {
        if (evt.hasBlobTexture === true) setup.noteBlobTexture();
        setup.styles(evt);
      } else if (evt.type === 'project-units') {
        const projectUnits = {
          jobIds: evt.jobIds as Uint32Array,
          jobClasses: evt.jobClasses as Uint32Array,
          lengthScales: evt.lengthScales as Float64Array,
          planeAngles: evt.planeAngles as Float64Array,
        };
        refusal = unitRefusal(prepassMeta?.unitRefused, projectUnits);
        broadcastSetup((w) => w.postMessage({ type: 'set-project-units', projectUnits }));
      } else if (evt.type === 'entity-index') {
        if (evt.hasBlobTexture === true) setup.noteBlobTexture();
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
          else writeGeometryLog(`[stream] pre-pass entity-index arrived @ ${elapsed()}ms (already delivered via shards; ignoring)`);
        } else {
          // The engine says whether it dropped a damaged record, not how many.
          // An older engine says nothing, which must not read as a clean scan.
          const damaged = evt.malformedRecordFound;
          setup.deliverEntityIndex(ids, starts, lengths, 'prepass',
            (evt.oversizedIdCount as number | undefined) ?? 0,
            typeof damaged === 'boolean' ? Number(damaged) : undefined);
        }
      } else if (evt.type === 'global-key-plan-complete') { // the pre-pass's staged content-key plan finished (profile only)
        trace.milestone('prepass.keyPlan'); writeGeometryLog(`[stream] global-key-plan-complete @ ${elapsed()}ms (${evt.keys} keys, ${evt.plannedJobs} planned jobs, first wave ${Math.round(Number(evt.firstWaveMs))} ms, all stages ${Math.round(Number(evt.planMs))} ms)`);
      } else if (evt.type === 'sparse-facts') {
        onSparseFacts(evt);
      } else if (evt.type === 'prepass-columns') {
        setup.columns(evt);
      } else if (evt.type === 'complete') {
        prepassJobsTotal = evt.totalJobs as number;
        omittedTypeRecords = parseOmittedTypeRecords(evt.omittedTypeRecords);
        writeGeometryLog(`[stream] prepass complete @ ${elapsed()}ms totalJobs=${prepassJobsTotal} chunks=${chunkArrivals}`);
        trace.milestone('prepass.complete');
        // Unconditionally drive the prepass-complete handler here.
        // The outer loop's `prepassJobsTotal > 0` gate would skip
        // zero-geometry files (no IFC geometry entities), causing
        // the generator to wait forever. Calling here ensures
        // prepassDone flips even when totalJobs === 0.
        if (!prepassCompleteSeen) {
          prepassCompleteSeen = true;
          // Meta describes only the first project. With no jobs, wait for
          // all project units before restoring the whole-file event (#7678).
          if (prepassJobsTotal === 0 && refusal?.wholeFileEvent) eventQueue.push(refusal.wholeFileEvent);
          refusal?.report();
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

  const startPrepass = (
    sharded: boolean,
    indexColumns?: { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array; classes: Uint8Array },
  ) => {
    const sharedBuffer = host.sharedBuffer();
    if (!sharedBuffer && !snapshot && fileSource) {
      ensureSharedBuffer(() => startPrepass(sharded, indexColumns));
      return;
    }
    postStreamingPrepass({
      prepassWorker, options, shared, sharedBuffer, snapshot, sparse, globalPlan, visibilityFilter,
    }, sharded ? indexColumns : undefined);
  };

  return {
    onStitched, startPrepass,
    get meta() { return prepassMeta; },
    get error() { return prepassError; },
    get done() { return prepassDone; },
    get totalJobs() { return prepassJobsTotal; },
    get omittedTypeRecords() { return omittedTypeRecords; },
    dropPendingSource() { pendingBlockedSource = null; },
    fail(error: Error) { prepassError = error; prepassDone = true; wake(); },
  };
}
