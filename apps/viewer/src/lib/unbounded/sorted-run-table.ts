/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * S1 Unified External Key-Sorted Run-Merge Table (`SortedRunTable`) over OPFS
 * `FileSystemSyncAccessHandle` (fixes Opus B5/B6/B7/S1 & GPT #3).
 *
 * Strict two-phase lifecycle:
 *   1. Write phase (single writer): buffers fixed-size tuples in one bounded
 *      sort buffer (<= 4 MiB), sorts in-place, and flushes immutable sorted runs.
 *   2. Finalize phase: bounded K-way merge (64 KiB per input run, multi-pass
 *      if K > 48) produces one immutable key-sorted `.sst` file + tiny in-RAM
 *      64 KiB fence array (1 key per 64 KiB page => ~100 KiB RAM at 100 GB).
 *   3. Read phase: O(1) single-page lookup (`lookupOne`) or merge-join range
 *      scan (`lookupSortedKeys`) touching only the 1–4 pages covering a tile's IDs.
 */

import { shortRead, shortWrite } from './opfs-storage-error.js';

export interface SyncAccessHandleLike {
  getSize(): number;
  read(buffer: ArrayBuffer | ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBuffer | ArrayBufferView, options?: { at?: number }): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

export const SST_PAGE_BYTES = 64 * 1024;
const MAX_MERGE_FANIN = 64;

interface RunSpan {
  offset: number;
  count: number;
}

/** In-place iterative introsort/quicksort on u32 pairs `(key, val)` stored as `Uint32Array(2*n)`. */
function sortU32Pairs(buf: Uint32Array, count: number): void {
  if (count <= 1) return;
  const stack = new Int32Array(128);
  let sp = 0;
  stack[sp++] = 0;
  stack[sp++] = count - 1;
  while (sp > 0) {
    const hi = stack[--sp]!;
    const lo = stack[--sp]!;
    if (hi - lo <= 24) {
      for (let i = lo + 1; i <= hi; i++) {
        const k = buf[i * 2]!;
        const v = buf[i * 2 + 1]!;
        let j = i - 1;
        while (j >= lo && (buf[j * 2]! > k || (buf[j * 2]! === k && buf[j * 2 + 1]! > v))) {
          buf[(j + 1) * 2] = buf[j * 2]!;
          buf[(j + 1) * 2 + 1] = buf[j * 2 + 1]!;
          j--;
        }
        buf[(j + 1) * 2] = k;
        buf[(j + 1) * 2 + 1] = v;
      }
      continue;
    }
    const mid = (lo + hi) >>> 1;
    const pk = buf[mid * 2]!;
    const pv = buf[mid * 2 + 1]!;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (buf[i * 2]! < pk || (buf[i * 2]! === pk && buf[i * 2 + 1]! < pv)) i++;
      while (buf[j * 2]! > pk || (buf[j * 2]! === pk && buf[j * 2 + 1]! > pv)) j--;
      if (i <= j) {
        const tk = buf[i * 2]!, tv = buf[i * 2 + 1]!;
        buf[i * 2] = buf[j * 2]!; buf[i * 2 + 1] = buf[j * 2 + 1]!;
        buf[j * 2] = tk; buf[j * 2 + 1] = tv;
        i++; j--;
      }
    }
    if (j - lo > hi - i) {
      if (lo < j) { stack[sp++] = lo; stack[sp++] = j; }
      if (i < hi) { stack[sp++] = i; stack[sp++] = hi; }
    } else {
      if (i < hi) { stack[sp++] = i; stack[sp++] = hi; }
      if (lo < j) { stack[sp++] = lo; stack[sp++] = j; }
    }
  }
}

export class SortedU32PairTable {
  static readonly RECORD_BYTES = 8;
  static readonly RECORDS_PER_PAGE = SST_PAGE_BYTES / 8;

  private readonly runs: RunSpan[] = [];
  private readonly sortBuf: Uint32Array;
  private readonly maxBufRecords: number;
  private bufCount = 0;
  private runWritePos = 0;
  private totalRecords = 0;
  private fences: Uint32Array = new Uint32Array(0);
  private readonly pageScratch = new Uint32Array(SortedU32PairTable.RECORDS_PER_PAGE * 2);
  private readonly pageScratchBytes = new Uint8Array(this.pageScratch.buffer);

  constructor(
    private readonly runHandle: SyncAccessHandleLike | null,
    private sstHandle: SyncAccessHandleLike,
    sortBufferBytes = 2 * 1024 * 1024,
  ) {
    this.maxBufRecords = Math.max(1024, Math.floor(sortBufferBytes / 8));
    this.sortBuf = new Uint32Array(this.maxBufRecords * 2);
  }

  get recordCount(): number { return this.totalRecords; }
  get fenceKeys(): Uint32Array { return this.fences; }

  discardPending(): void {
    this.runHandle?.truncate(0);
    this.runs.length = this.bufCount = this.runWritePos = 0;
  }

  /** Restore a read-only table from existing OPFS `.sst` file + persisted fence array. */
  loadExisting(totalRecords: number, fences: Uint32Array): void {
    const expectedBytes = totalRecords * SortedU32PairTable.RECORD_BYTES;
    const expectedPages = totalRecords === 0 ? 0 : Math.ceil(totalRecords / SortedU32PairTable.RECORDS_PER_PAGE);
    if (
      !Number.isInteger(totalRecords) || totalRecords < 0
      || this.sstHandle.getSize() < expectedBytes
      || fences.length !== expectedPages
    ) {
      throw new Error(`SortedU32PairTable: corrupt SST or fence length (size=${this.sstHandle.getSize()}, expected=${expectedBytes}, fences=${fences.length}/${expectedPages})`);
    }
    this.totalRecords = totalRecords;
    this.fences = fences;
  }

  appendBatch(keys: Uint32Array, vals: Uint32Array): void {
    const n = Math.min(keys.length, vals.length);
    for (let i = 0; i < n; i++) {
      if (this.bufCount >= this.maxBufRecords) this.flushRun();
      const o = this.bufCount * 2;
      this.sortBuf[o] = keys[i]! >>> 0;
      this.sortBuf[o + 1] = vals[i]! >>> 0;
      this.bufCount++;
    }
  }

  private flushRun(): void {
    if (this.bufCount === 0 || !this.runHandle) return;
    sortU32Pairs(this.sortBuf, this.bufCount);
    // Deduplicate identical (key, val) pairs inside the sorted run.
    let w = 0;
    for (let i = 0; i < this.bufCount; i++) {
      const k = this.sortBuf[i * 2]!, v = this.sortBuf[i * 2 + 1]!;
      if (w === 0 || this.sortBuf[(w - 1) * 2]! !== k || this.sortBuf[(w - 1) * 2 + 1]! !== v) {
        this.sortBuf[w * 2] = k; this.sortBuf[w * 2 + 1] = v; w++;
      }
    }
    const byteLen = w * 8;
    const bytes = new Uint8Array(this.sortBuf.buffer, 0, byteLen);
    const written = this.runHandle.write(bytes, { at: this.runWritePos });
    if (written !== byteLen) throw shortWrite('SortedU32PairTable: short run write', written, byteLen);
    this.runs.push({ offset: this.runWritePos, count: w });
    this.runWritePos += byteLen;
    this.bufCount = 0;
  }

  /** K-way merge all sorted runs into `sstHandle`, building the 64 KiB fence index. */
  finalize(): { totalRecords: number; fences: Uint32Array } {
    this.flushRun();
    this.sstHandle.truncate(0);
    if (this.runs.length === 0 || !this.runHandle) {
      this.totalRecords = 0;
      this.fences = new Uint32Array(0);
      this.sstHandle.flush();
      return { totalRecords: 0, fences: this.fences };
    }
    const fencesList: number[] = [];
    let sstPos = 0;
    let total = 0;

    // Multi-pass merge if runs exceed MAX_MERGE_FANIN (keeps merge RAM <= 4 MiB).
    let activeRuns = this.runs.slice();
    while (activeRuns.length > MAX_MERGE_FANIN) {
      const nextRuns: RunSpan[] = [];
      for (let g = 0; g < activeRuns.length; g += MAX_MERGE_FANIN) {
        const group = activeRuns.slice(g, g + MAX_MERGE_FANIN);
        const startOff = this.runWritePos;
        const mergedCount = this.mergeGroup(group, this.runHandle, startOff, null);
        this.runWritePos += mergedCount * 8;
        nextRuns.push({ offset: startOff, count: mergedCount });
      }
      activeRuns = nextRuns;
    }

    total = this.mergeGroup(activeRuns, this.sstHandle, 0, fencesList);
    sstPos = total * 8;
    this.sstHandle.truncate(sstPos);
    this.sstHandle.flush();
    this.runHandle.truncate(0);
    this.runHandle.flush();
    this.runs.length = 0;
    this.totalRecords = total;
    this.fences = Uint32Array.from(fencesList);
    return { totalRecords: total, fences: this.fences };
  }

  private mergeGroup(
    group: RunSpan[],
    dest: SyncAccessHandleLike,
    destStart: number,
    fencesOut: number[] | null,
  ): number {
    const k = group.length;
    const chunkRecs = 4096; // 32 KiB per run input buffer => max 1.5 MiB for K=48
    const bufs = group.map(() => new Uint32Array(chunkRecs * 2));
    const idx = new Int32Array(k);
    const len = new Int32Array(k);
    const rem = new Float64Array(k);
    const off = new Float64Array(k);
    for (let i = 0; i < k; i++) { rem[i] = group[i]!.count; off[i] = group[i]!.offset; }

    const refill = (r: number) => {
      const take = Math.min(chunkRecs, rem[r]!);
      if (take <= 0) { idx[r] = 0; len[r] = 0; return; }
      const byteLen = take * 8;
      const view = new Uint8Array(bufs[r]!.buffer, 0, byteLen);
      const got = this.runHandle!.read(view, { at: off[r]! });
      if (got !== byteLen) throw shortRead('SortedU32PairTable: short run read', got, byteLen);
      off[r] = off[r]! + byteLen;
      rem[r] = rem[r]! - take;
      idx[r] = 0;
      len[r] = take;
    };
    for (let r = 0; r < k; r++) refill(r);

    const outRecs = SortedU32PairTable.RECORDS_PER_PAGE;
    const outBuf = this.pageScratch;
    let outCount = 0;
    let totalWritten = 0;
    let writeAt = destStart;
    let lastK = -1;
    let lastV = -1;

    const flushOut = () => {
      if (outCount === 0) return;
      if (fencesOut) fencesOut.push(outBuf[0]!);
      const byteLen = outCount * 8;
      const written = dest.write(new Uint8Array(outBuf.buffer, 0, byteLen), { at: writeAt });
      if (written !== byteLen) throw shortWrite('SortedU32PairTable: short SST write', written, byteLen);
      writeAt += byteLen;
      outCount = 0;
    };

    while (true) {
      let best = -1, bestK = 0xffffffff, bestV = 0xffffffff;
      for (let r = 0; r < k; r++) {
        if (idx[r]! >= len[r]!) continue;
        const p = idx[r]! * 2;
        const rk = bufs[r]![p]!, rv = bufs[r]![p + 1]!;
        if (best === -1 || rk < bestK || (rk === bestK && rv < bestV)) {
          best = r; bestK = rk; bestV = rv;
        }
      }
      if (best === -1) break;
      idx[best] = idx[best]! + 1;
      if (idx[best]! >= len[best]!) refill(best);

      if (bestK === lastK && bestV === lastV) continue;
      lastK = bestK; lastV = bestV;
      outBuf[outCount * 2] = bestK;
      outBuf[outCount * 2 + 1] = bestV;
      outCount++;
      totalWritten++;
      if (outCount >= outRecs) flushOut();
    }
    flushOut();
    return totalWritten;
  }

  private readPage(pageIndex: number): number {
    const startRec = pageIndex * SortedU32PairTable.RECORDS_PER_PAGE;
    const count = Math.min(SortedU32PairTable.RECORDS_PER_PAGE, this.totalRecords - startRec);
    if (count <= 0) return 0;
    const byteLen = count * 8;
    const got = this.sstHandle.read(this.pageScratchBytes.subarray(0, byteLen), { at: startRec * 8 });
    if (got !== byteLen) throw shortRead('SortedU32PairTable: short SST page read', got, byteLen);
    return count;
  }

  private findFirstPage(key: number): number {
    let lo = 0, hi = this.fences.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this.fences[mid]! <= key) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    // Back up past every page starting with `key` into the preceding page so
    // matches straddling a page boundary (e.g. ending page p-1 and starting page p) are never missed.
    while (ans > 0 && this.fences[ans]! === key) ans--;
    return ans;
  }

  /** O(1) 1–2 page lookup returning all values associated with `key`. */
  lookupOne(key: number): number[] {
    if (this.totalRecords === 0 || this.fences.length === 0) return [];
    const uk = key >>> 0;
    const out: number[] = [];
    for (let pg = this.findFirstPage(uk); pg < this.fences.length; pg++) {
      if (pg > 0 && this.fences[pg]! > uk) break;
      const count = this.readPage(pg);
      let lo = 0, hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (this.pageScratch[mid * 2]! < uk) lo = mid + 1;
        else hi = mid;
      }
      while (lo < count && this.pageScratch[lo * 2]! === uk) {
        out.push(this.pageScratch[lo * 2 + 1]! >>> 0);
        lo++;
      }
      if (lo < count) break;
    }
    return out;
  }

  /** Merge-join lookup for ascending sorted `keys` — reads each touched 64 KiB page at most once! */
  lookupSortedKeys(sortedKeys: Uint32Array, maxPairs = Infinity): { keys: Uint32Array; vals: Uint32Array } {
    if (this.totalRecords === 0 || sortedKeys.length === 0 || this.fences.length === 0) {
      return { keys: new Uint32Array(0), vals: new Uint32Array(0) };
    }
    const outKeys: number[] = [];
    const outVals: number[] = [];
    let loadedPg = -1;
    let loadedCount = 0;

    for (let i = 0; i < sortedKeys.length; i++) {
      const uk = sortedKeys[i]! >>> 0;
      if (i > 0 && uk === (sortedKeys[i - 1]! >>> 0)) continue;
      for (let pg = this.findFirstPage(uk); pg < this.fences.length; pg++) {
        if (pg > 0 && this.fences[pg]! > uk) break;
        if (pg !== loadedPg) { loadedCount = this.readPage(pg); loadedPg = pg; }
        let lo = 0, hi = loadedCount;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (this.pageScratch[mid * 2]! < uk) lo = mid + 1;
          else hi = mid;
        }
        while (lo < loadedCount && this.pageScratch[lo * 2]! === uk) {
          if (outKeys.length >= maxPairs) throw new RangeError('IFC tile side-data budget exceeded');
          outKeys.push(uk);
          outVals.push(this.pageScratch[lo * 2 + 1]! >>> 0);
          lo++;
        }
        if (lo < loadedCount) break;
      }
    }
    return { keys: Uint32Array.from(outKeys), vals: Uint32Array.from(outVals) };
  }

  /**
   * Streaming O(1)-RAM scan over finalized SST pages returning the first key
   * paired with `targetVal`, or `null` if absent or non-uint32.
   */
  findFirstKeyForValue(targetVal: number): number | null {
    if (this.totalRecords === 0 || this.fences.length === 0) return null;
    if (!Number.isInteger(targetVal) || targetVal < 0 || targetVal > 0xffffffff) return null;
    const uv = targetVal >>> 0;
    for (let pg = 0; pg < this.fences.length; pg++) {
      const count = this.readPage(pg);
      for (let i = 0; i < count; i++) {
        if ((this.pageScratch[i * 2 + 1]! >>> 0) === uv) {
          return this.pageScratch[i * 2]! >>> 0;
        }
      }
    }
    return null;
  }

  /** The first key of each of these values, as `[key, value, ...]`. One scan for all, so many take no longer than one. */
  findFirstKeysForValues(values: Uint32Array): Uint32Array {
    const left = new Set(values), found: number[] = [];
    for (let pg = 0; pg < this.fences.length && left.size; pg++) {
      const count = this.readPage(pg);
      for (let i = 0; i < count; i++) {
        const value = this.pageScratch[i * 2 + 1]! >>> 0;
        if (left.delete(value)) found.push(this.pageScratch[i * 2]! >>> 0, value);
      }
    }
    return Uint32Array.from(found);
  }
}
