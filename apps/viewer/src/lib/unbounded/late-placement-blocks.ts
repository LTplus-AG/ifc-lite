/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Blocks of the file: which of them can hold an id, and the records of those in memory. */

import { EntityBlockIndex, type EntityBlockSpan } from './entity-block-index.js';
import { scanStepRecordsBytes } from './step-record-decode.js';

/** Overlapping blocks to look at for one id. */
const MAX_PROBES = 256;
/** Ids to look for at once, counted for each block that can hold them: 4 MiB. An ordinary batch has fewer than 100,000. */
export const MAX_ASKED = 2 ** 19;
const MAX_READ_BYTES = 2 * 1024 * 1024;
/** Reading this much for nothing takes less time than another read. */
const MAX_GAP_BYTES = 64 * 1024;
/** The scanner closes a block at 256 KiB. A longer one is a single long record, which is no placement. */
export const MAX_BLOCK_BYTES = 1024 * 1024;

/**
 * The records of a block, which begins at one or behind one. A string or a comment can hold text that looks like a
 * record, so the block is read from its start, as the scanner reads the file, but only as far as the records that are
 * asked for. When its ids ascend, a higher one tells that an id is missing. Of two records with one number the first
 * counts, which only a block that was joined from several can hold.
 */
export class BlockRecords {
  /** Start and end of each record read. */
  private readonly spans = new Map<number, readonly [number, number]>();
  private last = 0;
  /** The block is read up to here, the end of a record. */
  private read = 0;

  constructor(private readonly block: Uint8Array, private readonly ascending = true) {}

  get(id: number): Uint8Array | undefined {
    if (this.read < this.block.length && !this.spans.has(id) && !(this.ascending && this.last >= id)) this.readTo(id);
    const span = this.spans.get(id);
    return span && this.block.subarray(...span);
  }

  private readTo(id: number): void {
    const from = this.read;
    this.read = this.block.length;
    scanStepRecordsBytes(from ? this.block.subarray(from) : this.block, {
      initialInData: true,
      onSpan: (found, start, end) => {
        if (found >= 2 ** 32) return false;
        if (!this.spans.has(found)) this.spans.set(found, [from + start, from + end]);
        this.last = found;
        if (this.ascending ? found < id : found !== id) return false;
        this.read = from + end;
        return true;
      },
    });
  }
}

/** Every block that can hold an id, in file order. `undefined` when there are too many to look at. */
export type FindBlocks = (id: number) => EntityBlockSpan[] | undefined;

export function findBlocks(...indexes: readonly EntityBlockIndex[]): FindBlocks {
  return id => {
    const probes = { remaining: MAX_PROBES };
    try {
      return indexes.flatMap(index => index.findSpansForId(id, probes)).sort((a, b) => a.start - b.start);
    } catch (error) {
      if (error instanceof RangeError) return undefined;
      throw error;
    }
  };
}

/** A sorted index of all blocks so far while the scan still adds some. Parts of similar size are joined, so there are few. */
export class GrowingBlockIndex {
  private readonly parts: EntityBlockIndex[] = [];
  private count = 0;
  private merges = 0;

  /** `index` is not sorted yet: its new blocks stand at its end. */
  update(index: EntityBlockIndex): FindBlocks {
    if (index.mergeCount !== this.merges) {
      this.merges = index.mergeCount;
      this.parts.length = this.count = 0;
    }
    if (index.blockCount > this.count) {
      const { minIds, maxIds, startLo, startHi, byteLens } = index.serialize();
      const added = new EntityBlockIndex(64);
      added.appendBatch(minIds.subarray(this.count), maxIds.subarray(this.count), startLo.subarray(this.count), startHi.subarray(this.count), byteLens.subarray(this.count));
      this.count = index.blockCount;
      for (let last = this.parts.at(-1); last && last.blockCount <= 2 * added.blockCount; last = this.parts.at(-1)) {
        const all = last.serialize();
        added.appendBatch(all.minIds, all.maxIds, all.startLo, all.startHi, all.byteLens);
        this.parts.pop();
      }
      added.finalize();
      this.parts.push(added);
    }
    return findBlocks(...this.parts);
  }
}

/** A part of the file in memory, from `start` on, and the records of those of its blocks that were looked at. */
export class Part {
  private readonly blocks = new Map<number, BlockRecords>();

  /** `before` ends where `bytes` begin. */
  constructor(
    private readonly bytes: Uint8Array, private readonly start: number, private readonly ascending: boolean,
    private readonly before?: Part,
  ) {}

  /** The bytes of the file from `from` to `to`, or `undefined` when the part does not hold them all. */
  slice(from: number, to: number): Uint8Array | undefined {
    if (to > this.start + this.bytes.length) return undefined;
    if (from >= this.start) return this.bytes.subarray(from - this.start, to - this.start);
    const head = this.before?.slice(from, Math.min(to, this.start));
    if (!head || to <= this.start) return head;
    const joined = new Uint8Array(to - from);
    joined.set(head);
    joined.set(this.bytes.subarray(0, to - this.start), head.length);
    return joined;
  }

  /** The records from `from` to `to`. A record begins at `from`: what stands there is never the inside of a string. */
  records(from: number, to: number): BlockRecords | undefined {
    let records = this.blocks.get(from);
    if (records) return records;
    const block = this.slice(from, to);
    if (block) this.blocks.set(from, records = new BlockRecords(block, this.ascending));
    return records;
  }
}

export interface BlockRead { start: number; end: number; ids: number[] }

/**
 * The reads that cover every block with one of `ids` which is not held, in file order. The blocks of a file whose ids
 * say nothing about their place can all hold every id: then a read is asked for more than once, each time for some ids.
 */
export function* reads(ids: Iterator<number>, blocks: FindBlocks, held?: Part): Generator<BlockRead> {
  for (let next = ids.next(); !next.done;) {
    const wanted = new Map<number, BlockRead>();
    for (let asked = 0; !next.done && asked < MAX_ASKED; next = ids.next()) {
      const id = next.value;
      for (const { start, byteLength } of blocks(id) ?? []) {
        const block = wanted.get(start), end = start + byteLength;
        if (block) block.ids.push(id);
        else if (held?.records(start, end)) continue;
        else if (byteLength <= MAX_BLOCK_BYTES) wanted.set(start, { start, end, ids: [id] });
        // What this block holds stays unknown, and so does which record is the first behind it.
        else break;
        asked++;
      }
    }
    let last: BlockRead | undefined;
    for (const span of [...wanted.values()].sort((a, b) => a.start - b.start)) {
      wanted.delete(span.start);
      if (last && span.start <= last.end + MAX_GAP_BYTES && (span.end <= last.end || span.end - last.start <= MAX_READ_BYTES)) {
        last.end = Math.max(last.end, span.end);
        for (const id of span.ids) last.ids.push(id);
      } else {
        if (last) yield last;
        last = span;
      }
    }
    if (last) yield last;
  }
}
