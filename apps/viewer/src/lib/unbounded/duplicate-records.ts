/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SerializedEntityBlocks } from './entity-block-index.js';
import { MERGE_STEPS } from './entity-block-merge.js';
import { shortRead, shortWrite } from './opfs-storage-error.js';
import type { OpfsDirLike } from './opfs-storage-host.js';
import { DUPLICATE_BITMAP_NAME, SHADOWED_PAGE_BYTES, SHADOWED_RECORD_BYTES, SHADOWED_RECORDS_NAME } from './shadowed-record-file.js';
import { scanStepRecordsBytes } from './step-record-decode.js';
import type { SyncAccessHandleLike } from './sorted-run-table.js';

const U32 = 2 ** 32;
const ID_PAGE_BITS = 16;
const PAGE_WORDS = 2 ** (ID_PAGE_BITS - 5);
const PAGE_BYTES = PAGE_WORDS * Uint32Array.BYTES_PER_ELEMENT;
const RESIDENT_PAGES = 1024;
const MAX_OVERLAP_BLOCK_BYTES = 8 * 1024 * 1024;
const MAX_MERGED_BLOCK_BYTES = Math.max(...MERGE_STEPS.map(step => step.bytes));

export type ReadSourceBytes = (start: number, end: number) => Promise<Uint8Array>;
export type RecordRange = { start: number; end: number };

/** A membership bitmap with at most 8 MiB of resident pages. Unvisited pages
 * are zero and never occupy scratch space until a resident page is evicted. */
export class SeenRecordIds {
  private readonly pages = new Map<number, Uint32Array>();
  private readonly written = new Uint8Array(2 ** (32 - ID_PAGE_BITS));

  constructor(private readonly spill: SyncAccessHandleLike, private readonly capacity = RESIDENT_PAGES) {}

  /** Test the bit before setting it. */
  add(id: number): boolean {
    const key = id >>> ID_PAGE_BITS;
    let page = this.pages.get(key);
    if (page) {
      this.pages.delete(key);
    } else {
      page = this.loadPage(key);
    }
    this.pages.set(key, page);
    const word = (id >>> 5) & (PAGE_WORDS - 1);
    const bit = 1 << (id & 31);
    const seen = (page[word]! & bit) !== 0;
    page[word] = page[word]! | bit;
    return !seen;
  }

  private loadPage(key: number): Uint32Array {
    let page: Uint32Array;
    if (this.pages.size < this.capacity) {
      page = new Uint32Array(PAGE_WORDS);
    } else {
      const oldest = this.pages.entries().next().value!;
      const [evicted, reuse] = oldest;
      const written = this.spill.write(reuse, { at: evicted * PAGE_BYTES });
      if (written !== PAGE_BYTES) throw shortWrite('IFC duplicate bitmap', written, PAGE_BYTES);
      this.written[evicted] = 1;
      this.pages.delete(evicted);
      page = reuse;
    }
    if (this.written[key]) {
      const got = this.spill.read(page, { at: key * PAGE_BYTES });
      if (got !== PAGE_BYTES) throw shortRead('IFC duplicate bitmap', got, PAGE_BYTES);
    } else {
      page.fill(0);
    }
    return page;
  }
}

class BitmapSpillRequiredError extends Error {}

const MEMORY_ONLY_SPILL: SyncAccessHandleLike = {
  getSize: () => 0,
  read: () => { throw new BitmapSpillRequiredError(); },
  write: () => { throw new BitmapSpillRequiredError(); },
  truncate: () => {},
  flush: () => {},
  close: () => {},
};

/** Check without OPFS whether overlapping blocks contain any repeated record ID (or too many to verify in RAM). */
export async function hasUnresolvedDuplicates(
  blocks: SerializedEntityBlocks, read: ReadSourceBytes, joinedBlocks = false,
): Promise<boolean> {
  if (blocks.disjoint && !joinedBlocks) return false;
  const seen = new SeenRecordIds(MEMORY_ONLY_SPILL);
  try {
    for await (const _ of shadowedRecords(blocks, read, id => seen.add(id), 'last', joinedBlocks)) {
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof BitmapSpillRequiredError || error instanceof RangeError) return true;
    throw error;
  }
}

/** Persist only the byte intervals of replaced definitions, in descending
 * order. A File snapshot lets readers share the table without copying it. */
