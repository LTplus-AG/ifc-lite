/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 64-bit monotonic-run entity block index (`blocks.bin`) for `?perf.unbounded=1`.
 *
 * Each 256 KiB monotonic run of STEP entities takes 20 bytes in RAM (`minId`,
 * `maxId`, `startLo`, `startHi`, `byteLen`) + 4 bytes `prefixMaxId` for exact
 * interval search even when a file contains out-of-order runs (~9.6 MiB at 100 GB).
 * Zero `Uint32Array` file-offset truncation — all offsets use exact IEEE-754 f64
 * integers (safe up to 2^53 = 9 PB).
 *
 * An index with a limit joins neighbouring blocks when it is full (`entity-block-merge.ts`). The ids inside such a
 * block do not ascend.
 */

import { mergeNeighbours, MERGE_STEPS } from './entity-block-merge.js';

export interface EntityBlockSpan {
  start: number;
  byteLength: number;
}

/** A block with the lowest and the highest id in it. */
export interface EntityBlock extends EntityBlockSpan {
  minId: number;
  maxId: number;
}

export interface SerializedEntityBlocks {
  count: number;
  disjoint: boolean;
  minIds: Uint32Array;
  maxIds: Uint32Array;
  startLo: Uint32Array;
  startHi: Uint32Array;
  byteLens: Uint32Array;
  prefixMaxIds: Uint32Array;
}

const TWO32 = 4294967296;
const BLOCKS_PER_LOOKUP_GROUP = 8;
/** Each join frees at least half of what came since the last one, so an index with room left does with fewer. */
const MAX_TIGHT_MERGES = 24;

export class EntityBlockIndex {
  private cap: number;
  private len = 0;
  private minIds: Uint32Array;
  private maxIds: Uint32Array;
  private startLo: Uint32Array;
  private startHi: Uint32Array;
  private byteLens: Uint32Array;
  private prefixMaxIds: Uint32Array = new Uint32Array(0);
  private disjoint = true;
  private lookupTree?: { groupCount: number; maxIds: Uint32Array; minStarts: Float64Array };
  private mergeStep = 0;
  private merges = 0;
  private tightMerges = 0;

  /** With `maxBlocks`, blocks have to be appended in the order of the file. */
  constructor(initialCap = 4096, private readonly maxBlocks = Infinity) {
    this.cap = Math.max(64, initialCap);
    this.minIds = new Uint32Array(this.cap);
    this.maxIds = new Uint32Array(this.cap);
    this.startLo = new Uint32Array(this.cap);
    this.startHi = new Uint32Array(this.cap);
    this.byteLens = new Uint32Array(this.cap);
  }

  static fromSerialized(s: SerializedEntityBlocks): EntityBlockIndex {
    const idx = new EntityBlockIndex(Math.max(64, s.count));
    idx.len = s.count;
    idx.disjoint = s.disjoint;
    idx.minIds.set(s.minIds.subarray(0, s.count));
    idx.maxIds.set(s.maxIds.subarray(0, s.count));
    idx.startLo.set(s.startLo.subarray(0, s.count));
    idx.startHi.set(s.startHi.subarray(0, s.count));
    idx.byteLens.set(s.byteLens.subarray(0, s.count));
    if (s.prefixMaxIds.length >= s.count) {
      idx.prefixMaxIds = s.prefixMaxIds.slice(0, s.count);
    } else {
      const pmax = new Uint32Array(s.count);
      let running = 0;
      for (let i = 0; i < s.count; i++) {
        const mx = s.maxIds[i]!;
        if (mx > running) running = mx;
        pmax[i] = running;
      }
      idx.prefixMaxIds = pmax;
    }
    return idx;
  }

  get blockCount(): number { return this.len; }
  /** How often blocks were joined. Each time, all that were there before are replaced. */
  get mergeCount(): number { return this.merges; }
  get isDisjoint(): boolean { return this.disjoint; }
  /** Highest express id in a finalized index; 0 when it holds no block. */
  get maxId(): number { return this.prefixMaxIds[this.len - 1] ?? 0; }

