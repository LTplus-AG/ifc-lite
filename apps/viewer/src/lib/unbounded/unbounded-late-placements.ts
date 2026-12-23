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
 * missing records are looked up by id, in the part of the file read so far, whose
 * last window is still in memory, and for what is left at the end of the scan. When
 * two records have the same number the first in the file counts, as it does for the
 * mesher, so a record is taken once no block before it can hold the number. A fresh
 * scanner then follows the placement, so that there is one implementation of what a
 * placement means. A product that stays without a position keeps what the scanner said.
 */

import { freeWasmInstanceQuietly } from '@ifc-lite/geometry';
import { UnboundedStreamScanner, type UnboundedScanChunk } from '@ifc-lite/wasm';
import type { EntityBlockIndex } from './entity-block-index.js';
import { findBlocks, GrowingBlockIndex, Part, type BlockRecords, type FindBlocks } from './late-placement-blocks.js';

export type ProductColumns = Pick<UnboundedScanChunk, 'prodIds' | 'prodRgba8' | 'prodWorldXyz' | 'prodUnresolvedParent'>;
type Read = (start: number, end: number) => Promise<Uint8Array>;
type Find = (id: number) => Uint8Array | undefined;
interface Limits { read: number; records: number; shared: number }

/** Records by id, up to a number of bytes. A record can be as long as a block: a file may fill it with blanks. */
class Records extends Map<number, Uint8Array> {
  /** One did not fit. */
  full = false;
  constructor(private room: number) { super(); }
  add(id: number, record: Uint8Array): boolean {
    const bytes = record.length + RECORD_OVERHEAD;
    if (bytes > this.room) this.full = true;
    else { this.room -= bytes; this.set(id, record); }
    return this.has(id);
  }
}
/** The records of some placements, the ids they refer to, and those of records that are no part of a placement. */
class Followed extends Records { readonly named = new Set<number>(); readonly other = new Set<number>(); }

/** Products that wait for the end of the scan, about 24 bytes each. Any more get no position. */
const MAX_WAITING = 2 ** 20;
/** Products looked up together at the end of the scan. */
const BATCH = 16_384;
const RECORD_OVERHEAD = 200;
const LIMITS: Limits = {
  /** Read again for one file. A file whose ids say nothing about their place would otherwise be read once per batch. */
  read: 1024 ** 3,
  /** Records of the products looked up together. An ordinary batch needs about 10 MiB. */
  records: 64 * 1024 * 1024,
  /** Common records kept from one window to the next. */
  shared: 16 * 1024 * 1024,
};
/** Reads for the sake of one window. */
const READS_PER_WINDOW = 64;
const MAX_READ_BYTES = 2 * 1024 * 1024;
/** Reading this much for nothing takes less time than another read. */
const MAX_GAP_BYTES = 64 * 1024;
/** The scanner closes a block at 256 KiB. A longer one is a single long record, which is no placement. */
const MAX_BLOCK_BYTES = 1024 * 1024;
const MAX_ROUNDS = 128;
/** An axis has a point and two directions. */
const MAX_REFERENCES = 16;

const text = new TextEncoder();
const REFERRING = /^#\d+\s*=\s*IFC(?:LOCALPLACEMENT|AXIS2PLACEMENT[23]D)\s*\(/i;
const LEAF = /^#\d+\s*=\s*IFC(?:CARTESIANPOINT|DIRECTION)\s*\(/i;
const latin = new TextDecoder('latin1');

