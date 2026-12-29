/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Demand-driven locality & sticky-affinity work queue for sparse OOC workers.
 *
 * Small cold first-wave chunks (`<= 1,024` jobs, no explicit `sliceJobs`, and
 * no prior dispatched/pending work) interleave immediately for fast TTFG.
 * Larger chunks, explicit `sliceJobs` chunks, and subsequent chunks split into
 * contiguous file-order slices in the shared work-stealing queue pulled on
 * demand (`<= 2` in flight per worker): each worker
 * keeps tight block-cache & sparse-arena locality without static straggler
 * pile-ups when CSG/B-rep clusters land on one worker. Sticky mapped-item
 * affinity slices enqueue per-worker under the same `<= 2` in-flight bound.
 */

const LOCALITY_FIRST_WAVE_MAX_JOBS = 1024;
const LOCALITY_SLICE_JOBS = 512;
const MAX_IN_FLIGHT_SLICES_PER_WORKER = 2;

export interface SparseLocalityWorkQueue {
  /** Enqueue a chunk of flat `[id, start, end]` jobs (small waves interleave immediately; large chunks queue contiguous slices). */
  enqueue(jobs: Uint32Array, sliceJobs?: number): void;
  /** Enqueue a sticky per-worker affinity slice under the same `<= 2` in-flight backpressure bound. */
  enqueueForWorker(workerIndex: number, jobs: Uint32Array, sliceJobs?: number): void;
  /** Enqueue a hung-worker recovery replay slice (preserving exact slice & `maxBatchJobs` order under the `<= 2` in-flight cap). */
  enqueueReplay(workerIndex: number, jobs: Uint32Array, maxBatchJobs?: number): void;
  /** Defer a replacement worker's `stream-end` when replay slices are still queued for it; returns `true` if deferred. */
  deferWorkerStreamEnd(workerIndex: number): boolean;
  /** Notify that worker `workerIndex` finished a slice and can pull the next locality slice. */
  onSliceDone(workerIndex: number): void;
  /** Reset in-flight tracking when hung-job recovery replaces `workerIndex`. */
  resetWorkerInFlight(workerIndex: number): void;
  /** Record a recovery-replayed slice dispatched directly to `workerIndex`. */
  noteExternalDispatch(workerIndex: number): void;
  /** Refill any idle worker slots (e.g. after hung-job recovery skipped a single-job slice). */
  pump(): void;
  /**
   * Hold `stream-end` while queued slices remain; returns `true` if deferred
   * (in which case `onDrained` fires once the last queued slice is dispatched).
   */
  deferStreamEnd(): boolean;
}

interface QueuedSlice {
  jobs: Uint32Array;
  maxBatchJobs?: number;
}