  appendBatch(
    minIds: Uint32Array,
    maxIds: Uint32Array,
    startLo: Uint32Array,
    startHi: Uint32Array,
    byteLens: Uint32Array,
  ): void {
    const n = Math.min(minIds.length, maxIds.length, startLo.length, startHi.length, byteLens.length);
    for (let from = 0, to = 0; from < n; from = to) {
      if (this.len >= this.maxBlocks) this.makeRoom();
      to = Math.min(n, from + this.maxBlocks - this.len);
      const end = this.len + to - from;
      this.lookupTree = undefined;
      if (end > this.cap) {
        let next = Math.max(64, this.cap * 2);
        while (next < end) next *= 2;
        this.grow(next);
      }
      this.minIds.set(minIds.subarray(from, to), this.len);
      this.maxIds.set(maxIds.subarray(from, to), this.len);
      this.startLo.set(startLo.subarray(from, to), this.len);
      this.startHi.set(startHi.subarray(from, to), this.len);
      this.byteLens.set(byteLens.subarray(from, to), this.len);
      this.len = end;
    }
  }

  /**
   * Join blocks until a quarter of the limit is free again, so that this happens rarely. When no step frees that much,
   * less will do, but only so many times: each join goes over all blocks.
   */
  private makeRoom(): void {
    this.merges++;
    const { minIds, maxIds, startLo, startHi, byteLens } = this, last = MERGE_STEPS.length - 1;
    for (; ; this.mergeStep++) {
      const { bytes, gap } = MERGE_STEPS[this.mergeStep]!;
      this.len = mergeNeighbours({ minIds, maxIds, startLo, startHi, byteLens }, this.len, bytes, gap);
      if (this.len <= this.maxBlocks * 0.75) return;
      if (this.mergeStep < last) continue;
      if (this.len < this.maxBlocks && this.tightMerges++ < MAX_TIGHT_MERGES) return;
      throw new RangeError('IFC block index budget exceeded');
    }
  }

  private grow(nextCap: number): void {
    const growU32 = (src: Uint32Array) => { const d = new Uint32Array(nextCap); d.set(src.subarray(0, this.len)); return d; };
    this.minIds = growU32(this.minIds);
    this.maxIds = growU32(this.maxIds);
    this.startLo = growU32(this.startLo);
    this.startHi = growU32(this.startHi);
    this.byteLens = growU32(this.byteLens);
    this.cap = nextCap;
  }

  /** Sort monotonic runs by `minId` and build `prefixMaxIds` for O(log B) lookup. */
  finalize(): SerializedEntityBlocks {
    const n = this.len;
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => (this.minIds[a]! - this.minIds[b]!) || (this.maxIds[a]! - this.maxIds[b]!));

    const minIds = new Uint32Array(n);
    const maxIds = new Uint32Array(n);
    const startLo = new Uint32Array(n);
    const startHi = new Uint32Array(n);
    const byteLens = new Uint32Array(n);
    const prefixMaxIds = new Uint32Array(n);
    let pmax = 0;
    let disjoint = true;

