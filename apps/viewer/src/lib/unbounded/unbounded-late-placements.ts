/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Finds the position of products whose placement the scanner could not follow.
 *
 * The scanner sees the file once, window by window, and keeps little of what it
 * has passed. It gives up on a placement that comes in a later window (Archicad
 * writes them after the products) and on one that uses points and directions from
 * an earlier window (Revit writes the common ones once, at the start). Here the
 * missing records are looked up by id: in the window the scanner just read, which
 * is still in memory, then in the part of the file already indexed, and for what is
 * left at the end of the scan. A fresh scanner then follows the placement, so that
 * there is one implementation of what a placement means.
 */

import { freeWasmInstanceQuietly } from '@ifc-lite/geometry';
import { UnboundedStreamScanner, type UnboundedScanChunk } from '@ifc-lite/wasm';
import { EntityBlockIndex, type EntityBlockSpan } from './entity-block-index.js';
import { scanStepRecordsBytes } from './step-record-decode.js';

export type ProductColumns = Pick<UnboundedScanChunk, 'prodIds' | 'prodRgba8' | 'prodWorldXyz' | 'prodUnresolvedParent'>;
type Read = (start: number, end: number) => Promise<Uint8Array>;
type Records = Map<number, Uint8Array>;
/** The records of some placements, the ids they refer to, and those of records that are no part of a placement. */
class Followed extends Map<number, Uint8Array> { readonly named = new Set<number>(); readonly other = new Set<number>(); }

/** Products that wait for the end of the scan, about 24 bytes each. Any more share tiles without a position. */
const MAX_WAITING = 2 ** 20;
/** Products looked up together at the end of the scan. */
const BATCH = 16_384;
/** Common records kept from one window to the next. */
const MAX_SHARED = 65_536;
/** Reads for the sake of one window. */
const READS_PER_WINDOW = 64;
const MAX_READ_BYTES = 2 * 1024 * 1024;
/** Read again for one file. A file whose ids say nothing about their place would otherwise be read once per batch. */
const MAX_TOTAL_BYTES = 1024 ** 3;
/** Reading this much for nothing takes less time than another read. */
const MAX_GAP_BYTES = 64 * 1024;
/** The scanner closes a block at 256 KiB. A longer one is a single long record, which is no placement. */
const MAX_BLOCK_BYTES = 1024 * 1024;
/** Overlapping blocks to look at for one id. */
const MAX_PROBES = 256;
const MAX_ROUNDS = 128;

const text = new TextEncoder();
const REFERRING = /^#\d+\s*=\s*IFC(?:LOCALPLACEMENT|AXIS2PLACEMENT[23]D)\s*\(/i;
const LEAF = /^#\d+\s*=\s*IFC(?:CARTESIANPOINT|DIRECTION)\s*\(/i;
const latin = new TextDecoder('latin1');

/**
 * The records of a block, which begins at one or behind one, and whose ids ascend. A string or a comment can hold
 * text that looks like a record, so the block is read from its start, as the scanner reads the file, but only as far
 * as the records that are asked for.
 */
export class BlockRecords {
  private readonly ids: number[] = [];
  /** Start and end of each record in `ids`. */
  private readonly spans: number[] = [];
  /** The block is read up to here, the end of a record. */
  private read = 0;

  constructor(private readonly block: Uint8Array) {}

  get(id: number): Uint8Array | undefined {
    if (this.read < this.block.length && !(this.ids.at(-1)! >= id)) this.readTo(id);
    let lo = 0, hi = this.ids.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.ids[mid]! < id) lo = mid + 1;
      else hi = mid;
    }
    return this.ids[lo] === id ? this.block.subarray(this.spans[2 * lo], this.spans[2 * lo + 1]) : undefined;
  }

  private readTo(id: number): void {
    const from = this.read;
    this.read = this.block.length;
    scanStepRecordsBytes(from ? this.block.subarray(from) : this.block, {
      initialInData: true,
      onSpan: (found, start, end) => {
        if (found >= 2 ** 32) return false;
        this.ids.push(found);
        this.spans.push(from + start, from + end);
        if (found < id) return false;
        this.read = from + end;
        return true;
      },
    });
  }
}