/** The records a placement needs next, or `undefined` for a record that is no part of one. */
function references(record: Uint8Array): number[] | undefined {
  const source = latin.decode(record);
  if (LEAF.test(source)) return [];
  if (!REFERRING.test(source)) return undefined;
  const ids: number[] = [];
  for (const [, id] of source.slice(source.indexOf('(')).matchAll(/#(\d+)/g)) if (ids.push(Number(id)) > MAX_REFERENCES) return undefined;
  return ids;
}

/** Take what `find` knows of `open` and of everything it refers to. Returns the ids it does not know. */
function follow(open: Iterable<number>, records: Followed, find: Find, keep = (_id: number, record: Uint8Array) => record): Set<number> {
  const missing = new Set<number>(), stack = [...open], done = new Set<number>();
  for (let id = stack.pop(); id !== undefined && !records.full; id = stack.pop()) {
    if (records.has(id) || records.other.has(id) || done.has(id)) continue;
    done.add(id);
    const record = find(id);
    if (!record) { missing.add(id); continue; }
    const next = references(record);
    if (!next) { records.other.add(id); continue; }
    for (const ref of next) { records.named.add(ref); stack.push(ref); }
    if (records.add(id, record)) records.set(id, keep(id, record));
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

/** A window and the block that was open before it. */
interface Held { part: Part; behind: () => BlockRecords | undefined }

export class LatePlacements {
  /** Each is the first record of the file with its number. */
  private readonly shared: Records;
  private readonly waiting: ProductColumns[] = [];
  private waitingCount = 0;
  private readonly indexed = new GrowingBlockIndex();
  /** Bytes that may still be read again. */
  private budget: number;
  /** End of the last closed block. The bytes behind it belong to a block that is still open. */
  private closed = 0;
  /** Those bytes. The next window goes on in the middle of a record, and perhaps of a string. */
  private open?: Part;

  constructor(private readonly read: Read, private readonly limits: Limits = LIMITS) {
    this.budget = limits.read;
    this.shared = new Records(limits.shared);
  }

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
    // Behind the last closed block a record begins or a comment. Before the first one stands the HEADER.
    const held: Held = { part, behind: () => this.closed ? part.records(this.closed, Math.min(end, this.closed + MAX_BLOCK_BYTES)) : undefined };
    const records = new Followed(this.limits.records), blocks = this.indexed.update(index);
    const missing = follow(rows.map(row => out.prodUnresolvedParent[row]!), records, id => this.first(id, blocks, held));
    await this.fetch(missing, records, blocks, READS_PER_WINDOW, held);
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
    const order = Array.from(rows.keys()).sort((a, b) => parents[a]! - parents[b]!), blocks = findBlocks(index);
    for (let first = 0; first < order.length; first += BATCH) {
      const batch = join(order.slice(first, first + BATCH).map(i => rows[i]!));
      const records = new Followed(this.limits.records);
      await this.fetch(new Set(batch.prodUnresolvedParent), records, blocks, Infinity);
      place(batch, waitingRows(batch), records);
      yield batch;
    }
  }

  /**
   * The first record of the file with this number, if every block that can hold it up to there is in memory: in the
   * window or in `read`, which begins at `from`. The blocks before `from` are known not to hold it if `asked` has it.
   */
  private first(id: number, blocks: FindBlocks, held?: Held, read?: Part, from = 0, asked?: ReadonlySet<number>): Uint8Array | undefined {
    const known = this.shared.get(id);
    if (known) return known;
    const spans = blocks(id);
    if (!spans) return undefined;
    for (const { start, byteLength } of spans) {
      if (start < from && asked?.has(id)) continue;
      const block = read?.records(start, start + byteLength) ?? held?.part.records(start, start + byteLength);
      if (!block) return undefined;
      const record = block.get(id);
      if (record) return record;
    }
    return held?.behind()?.get(id);
  }

  /** Read the blocks of `open` and of what their records refer to. */
  private async fetch(open: Set<number>, records: Followed, blocks: FindBlocks, reads: number, held?: Held): Promise<void> {
    const tried = new Set<number>();
    for (let round = 0; open.size && round < MAX_ROUNDS; round++) {
      const next = new Set<number>();
      for (const { start, end, ids } of plan(open, blocks, held)) {
        this.budget -= end - start;
        if (reads-- <= 0 || this.budget < 0 || records.full) return;
        const bytes = await this.read(start, end), part = new Part(bytes, start), asked = new Set(ids);
        const missing = follow(ids, records, id => this.first(id, blocks, held, part, start, asked), (id, record) => {
          if (record.buffer !== bytes.buffer) return record;
          // A copy, so that the bytes read do not stay in memory for one record of them.
          const own = record.slice();
          this.shared.add(id, own);
          return own;
        });
        for (const id of missing) next.add(id);
      }
      for (const id of open) tried.add(id);
      open = new Set([...next].filter(id => !tried.has(id) && !records.has(id)));
    }
  }
}

/** The reads that cover every block with one of `ids` which is not held, in file order. */
function plan(ids: Set<number>, blocks: FindBlocks, held?: Held): Array<{ start: number; end: number; ids: number[] }> {
  const wanted = new Map<number, { start: number; end: number; ids: number[] }>();
  for (const id of ids) {
    for (const { start, byteLength } of blocks(id) ?? []) {
      const block = wanted.get(start), end = start + byteLength;
      if (block) block.ids.push(id);
      else if (held?.part.records(start, end)) continue;
      else if (byteLength <= MAX_BLOCK_BYTES) wanted.set(start, { start, end, ids: [id] });
      // What this block holds stays unknown, and so does which record is the first behind it.
      else break;
    }
  }
  const reads: Array<{ start: number; end: number; ids: number[] }> = [];
  for (const span of [...wanted.values()].sort((a, b) => a.start - b.start)) {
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
