/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { byteSourceFromBacking, type BlockedSourceTransfer } from './blocked-source.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { processParallel } from './geometry-parallel.js';
import {
  createSparseLocalityQueue,
  dispatchWorkerShardScans,
  launchSparsePrepass,
  readJobRangeFromSource,
  runWithMaterializedSab,
  unpackShardResultMessage,
} from './geometry-parallel-ooc-dispatch.js';
import { FILE_SHARD_BLOCK_SIZE } from './shard-file-ranges.js';
import { SparsePool } from './geometry-parallel-sparse.js';
import { SkippedHungElementsCollector, startHungJobMonitor, WorkerJobLedger } from './hung-job-recovery.js';

function makeJobs(count: number, idBase = 1): Uint32Array {
  const out = new Uint32Array(count * 3);
  for (let i = 0; i < count; i++) {
    out[i * 3] = idBase + i;
    out[i * 3 + 1] = i * 32;
    out[i * 3 + 2] = i * 32 + 24;
  }
  return out;
}

describe('createSparseLocalityQueue', () => {
  it('interleaves small first-wave chunks immediately across workers', () => {
    const sent: Array<{ worker: number; jobs: number[][] }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      3,
      (worker, sub) => {
        const jobs: number[][] = [];
        for (let i = 0; i < sub.length; i += 3) jobs.push([sub[i], sub[i + 1], sub[i + 2]]);
        sent.push({ worker, jobs });
      },
      () => { drained++; },
    );

    queue.enqueue(makeJobs(7, 10));
    // Whole [id, start, end] triples: a loop that wrote a start into an end slot would keep the ids right.
    const job = (id: number) => [id, (id - 10) * 32, (id - 10) * 32 + 24];
    expect(sent).toEqual([
      { worker: 0, jobs: [job(10), job(13), job(16)] },
      { worker: 1, jobs: [job(11), job(14)] },
      { worker: 2, jobs: [job(12), job(15)] },
    ]);
    expect(queue.deferStreamEnd()).toBe(false);
    expect(drained).toBe(0);
  });

  it('dispatches contiguous 512-job slices on demand (<=2 in flight per worker) and holds stream-end until drained', () => {
    const sent: Array<{ worker: number; firstId: number; count: number }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => {
        sent.push({ worker, firstId: sub[0], count: sub.length / 3 });
        // Every row is the slice's next job (no duplicate or missing row) with its own offsets, refills included.
        for (let i = 0; i < sub.length; i += 3) {
          const id = sub[0] + i / 3;
          if (sub[i] !== id || sub[i + 1] !== (id - 1) * 32 || sub[i + 2] !== (id - 1) * 32 + 24) badTriples.push(id);
        }
      },
      () => { drained++; },
    );
    const badTriples: number[] = [];

    // 2,600 jobs -> 6 contiguous slices: 512, 512, 512, 512, 512, 40.
    // With 2 workers and max 2 in flight per worker, first 4 slices go out immediately.
    queue.enqueue(makeJobs(2600, 1));
    expect(sent).toEqual([
      { worker: 0, firstId: 1, count: 512 },
      { worker: 1, firstId: 513, count: 512 },
      { worker: 0, firstId: 1025, count: 512 },
      { worker: 1, firstId: 1537, count: 512 },
    ]);

    expect(queue.deferStreamEnd()).toBe(true);
    expect(drained).toBe(0);

    // Completing one slice on worker 0 pulls slice 5.
    queue.onSliceDone(0);
    expect(sent.at(-1)).toEqual({ worker: 0, firstId: 2049, count: 512 });
    expect(drained).toBe(0);

    // Completing one slice on worker 1 pulls slice 6 (last) and fires onDrained once.
    queue.onSliceDone(1);
    expect(sent.at(-1)).toEqual({ worker: 1, firstId: 2561, count: 40 });
    expect(drained).toBe(1);

    // Subsequent completions do not double-fire onDrained.
    queue.onSliceDone(0);
    queue.onSliceDone(1);
    expect(drained).toBe(1);
    expect(badTriples).toEqual([]);
  });

  it('recovers without stalling when hung-job replacement skips a slice and replays 0 slices', () => {
    const sent: Array<{ worker: number; firstId: number; count: number }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => {
        sent.push({ worker, firstId: sub[0], count: sub.length / 3 });
      },
      () => { drained++; },
    );

    // 2,560 jobs = 5 slices; 4 dispatched immediately, 1 remains pending.
    queue.enqueue(makeJobs(2560, 1));
    expect(sent).toHaveLength(4);
    expect(queue.deferStreamEnd()).toBe(true);

    // Simulate hung worker 0 replaced and its single-job slice skipped (0 slices replayed).
    queue.resetWorkerInFlight(0);
    queue.pump();

    expect(sent).toHaveLength(5);
    expect(sent[4]).toEqual({ worker: 0, firstId: 2049, count: 512 });
    expect(drained).toBe(1);
  });

  it('respects noteExternalDispatch when hung-job recovery replays slices onto a replacement worker', () => {
    const sent: Array<{ worker: number; firstId: number }> = [];
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => { sent.push({ worker, firstId: sub[0] }); },
      () => {},
    );

    queue.enqueue(makeJobs(2560, 1));
    expect(sent).toHaveLength(4);

    // Worker 0 replaced and replayed 2 slices externally -> worker 0 is already at cap (2).
    queue.resetWorkerInFlight(0);
    queue.noteExternalDispatch(0);
    queue.noteExternalDispatch(0);
    queue.pump();
    expect(sent).toHaveLength(4);

    // Once one replayed slice finishes, the 5th pending slice dispatches to worker 0.
    queue.onSliceDone(0);
    expect(sent).toHaveLength(5);
    expect(sent[4]).toEqual({ worker: 0, firstId: 2049 });
  });

  it('routes a refill post failure to onPostError instead of throwing out of onSliceDone', () => {
    let posts = 0;
    const errors: unknown[] = [];
    const queue = createSparseLocalityQueue(
      2,
      () => { if (++posts > 4) throw new Error('worker gone'); },
      () => {},
      (err) => { errors.push(err); },
    );

    queue.enqueue(makeJobs(2560, 1));
    expect(posts).toBe(4);
    expect(() => queue.onSliceDone(0)).not.toThrow();
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('worker gone');
  });

  it('routes <=1024-job chunks into shared work-stealing slices when sliceJobs is provided', () => {
    const sent: Array<{ worker: number; firstId: number; count: number }> = [];
    const delivered: number[] = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => {
        sent.push({ worker, firstId: sub[0], count: sub.length / 3 });
        for (let i = 0; i < sub.length; i += 3) delivered.push(sub[i]);
      },
      () => { drained++; },
    );

    // 800 <= 1024 jobs with explicit sliceJobs=128 -> 7 shared slices (6x128 + 32), not pinned into workerPending[i].
    queue.enqueue(makeJobs(800, 1), 128);
    expect(sent).toEqual([
      { worker: 0, firstId: 1, count: 128 },
      { worker: 1, firstId: 129, count: 128 },
      { worker: 0, firstId: 257, count: 128 },
      { worker: 1, firstId: 385, count: 128 },
    ]);
    expect(queue.deferStreamEnd()).toBe(true);
    expect(drained).toBe(0);

    // Worker 0 stays stalled; worker 1 steals all 3 remaining slices from shared pending.
    queue.onSliceDone(1);
    expect(sent.at(-1)).toEqual({ worker: 1, firstId: 513, count: 128 });
    queue.onSliceDone(1);
    expect(sent.at(-1)).toEqual({ worker: 1, firstId: 641, count: 128 });
    expect(drained).toBe(0);
    queue.onSliceDone(1);
    expect(sent.at(-1)).toEqual({ worker: 1, firstId: 769, count: 32 });
    expect(drained).toBe(1);

    const w0Count = sent.filter((s) => s.worker === 0).reduce((sum, s) => sum + s.count, 0);
    const w1Count = sent.filter((s) => s.worker === 1).reduce((sum, s) => sum + s.count, 0);
    expect(w0Count).toBe(256);
    expect(w1Count).toBe(544);
    expect(delivered).toHaveLength(800);
    expect(new Set(delivered).size).toBe(800);
  });

  it('routes <=1024-job chunks into shared pending slices when the queue already has dispatched or pending work', () => {
    const sent: Array<{ worker: number; firstId: number; count: number }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => {
        sent.push({ worker, firstId: sub[0], count: sub.length / 3 });
      },
      () => { drained++; },
    );

    // Saturate worker 0 with 1,200 sticky jobs (2 in flight, 1 queued in workerPending[0]).
    queue.enqueueForWorker(0, makeJobs(1200, 1));
    expect(sent).toEqual([
      { worker: 0, firstId: 1, count: 512 },
      { worker: 0, firstId: 513, count: 512 },
    ]);

    // Enqueue 600 (<= 1024) unique jobs without sliceJobs: idle worker 1 pulls both shared slices immediately.
    queue.enqueue(makeJobs(600, 2001));
    expect(sent).toEqual([
      { worker: 0, firstId: 1, count: 512 },
      { worker: 0, firstId: 513, count: 512 },
      { worker: 1, firstId: 2001, count: 512 },
      { worker: 1, firstId: 2513, count: 88 },
    ]);
    expect(queue.deferStreamEnd()).toBe(true);
    expect(drained).toBe(0);

    // Worker 0 drains only its own sticky tail; no >=2001 unique jobs were pinned to worker 0.
    queue.onSliceDone(0);
    expect(sent.at(-1)).toEqual({ worker: 0, firstId: 1025, count: 176 });
    expect(sent.some((s) => s.worker === 0 && s.firstId >= 2001)).toBe(false);
    expect(drained).toBe(1);
  });
});

