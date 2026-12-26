/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * S1 External Key-Sorted 64-bit GUID Hash Table (`(hashHi, hashLo) -> expressId`)
 * over OPFS `FileSystemSyncAccessHandle`.
 */

import { shortRead, shortWrite } from './opfs-storage-error.js';
import { SST_PAGE_BYTES, type SyncAccessHandleLike } from './sorted-run-table.js';

const MAX_MERGE_FANIN = 64;

interface RunSpan {
  offset: number;
  count: number;
}

function cmpGuidAt(buf: Uint32Array, a: number, bh: number, bl: number, bv: number): number {
  const ah = buf[a * 3]!, al = buf[a * 3 + 1]!;
  if (ah !== bh) return ah < bh ? -1 : 1;
  if (al !== bl) return al < bl ? -1 : 1;
  const av = buf[a * 3 + 2]!;
  return av === bv ? 0 : (av < bv ? -1 : 1);
}

function sortGuidTriples(buf: Uint32Array, count: number): void {
  if (count <= 1) return;
  const stack = new Int32Array(128);
  let sp = 0;
  stack[sp++] = 0; stack[sp++] = count - 1;
  while (sp > 0) {
    const hi = stack[--sp]!, lo = stack[--sp]!;
    if (hi - lo <= 24) {
      for (let i = lo + 1; i <= hi; i++) {
        const h = buf[i * 3]!, l = buf[i * 3 + 1]!, v = buf[i * 3 + 2]!;
        let j = i - 1;
        while (j >= lo && cmpGuidAt(buf, j, h, l, v) > 0) {
          buf[(j + 1) * 3] = buf[j * 3]!;
          buf[(j + 1) * 3 + 1] = buf[j * 3 + 1]!;
          buf[(j + 1) * 3 + 2] = buf[j * 3 + 2]!;
          j--;
        }
        buf[(j + 1) * 3] = h; buf[(j + 1) * 3 + 1] = l; buf[(j + 1) * 3 + 2] = v;
      }
      continue;
    }
    const mid = (lo + hi) >>> 1;
    const ph = buf[mid * 3]!, pl = buf[mid * 3 + 1]!, pv = buf[mid * 3 + 2]!;
    let i = lo, j = hi;
    while (i <= j) {
      while (cmpGuidAt(buf, i, ph, pl, pv) < 0) i++;
      while (cmpGuidAt(buf, j, ph, pl, pv) > 0) j--;
      if (i <= j) {
        for (let c = 0; c < 3; c++) {
          const t = buf[i * 3 + c]!; buf[i * 3 + c] = buf[j * 3 + c]!; buf[j * 3 + c] = t;
        }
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

/** Exact FNV-1a 64-bit hash matching Rust `unbounded_scan_parse::fnv1a64`. */
export function fnv1a64Ascii(str: string): { hi: number; lo: number } {
  let h = 0xcbf29ce484222325n;
  const prime = 0x00000100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i) & 0xff);
    h = (h * prime) & mask;
  }
  return {
    lo: Number(h & 0xffffffffn) >>> 0,
    hi: Number((h >> 32n) & 0xffffffffn) >>> 0,
  };
}

export class SortedGuidTable {
  static readonly RECORD_BYTES = 12;
  static readonly RECORDS_PER_PAGE = Math.floor(SST_PAGE_BYTES / 12);

  private readonly runs: RunSpan[] = [];
  private readonly sortBuf: Uint32Array;
  private readonly maxBufRecords: number;
  private bufCount = 0;
  private runWritePos = 0;
  private totalRecords = 0;
  private fenceHi: Uint32Array = new Uint32Array(0);
  private fenceLo: Uint32Array = new Uint32Array(0);
  private readonly pageScratch = new Uint32Array(SortedGuidTable.RECORDS_PER_PAGE * 3);
  private readonly pageScratchBytes = new Uint8Array(this.pageScratch.buffer);

  discardPending(): void {
    this.runHandle?.truncate(0);
    this.runs.length = this.bufCount = this.runWritePos = 0;
  }

  constructor(
    private readonly runHandle: SyncAccessHandleLike | null,
    private readonly sstHandle: SyncAccessHandleLike,
    sortBufferBytes = 3 * 1024 * 1024,
  ) {
    this.maxBufRecords = Math.max(1024, Math.floor(sortBufferBytes / 12));
    this.sortBuf = new Uint32Array(this.maxBufRecords * 3);
  }

  get recordCount(): number { return this.totalRecords; }
  get fences(): { hi: Uint32Array; lo: Uint32Array } { return { hi: this.fenceHi, lo: this.fenceLo }; }

  loadExisting(totalRecords: number, fenceHi: Uint32Array, fenceLo: Uint32Array): void {
    const expectedBytes = totalRecords * SortedGuidTable.RECORD_BYTES;
    const expectedPages = totalRecords === 0 ? 0 : Math.ceil(totalRecords / SortedGuidTable.RECORDS_PER_PAGE);
    if (
      !Number.isInteger(totalRecords) || totalRecords < 0
      || this.sstHandle.getSize() < expectedBytes
      || fenceHi.length !== expectedPages || fenceLo.length !== expectedPages
    ) {
      throw new Error(`SortedGuidTable: corrupt SST or fence lengths (size=${this.sstHandle.getSize()}, expected=${expectedBytes}, fences=${fenceHi.length}/${fenceLo.length}/${expectedPages})`);
    }
    this.totalRecords = totalRecords; this.fenceHi = fenceHi; this.fenceLo = fenceLo;
  }

  appendBatch(hashLo: Uint32Array, hashHi: Uint32Array, ids: Uint32Array): void {
    const n = Math.min(hashLo.length, hashHi.length, ids.length);
    for (let i = 0; i < n; i++) {
      if (this.bufCount >= this.maxBufRecords) this.flushRun();
      const o = this.bufCount * 3;
      this.sortBuf[o] = hashHi[i]! >>> 0;
      this.sortBuf[o + 1] = hashLo[i]! >>> 0;
      this.sortBuf[o + 2] = ids[i]! >>> 0;
      this.bufCount++;
    }
  }

  private flushRun(): void {
    if (this.bufCount === 0 || !this.runHandle) return;
    sortGuidTriples(this.sortBuf, this.bufCount);
    const byteLen = this.bufCount * 12;
    const written = this.runHandle.write(new Uint8Array(this.sortBuf.buffer, 0, byteLen), { at: this.runWritePos });
    if (written !== byteLen) throw shortWrite('SortedGuidTable: short run write', written, byteLen);
    this.runs.push({ offset: this.runWritePos, count: this.bufCount });
    this.runWritePos += byteLen;
    this.bufCount = 0;
  }

  finalize(): { totalRecords: number; fenceHi: Uint32Array; fenceLo: Uint32Array } {
    this.flushRun();
    this.sstHandle.truncate(0);
    if (this.runs.length === 0 || !this.runHandle) {
      this.totalRecords = 0; this.fenceHi = new Uint32Array(0); this.fenceLo = new Uint32Array(0);
      this.sstHandle.flush();
      return { totalRecords: 0, fenceHi: this.fenceHi, fenceLo: this.fenceLo };
    }
    let activeRuns = this.runs.slice();
    while (activeRuns.length > MAX_MERGE_FANIN) {
      const next: RunSpan[] = [];
      for (let g = 0; g < activeRuns.length; g += MAX_MERGE_FANIN) {
        const startOff = this.runWritePos;
        const cnt = this.mergeGroup(activeRuns.slice(g, g + MAX_MERGE_FANIN), this.runHandle, startOff, null, null);
        this.runWritePos += cnt * 12;
        next.push({ offset: startOff, count: cnt });
      }
      activeRuns = next;
    }
    const fHi: number[] = [], fLo: number[] = [];
    const total = this.mergeGroup(activeRuns, this.sstHandle, 0, fHi, fLo);
    this.sstHandle.truncate(total * 12);
    this.sstHandle.flush();
    this.runHandle.truncate(0);
    this.runHandle.flush();
    this.runs.length = 0;
    this.totalRecords = total;
    this.fenceHi = Uint32Array.from(fHi);
    this.fenceLo = Uint32Array.from(fLo);
    return { totalRecords: total, fenceHi: this.fenceHi, fenceLo: this.fenceLo };
  }

  private mergeGroup(
    group: RunSpan[],
    dest: SyncAccessHandleLike,
    destStart: number,
    fHi: number[] | null,
    fLo: number[] | null,
  ): number {
    const k = group.length, chunkRecs = 2048;
    const bufs = group.map(() => new Uint32Array(chunkRecs * 3));
    const idx = new Int32Array(k), len = new Int32Array(k);
    const rem = new Float64Array(k), off = new Float64Array(k);
    for (let i = 0; i < k; i++) { rem[i] = group[i]!.count; off[i] = group[i]!.offset; }
    const refill = (r: number) => {
      const take = Math.min(chunkRecs, rem[r]!);
      if (take <= 0) { idx[r] = 0; len[r] = 0; return; }
      const byteLen = take * 12;
      const got = this.runHandle!.read(new Uint8Array(bufs[r]!.buffer, 0, byteLen), { at: off[r]! });
      if (got !== byteLen) throw shortRead('SortedGuidTable: short run read', got, byteLen);
      off[r] = off[r]! + byteLen; rem[r] = rem[r]! - take; idx[r] = 0; len[r] = take;
    };
    for (let r = 0; r < k; r++) refill(r);

    const outBuf = this.pageScratch, outCap = SortedGuidTable.RECORDS_PER_PAGE;
    let outCount = 0, total = 0, writeAt = destStart;
    let lastH = -1, lastL = -1, lastV = -1;
    const flush = () => {
      if (outCount === 0) return;
      if (fHi && fLo) { fHi.push(outBuf[0]!); fLo.push(outBuf[1]!); }
      const byteLen = outCount * 12;
      const written = dest.write(new Uint8Array(outBuf.buffer, 0, byteLen), { at: writeAt });
      if (written !== byteLen) throw shortWrite('SortedGuidTable: short SST write', written, byteLen);
      writeAt += byteLen; outCount = 0;
    };
    while (true) {
      let best = -1, bh = 0xffffffff, bl = 0xffffffff, bv = 0xffffffff;
      for (let r = 0; r < k; r++) {
        if (idx[r]! >= len[r]!) continue;
        const p = idx[r]! * 3;
        const rh = bufs[r]![p]!, rl = bufs[r]![p + 1]!, rv = bufs[r]![p + 2]!;
        if (best === -1 || rh < bh || (rh === bh && (rl < bl || (rl === bl && rv < bv)))) {
          best = r; bh = rh; bl = rl; bv = rv;
        }
      }
      if (best === -1) break;
      idx[best] = idx[best]! + 1;
      if (idx[best]! >= len[best]!) refill(best);
      if (bh === lastH && bl === lastL && bv === lastV) continue;
      lastH = bh; lastL = bl; lastV = bv;
      outBuf[outCount * 3] = bh; outBuf[outCount * 3 + 1] = bl; outBuf[outCount * 3 + 2] = bv;
      outCount++; total++;
      if (outCount >= outCap) flush();
    }
    flush();
    return total;
  }

  /** O(1) 1-page lookup returning candidate `expressId`s matching 64-bit GUID hash `(hashHi, hashLo)`. */
  lookupCandidates(hashHi: number, hashLo: number): number[] {
    if (this.totalRecords === 0 || this.fenceHi.length === 0) return [];
    const uh = hashHi >>> 0, ul = hashLo >>> 0;
    let lo = 0, hi = this.fenceHi.length - 1, pg = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const fh = this.fenceHi[mid]!, fl = this.fenceLo[mid]!;
      if (fh < uh || (fh === uh && fl <= ul)) { pg = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    while (pg > 0 && this.fenceHi[pg]! === uh && this.fenceLo[pg]! === ul) pg--;
    const out: number[] = [];
    for (; pg < this.fenceHi.length; pg++) {
      if (pg > 0 && (this.fenceHi[pg]! > uh || (this.fenceHi[pg]! === uh && this.fenceLo[pg]! > ul))) break;
      const startRec = pg * SortedGuidTable.RECORDS_PER_PAGE;
      const count = Math.min(SortedGuidTable.RECORDS_PER_PAGE, this.totalRecords - startRec);
      const byteLen = count * 12;
      const got = this.sstHandle.read(this.pageScratchBytes.subarray(0, byteLen), { at: startRec * 12 });
      if (got !== byteLen) throw shortRead('SortedGuidTable: short SST page read', got, byteLen);
      let l = 0, r = count;
      while (l < r) {
        const m = (l + r) >>> 1;
        const mh = this.pageScratch[m * 3]!, ml = this.pageScratch[m * 3 + 1]!;
        if (mh < uh || (mh === uh && ml < ul)) l = m + 1; else r = m;
      }
      while (l < count && this.pageScratch[l * 3]! === uh && this.pageScratch[l * 3 + 1]! === ul) {
        out.push(this.pageScratch[l * 3 + 2]! >>> 0);
        l++;
      }
      if (l < count) break;
    }
    return out;
  }
}
