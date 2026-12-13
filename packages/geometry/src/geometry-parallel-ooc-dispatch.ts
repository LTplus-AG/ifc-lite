/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pool-side out-of-core helpers split out of `geometry-parallel.ts` to keep
 * the main orchestrator compact:
 *   - Locality-preserving chunk dispatch for sparse workers (first wave
 *     interleaved for fast TTFG; subsequent chunks partitioned into contiguous
 *     file-order runs so each worker's BlockStore + sparse arena stay hot).
 *   - Sparse pre-pass preparation from stitched shards (canonical sorted SAB
 *     index + optional assembled compressed-block source + early index handoff).
 */

import { countCopy } from '@ifc-lite/load-trace';
import { alignFileShardRanges } from './shard-file-ranges.js';
import type { ShardColumns } from './shard-stitch.js';
import type { SharedSourceBacking } from './blocked-source-types.js';
import type { OutOfCoreByteSource } from './out-of-core.js';
import type { SparsePool } from './geometry-parallel-sparse.js';
import type { ProcessParallelOptions } from './geometry-parallel-options.js';
import type { StitchedShards } from './shard-stitch.js';
import type { FileShardBlockPiece } from './shard-stitch-index.js';
import type { GeometryWorkerPrePassSparseMessage } from './worker-sparse-prepass.js';

const LOCALITY_FIRST_WAVE_MAX_JOBS = 1024;
const LOCALITY_SLICE_JOBS = 512;
const MAX_IN_FLIGHT_SLICES_PER_WORKER = 2;

export interface SparseLocalityWorkQueue {
  /** Enqueue a chunk of flat `[id, start, end]` jobs (small waves interleave immediately; large chunks queue contiguous 512-job slices). */
  enqueue(jobs: Uint32Array): void;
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

/**
 * Demand-driven locality dispatcher for sparse OOC workers.
 *
 * Small first-wave / tail chunks (`<= 1,024` jobs) interleave immediately for
 * fast TTFG and zero tail skew. Larger chunks split into contiguous 512-job
 * file-order slices pulled on demand (`<= 2` in flight per worker): each worker
 * keeps tight 64 KiB block-cache & sparse-arena locality without static
 * straggler pile-ups when CSG/B-rep clusters land on one worker.
 */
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
  const inFlight = new Int32Array(Math.max(0, workerCount));
  let endDeferred = false;

  const maybeDrainEnd = () => {
    if (endDeferred && head >= pending.length) {
      endDeferred = false;
      pending.length = 0;
      head = 0;
      onDrained();
    }
  };

  const pumpWorker = (w: number) => {
    while (head < pending.length && inFlight[w] < MAX_IN_FLIGHT_SLICES_PER_WORKER) {
      const slice = pending[head++];
      inFlight[w]++;
      postChunk(w, slice);
    }
    if (head >= pending.length && pending.length > 0) {
      pending.length = 0;
      head = 0;
    }
    maybeDrainEnd();
  };

  const pumpAll = () => {
    for (let round = 0; round < MAX_IN_FLIGHT_SLICES_PER_WORKER; round++) {
      let progressed = false;
      for (let w = 0; w < workerCount && head < pending.length; w++) {
        if (inFlight[w] < MAX_IN_FLIGHT_SLICES_PER_WORKER) {
          const slice = pending[head++];
          inFlight[w]++;
          postChunk(w, slice);
          progressed = true;
        }
      }
      if (!progressed) break;
    }
    if (head >= pending.length && pending.length > 0) {
      pending.length = 0;
      head = 0;
    }
    maybeDrainEnd();
  };

  return {
    enqueue(jobs) {
      const totalSubJobs = Math.floor(jobs.length / 3);
      if (workerCount <= 0 || totalSubJobs === 0) return;
      if (totalSubJobs <= LOCALITY_FIRST_WAVE_MAX_JOBS || workerCount === 1) {
        for (let i = 0; i < workerCount; i++) {
          const subJobs = Math.floor((totalSubJobs - i + workerCount - 1) / workerCount);
          if (subJobs === 0) continue;
          const sub = new Uint32Array(subJobs * 3);
          for (let j = 0, src = i * 3; j < subJobs * 3; j += 3, src += workerCount * 3) {
            sub[j] = jobs[src];
            sub[j + 1] = jobs[src + 1];
            sub[j + 2] = jobs[src + 2];
          }
          inFlight[i]++;
          postChunk(i, sub);
        }
        return;
      }
      for (let start = 0; start < totalSubJobs; start += LOCALITY_SLICE_JOBS) {
        const end = Math.min(totalSubJobs, start + LOCALITY_SLICE_JOBS);
        pending.push(jobs.slice(start * 3, end * 3));
      }
      pumpAll();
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
      if (head < pending.length) {
        endDeferred = true;
        return true;
      }
      return false;
    },
  };
}

interface SparsePrepassDispatchInput {
  stitched: StitchedShards;
  filePieces: readonly FileShardBlockPiece[] | null;
  fileSize: number;
  sharedBuffer: SharedArrayBuffer | null;
  sparse: SparsePool;
  visibilityFilter?: { disabledTypes?: string[]; skipTypeGeometry?: boolean };
  options?: Pick<ProcessParallelOptions, 'onEntityIndex' | 'onBlockedSource'>;
  prepassWorker: Worker;
  onIndexReady: () => void;
  onSourceReady?: (source: Pick<OutOfCoreByteSource, 'size' | 'read'>) => void;
  isAborted?: () => boolean;
}

/**
 * Assemble the shared compressed source (on file-backed loads), sort/dedupe
 * the stitched SAB index ONCE, fire `onBlockedSource` + `onEntityIndex`,
 * offer the sorted index to `sparse`, and dispatch `prepass-streaming-sparse`.
 *
 * Dynamically loads `shard-stitch-index.ts` and `blocked-source.ts` only when
 * sparse OOC mode actually runs, keeping block assembly and `fflate`/LZ4
 * decoders off the viewer's eager startup bundle.
 */
export async function launchSparsePrepass(input: SparsePrepassDispatchInput): Promise<void> {
  const { stitched, filePieces, fileSize, sparse, visibilityFilter, options, prepassWorker } = input;
  if (!stitched.typeIndices || !stitched.typeStrings) {
    throw new Error('Sparse pre-pass requires scan-time interned typeIndices and typeStrings');
  }
  const [{ assembleBlockedSource, buildSortedSabIndex }, { byteSourceFromBacking }] = await Promise.all([
    import('./shard-stitch-index.js'),
    import('./blocked-source.js'),
  ]);
  if (input.isAborted?.()) return;
  let sourceBacking: SharedSourceBacking;
  if (filePieces && filePieces.length > 0) {
    const { blockedSource, placementIdentity } = await assembleBlockedSource(filePieces, fileSize);
    if (input.isAborted?.()) return;
    sourceBacking = blockedSource;
    input.onSourceReady?.(byteSourceFromBacking(blockedSource, 256 * 1024));
    sparse.setSource(blockedSource);
    try { options?.onBlockedSource?.(blockedSource, placementIdentity); } catch (err) { console.warn('[stream][ooc] onBlockedSource callback failed:', err); }
    if (input.isAborted?.()) return; // the callback may abort the load
  } else if (input.sharedBuffer) {
    sourceBacking = input.sharedBuffer;
    input.onSourceReady?.(byteSourceFromBacking(sourceBacking, 256 * 1024));
  } else {
    throw new Error('Sparse pre-pass requires either a SharedArrayBuffer or assembled file shard blocks');
  }

  const sorted = buildSortedSabIndex(
    stitched.ids,
    stitched.starts,
    stitched.lengths,
    stitched.typeIndices,
  );
  if (
    typeof SharedArrayBuffer !== 'undefined'
    && sorted.ids.buffer instanceof SharedArrayBuffer
    && sorted.starts.buffer instanceof SharedArrayBuffer
    && sorted.lengths.buffer instanceof SharedArrayBuffer
  ) {
    sparse.offerIndex(sorted.ids.buffer, sorted.starts.buffer, sorted.lengths.buffer);
  } else {
    sparse.offerSortedIndex(sorted.ids, sorted.starts, sorted.lengths);
  }

  if (options?.onEntityIndex) {
    // Preserve stitched duplicate rows for onEntityIndex (matching deliverEntityIndex) while keeping
    // the zero-copy sorted SAB fast path when all expressIds are unique.
    const hasDuplicates = sorted.uniqueCount !== stitched.ids.length;
    try {
      options.onEntityIndex(
        hasDuplicates ? stitched.ids : sorted.ids,
        hasDuplicates ? stitched.starts : sorted.starts,
        hasDuplicates ? stitched.lengths : sorted.lengths,
        stitched.oversizedIdCount,
        stitched.malformedRecordCount,
        hasDuplicates ? stitched.typeIndices : sorted.typeIndices,
        stitched.typeStrings,
      );
    } catch (err) {
      console.warn('[stream][ooc] onEntityIndex callback failed:', err);
    }
  }
  if (input.isAborted?.()) return; // the callback may abort the load
  input.onIndexReady();

  const transfers: ArrayBuffer[] = [];
  if (stitched.classes.buffer instanceof ArrayBuffer) {
    transfers.push(stitched.classes.buffer);
  }
  const msg: GeometryWorkerPrePassSparseMessage = {
    type: 'prepass-streaming-sparse',
    source: sourceBacking,
    sortedIds: sorted.ids,
    sortedStarts: sorted.starts,
    sortedLengths: sorted.lengths,
    fileIds: stitched.ids,
    fileStarts: stitched.starts,
    fileLengths: stitched.lengths,
    fileClasses: stitched.classes,
    fileTypeIndices: stitched.typeIndices,
    typeStrings: stitched.typeStrings,
    totalRecords: stitched.ids.length,
    chunkSize: 50_000,
    ...(visibilityFilter?.disabledTypes ? { disabledTypes: visibilityFilter.disabledTypes } : {}),
    ...(visibilityFilter?.skipTypeGeometry ? { skipTypeGeometry: true } : {}),
    budgetBytes: sparse.budgetBytes,
  };
  prepassWorker.postMessage(msg, transfers);
}

/** Extract shard columns + optional compressed file block piece from a worker `shard-result`. */
export function unpackShardResultMessage(msg: Record<string, unknown>): {
  columns: ShardColumns | null;
  blockPiece: FileShardBlockPiece | null;
} {
  const columns: ShardColumns | null = msg.windowRefused === true ? null : {
    ids: msg.ids as Uint32Array,
    starts: msg.starts as Uint32Array,
    lengths: msg.lengths as Uint32Array,
    classes: msg.classes as Uint8Array,
    handoff: msg.handoff as number,
    // Absent on an older wasm build: "does not report", which is not the
    // same claim as zero, but zero is all a host with no offsets can say.
    oversizedIdStarts: (msg.oversizedIdStarts as Uint32Array | undefined) ?? new Uint32Array(0),
    // Absent = "no stop reported". TODO(#3699): no wasm build sets it yet.
    malformedStart: msg.malformedStart as number | undefined,
    typeIndices: msg.typeIndices as Uint16Array | undefined,
    typeStrings: msg.typeStrings as string[] | undefined,
  };
  const blockPiece: FileShardBlockPiece | null =
    msg.compressedBlocks instanceof Uint8Array
    && msg.blockSizes instanceof Uint32Array
    && msg.storedMask instanceof Uint8Array
      ? {
          compressedBlocks: msg.compressedBlocks,
          blockSizes: msg.blockSizes,
          storedMask: msg.storedMask,
          sha256ChunkHexes: (msg.sha256ChunkHexes as string[] | undefined) ?? [],
        }
      : null;
  return { columns, blockPiece };
}

/** Dispatch aligned `File` shard scans or SAB shard scans across `workers`; returns dispatched shard count. */
export function dispatchWorkerShardScans(
  workers: readonly Worker[],
  totalBytes: number,
  fileSource: File | undefined,
  sharedBuffer: SharedArrayBuffer | null,
  windowed: boolean,
  sourceSessionId: string,
): number {
  const n = workers.length;
  const fileRanges = fileSource ? alignFileShardRanges(totalBytes, n) : null;
  const count = fileRanges ? fileRanges.length : n;
  for (let i = 0; i < count; i++) {
    if (fileSource && fileRanges) {
      const [rangeStart, rangeEnd] = fileRanges[i];
      workers[i].postMessage({ type: 'scan-file-shard' as const, file: fileSource, shardIndex: i, rangeStart, rangeEnd });
    } else {
      const rangeStart = Math.floor((i * totalBytes) / count);
      const rangeEnd = i + 1 === count ? totalBytes : Math.floor(((i + 1) * totalBytes) / count);
      workers[i].postMessage({
        type: 'scan-shard' as const, ...(windowed ? { windowed: true } : { sourceSessionId }),
        sharedBuffer: sharedBuffer!, shardIndex: i, rangeStart, rangeEnd,
      });
    }
  }
  return count;
}

/** Materialise a `File` into a `SharedArrayBuffer` on rare fallback paths. */
const MATERIALIZE_CHUNK_BYTES = 64 << 20;

/** `null` once `cancelled()` (checked around every read): an aborted load stops reading the file. */
async function materializeFileToSab(file: File, cancelled: () => boolean): Promise<SharedArrayBuffer | null> {
  if (typeof SharedArrayBuffer === 'undefined') throw new Error('SharedArrayBuffer is required for parallel geometry fallback');
  // Fill the SAB from bounded slices: never the file twice (a whole-file ArrayBuffer and its copy) at once.
  if (cancelled()) return null; // before the file-sized allocation
  const sab = new SharedArrayBuffer(file.size);
  const out = new Uint8Array(sab);
  for (let offset = 0; offset < file.size; offset += MATERIALIZE_CHUNK_BYTES) {
    if (cancelled()) return null;
    const bytes = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + MATERIALIZE_CHUNK_BYTES)).arrayBuffer());
    if (cancelled()) return null;
    out.set(countCopy('source.oocFallbackSab', bytes), offset);
  }
  return sab;
}