/** In file order. When two records have the same number the first counts, as it does for the mesher. */
function spansOf(index: EntityBlockIndex, id: number): EntityBlockSpan[] {
  try {
    return index.findSpansForId(id, { remaining: MAX_PROBES }).sort((a, b) => a.start - b.start);
  } catch (error) {
    if (error instanceof RangeError) return [];
    throw error;
  }
}

/** A part of the file in memory, from `start` on, and the records of those of its blocks that were looked at. */
class Part {
  private readonly blocks = new Map<number, BlockRecords>();

  /** `before` ends where `bytes` begin. */
  constructor(private readonly bytes: Uint8Array, private readonly start: number, private readonly before?: Part) {}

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
    if (block) this.blocks.set(from, records = new BlockRecords(block));
    return records;
  }

  find(index: EntityBlockIndex, id: number): Uint8Array | undefined {
    for (const { start, byteLength } of spansOf(index, id)) {
      const record = this.records(start, start + byteLength)?.get(id);
      if (record) return record;
    }
    return undefined;
  }
}

/** The records a placement needs next, or `undefined` for a record that is no part of one. */
function references(record: Uint8Array): number[] | undefined {
  const source = latin.decode(record);
  if (LEAF.test(source)) return [];
  if (!REFERRING.test(source)) return undefined;
  return [...source.slice(source.indexOf('(')).matchAll(/#(\d+)/g)].map(match => Number(match[1]));
}

/** Take what `find` knows of `open` and of everything it refers to. Returns the ids it does not know. */
function follow(open: Iterable<number>, records: Followed, find: (id: number) => Uint8Array | undefined, onRecord?: (id: number, record: Uint8Array) => void): Set<number> {
  const missing = new Set<number>(), stack = [...open], done = new Set<number>();
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (records.has(id) || records.other.has(id) || done.has(id)) continue;
    done.add(id);
    const record = find(id);
    if (!record) { missing.add(id); continue; }
    const next = references(record);
    if (!next) { records.other.add(id); continue; }
    records.set(id, record);
    onRecord?.(id, record);
    for (const ref of next) { records.named.add(ref); stack.push(ref); }
  }
  return missing;
}

function pick(columns: ProductColumns, rows: readonly number[]): ProductColumns {
  const one = (from: Uint32Array) => Uint32Array.from(rows, row => from[row]!);
  const prodWorldXyz = new Float32Array(3 * rows.length);
  rows.forEach((row, i) => prodWorldXyz.set(columns.prodWorldXyz.subarray(3 * row, 3 * row + 3), 3 * i));
  return {
    prodIds: one(columns.prodIds), prodRgba8: one(columns.prodRgba8), prodUnresolvedParent: one(columns.prodUnresolvedParent),
    prodWorldXyz,
  };
}

const waitingRows = ({ prodUnresolvedParent }: ProductColumns): number[] =>
  Array.from(prodUnresolvedParent.keys()).filter(row => prodUnresolvedParent[row]);

/** Have a scanner follow the placements over `records`. Writes what it finds into `columns`. */
function place(columns: ProductColumns, rows: readonly number[], records: Followed): void {
  const { prodWorldXyz: xyz, prodUnresolvedParent: parents } = columns;
  const known = rows.filter(row => records.has(parents[row]!));
  if (!known.length) return;
  let id = 0;
  // An id that a record names stays free even if its record is missing: ours would take its place.
  const free = () => { do id++; while (records.has(id) || records.named.has(id)); return '#' + id; };
  const shape = free(), rowOf = new Map<number, number>();
  let lines = '';
  for (const row of known) {
    let placement = '#' + parents[row];
    const [x, y, z] = xyz.subarray(3 * row, 3 * row + 3);
    // The scanner got part of the way up: that part stands below the record it missed.
    if (x || y || z) {
      const point = free(), axis = free(), above = placement;
      placement = free();
      lines += `${point}=IFCCARTESIANPOINT((${x!.toExponential()},${y!.toExponential()},${z!.toExponential()}));` +
        `${axis}=IFCAXIS2PLACEMENT3D(${point},$,$);${placement}=IFCLOCALPLACEMENT(${above},${axis});`;
    }
    const product = free();
    rowOf.set(id, row);
    lines += `${product}=IFCBUILDINGELEMENTPROXY($,$,$,$,$,${placement},${shape},$,$);`;
  }
  const parts = [...records.values(), text.encode(lines)];
  const input = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0));
  let at = 0;
  for (const part of parts) {
    input.set(part, at);
    at += part.length;
    input[at++] = 10;
  }
  const scanner = new UnboundedStreamScanner(true);
  try {
    const out = scanner.pushChunk(input, 0, 0);
    out.prodIds.forEach((product, i) => {
      const row = rowOf.get(product);
      if (row === undefined || out.prodUnresolvedParent[i]) return;
      xyz.set(out.prodWorldXyz.subarray(3 * i, 3 * i + 3), 3 * row);
      parents[row] = 0;
    });
  } finally {
    freeWasmInstanceQuietly(scanner);
  }
}