export async function writeShadowedRecords(
  dir: OpfsDirLike, blocks: SerializedEntityBlocks, read: ReadSourceBytes, joinedBlocks = false,
): Promise<File | undefined> {
  if (blocks.disjoint && !joinedBlocks) return undefined;
  const bitmap = await dir.openSync(DUPLICATE_BITMAP_NAME);
  let output: SyncAccessHandleLike | undefined;
  try {
    bitmap.truncate(0);
    const seen = new SeenRecordIds(bitmap);
    let buffer: DataView | undefined;
    let written = 0, pending = 0;
    const flush = () => {
      if (!pending || !buffer || !output) return;
      const bytes = new Uint8Array(buffer.buffer, 0, pending);
      const got = output.write(bytes, { at: written });
      if (got !== pending) throw shortWrite('IFC duplicate range table', got, pending);
      written += pending;
      pending = 0;
    };
    for await (const { start, end } of shadowedRecords(blocks, read, id => seen.add(id), 'last', joinedBlocks)) {
      if (!buffer) {
        output = await dir.openSync(SHADOWED_RECORDS_NAME);
        output.truncate(0);
        buffer = new DataView(new ArrayBuffer(SHADOWED_PAGE_BYTES));
      }
      buffer.setFloat64(pending, start, true);
      buffer.setFloat64(pending + 8, end, true);
      pending += SHADOWED_RECORD_BYTES;
      if (pending === SHADOWED_PAGE_BYTES) flush();
    }
    if (!output) return undefined;
    flush();
    output.flush();
    output.close();
    output = undefined;
    const snapshot = await dir.readFile?.(SHADOWED_RECORDS_NAME);
    if (!snapshot || snapshot.size !== written) throw shortRead('IFC duplicate range table', snapshot?.size ?? 0, written);
    return snapshot;
  } finally {
    try {
      output?.close();
    } finally {
      bitmap.close();
      await dir.removeEntry(DUPLICATE_BITMAP_NAME);
    }
  }
}

/** Natural scanner blocks are strictly increasing, so only overlapping
 * ranges can contain a repeat. Joining neighbouring blocks removes that
 * guarantee, including for ranges with equal minimum and maximum IDs. */
export async function* shadowedRecords(
  blocks: SerializedEntityBlocks,
  read: ReadSourceBytes,
  admitId: (id: number) => boolean,
  keep: 'first' | 'last' = 'last',
  joinedBlocks = false,
): AsyncGenerator<RecordRange> {
  if (blocks.disjoint && !joinedBlocks) return;
  const offset = (i: number) => blocks.startHi[i]! * U32 + blocks.startLo[i]!;
  const overlaps = new Uint32Array(blocks.count);
  let n = 0;
  for (let i = 0; i < blocks.count; i++) {
    const min = blocks.minIds[i]!, max = blocks.maxIds[i]!;
    if ((joinedBlocks && blocks.byteLens[i]! <= MAX_MERGED_BLOCK_BYTES)
      || (i > 0 && min <= blocks.prefixMaxIds[i - 1]!)
      || (i + 1 < blocks.count && blocks.minIds[i + 1]! <= max)) overlaps[n++] = i;
  }
  const direction = keep === 'last' ? -1 : 1;
  const candidates = overlaps.subarray(0, n);
  candidates.sort((a, b) => direction * (offset(a) - offset(b)));
  for (const i of candidates) {
    const start = offset(i);
    const size = blocks.byteLens[i]!;
    const min = blocks.minIds[i]!, max = blocks.maxIds[i]!;
    if (min === max && (!joinedBlocks || size > MAX_MERGED_BLOCK_BYTES)) {
      if (!admitId(min)) {
        // The scanner clamps spans at u32::MAX. A partial mask can leave a quote open.
        if (size === U32 - 1) throw new RangeError('Cannot replay an IFC duplicate record with a saturated byte span');
        yield { start, end: start + size };
      }
      continue;
    }
    if (size > MAX_OVERLAP_BLOCK_BYTES) throw new RangeError('IFC duplicate check block exceeds 8 MiB');
    const bytes = await read(start, start + size);
    const records: number[] = [];
    scanStepRecordsBytes(bytes, {
      initialInData: true,
      onSpan(id, lo, hi) {
        if (id < U32) records.push(id, lo, hi);
        return false;
      },
    });
    const from = keep === 'last' ? records.length - 3 : 0;
    for (let j = from; j >= 0 && j < records.length; j += 3 * direction) {
      if (!admitId(records[j]!)) yield { start: start + records[j + 1]!, end: start + records[j + 2]! };
    }
  }
}