    for (let i = 0; i < n; i++) {
      const s = order[i]!;
      const mn = this.minIds[s]!;
      const mx = this.maxIds[s]!;
      minIds[i] = mn;
      maxIds[i] = mx;
      startLo[i] = this.startLo[s]!;
      startHi[i] = this.startHi[s]!;
      byteLens[i] = this.byteLens[s]!;
      if (i > 0 && mn <= pmax) disjoint = false;
      if (mx > pmax) pmax = mx;
      prefixMaxIds[i] = pmax;
    }
    this.minIds = minIds;
    this.maxIds = maxIds;
    this.startLo = startLo;
    this.startHi = startHi;
    this.byteLens = byteLens;
    this.prefixMaxIds = prefixMaxIds;
    this.disjoint = disjoint;
    this.lookupTree = undefined;
    this.cap = n;
    return this.serialize();
  }

  serialize(): SerializedEntityBlocks {
    return {
      count: this.len,
      disjoint: this.disjoint,
      minIds: this.minIds.subarray(0, this.len),
      maxIds: this.maxIds.subarray(0, this.len),
      startLo: this.startLo.subarray(0, this.len),
      startHi: this.startHi.subarray(0, this.len),
      byteLens: this.byteLens.subarray(0, this.len),
      prefixMaxIds: this.prefixMaxIds.subarray(0, this.len),
    };
  }

  private lastStartingBeforeOrAt(uid: number): number {
    // Upper bound: last block with minIds[i] <= uid.
    let lo = 0, hi = this.len - 1, right = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this.minIds[mid]! <= uid) { right = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return right;
  }

  private rowStart(row: number): number {
    return this.startLo[row]! + this.startHi[row]! * TWO32;
  }

  private span(row: number): EntityBlockSpan {
    return { start: this.rowStart(row), byteLength: this.byteLens[row]! };
  }

  /** Return all 64-bit byte spans that can contain `expressId` (typically 1 span). */
  findSpansForId(expressId: number, probes?: { remaining: number }): EntityBlockSpan[] {
    return [...this.findSpansForSortedIds(Uint32Array.of(expressId), probes)];
  }

  /** Group maxima and min start offsets let broad ranges coexist with unrelated
   * ranges and prune blocks at or after a byte cutoff. Built only for overlapping inputs. */
  private buildLookupTree() {
    let groupCount = 1;
    while (groupCount * BLOCKS_PER_LOOKUP_GROUP < this.len) groupCount *= 2;
    const maxIds = new Uint32Array(groupCount * 2);
    const minStarts = new Float64Array(groupCount * 2).fill(Infinity);
    for (let i = 0; i < this.len; i++) {
      const leaf = groupCount + Math.floor(i / BLOCKS_PER_LOOKUP_GROUP);
      maxIds[leaf] = Math.max(maxIds[leaf]!, this.maxIds[i]!);
      const start = this.rowStart(i);
      if (start < minStarts[leaf]!) minStarts[leaf] = start;
    }
    for (let i = groupCount - 1; i >= 1; i--) {
      maxIds[i] = Math.max(maxIds[2 * i]!, maxIds[2 * i + 1]!);
      minStarts[i] = Math.min(minStarts[2 * i]!, minStarts[2 * i + 1]!);
    }
    return { groupCount, maxIds, minStarts };
  }

  /** Visit each candidate block once for a sorted batch of IDs. */
  *findSpansForSortedIds(sortedIds: Uint32Array, probes?: { remaining: number }): Iterable<EntityBlockSpan> {
    for (const row of this.rowsFor(sortedIds, probes)) yield this.span(row);
  }

  /** Visit each candidate block (optionally strictly before `maxStart`) once for a sorted batch of IDs, charging `probes` on overlapping lookups. */
  *findBlocksForSortedIds(sortedIds: Uint32Array, probes?: { remaining: number }, maxStart = Infinity): Iterable<EntityBlock> {
    for (const row of this.rowsFor(sortedIds, probes, maxStart)) {
      yield { ...this.span(row), minId: this.minIds[row]!, maxId: this.maxIds[row]! };
    }
  }

  /** Every block that can hold one of the ids, once, in the order of the file. Nothing when it takes more than `probes` to tell. */
  blocksInFileOrder(sortedIds: Uint32Array, probes: number): EntityBlock[] | undefined {
    const blocks: EntityBlock[] = [];
    try {
      for (const row of this.rowsFor(sortedIds, { remaining: probes })) {
        if (blocks.length >= probes) return undefined;
        blocks.push({ ...this.span(row), minId: this.minIds[row]!, maxId: this.maxIds[row]! });
      }
    } catch (error) {
      if (error instanceof RangeError) return undefined;
      throw error;
    }
    return blocks.sort((a, b) => a.start - b.start);
  }

  private *rowsFor(sortedIds: Uint32Array, probes?: { remaining: number }, maxStart = Infinity): Iterable<number> {
    if (!this.disjoint) {
      yield* this.overlappingRows(sortedIds, probes, maxStart);
      return;
    }
    let previous = -1;
    for (const id of sortedIds) {
      const row = this.lastStartingBeforeOrAt(id);
      if (row === previous || row < 0 || id > this.maxIds[row]! || this.rowStart(row) >= maxStart) continue;
      previous = row;
      yield row;
    }
  }

  private *overlappingRows(sortedIds: Uint32Array, probes?: { remaining: number }, maxStart = Infinity): Iterable<number> {
    if (!sortedIds.length || !this.len || this.prefixMaxIds[this.len - 1]! < sortedIds[0]!) return;
    const charge = () => {
      if (probes && --probes.remaining < 0) throw new RangeError('IFC block lookup budget exceeded');
    };
    // When each prefix walk fits in one group's worth of blocks, use the narrow
    // scan without building the tree; multi-ID `maxStart` queries always use the
    // tree so `minStarts` prunes trailing subtrees in O(log N).
    const ends = new Int32Array(sortedIds.length);
    let narrow = maxStart === Infinity || sortedIds.length === 1;
    if (narrow) {
      for (let j = 0; j < sortedIds.length; j++) {
        const id = sortedIds[j]!;
        const right = this.lastStartingBeforeOrAt(id);
        ends[j] = right;
        if (right >= BLOCKS_PER_LOOKUP_GROUP && this.prefixMaxIds[right - BLOCKS_PER_LOOKUP_GROUP]! >= id) {
          narrow = false;
          break;
        }
      }
    }
    if (narrow) {
      let previous = -1;
      for (let j = 0; j < sortedIds.length; j++) {
        const id = sortedIds[j]!;
        for (let i = ends[j]!; i > previous && this.prefixMaxIds[i]! >= id; i--) {
          charge();
          if (this.maxIds[i]! >= id && this.rowStart(i) < maxStart) yield i;
        }
        previous = ends[j]!;
      }
      return;
    }
    const { groupCount, maxIds, minStarts } = this.lookupTree ??= this.buildLookupTree();
    const lowerBound = (id: number, start: number, end: number) => {
      while (start < end) {
        const mid = (start + end) >>> 1;
        if (sortedIds[mid]! < id) start = mid + 1;
        else end = mid;
      }
      return start;
    };
    const pending = [{ node: 1, first: 0, count: groupCount * BLOCKS_PER_LOOKUP_GROUP, start: 0 }];
    while (pending.length) {
      const { node, first, count, start } = pending.pop()!;
      charge();
      if (first >= this.len || maxIds[node]! < sortedIds[start]! || minStarts[node]! >= maxStart) continue;
      const lower = lowerBound(this.minIds[first]!, start, sortedIds.length);
      if (lower === sortedIds.length || sortedIds[lower]! > maxIds[node]!) continue;
      if (count > BLOCKS_PER_LOOKUP_GROUP) {
        const half = count / 2;
        // Process higher min IDs first. Pending depth is bounded by the tree height.
        pending.push({ node: node * 2, first, count: half, start: lower });
        pending.push({ node: node * 2 + 1, first: first + half, count: half, start: lower });
        continue;
      }
      for (let i = Math.min(this.len, first + count) - 1; i >= first; i--) {
        // The leaf visit already paid for up to eight range checks. Only
        // probe blocks inside a requested prefix window, including misses.
        const hit = lowerBound(this.minIds[i]!, lower, sortedIds.length);
        if (hit === sortedIds.length || sortedIds[hit]! > this.prefixMaxIds[i]!) continue;
        charge();
        if (sortedIds[hit]! <= this.maxIds[i]! && this.rowStart(i) < maxStart) yield i;
      }
    }
  }
}