/**
 * Whether a failed sparse pre-pass launch restarts the whole-file pre-pass rather than failing the load: always while a
 * SAB already holds the file (the restart allocates nothing), otherwise only for refusals that restart cheaply (missing
 * shard blocks, a stale lazy chunk). Anything else, such as an out-of-memory while assembling blocks, would only fail
 * again on the whole-file copy a `File` load needs first, under a different error.
 */
export function sparseLaunchRestarts(err: unknown, hasSharedBuffer: boolean): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return hasSharedBuffer || /assembled file shard blocks|dynamically imported module|module script failed/i.test(message);
}

/**
 * Invoke `onSab` immediately when `existingSab` is ready, or materialise `file` once first and hand the new SAB to
 * `onMaterialized` (the host's parser reads it rather than the file a second time). On the materialised path a read
 * or an `onSab` throw goes to `onError`, and a `cancelled()` load (checked again around each callback) stops reading and
 * calls nothing further; the synchronous `existingSab` path lets an `onSab` throw reach the caller, as before.
 */
export function runWithMaterializedSab(
  file: File | undefined, existingSab: SharedArrayBuffer | null, onSab: (sab: SharedArrayBuffer) => void,
  onError: (err: Error) => void, onMaterialized?: (sab: SharedArrayBuffer) => void, cancelled: () => boolean = () => false,
): void {
  if (existingSab) return onSab(existingSab);
  if (!file) return onError(new Error('Parallel geometry fallback requires a SharedArrayBuffer or File source'));
  const fail = (err: unknown) => { if (!cancelled()) onError(err instanceof Error ? err : new Error(String(err))); };
  void materializeFileToSab(file, cancelled).then((sab) => {
    if (!sab || cancelled()) return;
    try { onMaterialized?.(sab); } catch (err) { console.warn('[stream][ooc] materialised-source callback failed:', err); }
    if (cancelled()) return; // onMaterialized may cancel the load
    try { onSab(sab); } catch (err) { fail(err); }
  }, fail);
}

/** Clamp a `[start, end)` file byte range and read `(offset, length)` from an `OutOfCoreByteSource`. */
export function readJobRangeFromSource(
  source: Pick<OutOfCoreByteSource, 'size' | 'read'> | null,
  start: number,
  end: number,
): Uint8Array {
  if (!source || start < 0 || start >= source.size) return new Uint8Array(0);
  const length = Math.min(end, source.size) - start;
  return length > 0 ? source.read(start, length) : new Uint8Array(0);
}
