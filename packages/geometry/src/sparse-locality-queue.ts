/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Demand-driven locality & sticky-affinity work queue for sparse OOC workers.
 *
 * Small first-wave / tail chunks (`<= 1,024` jobs) interleave immediately for
 * fast TTFG and zero tail skew. Larger chunks split into contiguous 512-job
 * file-order slices pulled on demand (`<= 2` in flight per worker): each worker
 * keeps tight block-cache & sparse-arena locality without static straggler
 * pile-ups when CSG/B-rep clusters land on one worker. Sticky mapped-item
 * affinity slices enqueue per-worker under the same `<= 2` in-flight bound.
 */

const LOCALITY_FIRST_WAVE_MAX_JOBS = 1024;
const LOCALITY_SLICE_JOBS = 512;
const MAX_IN_FLIGHT_SLICES_PER_WORKER = 2;

export interface SparseLocalityWorkQueue {
  /** Enqueue a chunk of flat `[id, start, end]` jobs (small waves interleave immediately; large chunks queue contiguous 512-job slices). */
  enqueue(jobs: Uint32Array): void;
  /** Enqueue a sticky per-worker affinity slice under the same `<= 2` in-flight backpressure bound. */
  enqueueForWorker(workerIndex: number, jobs: Uint32Array): void;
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

export function createSparseLocalityQueue(
  workerCount: number,
  postChunkRaw: (workerIndex: number, sub: Uint32Array) => void,
  onDrained: () => void,
  /** Refills run from completion handlers, outside the caller's try/catch. */
  onPostError: (err: unknown) => void = (err) => { throw err; },
): SparseLocalityWorkQueue {
  const postChunk = (w: number, slice: Uint32Array) => {
    try { postChunkRaw(w, slice); } catch (err) { onPostError(err); }
  };
  const pending: Uint32Array[] = [];
  let head = 0;
  const workerPending: Uint32Array[][] = Array.from({ length: Math.max(0, workerCount) }, () => []);
  const workerHead = new Int32Array(Math.max(0, workerCount));
  let workerPendingCount = 0;
  const inFlight = new Int32Array(Math.max(0, workerCount));
  let endDeferred = false;

  const hasPending = () => head < pending.length || workerPendingCount > 0;

  const compactShared = () => {
    if (head >= pending.length && pending.length > 0) {
      pending.length = 0;
      head = 0;
    }
  };

  const maybeDrainEnd = () => {
    if (endDeferred && !hasPending()) {
      endDeferred = false;
      compactShared();
      onDrained();
    }
  };

  const popNextForWorker = (w: number): Uint32Array | null => {
    const q = workerPending[w];
    if (workerHead[w] < q.length) {
      const slice = q[workerHead[w]++];
      workerPendingCount--;
      if (workerHead[w] >= q.length) { q.length = 0; workerHead[w] = 0; }
      return slice;
    }
    if (head < pending.length) return pending[head++];
    return null;
  };

  const pumpWorker = (w: number) => {
    while (inFlight[w] < MAX_IN_FLIGHT_SLICES_PER_WORKER) {
      const slice = popNextForWorker(w);
      if (!slice) break;
      inFlight[w]++;
      postChunk(w, slice);
    }
    compactShared();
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
          postChunk(w, slice);
          progressed = true;
        }
      }
      if (!progressed) break;
    }
    compactShared();
    maybeDrainEnd();
  };

  return {
    enqueue(jobs) {
      const totalSubJobs = Math.floor(jobs.length / 3);
      if (workerCount <= 0 || totalSubJobs === 0) return;
      if (workerCount === 1) {
        const q = workerPending[0];
        for (let start = 0; start < totalSubJobs; start += LOCALITY_SLICE_JOBS) {
          const end = Math.min(totalSubJobs, start + LOCALITY_SLICE_JOBS);
          q.push(start === 0 && end === totalSubJobs ? jobs : jobs.slice(start * 3, end * 3));
          workerPendingCount++;
        }
        pumpWorker(0);
        return;
      }
      if (totalSubJobs <= LOCALITY_FIRST_WAVE_MAX_JOBS) {
        for (let i = 0; i < workerCount; i++) {
          const subJobs = Math.floor((totalSubJobs - i + workerCount - 1) / workerCount);
          if (subJobs === 0) continue;
          const sub = new Uint32Array(subJobs * 3);
          for (let j = 0, src = i * 3; j < subJobs * 3; j += 3, src += workerCount * 3) {
            sub[j] = jobs[src];
            sub[j + 1] = jobs[src + 1];
            sub[j + 2] = jobs[src + 2];
          }
          workerPending[i].push(sub);
          workerPendingCount++;
        }
        pumpAll();
        return;
      }
      for (let start = 0; start < totalSubJobs; start += LOCALITY_SLICE_JOBS) {
        const end = Math.min(totalSubJobs, start + LOCALITY_SLICE_JOBS);
        pending.push(jobs.slice(start * 3, end * 3));
      }
      pumpAll();
    },
    enqueueForWorker(workerIndex, jobs) {
      const totalSubJobs = Math.floor(jobs.length / 3);
      if (workerIndex < 0 || workerIndex >= workerCount || totalSubJobs === 0) return;
      const q = workerPending[workerIndex];
      for (let start = 0; start < totalSubJobs; start += LOCALITY_SLICE_JOBS) {
        const end = Math.min(totalSubJobs, start + LOCALITY_SLICE_JOBS);
        q.push(start === 0 && end === totalSubJobs ? jobs : jobs.slice(start * 3, end * 3));
        workerPendingCount++;
      }
      pumpWorker(workerIndex);
    },
    onSliceDone(workerIndex) {
      if (workerIndex < 0 || workerIndex >= inFlight.length) return;
      if (inFlight[workerIndex] > 0) inFlight[workerIndex]--;
      pumpWorker(workerIndex);
    },
    resetWorkerInFlight(workerIndex) {
      if (workerIndex < 0 || workerIndex >= inFlight.length) return;
      inFlight[workerIndex] = 0;
    },
    noteExternalDispatch(workerIndex) {
      if (workerIndex < 0 || workerIndex >= inFlight.length) return;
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
