/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `loadFile`'s WASM geometry stream: open it, pull every event under the
 * stall watchdog, accumulate it into a `GeometryStreamState`, and at
 * `complete` hand the load to its streamed finalizer. Moved out of
 * `useIfcLoader.ts` (module-size budget); behaviour is unchanged. A throw
 * reaches the hook's catch, which owns resource retry and the error card.
 */

import { getGeometryStreamWatchdogMs as getGeometryStreamWatchdogMsImpl, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import type { ViewerState } from '@/store';
import { toast } from '../../components/ui/toast.js';
import { memoryAccounting } from '../../lib/perf/memoryAccounting.js';
import { nextFrameOrTimeout } from '../../utils/frameWait.js';
import { reportOmittedTypeRecords, reportRefusedLengthUnit, reportSkippedHungElements, warnGeometryDiagnostics } from '../modelLoadedGeometryProps.js';
import type { LoadTarget } from '../useIfcLoader.js';
import { pullWithStallWatchdog, type createStreamWatchdogState } from './geometryStreamWatchdog.js';
import { createGeometryStreamScope } from './geometryStreamScope.js';
import type { GeometryEventRequest, GeometryKernelLoad } from './geometryEventSource.js';
import type { StreamingFileOocSession } from './streamingFileOoc.js';
import type { GeometryProcessorDisposer } from './geometryHandleDisposal.js';
import type { GeometryStreamState, GeometryStreamStateContext, StreamFacts } from './geometryStreamState.js';

/**
 * Geometry stream watchdog. Delegates to the package-level helper so the
 * formula stays unit-tested in `@ifc-lite/geometry`. The first-batch deadline
 * grows with file size to give the single-threaded WASM pre-pass time to finish
 * on multi-GB files (issue #600). The subsequent-batch deadline is a FIXED
 * grace, deliberately NOT scaled by size: the mid-stream silent window is one
 * bounded `processGeometryBatch` call's wall-time (CSG density), which is
 * uncorrelated with megabytes — the old per-MB ramp killed healthy CSG-dense
 * loads (issue #1097).
 */
function getGeometryStreamWatchdogMs(
  desktopStableWasm: boolean,
  batchCount: number,
  fileSizeMB: number = 0,
): number {
  return getGeometryStreamWatchdogMsImpl({
    desktopStableWasm,
    batchCount,
    fileSizeMB,
  });
}
/**
 * Upper bound on the "let the last batch paint" frame wait at stream complete.
 * Generous on purpose: on a heavy final batch a *visible* tab's next frame can
 * be several hundred ms out, and this budget exists to bound a HIDDEN tab
 * (where no frame ever arrives), not to cut a real frame short. (#2385)
 */
const COMPLETE_FRAME_WAIT_MS = 1000;

/** The stream's result: its accumulated state and the background finalize it started. */
export interface GeometryStreamOutcome {
  state: GeometryStreamState;
  /**
   * The background finalize (cache for primary; align +
   * addModel for federated). Primary leaves it running in the background
   * for a fast first frame; federated MUST await it so the model is
   * registered before loadFile resolves (loadFilesSequentially relies on it).
   */
  finalizePromise: Promise<void> | null;
  /** The parser refused the content (no entity). */
  contentRefused: boolean;
  /** The open stream's close, for the hook's catch; idempotent. */
  closeIterator: (() => Promise<void>) | null;
}

export interface GeometryStreamRun extends GeometryStreamStateContext {
  target: LoadTarget;
  isCurrent(): boolean;
  /** `mine=…, current=…` for the stale-session log lines. */
  describeSession(): string;
  geometryKernel: GeometryKernelLoad;
  /** The stream request, built once admitted; the scope adds its own abort signal. */
  request(): Omit<GeometryEventRequest, 'signal'>;
  loadedBufferByteLength: number;
  parserEntityIndexHandoff: { release(): void };
  oocSession: StreamingFileOocSession;
  geometryHandle: GeometryProcessorDisposer | null;
  dataStorePromise: Promise<unknown>;
  streamWatchdog: ReturnType<typeof createStreamWatchdogState>;
  facts: StreamFacts;
  setGeometryStreamingActive: ViewerState['setGeometryStreamingActive'];
  /** The scope's abort, for the load's canceller. */
  onStreamOpened(abort: () => void): void;
  triggerOocParserFallback(): void;
  /** Starts the streamed finalize once the data model is ready (parses in parallel). */
  finalizeStreamed(outcome: GeometryStreamOutcome): Promise<void>;
}

/** Runs the stream into `outcome` (its state was created before the load's try, as before the move). */
export async function runGeometryStream(run: GeometryStreamRun, outcome: GeometryStreamOutcome): Promise<void> {
  const {
    file, target, fileSizeMB, trace, isStale, isCurrent, describeSession, geometryKernel, request, loadedBufferByteLength,
    parserEntityIndexHandoff, oocSession, dataStorePromise, streamWatchdog, facts, setProgress, setGeometryStreamingActive,
  } = run;
  const { state } = outcome;
  const stream = createGeometryStreamScope(geometryKernel, () => {
    parserEntityIndexHandoff.release();
    if (!outcome.finalizePromise || isStale()) oocSession.cleanup(() => run.geometryHandle?.parseSettled()); // successful finalization still needs the identity
  });
  run.onStreamOpened(stream.abort);
  const closeGeometryIterator = outcome.closeIterator = stream.close;
  const admission = stream.admit(loadedBufferByteLength, isStale);
  if (admission) await admission; // Queue time is outside the geometry stall watchdog.
  const geometryIterator = stream.open(request());

  while (true) {
    const watchdogMs = getGeometryStreamWatchdogMs(
      false,
      state.batchCount,
      fileSizeMB,
    );
    // A slow worker can leave a batch buffered for seconds. Heartbeats
    // restart the watchdog, but must never push back the paint deadline.
    const afterMs = state.pendingMeshes.length ? state.lastRenderTime + state.renderIntervalMs - performance.now() : 0;
    if (state.pendingMeshes.length && afterMs <= 0) state.publishPending();
    const nextResult: IteratorResult<StreamingGeometryEvent> = await pullWithStallWatchdog(
      geometryIterator.next(), watchdogMs, state.lastTotalMeshes, streamWatchdog, undefined,
      state.pendingMeshes.length ? { afterMs, publish: state.publishPending } : undefined,
    );

    if (nextResult.done) {
      await closeGeometryIterator();
      break;
    }

    const event = nextResult.value;
    const eventReceived = performance.now();

    // A primary replacement stales all earlier loads; Cancel stales only
    // its own load. Primary streams must stop before writing meshes into
    // the replacement model. Federated streams must stop before writing
    // shared progress or consuming workers, even though their geometry
    // is not registered until finalize. Closing the iterator releases
    // its WASM reader and is idempotent with the post-loop cleanup.
    if (isStale()) {
      console.warn(`[useIfc] ${target.kind} stream ABORTED: stale session (${describeSession()}) - superseded by a newer load`);
      await closeGeometryIterator();
      // 'complete' never ran, so nothing is chained on dataStorePromise.
      void dataStorePromise.catch(() => {
        // swallow-ok: the orphaned parser worker self-terminates on its own watchdog and may reject; an unhandled rejection must not surface for an aborted load (mirrors the catch path)
      });
      break;
    }

    switch (event.type) {
      case 'start':
        state.estimatedTotal = event.totalEstimate;
        break;
      case 'model-open':
        setProgress({ phase: 'Processing geometry', percent: 50 });
        break;
      case 'progress':
        // Liveness heartbeat from the parallel pipeline. Receiving
        // any event resets the watchdog implicitly because the next
        // loop iteration re-creates the timer; nothing to do here.
        break;
      case 'colorUpdate': {
        state.addColorUpdates(event.updates);
        break;
      }
      case 'rtcOffset': {
        // CoordinateInfo now carries the exact producer frame. Keep the
        // event as the early streaming announcement; do not reconstruct
        // a second, true-only authority here.
        break;
      }
      case 'unitRefused':
        reportRefusedLengthUnit(file.name, toast.error);
        break;
      case 'workerMemory': {
        if (!run.streamingFileOoc) parserEntityIndexHandoff.release(); // File handoff waits for source delivery.
        // Aggregated by memoryAccounting for per-load summaries.
        memoryAccounting.recordWorkerMemory(`geom-${event.workerIndex}`, event.wasmHeapBytes);
        memoryAccounting.addGeometryBytes(event.meshBytes);
        break;
      }
      case 'batch': {
        state.addBatch(event, eventReceived);
        break;
      }
      case 'complete': {
        if (!run.streamingFileOoc) parserEntityIndexHandoff.release();
        const streamCompleteMs = state.streamCompleteMs = trace.milestone('geometry.streamComplete');
        if (target.kind === 'primary') state.publishMeshes(eventReceived, event.coordinateInfo, true);
        const finalCoordinateInfo = state.finalCoordinateInfo = event.coordinateInfo ?? null;

        // Geometry diagnostics (the typed GeometryDiagnostics contract on the
        // streaming `complete` event). Both warnings live in
        // modelLoadedGeometryProps.ts; the full object stays on
        // `event.diagnostics` for any UI/telemetry consumer.
        if (event.diagnostics) {
          const d = event.diagnostics;
          facts.loadDiagnostics = event.diagnostics;
          state.finalCsgFailures = d.totalCsgFailures;
          warnGeometryDiagnostics(file.name, d);
        }
        const skippedHungElements = facts.skippedHungElements = event.skippedHungElements;
        if (skippedHungElements) reportSkippedHungElements(file.name, skippedHungElements, toast.info);
        facts.omittedTypeRecords = event.omittedTypeRecords;
        reportOmittedTypeRecords(file.name, facts.omittedTypeRecords, toast.info);

        if (target.kind === 'primary') state.completePrimarySlot(finalCoordinateInfo);

        setProgress({ phase: 'Finalizing model', percent: 100, indeterminate: true }); // 'Complete' only once metadata is accepted (#12226 review)
        memoryAccounting.endPhase('geometry');
        memoryAccounting.recordPhase({ phase: 'geometry-complete' });
        console.log(memoryAccounting.formatSummary());
        // Let the final geometry batch paint before flipping the streaming
        // flag — but BOUNDED. `requestAnimationFrame` never fires while the
        // tab is hidden, and everything that completes this load sits after
        // this await: `setGeometryStreamingActive(false)`, the whole
        // `finalizePromise` (finalizeModel → spatial index → cache write),
        // `closeGeometryIterator()` (which frees the WASM handles), and
        // `setLoading(false)`. An unbounded wait here therefore left a
        // tabbed-away load permanently unfinalized with its WASM handles
        // pinned, and inflated `total_elapsed_ms` by the entire hidden
        // duration — which is what poisoned the load-time telemetry. (#2385)
        //
        // Primary only: the wait exists so the last streamed batch is on
        // screen before the streaming flag drops, and a federated add
        // never streamed into the active slot — it paints atomically at
        // finalize. Waiting for a frame it does not need is pure latency
        // on the one path that also blocks `loadFilesSequentially`.
        if (target.kind === 'primary') {
          await nextFrameOrTimeout(COMPLETE_FRAME_WAIT_MS);
        }
        if (isCurrent() && target.kind === 'primary') {
          setGeometryStreamingActive(false);
        }
        console.log(`[useIfc] Geometry streaming complete: ${state.batchCount} batches, ${state.lastTotalMeshes} meshes`);
        console.log(`[useIfc] Stream complete for ${file.name}: ${streamCompleteMs.toFixed(0)}ms`);

        run.triggerOocParserFallback();
        // Finalize once the data model is ready (parses in parallel).
        outcome.finalizePromise = run.finalizeStreamed(outcome);
        break;
      }
    }
  }
  await closeGeometryIterator();
}