export class LatePlacements {
  private readonly shared: Records = new Map();
  private readonly waiting: ProductColumns[] = [];
  private waitingCount = 0;
  /** Sorted copy of the blocks indexed so far, renewed each time their number has doubled. */
  private indexed?: EntityBlockIndex;
  /** End of the last closed block. The bytes behind it belong to a block that is still open. */
  private closed = 0;
  /** Those bytes. The next window goes on in the middle of a record, and perhaps of a string. */
  private open?: Part;

  /** At most `budget` bytes are read again. */
  constructor(private readonly read: Read, private budget = MAX_TOTAL_BYTES) {}

  /**
   * Position the products of a window. `index` holds its closed blocks already.
   * Returns the products to assign now. The others come from `rest()`.
   */
  async take(out: UnboundedScanChunk, window: Uint8Array, start: number, index: EntityBlockIndex): Promise<ProductColumns> {
    const part = new Part(window, start, this.open), end = start + window.length;
    for (let i = 0; i < out.blockLens.length; i++) {
      this.closed = Math.max(this.closed, out.blockStartHi[i]! * 2 ** 32 + out.blockStartLo[i]! + out.blockLens[i]!);
    }
    const open = end - this.closed <= MAX_BLOCK_BYTES ? part.slice(this.closed, end) : undefined;
    this.open = open && new Part(open.slice(), this.closed);
    const rows = waitingRows(out);
    if (!rows.length) return out;
    const blocks = new EntityBlockIndex(64);
    blocks.appendBatch(out.blockMinIds, out.blockMaxIds, out.blockStartLo, out.blockStartHi, out.blockLens);
    blocks.finalize();
    // Behind the last closed block a record begins or a comment. Before the first one stands the HEADER.
    const behind = (id: number) => this.closed ? part.records(this.closed, Math.min(end, this.closed + MAX_BLOCK_BYTES))?.get(id) : undefined;
    const find = (id: number) => this.shared.get(id) ?? part.find(blocks, id) ?? behind(id);
    const records = new Followed();
    let missing = follow(rows.map(row => out.prodUnresolvedParent[row]!), records, find);
    if (missing.size) {
      if (!this.indexed || index.blockCount >= 2 * this.indexed.blockCount) {
        this.indexed = EntityBlockIndex.fromSerialized(index.serialize());
        this.indexed.finalize();
      }
      missing = await this.fetch(missing, records, this.indexed, find, READS_PER_WINDOW);
    }
    place(out, rows, records);
    const left = rows.filter(row => out.prodUnresolvedParent[row]);
    if (!left.length || this.waitingCount + left.length > MAX_WAITING) return out;
    this.waiting.push(pick(out, left));
    this.waitingCount += left.length;
    return pick(out, Array.from(out.prodIds.keys()).filter(row => !out.prodUnresolvedParent[row]));
  }

