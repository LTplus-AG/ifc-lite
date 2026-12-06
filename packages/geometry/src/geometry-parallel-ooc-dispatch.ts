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

import { alignFileShardRanges } from './shard-file-scan.js';
import type { ShardColumns } from './shard-stitch.js';
import type { SharedSourceBacking } from './blocked-source.js';
import type { SparsePool } from './geometry-parallel-sparse.js';
import type { ProcessParallelOptions } from './geometry-parallel-options.js';
import type { StitchedShards } from './shard-stitch.js';
import {
  assembleBlockedSource,
  buildSortedSabIndex,
  type FileShardBlockPiece,
} from './shard-stitch-index.js';
import type { GeometryWorkerPrePassSparseMessage } from './worker-sparse-prepass.js';

const LOCALITY_FIRST_WAVE_MAX_JOBS = 2048;
const LOCALITY_BLOCK_JOBS = 2048;

/**
 * Partition `jobs` across `workerCount` sparse workers.
 * Small first-wave chunks interleave for fast TTFG; larger chunks split into
 * contiguous ~2,048-job runs assigned round-robin so every worker reads a
 * tight byte locality (minimizing 64 KiB block re-inflation and arena resets)
 * while still balancing CSG-heavy clusters.
 */
export function dispatchSparseLocalityChunk(
  jobs: Uint32Array,
  workerCount: number,
  postChunk: (workerIndex: number, sub: Uint32Array) => void,
): void {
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
      postChunk(i, sub);
    }
    return;
  }

  const blockJobs = Math.max(
    512,
    Math.min(LOCALITY_BLOCK_JOBS, Math.ceil(totalSubJobs / (workerCount * 4))),
  );
  const ranges: Array<Array<[number, number]>> = Array.from({ length: workerCount }, () => []);
  const totals = new Int32Array(workerCount);
  let blockIdx = 0;
  for (let start = 0; start < totalSubJobs; start += blockJobs, blockIdx++) {
    const end = Math.min(totalSubJobs, start + blockJobs);
    const w = blockIdx % workerCount;
    ranges[w].push([start, end]);
    totals[w] += end - start;
  }

  for (let w = 0; w < workerCount; w++) {
    const count = totals[w];
    if (count === 0) continue;
    const sub = new Uint32Array(count * 3);
    let dst = 0;
    for (const [start, end] of ranges[w]) {
      const slice = jobs.subarray(start * 3, end * 3);
      sub.set(slice, dst);
      dst += slice.length;
    }
    postChunk(w, sub);
  }
}

export interface SparsePrepassDispatchInput {
  stitched: StitchedShards;
  filePieces: readonly FileShardBlockPiece[] | null;
  fileSize: number;
  sharedBuffer: SharedArrayBuffer | null;
  sparse: SparsePool;
  visibilityFilter?: { disabledTypes?: string[]; skipTypeGeometry?: boolean };
  options?: Pick<ProcessParallelOptions, 'onEntityIndex' | 'onBlockedSource'>;
  prepassWorker: Worker;
  onIndexReady: () => void;
}

/**
 * Assemble the shared compressed source (on file-backed loads), sort/dedupe
 * the stitched SAB index ONCE, fire `onBlockedSource` + `onEntityIndex`,
 * offer the sorted index to `sparse`, and dispatch `prepass-streaming-sparse`.
 */
export async function launchSparsePrepass(input: SparsePrepassDispatchInput): Promise<void> {
  const { stitched, filePieces, fileSize, sparse, visibilityFilter, options, prepassWorker } = input;
  let sourceBacking: SharedSourceBacking;
  if (filePieces && filePieces.length > 0) {
    const { blockedSource, placementIdentity } = await assembleBlockedSource(filePieces, fileSize);
    sourceBacking = blockedSource;
    sparse.setSource(blockedSource);
    try {
      options?.onBlockedSource?.(blockedSource, placementIdentity);
    } catch (err) {
      console.warn('[stream][ooc] onBlockedSource callback failed:', err);
    }
  } else if (input.sharedBuffer) {
    sourceBacking = input.sharedBuffer;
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
    sorted.ids.buffer instanceof SharedArrayBuffer
    && sorted.starts.buffer instanceof SharedArrayBuffer
    && sorted.lengths.buffer instanceof SharedArrayBuffer
  ) {
    sparse.offerIndex(sorted.ids.buffer, sorted.starts.buffer, sorted.lengths.buffer);
  } else {
    sparse.offerSortedIndex(sorted.ids, sorted.starts, sorted.lengths);
  }

  if (options?.onEntityIndex) {
    try {
      options.onEntityIndex(
        sorted.ids,
        sorted.starts,
        sorted.lengths,
        stitched.oversizedIdCount,
        stitched.malformedRecordCount,
        sorted.typeIndices,
        stitched.typeStrings,
      );
    } catch (err) {
      console.warn('[stream][ooc] onEntityIndex callback failed:', err);
    }
  }
  input.onIndexReady();

  const transfers: ArrayBuffer[] = [];
  if (typeof SharedArrayBuffer === 'undefined' || !(stitched.classes.buffer instanceof SharedArrayBuffer)) {
    transfers.push(stitched.classes.buffer as ArrayBuffer);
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
    fileTypeIndices: stitched.typeIndices!,
    typeStrings: stitched.typeStrings!,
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
    oversizedIdStarts: (msg.oversizedIdStarts as Uint32Array | undefined) ?? new Uint32Array(0),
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

/** Dispatch either aligned `File` shard scans or SAB shard scans across `workers`. */
export function dispatchWorkerShardScans(
  workers: readonly Worker[],
  totalBytes: number,
  fileSource: File | undefined,
  sharedBuffer: SharedArrayBuffer | null,
  windowed: boolean,
  sourceSessionId: string,
): void {
  const n = workers.length;
  const fileRanges = fileSource ? alignFileShardRanges(totalBytes, n) : null;
  for (let i = 0; i < n; i++) {
    if (fileSource && fileRanges) {
      const [rangeStart, rangeEnd] = fileRanges[i];
      workers[i].postMessage({ type: 'scan-file-shard' as const, file: fileSource, shardIndex: i, rangeStart, rangeEnd });
    } else {
      const rangeStart = Math.floor((i * totalBytes) / n);
      const rangeEnd = i + 1 === n ? totalBytes : Math.floor(((i + 1) * totalBytes) / n);
      workers[i].postMessage({
        type: 'scan-shard' as const, ...(windowed ? { windowed: true } : { sourceSessionId }),
        sharedBuffer: sharedBuffer!, shardIndex: i, rangeStart, rangeEnd,
      });
    }
  }
}

/** Materialise a `File` into a `SharedArrayBuffer` on the rare shard-stitch fallback path. */
export async function materializeFileToSab(file: File): Promise<SharedArrayBuffer> {
  const ab = await file.arrayBuffer();
  const sab = new SharedArrayBuffer(ab.byteLength);
  new Uint8Array(sab).set(new Uint8Array(ab));
  return sab;
}