export function createSparseLocalityQueue(
  workerCount: number,
  postChunkRaw: (workerIndex: number, sub: Uint32Array, maxBatchJobs?: number) => void,
  onDrained: () => void,
  /** Refills run from completion handlers, outside the caller's try/catch. */
  onPostError: (err: unknown) => void = (err) => { throw err; },
  /** Called once a replacement worker's deferred replay slices have all been dispatched. */
  onWorkerReplayDrained?: (workerIndex: number) => void,
): SparseLocalityWorkQueue {
  let hasDispatched = false;
  const postChunk = (w: number, slice: Uint32Array, maxBatchJobs?: number) => {
    hasDispatched = true;
    try { postChunkRaw(w, slice, maxBatchJobs); } catch (err) { onPostError(err); }
  };
  const pending: Uint32Array[] = [];
  let head = 0;
  const nWorkers = Math.max(0, workerCount);
  const workerReplay: QueuedSlice[][] = Array.from({ length: nWorkers }, () => []);
  const workerReplayHead = new Int32Array(nWorkers);
  let workerReplayCount = 0;
  const workerPending: QueuedSlice[][] = Array.from({ length: nWorkers }, () => []);
  const workerHead = new Int32Array(nWorkers);
  let workerPendingCount = 0;
  const workerEndDeferred = new Uint8Array(nWorkers);
  const inFlight = new Int32Array(nWorkers);
  let endDeferred = false;

  const hasPending = () => head < pending.length || workerPendingCount > 0 || workerReplayCount > 0;
  const hasWorkerOwnPending = (w: number) => workerReplayHead[w] < workerReplay[w].length || workerHead[w] < workerPending[w].length;

  const compactShared = () => {
    if (head >= pending.length && pending.length > 0) {
      pending.length = 0;
      head = 0;
    }
  };

  const maybeDrainWorkerEnd = (w: number) => {
    if (workerEndDeferred[w] === 1 && !hasWorkerOwnPending(w) && head >= pending.length) {
      workerEndDeferred[w] = 0;
      onWorkerReplayDrained?.(w);
    }
  };

  const maybeDrainEnd = () => {
    if (endDeferred && !hasPending()) {
      endDeferred = false;
      compactShared();
      onDrained();
    }
  };

  const popNextForWorker = (w: number): QueuedSlice | null => {
    const rq = workerReplay[w];
    if (workerReplayHead[w] < rq.length) {
      const slice = rq[workerReplayHead[w]++];
      workerReplayCount--;
      if (workerReplayHead[w] >= rq.length) { rq.length = 0; workerReplayHead[w] = 0; }
      return slice;
    }
    const q = workerPending[w];
    if (workerHead[w] < q.length) {
      const slice = q[workerHead[w]++];
      workerPendingCount--;
      if (workerHead[w] >= q.length) { q.length = 0; workerHead[w] = 0; }
      return slice;
    }
    if (head < pending.length) return { jobs: pending[head++] };
    return null;
  };

  const pumpWorker = (w: number) => {
    while (inFlight[w] < MAX_IN_FLIGHT_SLICES_PER_WORKER) {
      const slice = popNextForWorker(w);
      if (!slice) break;
      inFlight[w]++;
      postChunk(w, slice.jobs, slice.maxBatchJobs);
    }
    compactShared();
    maybeDrainWorkerEnd(w);
    maybeDrainEnd();
  };

  const pumpAll = () => {
    for (let round = 0; round < MAX_IN_FLIGHT_SLICES_PER_WORKER; round++) {
      let progressed = false;
      for (let w = 0; w < workerCount && hasPending(); w++) {
        if (inFlight[w] < MAX_IN_FLIGHT_SLICES_PER_WORKER) {
          const slice = popNextForWorker(w);
          if (!slice) continue;
          inFlight[w]++;
          postChunk(w, slice.jobs, slice.maxBatchJobs);
          progressed = true;
        }
      }
      if (!progressed) break;
    }
    compactShared();
    for (let w = 0; w < workerCount; w++) maybeDrainWorkerEnd(w);
    maybeDrainEnd();
  };

  return {
    enqueue(jobs, sliceJobs) {
      const totalSubJobs = Math.floor(jobs.length / 3);
      if (workerCount <= 0 || totalSubJobs === 0) return;
      const step = sliceJobs !== undefined && Number.isFinite(sliceJobs) && sliceJobs > 0
        ? Math.max(1, Math.floor(sliceJobs))
        : LOCALITY_SLICE_JOBS;
      if (workerCount === 1) {
        const q = workerPending[0];
        for (let start = 0; start < totalSubJobs; start += step) {
          const end = Math.min(totalSubJobs, start + step);
          q.push({ jobs: start === 0 && end === totalSubJobs ? jobs : jobs.slice(start * 3, end * 3) });
          workerPendingCount++;
        }
        pumpWorker(0);
        return;
      }
      if (sliceJobs === undefined && !hasDispatched && !hasPending() && totalSubJobs <= LOCALITY_FIRST_WAVE_MAX_JOBS) {
        for (let i = 0; i < workerCount; i++) {
          const subJobs = Math.floor((totalSubJobs - i + workerCount - 1) / workerCount);
          if (subJobs === 0) continue;
          const sub = new Uint32Array(subJobs * 3);
          for (let j = 0, src = i * 3; j < subJobs * 3; j += 3, src += workerCount * 3) {
            sub[j] = jobs[src];
            sub[j + 1] = jobs[src + 1];
            sub[j + 2] = jobs[src + 2];
          }
          workerPending[i].push({ jobs: sub });
          workerPendingCount++;
        }
        pumpAll();
        return;
      }
      for (let start = 0; start < totalSubJobs; start += step) {
        const end = Math.min(totalSubJobs, start + step);
        pending.push(jobs.slice(start * 3, end * 3));
      }
      pumpAll();
    },
    enqueueForWorker(workerIndex, jobs, sliceJobs) {
      const totalSubJobs = Math.floor(jobs.length / 3);
      if (workerIndex < 0 || workerIndex >= workerCount || totalSubJobs === 0) return;
      const step = sliceJobs !== undefined && Number.isFinite(sliceJobs) && sliceJobs > 0
        ? Math.max(1, Math.floor(sliceJobs))
        : LOCALITY_SLICE_JOBS;
      const q = workerPending[workerIndex];
      for (let start = 0; start < totalSubJobs; start += step) {
        const end = Math.min(totalSubJobs, start + step);
        q.push({ jobs: start === 0 && end === totalSubJobs ? jobs : jobs.slice(start * 3, end * 3) });
        workerPendingCount++;
      }
      pumpWorker(workerIndex);
    },
    enqueueReplay(workerIndex, jobs, maxBatchJobs) {
      if (workerIndex < 0 || workerIndex >= workerCount || jobs.length < 3) return;
      const rq = workerReplay[workerIndex];
      rq.push({ jobs, maxBatchJobs });
      workerReplayCount++;
      // Only dispatch from workerReplay here so multi-slice recovery plans post
      // in exact order without prematurely pulling older slices from workerPending.
      while (inFlight[workerIndex] < MAX_IN_FLIGHT_SLICES_PER_WORKER && workerReplayHead[workerIndex] < rq.length) {
        const slice = rq[workerReplayHead[workerIndex]++];
        workerReplayCount--;
        if (workerReplayHead[workerIndex] >= rq.length) { rq.length = 0; workerReplayHead[workerIndex] = 0; }
        inFlight[workerIndex]++;
        postChunk(workerIndex, slice.jobs, slice.maxBatchJobs);
      }
      maybeDrainWorkerEnd(workerIndex);
      maybeDrainEnd();
    },
    deferWorkerStreamEnd(workerIndex) {
      if (workerIndex < 0 || workerIndex >= workerCount) return false;
      if (hasWorkerOwnPending(workerIndex) || head < pending.length) {
        workerEndDeferred[workerIndex] = 1;
        return true;
      }
      return false;
    },
    onSliceDone(workerIndex) {
      if (workerIndex < 0 || workerIndex >= inFlight.length) return;
      if (inFlight[workerIndex] > 0) inFlight[workerIndex]--;
      pumpWorker(workerIndex);
    },
    resetWorkerInFlight(workerIndex) {
      if (workerIndex < 0 || workerIndex >= inFlight.length) return;
      inFlight[workerIndex] = 0;
      workerEndDeferred[workerIndex] = 0;
      // Preserve any un-dispatched slices from a prior replay behind the new
      // recovery plan (moving them to the front of workerPending so the new
      // replacement's workerReplay slices still execute first in exact order).
      const rq = workerReplay[workerIndex];
      if (workerReplayHead[workerIndex] < rq.length) {
        const leftover = rq.slice(workerReplayHead[workerIndex]);
        workerReplayCount -= leftover.length;
        rq.length = 0;
        workerReplayHead[workerIndex] = 0;
        const pq = workerPending[workerIndex];
        const remaining = workerHead[workerIndex] < pq.length ? pq.slice(workerHead[workerIndex]) : [];
        workerPending[workerIndex] = [...leftover, ...remaining];
        workerHead[workerIndex] = 0;
        workerPendingCount += leftover.length;
      }
    },
    noteExternalDispatch(workerIndex) {
      if (workerIndex < 0 || workerIndex >= inFlight.length) return;
      hasDispatched = true;
      inFlight[workerIndex]++;
    },
    pump() {
      pumpAll();
    },
    deferStreamEnd() {
      if (hasPending()) {
        endDeferred = true;
        return true;
      }
      return false;
    },
  };
}