export function serializeBlocksToBuffer(s: SerializedEntityBlocks): ArrayBuffer {
  const n = s.count;
  const buf = new ArrayBuffer(12 + n * 24);
  const hdr = new Uint32Array(buf, 0, 3);
  hdr[0] = 0x424C4B31; // 'BLK1'
  hdr[1] = n;
  hdr[2] = s.disjoint ? 1 : 0;
  let off = 12;
  for (const arr of [s.minIds, s.maxIds, s.startLo, s.startHi, s.byteLens, s.prefixMaxIds]) {
    new Uint32Array(buf, off, n).set(arr.subarray(0, n));
    off += n * 4;
  }
  return buf;
}

export function deserializeBlocksFromBuffer(buf: ArrayBuffer): SerializedEntityBlocks | null {
  if (buf.byteLength < 12) return null;
  const hdr = new Uint32Array(buf, 0, 3);
  if (hdr[0] !== 0x424C4B31) return null;
  const n = hdr[1]!;
  if (hdr[2] !== 0 && hdr[2] !== 1) return null;
  if (12 + n * 24 > buf.byteLength) return null;
  const disjoint = hdr[2] === 1;
  let off = 12;
  const slice = () => { const a = new Uint32Array(buf, off, n).slice(); off += n * 4; return a; };
  return { count: n, disjoint, minIds: slice(), maxIds: slice(), startLo: slice(), startHi: slice(), byteLens: slice(), prefixMaxIds: slice() };
}