describe('unpackShardResultMessage and runWithMaterializedSab', () => {
  it('unpacks refused window, SAB shard, and compressed File shard messages', () => {
    expect(unpackShardResultMessage({ windowRefused: true })).toEqual({ columns: null, blockPiece: null });

    const sabMsg = {
      ids: Uint32Array.of(1, 2),
      starts: Uint32Array.of(0, 20),
      lengths: Uint32Array.of(18, 22),
      classes: Uint8Array.of(1, 4),
      handoff: 42,
      typeIndices: Uint16Array.of(0, 1),
      typeStrings: ['IFCPROJECT', 'IFCSTYLEDITEM'],
    };
    const sabOut = unpackShardResultMessage(sabMsg);
    expect(sabOut.blockPiece).toBeNull();
    expect(sabOut.columns?.ids).toEqual(Uint32Array.of(1, 2));
    expect(sabOut.columns?.typeStrings).toEqual(['IFCPROJECT', 'IFCSTYLEDITEM']);

    const fileOut = unpackShardResultMessage({
      ...sabMsg,
      compressedBlocks: Uint8Array.of(9, 8, 7),
      blockSizes: Uint32Array.of(3),
      storedMask: Uint8Array.of(1),
      sha256ChunkHexes: ['abc'],
    });
    expect(fileOut.blockPiece).toEqual({
      compressedBlocks: Uint8Array.of(9, 8, 7),
      blockSizes: Uint32Array.of(3),
      storedMask: Uint8Array.of(1),
      sha256ChunkHexes: ['abc'],
    });
  });

  it('runWithMaterializedSab uses an existing SAB synchronously and materialises a File asynchronously', async () => {
    const existing = new SharedArrayBuffer(4);
    let gotSync: SharedArrayBuffer | null = null;
    const materialized: SharedArrayBuffer[] = [];
    runWithMaterializedSab(undefined, existing, (sab) => { gotSync = sab; }, (e) => { throw e; }, (sab) => materialized.push(sab));
    expect(gotSync).toBe(existing);
    expect(materialized).toEqual([]); // an existing SAB is not a new source for the host

    const payload = new Uint8Array([10, 20, 30, 40]);
    const file = new File([payload], 'model.ifc');
    const gotAsync = await new Promise<SharedArrayBuffer>((resolve, reject) => {
      runWithMaterializedSab(file, null, resolve, reject, (sab) => materialized.push(sab));
    });
    expect(new Uint8Array(gotAsync)).toEqual(payload);
    expect(materialized).toEqual([gotAsync]); // the host gets the SAB it can parse instead of reading the file again

    // An onSab throw (e.g. a set-source-buffer post) reaches onError instead of an unhandled rejection.
    const thrown = await new Promise<Error>((resolve) => {
      runWithMaterializedSab(file, null, () => { throw new Error('post failed'); }, resolve);
    });
    expect(thrown.message).toBe('post failed');

    // A cancelled load stops before reading and calls neither callback.
    const slice = vi.spyOn(file, 'slice');
    const calls: string[] = [];
    runWithMaterializedSab(file, null, () => calls.push('sab'), () => calls.push('error'), undefined, () => true);
    await new Promise((r) => setTimeout(r, 0));
    expect(slice).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    slice.mockRestore();
  });

  it('runWithMaterializedSab calls nothing further once the load is cancelled mid-read or by onMaterialized', async () => {
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'model.ifc');
    // A read that rejects after cancellation does not reach onError.
    let cancelled = false;
    const failing = new File([new Uint8Array(4)], 'gone.ifc');
    vi.spyOn(failing, 'slice').mockImplementation(() => {
      cancelled = true;
      return { arrayBuffer: () => Promise.reject(new Error('NotReadableError')) } as unknown as Blob;
    });
    const calls: string[] = [];
    runWithMaterializedSab(failing, null, () => calls.push('sab'), () => calls.push('error'), () => calls.push('materialized'), () => cancelled);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([]);

    // onMaterialized cancelling the load stops onSab.
    let stop = false;
    const seen: string[] = [];
    runWithMaterializedSab(file, null, () => seen.push('sab'), () => seen.push('error'), () => { seen.push('materialized'); stop = true; }, () => stop);
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(['materialized']);
  });

  it('dispatchWorkerShardScans returns actual shard count when fileRanges has fewer shards than workers', () => {
    const posted: Array<{ worker: number; msg: Record<string, unknown> }> = [];
    const workers = [0, 1, 2, 3].map((i) => ({
      postMessage: (msg: Record<string, unknown>) => { posted.push({ worker: i, msg }); },
    }) as unknown as Worker);
    // 2 MiB with 4 workers -> alignFileShardRanges yields 2 ranges (min 1 MiB per shard).
    const file = new File([new Uint8Array(2 * 1024 * 1024)], 'small.ifc');
    const dispatched = dispatchWorkerShardScans(workers, file.size, file, null, true, 'sess-1');
    expect(dispatched).toBe(2);
    expect(posted).toHaveLength(2);
    expect(posted.map((p) => p.worker)).toEqual([0, 1]);
  });

  it('launchSparsePrepass stops without callbacks or worker messages when aborted during block assembly', async () => {
    let abortChecks = 0;
    const onBlockedSource = vi.fn();
    const onEntityIndex = vi.fn();
    const onIndexReady = vi.fn();
    const onSourceReady = vi.fn();
    const postMessage = vi.fn();
    const prepassWorker = { postMessage } as unknown as Worker;
    const sparse = new SparsePool(null, {
      broadcast: () => {},
      shareIndex: () => {},
      onReady: () => {},
    }, 64 * 1024 * 1024, 16);

    const payload = new Uint8Array([65, 66, 67, 68]);
    // Pass the post-dynamic-import check (call 1) and trip abort during assembleBlockedSource (call 2).
    await launchSparsePrepass({
      stitched: {
        ids: Uint32Array.of(1),
        starts: Uint32Array.of(0),
        lengths: Uint32Array.of(4),
        classes: Uint8Array.of(2),
        typeIndices: Uint16Array.of(0),
        typeStrings: ['IFCPROJECT'],
        oversizedIdCount: 0,
        malformedRecordCount: 0,
      },
      filePieces: [{
        compressedBlocks: payload,
        blockSizes: Uint32Array.of(4),
        storedMask: Uint8Array.of(1),
        sha256ChunkHexes: ['00'],
      }],
      fileSize: 4,
      sharedBuffer: null,
      sparse,
      options: { onBlockedSource, onEntityIndex },
      prepassWorker,
      onSourceReady,
      onIndexReady,
      isAborted: () => ++abortChecks >= 2,
    });

    expect(abortChecks).toBe(2);
    expect(onSourceReady).not.toHaveBeenCalled();
    expect(onBlockedSource).not.toHaveBeenCalled();
    expect(onEntityIndex).not.toHaveBeenCalled();
    expect(onIndexReady).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('launchSparsePrepass stops before the index callbacks when onBlockedSource aborts the load', async () => {
    let aborted = false;
    const onBlockedSource = vi.fn(() => { aborted = true; });
    const onEntityIndex = vi.fn();
    const onIndexReady = vi.fn();
    const postMessage = vi.fn();
    const sparse = new SparsePool(null, { broadcast: () => {}, shareIndex: () => {}, onReady: () => {} }, 64 * 1024 * 1024, 16);
    await launchSparsePrepass({
      stitched: {
        ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(4), classes: Uint8Array.of(2),
        typeIndices: Uint16Array.of(0), typeStrings: ['IFCPROJECT'], oversizedIdCount: 0, malformedRecordCount: 0,
      },
      filePieces: [{ compressedBlocks: new Uint8Array([65, 66, 67, 68]), blockSizes: Uint32Array.of(4), storedMask: Uint8Array.of(1), sha256ChunkHexes: ['00'] }],
      fileSize: 4, sharedBuffer: null, sparse, options: { onBlockedSource, onEntityIndex },
      prepassWorker: { postMessage } as unknown as Worker, onSourceReady: () => {}, onIndexReady, isAborted: () => aborted,
    });
    expect(onBlockedSource).toHaveBeenCalledTimes(1);
    expect(onEntityIndex).not.toHaveBeenCalled();
    expect(onIndexReady).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('a refused SparsePool releases its source backing once it decides on the whole-file path', () => {
    const shareIndex = vi.fn();
    const onDecision = vi.fn();
    const backing = new SharedArrayBuffer(16);
    const sparse = new SparsePool(backing, { broadcast: () => {}, shareIndex, onReady: () => {}, onDecision }, 64 * 1024 * 1024);
    const column = () => new SharedArrayBuffer(4);
    sparse.offerIndex(column(), column(), column());
    sparse.offerFacts({ type: 'sparse-facts', unsupported: 'test refusal' });
    expect(onDecision).toHaveBeenCalledWith(false);
    expect(shareIndex).toHaveBeenCalledTimes(1);
    expect((sparse as unknown as { source: unknown }).source).toBeNull();
  });

  it('launchSparsePrepass preserves duplicate stitched rows in onEntityIndex while giving SparsePool the sorted deduplicated index', async () => {
    const sharedBuffer = new SharedArrayBuffer(128);
    const sharedIndexes: Array<{ ids: number[]; starts: number[] }> = [];
    const sparse = new SparsePool(sharedBuffer, {
      broadcast: () => {},
      shareIndex: (idsSab, startsSab) => {
        sharedIndexes.push({ ids: Array.from(new Uint32Array(idsSab)), starts: Array.from(new Uint32Array(startsSab)) });
      },
      onReady: () => {},
    }, 64 * 1024 * 1024, 16);

    const onEntityIndex = vi.fn();
    const postMessage = vi.fn();
    await launchSparsePrepass({
      stitched: {
        ids: Uint32Array.of(5, 2, 5),
        starts: Uint32Array.of(0, 20, 40),
        lengths: Uint32Array.of(10, 12, 14),
        classes: Uint8Array.of(0, 2, 0),
        typeIndices: Uint16Array.of(0, 1, 2),
        typeStrings: ['IFCWALL', 'IFCPROJECT', 'IFCSLAB'],
        oversizedIdCount: 0,
        malformedRecordCount: 0,
      },
      filePieces: null,
      fileSize: 128,
      sharedBuffer,
      sparse,
      options: { onEntityIndex },
      prepassWorker: { postMessage } as unknown as Worker,
      onIndexReady: () => {},
    });

    expect(onEntityIndex).toHaveBeenCalledTimes(1);
    const [deliveredIds, deliveredStarts, deliveredLengths, , , deliveredTypeIndices] = onEntityIndex.mock.calls[0];
    expect(Array.from(deliveredIds as Uint32Array)).toEqual([5, 2, 5]);
    expect(Array.from(deliveredStarts as Uint32Array)).toEqual([0, 20, 40]);
    expect(Array.from(deliveredLengths as Uint32Array)).toEqual([10, 12, 14]);
    expect(Array.from(deliveredTypeIndices as Uint16Array)).toEqual([0, 1, 2]);

    // Pre-pass worker still gets both sorted (deduped) and full file-order columns, and SparsePool gets sorted deduped.
    const posted = postMessage.mock.calls[0][0] as { sortedIds: Uint32Array; sortedStarts: Uint32Array; totalRecords: number };
    expect(Array.from(posted.sortedIds)).toEqual([2, 5]);
    expect(Array.from(posted.sortedStarts)).toEqual([20, 40]);
    expect(posted.totalRecords).toBe(3);

    // When Stage 1 refuses due to duplicates, SparsePool falls back sharing the sorted deduped SAB index.
    sparse.offerFacts({ unsupported: 'duplicate expressIds', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) });
    expect(sharedIndexes).toEqual([{ ids: [2, 5], starts: [20, 40] }]);

    // Once sparse.ready is settled, a later offerSortedIndex (e.g. from restarted whole-file prepass) is a no-op with zero SAB copy.
    const offerIndexSpy = vi.spyOn(sparse, 'offerIndex');
    sparse.offerSortedIndex(Uint32Array.of(2, 5), Uint32Array.of(20, 40), Uint32Array.of(12, 14));
    expect(offerIndexSpy).not.toHaveBeenCalled();
  });
});

describe('processParallel file-backed OOC fallback ordering and hung-job range reads', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as { __IFC_LITE_OOC_STATS__?: unknown }).__IFC_LITE_OOC_STATS__;
  });

  it('restarts canonical whole-file prepass on fail-closed sparse-facts.unsupported fallback and preserves strict FIFO worker setup order (file-backed)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    type Msg = { type: string; [k: string]: unknown };
    // `trim`: no worker override on an 8-core, 8 GB host plans 6 out-of-core workers, but 3 whole-file ones.
    const runFallbackCase = async (mode: 'file' | 'sab', trim = false) => {
      const pool = trim ? 6 : 2, kept = trim ? 3 : 2;
      if (trim) vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
      const created: Array<{ received: Msg[]; onmessage: ((e: { data: unknown }) => void) | null; terminate: ReturnType<typeof vi.fn> }> = [];
      const bytes = new Uint8Array(10 * 1024 * 1024);
      const sentinels: Array<[number, number]> = [[0, 0x23], [5 * 1024 * 1024 + 7, 0x7f], [bytes.length - 1, 0x55]];
      for (const [at, value] of sentinels) bytes[at] = value; // a zero-filled stand-in for the source must fail below
      const file = mode === 'file' ? new File([bytes], 'unsupported.ifc') : undefined;
      const decisions: boolean[] = [];
      const onEntityIndex = vi.fn();
      const onBlockedSource = vi.fn();
      const offerSortedIndexSpy = vi.spyOn(SparsePool.prototype, 'offerSortedIndex');

      vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
        const worker = {
          onmessage: null as ((e: { data: unknown }) => void) | null,
          onerror: null as ((e: unknown) => void) | null,
          terminate: vi.fn(),
          received: [] as Msg[],
          postMessage(message: Msg) {
            worker.received.push(message);
            const reply = (data: unknown) => worker.onmessage?.({ data });
            const emit = (event: Record<string, unknown>) => reply({ type: 'prepass-stream', event });
            if (message.type === 'scan-file-shard' || message.type === 'scan-shard') {
              const first = message.shardIndex === 0;
              const rangeStart = message.rangeStart as number;
              const rangeEnd = message.rangeEnd as number;
              const blocksInShard = Math.ceil((rangeEnd - rangeStart) / FILE_SHARD_BLOCK_SIZE);
              queueMicrotask(() => reply({
                type: 'shard-result',
                shardIndex: message.shardIndex,
                ids: Uint32Array.from([first ? 2 : 1]),
                starts: Uint32Array.from([rangeStart]),
                lengths: Uint32Array.from([4]),
                classes: Uint8Array.from([2]),
                handoff: first ? rangeEnd : -1,
                typeIndices: Uint16Array.from([0]),
                typeStrings: ['IFCPROJECT'],
                ...(mode === 'file' ? {
                  compressedBlocks: new Uint8Array(blocksInShard),
                  blockSizes: new Uint32Array(blocksInShard).fill(1),
                  storedMask: new Uint8Array(blocksInShard).fill(2),
                  sha256ChunkHexes: ['aa'],
                } : {}),
              }));
            } else if (message.type === 'prepass-streaming-sparse') {
              queueMicrotask(() => {
                emit({
                  type: 'sparse-facts',
                  unsupported: 'placement-bounds RTC fallback requires whole-file scan',
                  preamble: new Uint8Array(0),
                  inverseTargets: new Uint32Array(0),
                  inverseReferrers: new Uint32Array(0),
                });
              });
            } else if (message.type === 'prepass-streaming') {
              queueMicrotask(() => {
                emit({ type: 'meta', unitScale: 0.001, rtcOffset: new Float64Array([500000, 600000, 0]), needsShift: true });
                emit({ type: 'entity-index', ids: Uint32Array.of(1, 2), starts: Uint32Array.of(5 * 1024 * 1024, 0), lengths: Uint32Array.of(4, 4) });
                emit({ type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) });
                emit({
                  type: 'prepass-columns',
                  referencedRepmaps: Uint32Array.of(42),
                  instantiatedTypeIds: new Uint32Array(0),
                  mliElementIds: new Uint32Array(0),
                  mliAxis: new Uint32Array(0),
                  mliLayerCounts: new Uint32Array(0),
                  mliDirectionSense: new Float64Array(0),
                  mliOffset: new Float64Array(0),
                  mliLayerMaterialIds: new Uint32Array(0),
                  mliLayerThicknesses: new Float64Array(0),
                });
                emit({ type: 'complete', totalJobs: 0 });
              });
            } else if (message.type === 'stream-end') {
              queueMicrotask(() => reply({ type: 'complete' }));
            }
          },
        };
        created.push(worker);
        return worker;
      }));

      const events: Array<{ type: string }> = [];
      for await (const ev of processParallel(mode === 'file' ? new Uint8Array(0) : bytes, new CoordinateHandler(), undefined, undefined, {
        ...(file ? { file } : {}),
        outOfCore: true,
        ...(trim ? {} : { workerCountOverride: 2 }),
        globalInstancing: false,
        onEntityIndex, onBlockedSource,
        onOutOfCoreDecision: (ran) => { decisions.push(ran); },
      })) {
        events.push({ type: ev.type });
      }
      // A File load holds its compressed blocks until sparse acceptance, so a refusal hands the host ONLY the fallback SAB (zero double-backing overlap).
      expect(onBlockedSource.mock.calls.map(([source]) => source instanceof SharedArrayBuffer)).toEqual(mode === 'file' ? [true] : []);

      expect(decisions).toEqual([false]);
      expect(events.at(-1)?.type).toBe('complete');
      expect(onEntityIndex).toHaveBeenCalledTimes(1);
      expect(offerSortedIndexSpy).not.toHaveBeenCalled();
      offerSortedIndexSpy.mockRestore();

      // The pre-pass worker (spawned after the pool) must restart whole-file `prepass-streaming` after `prepass-streaming-sparse` refuses.
      const prepassMsgs = created[pool].received.filter((m) => m.type === 'prepass-streaming-sparse' || m.type === 'prepass-streaming');
      expect(prepassMsgs.map((m) => m.type)).toEqual(['prepass-streaming-sparse', 'prepass-streaming']);
      expect(prepassMsgs[1].emitSparseFacts).toBeUndefined();
      // The whole-file restart reads the real source bytes, and a File load hands the host that same SAB.
      const restartSab = prepassMsgs[1].sharedBuffer as SharedArrayBuffer;
      expect(restartSab).toBeInstanceOf(SharedArrayBuffer);
      expect(restartSab.byteLength).toBe(bytes.length);
      for (const [at, value] of sentinels) expect(new Uint8Array(restartSab)[at]).toBe(value);
      if (mode === 'file') expect(onBlockedSource.mock.calls[0][0]).toBe(restartSab);

      // The refusal trims the pool to the whole-file plan before the whole-file index reaches a worker (#13010).
      for (const w of created.slice(kept, pool)) {
        expect(w.terminate).toHaveBeenCalled();
        expect(w.received.map((m) => m.type)).not.toContain('set-entity-index');
      }
      // Kept process workers must receive canonical shifted stream-start + strict FIFO setup order without duplicate set-entity-index.
      for (const w of created.slice(0, kept)) {
        const types = w.received.map((m) => m.type);
        expect(types.filter((t) => t === 'set-entity-index')).toHaveLength(1);
        const idxIdx = types.indexOf('set-entity-index');
        const startIdx = types.indexOf('stream-start');
        const stylesIdx = types.indexOf('set-styles');
        const colsIdx = types.indexOf('set-prepass-columns');
        const endIdx = types.indexOf('stream-end');
        if (mode === 'file') {
          const srcIdx = types.indexOf('set-source-buffer');
          expect(srcIdx).toBeGreaterThanOrEqual(0);
          expect(idxIdx).toBeGreaterThan(srcIdx);
        }
        expect(startIdx).toBeGreaterThan(idxIdx);
        expect(stylesIdx).toBeGreaterThan(startIdx);
        expect(colsIdx).toBeGreaterThan(stylesIdx);
        expect(endIdx).toBeGreaterThan(colsIdx);
        const startMsg = w.received[startIdx];
        expect(startMsg.needsShift).toBe(true);
        expect(startMsg.rtcX).toBe(500000);
        expect(startMsg.unitScale).toBe(0.001);
      }
    };

    await runFallbackCase('file');
    await runFallbackCase('file', true);
  });

  it.each([
    { setting: 'URL opt-out with no global override', globalOoc: undefined, search: '?perf.ooc=0' },
    { setting: 'global opt-out overriding the URL', globalOoc: 0, search: '?perf.ooc=1' },
  ])('#13010: File loading honours the $setting and skips shard scans when disabled', async ({ globalOoc, search }) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('__IFC_LITE_OOC', globalOoc);
    vi.stubGlobal('location', { search });
    vi.stubGlobal('__IFC_LITE_SHARD_SCAN', 0);
    type Msg = { type: string; [k: string]: unknown };
    const created: Array<{ received: Msg[] }> = [];
    vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
      const worker = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        terminate: vi.fn(),
        received: [] as Msg[],
        postMessage(message: Msg) {
          worker.received.push(message);
          const reply = (data: unknown) => worker.onmessage?.({ data });
          const emit = (event: Record<string, unknown>) => reply({ type: 'prepass-stream', event });
          if (message.type === 'prepass-streaming') {
            queueMicrotask(() => {
              emit({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array([0, 0, 0]), needsShift: false });
              emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(4) });
              emit({ type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) });
              emit({ type: 'complete', totalJobs: 0 });
            });
          } else if (message.type === 'stream-end') {
            queueMicrotask(() => reply({ type: 'complete' }));
          }
        },
      };
      created.push(worker);
      return worker;
    }));
    const bytes = new Uint8Array(10 * 1024 * 1024);
    bytes[3 * 1024 * 1024] = 0x42;
    const decisions: boolean[] = [];
    const events: string[] = [];
    for await (const ev of processParallel(new Uint8Array(0), new CoordinateHandler(), undefined, undefined, {
      file: new File([bytes], 'big.ifc'), workerCountOverride: 2, globalInstancing: false,
      onOutOfCoreDecision: (ran) => { decisions.push(ran); },
    })) events.push(ev.type);

    expect(events.at(-1)).toBe('complete');
    expect(decisions).toEqual([false]); // The configured opt-out overrides the File default.
    const all = created.flatMap((w) => w.received);
    expect(all.map((m) => m.type)).not.toContain('scan-file-shard'); // the kill switch holds for File inputs
    const prepass = all.filter((m) => m.type === 'prepass-streaming');
    expect(prepass).toHaveLength(1);
    expect(prepass[0].emitSparseFacts).toBeUndefined();
    expect(new Uint8Array(prepass[0].sharedBuffer as SharedArrayBuffer)[3 * 1024 * 1024]).toBe(0x42);
  });

  it('keeps a SAB-backed out-of-core load on the sharded whole-file pre-pass, whose affinity column per-batch instancing needs (#13010)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    type Msg = { type: string; [k: string]: unknown };
    const created: Array<{ received: Msg[] }> = [];
    vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
      const worker = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        terminate: vi.fn(),
        received: [] as Msg[],
        postMessage(message: Msg) {
          worker.received.push(message);
          if (message.type !== 'scan-shard') return;
          const first = message.shardIndex === 0;
          queueMicrotask(() => worker.onmessage?.({ data: {
            type: 'shard-result', shardIndex: message.shardIndex,
            ids: Uint32Array.of(first ? 2 : 1), starts: Uint32Array.of(message.rangeStart as number), lengths: Uint32Array.of(4),
            classes: Uint8Array.of(2), handoff: first ? (message.rangeEnd as number) : -1,
            typeIndices: Uint16Array.of(0), typeStrings: ['IFCPROJECT'],
          } }));
        },
      };
      created.push(worker);
      return worker;
    }));
    const shared = new SharedArrayBuffer(10 * 1024 * 1024);
    const controller = new AbortController();
    const gen = processParallel(new Uint8Array(shared), new CoordinateHandler(), undefined, shared, {
      outOfCore: true, workerCountOverride: 2, globalInstancing: false, signal: controller.signal,
    });
    const drained = (async () => { for await (const _ev of gen) { /* pull */ } })();
    const prepassTypes = () => created.flatMap((w) => w.received.map((m) => m.type)).filter((t) => t.startsWith('prepass-streaming'));
    for (let i = 0; i < 100 && prepassTypes().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(prepassTypes()).toEqual(['prepass-streaming-sharded']);
    controller.abort();
    await drained;
  });

  it('startHungJobMonitor resolves IFC keyword past file midpoint on both SAB and BlockedSourceTransfer via readJobRangeFromSource', () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const recordBytes = new TextEncoder().encode('#55=IfcWall(1,2,3);');
    // Place the record well past totalSize / 2 so passing `end` as `length` would throw RangeError on SAB
    // or over-read past EOF on BlockedSourceTransfer.
    const totalSize = 2048;
    const offset = 1600;
    const raw = new Uint8Array(totalSize);
    raw.set(recordBytes, offset);

    const sab = new SharedArrayBuffer(totalSize);
    new Uint8Array(sab).set(raw);

    const blockSab = new SharedArrayBuffer(totalSize);
    new Uint8Array(blockSab).set(raw);
    const idxSab = new SharedArrayBuffer(8);
    new Uint32Array(idxSab).set([0, totalSize]);
    const maskSab = new SharedArrayBuffer(1);
    new Uint8Array(maskSab).set([1]);
    const blocked: BlockedSourceTransfer = {
      kind: 'blocked',
      blocks: new Uint8Array(blockSab),
      index: new Uint32Array(idxSab),
      storedMask: new Uint8Array(maskSab),
      blockSize: 65536,
      totalLength: totalSize,
      contentKey: 'test-hung',
    };

    for (const backing of [sab, blocked]) {
      const byteSource = byteSourceFromBacking(backing, 256 * 1024);
      const ledger = new WorkerJobLedger(1, 0, true);
      const seq = ledger.recordDispatch(0, Uint32Array.of(55, offset, offset + recordBytes.length));
      ledger.onCallStart(0, seq, 0, 1, 0);
      const skipped = new SkippedHungElementsCollector();
      const workers = [{ postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker];

      const stop = startHungJobMonitor({
        workers,
        ledger,
        makeWorker: () => ({ postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker),
        installHandlers: () => {},
        replaySetup: () => {},
        postChunk: () => {},
        streamEndSent: () => false,
        terminate: () => {},
        source: new Uint8Array(0),
        readJobRange: (start, end) => readJobRangeFromSource(byteSource, start, end),
        skipped,
        isLive: () => true,
        onLiveness: () => {},
        onFailed: (err) => { throw err; },
      }, 100);

      try {
        vi.advanceTimersByTime(600);
      } finally {
        stop();
      }
      expect(skipped.report()).toEqual({ expressIds: [55], byType: [{ ifcType: 'IFCWALL', count: 1 }] });
      // Direct range read assertions on both SAB and BlockedSourceTransfer: exact length, EOF clamp, empty/inverted, null.
      expect(readJobRangeFromSource(byteSource, offset, offset + recordBytes.length)).toEqual(recordBytes);
      expect(readJobRangeFromSource(byteSource, totalSize - 8, totalSize + 64)).toEqual(raw.subarray(totalSize - 8, totalSize));
      expect(readJobRangeFromSource(byteSource, offset, offset).byteLength).toBe(0);
      expect(readJobRangeFromSource(byteSource, offset + 10, offset).byteLength).toBe(0);
      expect(readJobRangeFromSource(byteSource, -1, 10).byteLength).toBe(0);
      expect(readJobRangeFromSource(byteSource, totalSize + 10, totalSize + 20).byteLength).toBe(0);
    }
    expect(readJobRangeFromSource(null, 0, 10).byteLength).toBe(0);
  });

  it('suppresses late shard-result replies after mid-shard-scan abort and restarts whole-file when a file shard omits blockPiece', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    type Msg = { type: string; [k: string]: unknown };
    const bytes = new Uint8Array(10 * 1024 * 1024);
    const file = new File([bytes], 'abort-or-missing-piece.ifc');

    // Case 1: mid-shard-scan abort suppresses late shard-result without firing onEntityIndex or onBlockedSource.
    const abortCreated: Array<{ received: Msg[]; onmessage: ((e: { data: unknown }) => void) | null; terminate: ReturnType<typeof vi.fn> }> = [];
    const pendingReplies: Array<() => void> = [];
    vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
      const worker = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        terminate: vi.fn(),
        received: [] as Msg[],
        postMessage(message: Msg) {
          worker.received.push(message);
          if (message.type === 'scan-file-shard') {
            pendingReplies.push(() => worker.onmessage?.({
              data: {
                type: 'shard-result',
                shardIndex: message.shardIndex,
                ids: Uint32Array.of((message.shardIndex as number) + 1),
                starts: Uint32Array.of(message.rangeStart as number),
                lengths: Uint32Array.of(4),
                classes: Uint8Array.of(2),
                handoff: message.shardIndex === 0 ? (message.rangeEnd as number) : -1,
                typeIndices: Uint16Array.of(0),
                typeStrings: ['IFCPROJECT'],
                compressedBlocks: new Uint8Array(Math.ceil(((message.rangeEnd as number) - (message.rangeStart as number)) / FILE_SHARD_BLOCK_SIZE)),
                blockSizes: new Uint32Array(Math.ceil(((message.rangeEnd as number) - (message.rangeStart as number)) / FILE_SHARD_BLOCK_SIZE)).fill(1),
                storedMask: new Uint8Array(Math.ceil(((message.rangeEnd as number) - (message.rangeStart as number)) / FILE_SHARD_BLOCK_SIZE)).fill(2),
                sha256ChunkHexes: ['aa'],
              },
            }));
          }
        },
      };
      abortCreated.push(worker);
      return worker;
    }));

    const controller = new AbortController();
    const onEntityIndex = vi.fn();
    const onBlockedSource = vi.fn();
    const gen = processParallel(new Uint8Array(0), new CoordinateHandler(), undefined, undefined, {
      file,
      workerCountOverride: 2,
      globalInstancing: false,
      signal: controller.signal,
      onEntityIndex,
      onBlockedSource,
    });
    const ev1 = await gen.next();
    expect(ev1.value?.type).toBe('start');
    const ev2 = await gen.next();
    expect(ev2.value?.type).toBe('model-open');
    const waiting = gen.next();
    // Wait until both scan-file-shard messages are actually in flight on workers before aborting.
    for (let i = 0; i < 40 && pendingReplies.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(pendingReplies).toHaveLength(2);
    controller.abort();
    const afterAbort = await waiting;
    expect(afterAbort.done).toBe(true);
    // Deliver late shard-result replies after abort; pool must ignore them and never fire callbacks or launch pre-pass.
    for (const deliver of pendingReplies) deliver();
    await new Promise((r) => setTimeout(r, 15));
    expect(onEntityIndex).not.toHaveBeenCalled();
    expect(onBlockedSource).not.toHaveBeenCalled();
    expect(abortCreated.some((w) => w.received.some((m) => m.type === 'prepass-streaming-sparse'))).toBe(false);

    // Case 2: shard 1 omits compressed blockPiece (`blockPiece: null`) -> the sparse pool refuses and the load restarts
    // on the whole-file pre-pass, which delivers the entity index and completes (not a hang on an "early" index).
    const missingCreated: Array<{ received: Msg[] }> = [];
    vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
      const worker = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        terminate: vi.fn(),
        received: [] as Msg[],
        postMessage(message: Msg) {
          worker.received.push(message);
          const reply = (data: unknown) => worker.onmessage?.({ data });
          const emit = (event: Record<string, unknown>) => reply({ type: 'prepass-stream', event });
          if (message.type === 'scan-file-shard') {
            const first = message.shardIndex === 0;
            const rangeStart = message.rangeStart as number;
            const rangeEnd = message.rangeEnd as number;
            const blocksInShard = Math.ceil((rangeEnd - rangeStart) / FILE_SHARD_BLOCK_SIZE);
            queueMicrotask(() => reply({
              type: 'shard-result',
              shardIndex: message.shardIndex,
              ids: Uint32Array.of(first ? 1 : 2),
              starts: Uint32Array.of(rangeStart),
              lengths: Uint32Array.of(4),
              classes: Uint8Array.of(2),
              handoff: first ? rangeEnd : -1,
              typeIndices: Uint16Array.of(0),
              typeStrings: ['IFCPROJECT'],
              ...(first ? {
                compressedBlocks: new Uint8Array(blocksInShard),
                blockSizes: new Uint32Array(blocksInShard).fill(1),
                storedMask: new Uint8Array(blocksInShard).fill(2),
                sha256ChunkHexes: ['aa'],
              } : {}),
            }));
          } else if (message.type === 'prepass-streaming') {
            queueMicrotask(() => {
              emit({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array(3), needsShift: false });
              emit({ type: 'entity-index', ids: Uint32Array.of(1, 2), starts: Uint32Array.of(0, 5 * 1024 * 1024), lengths: Uint32Array.of(4, 4) });
              emit({ type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) });
              emit({ type: 'complete', totalJobs: 0 });
            });
          } else if (message.type === 'stream-end') {
            queueMicrotask(() => reply({ type: 'complete' }));
          }
        },
      };
      missingCreated.push(worker);
      return worker;
    }));

    const missingOnEntityIndex = vi.fn();
    const missingEvents: string[] = [];
    for await (const ev of processParallel(new Uint8Array(0), new CoordinateHandler(), undefined, undefined, {
      file,
      workerCountOverride: 2,
      globalInstancing: false,
      onEntityIndex: missingOnEntityIndex,
    })) {
      missingEvents.push(ev.type);
    }
    expect(missingEvents.at(-1)).toBe('complete');
    expect(missingOnEntityIndex).toHaveBeenCalledTimes(1);
    expect(missingCreated.some((w) => w.received.some((m) => m.type === 'prepass-streaming'))).toBe(true);
    expect(missingCreated.some((w) => w.received.some((m) => m.type === 'prepass-streaming-sparse'))).toBe(false);
  });

  it('does not restart prepass-streaming when whole-file prepass itself emits sparse-facts.unsupported', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    type Msg = { type: string; [k: string]: unknown };
    const created: Array<{ received: Msg[]; onmessage: ((e: { data: unknown }) => void) | null; terminate: ReturnType<typeof vi.fn> }> = [];
    const shared = new SharedArrayBuffer(10 * 1024 * 1024);
    const decisions: boolean[] = [];
    let refusalsEmitted = 0;

    vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
      const worker = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        terminate: vi.fn(),
        received: [] as Msg[],
        postMessage(message: Msg) {
          worker.received.push(message);
          const reply = (data: unknown) => worker.onmessage?.({ data });
          const emit = (event: Record<string, unknown>) => reply({ type: 'prepass-stream', event });
          if (message.type === 'scan-shard') {
            // Empty stitch forces fallback directly to serial whole-file prepass-streaming (sparsePrepassActive === false).
            queueMicrotask(() => reply({
              type: 'shard-result', shardIndex: message.shardIndex,
              ids: new Uint32Array(0), starts: new Uint32Array(0), lengths: new Uint32Array(0), classes: new Uint8Array(0), handoff: -1,
            }));
          } else if (message.type === 'prepass-streaming') {
            queueMicrotask(() => {
              emit({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array([0, 0, 0]), needsShift: false });
              emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(4) });
              if (message.emitSparseFacts) {
                refusalsEmitted++;
                emit({ type: 'sparse-facts', unsupported: 'annotation fill areas', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) });
              }
              emit({ type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) });
              emit({ type: 'complete', totalJobs: 0 });
            });
          } else if (message.type === 'stream-end') {
            queueMicrotask(() => reply({ type: 'complete' }));
          }
        },
      };
      created.push(worker);
      return worker;
    }));

    for await (const _ev of processParallel(new Uint8Array(shared), new CoordinateHandler(), undefined, shared, {
      outOfCore: true,
      workerCountOverride: 2,
      globalInstancing: false,
      onOutOfCoreDecision: (ran) => { decisions.push(ran); },
    })) {
      // drain
    }

    const sent = created.flatMap((w) => w.received.map((m) => m.type));
    // The refusal must really happen: the serial pre-pass asked for sparse facts and the mock refused them.
    const prepasses = created.flatMap((w) => w.received.filter((m) => m.type === 'prepass-streaming'));
    expect(prepasses[0]?.emitSparseFacts).toBe(true);
    expect(refusalsEmitted).toBe(1);
    expect(decisions).toEqual([false]);
    expect(sent).not.toContain('set-sparse-source');
    expect(sent).toContain('set-entity-index');
    expect(sent.filter((type) => type === 'prepass-streaming')).toHaveLength(1);
  });

  it('delivers blocked source once on sparse acceptance and routes mapped affinity sticky while unique 0-affinity jobs stay contiguous', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    type Msg = { type: string; [k: string]: unknown };
    const created: Array<{ received: Msg[]; onmessage: ((e: { data: unknown }) => void) | null; terminate: ReturnType<typeof vi.fn> }> = [];
    const bytes = new Uint8Array(10 * 1024 * 1024);
    const file = new File([bytes], 'hybrid-sparse.ifc');
    const onBlockedSource = vi.fn();
    const decisions: boolean[] = [];

    vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
      const worker = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        terminate: vi.fn(),
        received: [] as Msg[],
        postMessage(message: Msg) {
          worker.received.push(message);
          const reply = (data: unknown) => worker.onmessage?.({ data });
          const emit = (event: Record<string, unknown>) => reply({ type: 'prepass-stream', event });
          if (message.type === 'scan-file-shard') {
            const first = message.shardIndex === 0;
            const rangeStart = message.rangeStart as number;
            const rangeEnd = message.rangeEnd as number;
            const blocksInShard = Math.ceil((rangeEnd - rangeStart) / FILE_SHARD_BLOCK_SIZE);
            queueMicrotask(() => reply({
              type: 'shard-result', shardIndex: message.shardIndex,
              ids: Uint32Array.of(first ? 2 : 1), starts: Uint32Array.of(rangeStart), lengths: Uint32Array.of(4),
              classes: Uint8Array.of(2), handoff: first ? rangeEnd : -1,
              typeIndices: Uint16Array.of(0), typeStrings: ['IFCPROJECT'],
              compressedBlocks: new Uint8Array(blocksInShard),
              blockSizes: new Uint32Array(blocksInShard).fill(1),
              storedMask: new Uint8Array(blocksInShard).fill(2),
              sha256ChunkHexes: ['aa'],
            }));
          } else if (message.type === 'prepass-streaming-sparse') {
            queueMicrotask(() => {
              emit({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array([0, 0, 0]), needsShift: false });
              emit({ type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) });
              emit({ type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) });
              // Mix 4 mapped jobs (affinity 77 & 88) with 4 unique jobs (affinity 0).
              const jobs = Uint32Array.of(
                10, 0, 10, 11, 10, 20, 12, 20, 30, 13, 30, 40,
                14, 40, 50, 15, 50, 60, 16, 60, 70, 17, 70, 80,
              );
              const affinity = Uint32Array.of(77, 0, 77, 88, 0, 88, 0, 0);
              emit({ type: 'jobs', jobs, affinity });
              emit({ type: 'complete', totalJobs: 8 });
            });
          } else if (message.type === 'stream-chunk') {
            queueMicrotask(() => reply({ type: 'slice-done', seq: message.seq }));
          } else if (message.type === 'stream-end') {
            queueMicrotask(() => reply({ type: 'complete' }));
          }
        },
      };
      created.push(worker);
      return worker;
    }));

    for await (const _ev of processParallel(new Uint8Array(0), new CoordinateHandler(), undefined, undefined, {
      file, outOfCore: true, workerCountOverride: 2, globalInstancing: false,
      onBlockedSource, onOutOfCoreDecision: (ran) => { decisions.push(ran); },
    })) { /* drain */ }

    expect(decisions).toEqual([true]);
    expect(onBlockedSource).toHaveBeenCalledTimes(1);
    expect(onBlockedSource.mock.calls[0][0]).not.toBeInstanceOf(SharedArrayBuffer);
    const pool = created.slice(0, 2);
    const workerOf = (jobId: number) => pool.findIndex((w) =>
      w.received.some((m) => m.type === 'stream-chunk' && Array.from(m.jobsFlat as Uint32Array).some((v, idx) => idx % 3 === 0 && v === jobId)),
    );
    expect(workerOf(10)).toBeGreaterThanOrEqual(0);
    expect(workerOf(10)).toBe(workerOf(12)); // affinity 77 stays sticky on one worker
    expect(workerOf(13)).toBeGreaterThanOrEqual(0);
    expect(workerOf(13)).toBe(workerOf(15)); // affinity 88 stays sticky on one worker
    for (const uniqueId of [11, 14, 16, 17]) expect(workerOf(uniqueId)).toBeGreaterThanOrEqual(0);
  });

  it('enforces <=2 in-flight backpressure across mixed sticky + small zero-affinity waves and delivers every job once', () => {
    const inFlight = [0, 0];
    const maxInFlight = [0, 0];
    const delivered: number[] = [];
    const pendingAck: Array<{ worker: number }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => {
        inFlight[worker]++;
        maxInFlight[worker] = Math.max(maxInFlight[worker], inFlight[worker]);
        for (let i = 0; i < sub.length; i += 3) delivered.push(sub[i]);
        pendingAck.push({ worker });
      },
      () => { drained++; },
    );
    expect(typeof queue.enqueueForWorker).toBe('function');
    // 1) Initial 1024-job wave -> 1 slice per worker.
    queue.enqueue(makeJobs(1024, 1));
    // 2) Three mixed waves combining 1,200 sticky mapped jobs per worker + 2 small 0-affinity jobs each, with acks withheld.
    let nextId = 2000;
    for (let wave = 0; wave < 3; wave++) {
      queue.enqueueForWorker(0, makeJobs(1200, nextId)); nextId += 1200;
      queue.enqueueForWorker(1, makeJobs(1200, nextId)); nextId += 1200;
      queue.enqueue(makeJobs(2, nextId)); nextId += 2;
    }
    expect(maxInFlight[0]).toBeLessThanOrEqual(2);
    expect(maxInFlight[1]).toBeLessThanOrEqual(2);
    expect(queue.deferStreamEnd()).toBe(true);
    expect(drained).toBe(0);

    // Drain every ack and verify exactly-once delivery and single drain termination.
    while (pendingAck.length > 0) {
      const done = pendingAck.shift()!;
      inFlight[done.worker]--;
      queue.onSliceDone(done.worker);
      expect(maxInFlight[0]).toBeLessThanOrEqual(2);
      expect(maxInFlight[1]).toBeLessThanOrEqual(2);
    }
    expect(drained).toBe(1);
    const expectedTotal = 1024 + 3 * (1200 + 1200 + 2);
    expect(delivered.length).toBe(expectedTotal);
    expect(new Set(delivered).size).toBe(expectedTotal);
  });

  it('enforces <=2 in-flight backpressure on sticky per-worker affinity queues and defers stream-end until drained', () => {
    const sent: Array<{ worker: number; firstId: number; count: number }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => { sent.push({ worker, firstId: sub[0], count: sub.length / 3 }); },
      () => { drained++; },
    );
    // 1,600 sticky jobs on worker 0 -> 4 slices (512, 512, 512, 64), only 2 sent immediately.
    expect(typeof queue.enqueueForWorker).toBe('function');
    queue.enqueueForWorker(0, makeJobs(1600, 100));
    expect(sent).toEqual([
      { worker: 0, firstId: 100, count: 512 },
      { worker: 0, firstId: 612, count: 512 },
    ]);
    expect(queue.deferStreamEnd()).toBe(true);
    expect(drained).toBe(0);

    queue.onSliceDone(0);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ worker: 0, firstId: 1124, count: 512 });
    expect(drained).toBe(0);

    queue.onSliceDone(0);
    expect(sent).toHaveLength(4);
    expect(sent[3]).toEqual({ worker: 0, firstId: 1636, count: 64 });
    expect(drained).toBe(1);
  });

  it('caps hung-worker 3-slice replay at <=2 in flight, preserves order & maxBatchJobs, defers worker stream-end, and survives chained recovery', () => {
    const dispatched: Array<{ worker: number; count: number; firstId: number; maxBatchJobs?: number }> = [];
    const workerEnds: number[] = [];
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub, maxBatchJobs) => {
        dispatched.push({ worker, count: sub.length / 3, firstId: sub[0], maxBatchJobs });
      },
      () => {},
      undefined,
      (worker) => { workerEnds.push(worker); },
    );
    expect(typeof queue.enqueueReplay).toBe('function');
    expect(typeof queue.deferWorkerStreamEnd).toBe('function');

    // Simulate a 32-job hang inside the first of two 512-job slices -> recovery plan has 3 slices: 32 (maxBatchJobs=1), 480, 512.
    queue.resetWorkerInFlight(0);
    queue.enqueueReplay(0, makeJobs(32, 1), 1);
    queue.enqueueReplay(0, makeJobs(480, 33));
    queue.enqueueReplay(0, makeJobs(512, 513));
    // Must strictly enforce <=2 in flight (512 stays queued!).
    expect(dispatched).toEqual([
      { worker: 0, count: 32, firstId: 1, maxBatchJobs: 1 },
      { worker: 0, count: 480, firstId: 33, maxBatchJobs: undefined },
    ]);
    // If stream-end had already been sent globally, worker 0's stream-end must defer until slice 3 (512) dispatches.
    expect(queue.deferWorkerStreamEnd(0)).toBe(true);
    expect(workerEnds).toEqual([]);

    // Chained second hang on the replacement BEFORE 512 left the queue: new recovery plan [16 (maxBatchJobs=1), 480]
    // runs ahead of the still-queued 512 slice without dropping or reordering 512.
    queue.resetWorkerInFlight(0);
    queue.enqueueReplay(0, makeJobs(16, 17), 1);
    queue.enqueueReplay(0, makeJobs(480, 33));
    expect(queue.deferWorkerStreamEnd(0)).toBe(true);
    expect(dispatched.length).toBe(4);
    expect(dispatched.slice(2)).toEqual([
      { worker: 0, count: 16, firstId: 17, maxBatchJobs: 1 },
      { worker: 0, count: 480, firstId: 33, maxBatchJobs: undefined },
    ]);
    expect(workerEnds).toEqual([]);

    // Completing the first slice pops the preserved 512 slice and immediately releases deferred worker stream-end.
    queue.onSliceDone(0);
    expect(dispatched.length).toBe(5);
    expect(dispatched[4]).toEqual({ worker: 0, count: 512, firstId: 513, maxBatchJobs: undefined });
    expect(workerEnds).toEqual([0]);
  });

  it('routes deferred replacement stream-end postMessage failures through host.fail instead of throwing out of onSliceDone', async () => {
    const { createPoolDispatch } = await import('./pool-dispatch.js');
    const { PoolSetupBroadcast } = await import('./prepass-overlap-gate.js');
    const { GateTracker } = await import('./stall-phase.js');
    const failures: Error[] = [];
    const terminated: Worker[] = [];
    let throwOnStreamEnd = false;
    const worker = {
      postMessage: (msg: { type: string }) => {
        if (throwOnStreamEnd && msg.type === 'stream-end') throw new Error('simulated dead port');
      },
      terminate: () => {},
    } as unknown as Worker;
    const dispatch = createPoolDispatch({
      workers: [worker],
      ledger: new WorkerJobLedger(1, 0),
      hungJobTimeoutMs: 0,
      setupLog: new PoolSetupBroadcast([worker], false),
      sparse: { refused: null, ready: true } as unknown as Parameters<typeof createPoolDispatch>[0]['sparse'],
      coordinator: new CoordinateHandler(),
      sourceSessionId: 's',
      source: () => undefined,
      eventQueue: [],
      wake: () => {},
      gateTracker: new GateTracker(),
      fail: (err) => { failures.push(err); },
      terminateWorkerQuietly: (w) => { terminated.push(w); },
    });
    dispatch.start({ unitScale: 1, rtcOffset: new Float64Array([0, 0, 0]), needsShift: false });
    dispatch.stylesReady();
    dispatch.indexReady();
    dispatch.enqueue(makeJobs(2, 1), null);
    dispatch.finish(false);
    expect(dispatch.ended).toBe(true);

    const queue = dispatch.sparseQueue!;
    queue.resetWorkerInFlight(0);
    queue.enqueueReplay(0, makeJobs(32, 1), 1);
    queue.enqueueReplay(0, makeJobs(480, 33));
    queue.enqueueReplay(0, makeJobs(512, 513));
    expect(queue.deferWorkerStreamEnd(0)).toBe(true);

    throwOnStreamEnd = true;
    expect(() => queue.onSliceDone(0)).not.toThrow();
    expect(failures.length).toBe(1);
    expect(failures[0].message).toMatch(/stream-end could not be delivered/);
    expect(terminated).toEqual([worker]);
  });
});
