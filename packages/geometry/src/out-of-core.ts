/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Out-of-core geometry ingest (`?perf.ooc=1`, off by default).
 *
 * A geometry worker in this mode holds neither the source file nor its own
 * entity index. It keeps a bounded sparse arena inside wasm and, before each
 * batch, reads the byte ranges of the records that batch's reference closure
 * needs: the wasm side walks references through what it already has and names
 * what is missing (`sparseExpand`), this module resolves those ids against the
 * one shared index, reads them with as few range reads as possible and installs
 * them (`sparseInstall`). The byte source is anything that can be read by
 * range synchronously in a worker; today that is the shared source buffer.
 *
 * The meshing itself is the whole-file code over a smaller source, so a batch's
 * output is byte-identical to the whole-file path (`wasm-out-of-core-contracts.mjs`).
 */

import { isWasmRuntimeTrap } from './wasm-runtime-trap.js';

/** Synchronous ranged reads over the IFC source. */
export interface OutOfCoreByteSource {
  readonly size: number;
  /** Bytes `[offset, offset + length)`. The view is only read before the next call. */
  read(offset: number, length: number): Uint8Array;
  /** Optional zero-alloc copy of `[offset, offset + length)` into `dst` at `dstOffset`. */
  readInto?(offset: number, length: number, dst: Uint8Array, dstOffset: number): number;
}

export function sabByteSource(buffer: SharedArrayBuffer): OutOfCoreByteSource {
  const view = new Uint8Array(buffer);
  return {
    size: buffer.byteLength,
    read: (offset, length) => new Uint8Array(buffer, offset, length),
    readInto: (offset, length, dst, dstOffset) => {
      if (offset < 0 || length <= 0 || offset >= buffer.byteLength) return 0;
      const slice = view.subarray(offset, Math.min(buffer.byteLength, offset + length));
      dst.set(slice, dstOffset);
      return slice.byteLength;
    },
  };
}

/** The pre-pass entity index, ascending by id, shared by every worker. */
export interface OutOfCoreIndex {
  ids: Uint32Array;
  /** File offsets. A `Float64Array` column carries a file past 4 GiB; nothing below depends on the width. */
  starts: Uint32Array | Float64Array;
  lengths: Uint32Array;
}

/** The wasm methods this module drives (`rust/wasm-bindings/src/api/gpu_meshes/sparse.rs`). */
export interface SparseSourceApi {
  sparseExpand(ids: Uint32Array, maxDepth: number): Uint32Array;
  sparseInstall(spans: Uint32Array, chunk: Uint8Array): void;
  sparseMarkAbsent(ids: Uint32Array): void;
}

export const SPARSE_FULL_CLOSURE = 0xffff_ffff;

