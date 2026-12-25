/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RecordRange } from './duplicate-records.js';
import { isLostStorageError } from './opfs-storage-error.js';
import type { OpfsDirLike } from './opfs-storage-host.js';
import type { UnboundedFileReader } from './step-record-fetch.js';

export const SHADOWED_RECORDS_NAME = 'shadowed.bin';
export const DUPLICATE_BITMAP_NAME = 'duplicate-ids.tmp';
export const SHADOWED_RECORD_BYTES = 16;
export const SHADOWED_PAGE_BYTES = 64 * 1024;

export async function clearColdIndexFiles(dir: OpfsDirLike): Promise<void> {
  // Keep the folder owned until every removal settles, even if one fails.
  const results = await Promise.allSettled([
    'blocks.bin', 'tiles_meta.bin', 'hlod.bin', 'protos.bin', 'spatial_tree.bin',
    SHADOWED_RECORDS_NAME, DUPLICATE_BITMAP_NAME,
  ].map(name => dir.removeEntry(name)));
  let firstFailure: PromiseRejectedResult | undefined;
  for (const result of results) {
    if (result.status !== 'rejected') continue;
    if (isLostStorageError(result.reason)) throw result.reason;
    firstFailure ??= result;
  }
  if (firstFailure) throw firstFailure.reason;
}

/** Applies the same byte overlay in the scan, mesh and data workers while
 * keeping all source offsets valid. A range is replaced with STEP spaces. */
export class ShadowedRecordMask {
  private readonly pageCount: number;
  private newestPage?: { index: number; data: DataView };

  constructor(private readonly file: Blob, private readonly sourceBytes: number) {
    if (!file.size || file.size % SHADOWED_RECORD_BYTES !== 0) throw new Error('Invalid IFC duplicate range table');
    this.pageCount = Math.ceil(file.size / SHADOWED_PAGE_BYTES);
  }

  private async page(index: number): Promise<DataView> {
    if (this.newestPage?.index === index) return this.newestPage.data;
    const start = index * SHADOWED_PAGE_BYTES;
    const end = Math.min(start + SHADOWED_PAGE_BYTES, this.file.size);
    const data = new DataView(await this.file.slice(start, end).arrayBuffer());
    if (data.byteLength !== end - start) throw new Error('Short IFC duplicate range read');
    this.newestPage = { index, data };
    return data;
  }

  private validInterval(start: number, end: number): boolean {
    return Number.isSafeInteger(start) && Number.isSafeInteger(end)
      && start >= 0 && start < end && end <= this.sourceBytes;
  }

  /** Warm restore checks the order assumed by apply's page search. */
  async isValid(): Promise<boolean> {
    let previousStart = this.sourceBytes;
    for (let i = 0; i < this.pageCount; i++) {
      const page = await this.page(i);
      for (let j = 0; j < page.byteLength; j += SHADOWED_RECORD_BYTES) {
        const start = page.getFloat64(j, true);
        const end = page.getFloat64(j + 8, true);
        if (!this.validInterval(start, end) || end > previousStart) return false;
        previousStart = start;
      }
    }
    return true;
  }

  async apply(bytes: Uint8Array, start: number): Promise<Uint8Array> {
    const end = start + bytes.byteLength;
    let lo = 0, hi = this.pageCount;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const page = await this.page(mid);
      if (page.getFloat64(page.byteLength - SHADOWED_RECORD_BYTES, true) >= end) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < this.pageCount; i++) {
      const page = await this.page(i);
      for (let j = 0; j < page.byteLength; j += SHADOWED_RECORD_BYTES) {
        const lower = page.getFloat64(j, true);
        const upper = page.getFloat64(j + 8, true);
        if (!this.validInterval(lower, upper)) {
          throw new Error('Invalid IFC duplicate record interval');
        }
        if (upper <= start) return bytes;
        if (lower < end) bytes.fill(0x20, Math.max(0, lower - start), Math.min(end, upper) - start);
      }
    }
    return bytes;
  }
}

/** A declared but invalid mask is a cold miss. An index without a mask is valid. */
export async function readWarmShadowedRecords(
  dir: OpfsDirLike, fileSize: number, expectedBytes?: number,
): Promise<File | null | undefined> {
  if (expectedBytes === undefined) return undefined;
  const file = await dir.readFile?.(SHADOWED_RECORDS_NAME);
  if (!file || file.size !== expectedBytes || !(await new ShadowedRecordMask(file, fileSize).isValid())) return null;
  return file;
}

export function maskFileReader(file: UnboundedFileReader, shadowed: Blob | undefined): UnboundedFileReader {
  if (!shadowed) return file;
  const mask = new ShadowedRecordMask(shadowed, file.size);
  return {
    size: file.size,
    slice(start = 0, end = file.size) {
      const blob = file.slice(start, end);
      return {
        async arrayBuffer() {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          await mask.apply(bytes, start);
          return bytes.buffer;
        },
      };
    },
  };
}

/** The provisional head has a fixed size and never needs an OPFS table.
 * Its first-definition detector yields ranges in ascending order. */
export function maskScoutHead(bytes: Uint8Array, ranges: readonly RecordRange[]): Blob {
  const table = new DataView(new ArrayBuffer(ranges.length * SHADOWED_RECORD_BYTES));
  for (let i = 0; i < ranges.length; i++) {
    const { start, end } = ranges[ranges.length - i - 1]!;
    bytes.fill(0x20, start, end);
    table.setFloat64(i * SHADOWED_RECORD_BYTES, start, true);
    table.setFloat64(i * SHADOWED_RECORD_BYTES + 8, end, true);
  }
  return new Blob([table.buffer]);
}