  /** The products that had to wait, once `index` is complete. Those without a position still name the record that is missing. */
  async *rest(index: EntityBlockIndex): AsyncGenerator<ProductColumns, void, void> {
    if (!this.waitingCount) return;
    const parents = new Uint32Array(this.waitingCount), rows: Array<[ProductColumns, number]> = [];
    for (const columns of this.waiting) {
      for (let row = 0; row < columns.prodIds.length; row++) {
        parents[rows.length] = columns.prodUnresolvedParent[row]!;
        rows.push([columns, row]);
      }
    }
    // Neighbours in the file share the blocks that are read.
    const order = Array.from(rows.keys()).sort((a, b) => parents[a]! - parents[b]!);
    for (let first = 0; first < order.length; first += BATCH) {
      const batch = join(order.slice(first, first + BATCH).map(i => rows[i]!));
      const records = new Followed();
      await this.fetch(new Set(batch.prodUnresolvedParent), records, index, id => this.shared.get(id), Infinity);
      place(batch, waitingRows(batch), records);
      yield batch;
    }
  }

  /** Read the blocks of `open` and of what their records refer to. */
  private async fetch(
    open: Set<number>, records: Followed, index: EntityBlockIndex, find: (id: number) => Uint8Array | undefined, reads: number,
  ): Promise<Set<number>> {
    const tried = new Set<number>();
    for (let round = 0; open.size && round < MAX_ROUNDS && reads > 0 && this.budget > 0; round++) {
      const next = new Set<number>();
      for (const { start, end, ids } of plan(open, index)) {
        this.budget -= end - start;
        if (reads-- <= 0 || this.budget < 0) return open;
        const bytes = await this.read(start, end), part = new Part(bytes, start);
        const missing = follow(ids, records, id => find(id) ?? part.find(index, id), (id, record) => {
          if (record.buffer !== bytes.buffer) return;
          // A copy, so that the bytes read do not stay in memory for one record of them.
          const own = record.slice();
          records.set(id, own);
          if (this.shared.size < MAX_SHARED) this.shared.set(id, own);
        });
        for (const id of missing) next.add(id);
      }
      for (const id of open) tried.add(id);
      open = new Set([...next].filter(id => !tried.has(id)));
    }
    return open;
  }
}

/** The reads that cover every block with one of `ids`, in file order. */
function plan(ids: Set<number>, index: EntityBlockIndex): Array<{ start: number; end: number; ids: number[] }> {
  const blocks = new Map<number, { start: number; end: number; ids: number[] }>();
  for (const id of ids) {
    for (const { start, byteLength } of spansOf(index, id)) {
      const block = blocks.get(start);
      if (block) block.ids.push(id);
      else if (byteLength <= MAX_BLOCK_BYTES) blocks.set(start, { start, end: start + byteLength, ids: [id] });
    }
  }
  const reads: Array<{ start: number; end: number; ids: number[] }> = [];
  for (const span of [...blocks.values()].sort((a, b) => a.start - b.start)) {
    const last = reads[reads.length - 1];
    if (last && span.start <= last.end + MAX_GAP_BYTES && (span.end <= last.end || span.end - last.start <= MAX_READ_BYTES)) {
      last.end = Math.max(last.end, span.end);
      for (const id of span.ids) last.ids.push(id);
    } else reads.push(span);
  }
  return reads;
}

function join(rows: ReadonlyArray<[ProductColumns, number]>): ProductColumns {
  const n = rows.length;
  const all: ProductColumns = {
    prodIds: new Uint32Array(n), prodRgba8: new Uint32Array(n), prodUnresolvedParent: new Uint32Array(n),
    prodWorldXyz: new Float32Array(3 * n),
  };
  rows.forEach(([from, row], i) => {
    all.prodIds[i] = from.prodIds[row]!;
    all.prodRgba8[i] = from.prodRgba8[row]!;
    all.prodUnresolvedParent[i] = from.prodUnresolvedParent[row]!;
    all.prodWorldXyz.set(from.prodWorldXyz.subarray(3 * row, 3 * row + 3), 3 * i);
  });
  return all;
}