/** Row of `id` in the ascending `ids` column, or -1. */
export function findIndexRow(ids: Uint32Array, id: number): number {
  let lo = 0;
  let hi = ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = ids[mid];
    if (v === id) return mid;
    if (v < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Galloping/finger search from `hint` when `id` is expected >= `ids[hint]` (ascending `wanted` runs). */
function findIndexRowFrom(ids: Uint32Array, id: number, hint: number): number {
  const n = ids.length;
  if (hint < 0 || hint >= n) return findIndexRow(ids, id);
  const startVal = ids[hint];
  if (id === startVal) return hint;
  if (id < startVal) return findIndexRow(ids, id);
  let lo = hint + 1;
  let step = 1;
  while (lo + step < n && ids[lo + step] < id) {
    lo += step;
    step *= 2;
  }
  let hi = Math.min(n - 1, lo + step);
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = ids[mid];
    if (v === id) return mid;
    if (v < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

export interface PlannedRead {
  offset: number;
  length: number;
  /** Flat `[id, offsetInRead, length]` triples. */
  spans: Uint32Array;
}

export interface ReadPlanOptions {
  /** Merge two records into one read when at most this many bytes lie between them. */
  gapBytes: number;
  /** Start a new read once one grows past this. */
  maxReadBytes: number;
}

/**
 * Turn a set of wanted ids into range reads: resolve each id, sort by file
 * offset and merge neighbours, so a run of records written together (the usual
 * layout for one element's geometry) costs one read.
 */
export function planReads(
  index: OutOfCoreIndex,
  wanted: Uint32Array,
  options: ReadPlanOptions,
): { reads: PlannedRead[]; absent: Uint32Array } {
  const rows: number[] = [];
  const absent: number[] = [];
  for (let i = 0; i < wanted.length; i++) {
    const row = findIndexRow(index.ids, wanted[i]);
    if (row < 0 || index.lengths[row] === 0) absent.push(wanted[i]);
    else rows.push(row);
  }
  const { starts, lengths, ids } = index;
  rows.sort((a, b) => starts[a] - starts[b]);
  const reads: PlannedRead[] = [];
  let from = 0;
  while (from < rows.length) {
    const readStart = starts[rows[from]];
    let readEnd = readStart + lengths[rows[from]];
    let to = from + 1;
    while (to < rows.length) {
      const start = starts[rows[to]];
      const end = start + lengths[rows[to]];
      if (start - readEnd > options.gapBytes || end - readStart > options.maxReadBytes) break;
      if (end > readEnd) readEnd = end;
      to++;
    }
    const spans = new Uint32Array((to - from) * 3);
    for (let k = from, o = 0; k < to; k++, o += 3) {
      const row = rows[k];
      spans[o] = ids[row];
      spans[o + 1] = starts[row] - readStart;
      spans[o + 2] = lengths[row];
    }
    reads.push({ offset: readStart, length: readEnd - readStart, spans });
    from = to;
  }
  return { reads, absent: Uint32Array.from(absent) };
}

export interface SparseFetchStats {
  /** Walk/install rounds (one per reference depth that needed a read). */
  rounds: number;
  reads: number;
  bytesRead: number;
  records: number;
  readMs: number;
}

/**
 * Default merge rule. A read is served from memory, so the gap only trades install calls against
 * copying bytes nobody asked for.
 */
export const DEFAULT_READ_PLAN: ReadPlanOptions = { gapBytes: 512, maxReadBytes: 2 * 1024 * 1024 };

/**
 * `sparseInstall`, with the whole-file path's answer to a runtime that refuses a view over shared
 * memory at the wasm boundary: the same bytes once more, as a copy.
 */
export function installChunk(api: SparseSourceApi, spans: Uint32Array, chunk: Uint8Array): void {
  try {
    api.sparseInstall(spans, chunk);
  } catch (error) {
    // A trap leaves the instance unusable: it is never the shared-view refusal, and never retried.
    if (isWasmRuntimeTrap(error) || !(chunk.buffer instanceof SharedArrayBuffer)) throw error;
    api.sparseInstall(spans, chunk.slice());
  }
}

/** Reusable scratch buffers for packed `sparseInstall` flushes (avoids 1M+ tiny FFI calls). */
export interface SparseInstallScratch {
  chunk: Uint8Array;
  spans: Uint32Array;
}

const DEFAULT_PACK_CHUNK_BYTES = 4 * 1024 * 1024;
const DEFAULT_PACK_MAX_SPANS = 65_536;

export function createSparseInstallScratch(
  chunkBytes = DEFAULT_PACK_CHUNK_BYTES,
  maxSpans = DEFAULT_PACK_MAX_SPANS,
): SparseInstallScratch {
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1) {
    throw new RangeError(`createSparseInstallScratch invalid chunkBytes: ${chunkBytes}`);
  }
  if (!Number.isInteger(maxSpans) || maxSpans < 1) {
    throw new RangeError(`createSparseInstallScratch invalid maxSpans: ${maxSpans}`);
  }
  return {
    chunk: new Uint8Array(chunkBytes),
    spans: new Uint32Array(maxSpans * 3),
  };
}

/**
 * Resolve `wanted` against `index`, sort valid records by file offset for
 * sequential cache locality, pack their raw bytes (without inter-record gaps)
 * into `scratch.chunk`, and flush in ~4 MiB `sparseInstall` FFI batches.
 */
export function installSparseIds(
  api: SparseSourceApi,
  source: OutOfCoreByteSource,
  index: OutOfCoreIndex,
  wanted: Uint32Array,
  stats: SparseFetchStats,
  scratch?: SparseInstallScratch,
): void {
  if (wanted.length === 0) return;
  const rows: number[] = [];
  const absent: number[] = [];
  let prevRow = -1;
  let prevId = -1;
  for (let i = 0; i < wanted.length; i++) {
    const id = wanted[i];
    const row = prevRow >= 0 && id > prevId
      ? findIndexRowFrom(index.ids, id, prevRow)
      : findIndexRow(index.ids, id);
    if (row >= 0) {
      prevRow = row;
      prevId = id;
    }
    if (row < 0 || index.lengths[row] === 0) absent.push(id);
    else rows.push(row);
  }
  if (rows.length > 0) {
    const { starts, lengths, ids } = index;
    let sortedByStart = true;
    for (let i = 1; i < rows.length; i++) {
      if (starts[rows[i]] < starts[rows[i - 1]]) { sortedByStart = false; break; }
    }
    if (!sortedByStart) rows.sort((a, b) => starts[a] - starts[b]);
    const buf = scratch ?? createSparseInstallScratch(
      Math.min(DEFAULT_PACK_CHUNK_BYTES, Math.max(64 * 1024, rows.length * 128)),
      Math.min(DEFAULT_PACK_MAX_SPANS, Math.max(256, rows.length)),
    );
    const maxChunk = buf.chunk.byteLength;
    const maxSpans = Math.floor(buf.spans.length / 3);
    if (maxSpans < 1) {
      throw new RangeError(`installSparseIds scratch.spans must hold at least 3 entries, got ${buf.spans.length}`);
    }
    let chunkPos = 0;
    let spanCount = 0;
    let flushMs = 0;
    const flush = () => {
      if (spanCount === 0) return;
      const ft0 = performance.now();
      installChunk(api, buf.spans.subarray(0, spanCount * 3), buf.chunk.subarray(0, chunkPos));
      flushMs += performance.now() - ft0;
      stats.reads++;
      stats.bytesRead += chunkPos;
      stats.records += spanCount;
      chunkPos = 0;
      spanCount = 0;
    };
    const hasReadInto = typeof source.readInto === 'function';
    const loopT0 = performance.now();
    for (let k = 0; k < rows.length; k++) {
      const row = rows[k];
      const id = ids[row];
      const start = starts[row];
      const len = lengths[row];
      if (len > maxChunk) {
        flush();
        const big = source.read(start, len);
        if (big.byteLength !== len) {
          throw new RangeError(`Sparse record #${id} at ${start}+${len} out of bounds (read ${big.byteLength} bytes)`);
        }
        const ft0 = performance.now();
        installChunk(api, Uint32Array.of(id, 0, big.byteLength), big);
        flushMs += performance.now() - ft0;
        stats.reads++;
        stats.bytesRead += big.byteLength;
        stats.records++;
        continue;
      }
      if (chunkPos + len > maxChunk || spanCount >= maxSpans) flush();
      let actualLen: number;
      if (hasReadInto) {
        actualLen = source.readInto!(start, len, buf.chunk, chunkPos);
      } else {
        const bytes = source.read(start, len);
        buf.chunk.set(bytes, chunkPos);
        actualLen = bytes.byteLength;
      }
      if (actualLen !== len) {
        throw new RangeError(`Sparse record #${id} at ${start}+${len} out of bounds (read ${actualLen} bytes)`);
      }
      const o = spanCount * 3;
      buf.spans[o] = id;
      buf.spans[o + 1] = chunkPos;
      buf.spans[o + 2] = actualLen;
      chunkPos += actualLen;
      spanCount++;
    }
    flush();
    stats.readMs += Math.max(0, performance.now() - loopT0 - flushMs);
  }
  if (absent.length > 0) api.sparseMarkAbsent(Uint32Array.from(absent));
}

/**
 * Install the reference closure of `roots` into the wasm sparse arena. Returns
 * once nothing reachable is missing, or, with `maxBytes` (default read plan),
 * at the first missing record whose indexed length would exceed it: that
 * record and the rest stay uninstalled, for the caller to retry or refuse.
 */
export function ensureSparseClosure(
  api: SparseSourceApi,
  source: OutOfCoreByteSource,
  index: OutOfCoreIndex,
  roots: Uint32Array,
  stats: SparseFetchStats,
  plan: ReadPlanOptions = DEFAULT_READ_PLAN,
  scratch?: SparseInstallScratch,
  maxBytes = Infinity,
): void {
  const useCustomPlan = plan !== DEFAULT_READ_PLAN;
  const startBytes = stats.bytesRead;
  let walk = roots;
  // Bounded by the file: every round installs or retires each id it was given.
  for (;;) {
    if (stats.bytesRead - startBytes >= maxBytes) return;
    const missing = api.sparseExpand(walk, SPARSE_FULL_CLOSURE);
    if (missing.length === 0) return;
    stats.rounds++;
    if (useCustomPlan) {
      const { reads, absent } = planReads(index, missing, plan);
      for (let i = 0; i < reads.length; i++) {
        const read = reads[i];
        const t0 = performance.now();
        const chunk = source.read(read.offset, read.length);
        stats.readMs += performance.now() - t0;
        if (chunk.byteLength !== read.length) {
          throw new RangeError(`Sparse read at ${read.offset}+${read.length} out of bounds (read ${chunk.byteLength} bytes)`);
        }
        installChunk(api, read.spans, chunk);
        stats.reads++;
        stats.bytesRead += chunk.byteLength;
        stats.records += read.spans.length / 3;
      }
      if (absent.length > 0) api.sparseMarkAbsent(absent);
    } else if (maxBytes === Infinity) {
      installSparseIds(api, source, index, missing, stats, scratch);
    } else {
      let allowance = maxBytes - (stats.bytesRead - startBytes), fit = 0;
      for (; fit < missing.length; fit++) {
        const row = findIndexRow(index.ids, missing[fit]);
        const len = row < 0 ? 0 : index.lengths[row]; // an absent id costs nothing: installSparseIds marks it
        if (len > allowance) break;
        allowance -= len;
      }
      installSparseIds(api, source, index, missing.subarray(0, fit), stats, scratch);
      if (fit < missing.length) return;
    }
    walk = missing;
  }
}

/** Host id to opening ids, from the pre-pass void columns. */
export function buildVoidLookup(
  voidKeys: Uint32Array,
  voidCounts: Uint32Array,
  voidValues: Uint32Array,
): Map<number, Uint32Array> {
  const lookup = new Map<number, Uint32Array>();
  let at = 0;
  for (let i = 0; i < voidKeys.length; i++) {
    const count = voidCounts[i] ?? 0;
    lookup.set(voidKeys[i], voidValues.subarray(at, at + count));
    at += count;
  }
  return lookup;
}

/** The ids a batch starts its walk from: its jobs and the openings that cut them. */
export function batchRoots(jobsFlat: Uint32Array, voids: Map<number, Uint32Array>): Uint32Array {
  const roots: number[] = [];
  for (let i = 0; i + 2 < jobsFlat.length; i += 3) {
    const id = jobsFlat[i];
    roots.push(id);
    const openings = voids.get(id);
    if (openings) for (let k = 0; k < openings.length; k++) roots.push(openings[k]);
  }
  return Uint32Array.from(roots);
}
