/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type JSZip from 'jszip';

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const ZIP64_END_OF_CENTRAL_DIRECTORY = 0x06064b50;
const ZIP64_END_LOCATOR = 0x07064b50;

/** IFCZIP has one model and a bounded set of resources; larger directory
 * structures are not useful model containers and are unsafe to materialize. */
const MAX_ARCHIVE_ENTRIES = 4096;
const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024;
/** Bounds what JSZip reads from extra fields: an object per 4-byte header,
 * and Unicode path or comment fields (0x7075, 0x6375) it decodes, including
 * bytes a field reads past its declared region. Real writers use tens of
 * bytes per entry. */
const MAX_EXTRA_FIELD_BYTES = 1024 * 1024;

function invalidStructure(detail: string): Error {
  return new Error(`This .ifcZIP archive has an invalid ZIP structure: ${detail}.`);
}

/** The LAST occurrence of a record signature, as JSZip's lastIndexOfSignature
 * finds it, or -1. A record cut off by the end of the buffer is refused. */
function lastRecord(view: DataView, signature: number, recordBytes: number): number {
  for (let offset = view.byteLength - 4; offset >= 0; offset--) {
    if (view.getUint32(offset, true) === signature) {
      if (offset + recordBytes > view.byteLength) throw invalidStructure('an end-of-directory record is truncated');
      return offset;
    }
  }
  return -1;
}

/** A ZIP64 value; JSZip keeps only its low 32 bits, so larger ones are refused. */
function readUint64(view: DataView, at: number): number {
  if (view.getUint32(at + 4, true) !== 0) throw invalidStructure('ZIP64 values of 4 GiB or more are unsupported');
  return view.getUint32(at, true);
}

interface DirectoryBounds {
  directoryOffset: number;
  /** Where JSZip expects the end record; any gap before it is prepended data. */
  expectedEnd: number;
}

/** Read the directory bounds from the end record, following the ZIP64
 * locator and record when the end record holds sentinels, as JSZip does. */
function readDirectoryBounds(view: DataView, endRecord: number): DirectoryBounds {
  const directoryBytes = view.getUint32(endRecord + 12, true);
  const directoryOffset = view.getUint32(endRecord + 16, true);
  const zip64 = [4, 6, 8, 10].some((field) => view.getUint16(endRecord + field, true) === 0xffff) ||
    directoryBytes === 0xffffffff || directoryOffset === 0xffffffff;
  if (!zip64) {
    return { directoryOffset, expectedEnd: directoryOffset + directoryBytes };
  }
  const locator = lastRecord(view, ZIP64_END_LOCATOR, 20);
  if (locator < 0) throw invalidStructure('the ZIP64 end-of-directory locator is missing');
  if (view.getUint32(locator + 16, true) > 1) throw invalidStructure('multi-volume ZIP files are unsupported');
  // JSZip keeps only the low (signed) 32 bits of this offset, so a wider one
  // could make it read a different record; refuse those. When the offset
  // misses the record, JSZip falls back to the last record signature, and so
  // does this.
  let record = readUint64(view, locator + 8);
  if (record > 0x7fffffff) throw invalidStructure('the ZIP64 end-of-directory record lies beyond the 2 GiB the reader can address');
  if (record + 4 > view.byteLength || view.getUint32(record, true) !== ZIP64_END_OF_CENTRAL_DIRECTORY) {
    record = lastRecord(view, ZIP64_END_OF_CENTRAL_DIRECTORY, 56);
  }
  if (record < 0 || record + 56 > view.byteLength) throw invalidStructure('the ZIP64 end-of-directory record is missing');
  // JSZip's reader never advances through ZIP64 extensible data, so it only
  // loads records without any.
  const recordSize = view.getUint32(record + 4, true);
  if (view.getUint32(record + 8, true) !== 0 || recordSize > 44) {
    throw invalidStructure('ZIP64 extensible data is unsupported');
  }
  const bytes = readUint64(view, record + 40);
  const offset = readUint64(view, record + 48);
  return { directoryOffset: offset, expectedEnd: offset + bytes + 20 + 12 + recordSize };
}

/** Walk an entry's extra fields the way JSZip does and return its
 * local-header offset plus the extra bytes JSZip reads. A field that starts
 * inside the extra region is read to its full length, even past the region,
 * and a Unicode path or comment field (0x7075, 0x6375) is decoded, so those
 * bytes count toward the extra-field budget. The offset resolves the last
 * 0x0001 field, read in the order uncompressed size, compressed size, offset
 * for each sentinel field; JSZip keeps only 32 bits, so larger ones are
 * refused. */
function readCentralExtras(view: DataView, cursor: number): { offset: number; extraBytes: number } {
  const extraStart = cursor + 46 + view.getUint16(cursor + 28, true);
  const extraEnd = extraStart + view.getUint16(cursor + 30, true);
  let value: number | undefined;
  let valueEnd = 0;
  let readEnd = extraEnd;
  for (let field = extraStart; field + 4 < extraEnd;) {
    const fieldEnd = field + 4 + view.getUint16(field + 2, true);
    if (view.getUint16(field, true) === 0x0001) { value = field + 4; valueEnd = fieldEnd; }
    readEnd = Math.max(readEnd, fieldEnd);
    field = fieldEnd;
  }
  const fields = [cursor + 24, cursor + 20, cursor + 42];
  let offset = view.getUint32(cursor + 42, true);
  for (const at of fields) {
    if (view.getUint32(at, true) !== 0xffffffff) continue;
    if (value === undefined || value + 8 > valueEnd || value + 8 > view.byteLength) {
      throw invalidStructure('a central-directory entry has unreadable ZIP64 fields');
    }
    const resolved = readUint64(view, value);
    if (at === cursor + 42) offset = resolved;
    value += 8;
  }
  return { offset, extraBytes: readEnd - extraStart };
}

/**
 * Bound and validate the directory before JSZip creates an object per entry.
 * ZIP64 records are followed the way JSZip follows them, and ZIP64 values of
 * 4 GiB or more (which JSZip truncates) are refused.
 */
export function validateZipStructure(buffer: ArrayBuffer): void {
  const view = new DataView(buffer);
  const endRecord = lastRecord(view, END_OF_CENTRAL_DIRECTORY, 22);
  if (endRecord < 0) throw invalidStructure('the end-of-directory record is missing');
  // JSZip ignores the disk fields and entry counts; only the directory size
  // and offset place the directory.
  const { directoryOffset, expectedEnd } = readDirectoryBounds(view, endRecord);

  // Like JSZip, treat a gap before the end record as prepended data (e.g. a
  // self-extracting stub) and shift every offset by it.
  const prepended = endRecord - expectedEnd;
  if (prepended < 0) {
    throw invalidStructure('the central directory bounds do not match the end record');
  }

  // JSZip reads the offset fields as signed 32-bit integers.
  if (directoryOffset > 0x7fffffff) throw invalidStructure('the central directory starts beyond the 2 GiB the reader can address');
  // Walk exactly what JSZip materializes: central entries from the directory
  // start until the signature stops matching, whatever the counts claim.
  const start = directoryOffset + prepended;
  let cursor = start;
  let entries = 0;
  let extraFieldBytes = 0;
  let localNameBytes = 0;
  while (cursor + 4 <= view.byteLength && view.getUint32(cursor, true) === CENTRAL_DIRECTORY_ENTRY) {
    if (++entries > MAX_ARCHIVE_ENTRIES) {
      throw invalidStructure(`the central directory contains more than ${MAX_ARCHIVE_ENTRIES} entries`);
    }
    if (cursor + 46 > view.byteLength) throw invalidStructure('a central-directory entry is truncated');
    const next = cursor + 46
      + view.getUint16(cursor + 28, true)
      + view.getUint16(cursor + 30, true)
      + view.getUint16(cursor + 32, true);
    if (next > view.byteLength) throw invalidStructure('a central-directory entry is truncated');
    if (next - start > MAX_CENTRAL_DIRECTORY_BYTES) {
      throw invalidStructure('the central directory exceeds the 16 MiB limit');
    }
    // JSZip decodes each entry's LOCAL file name, and many central entries may
    // share one local header, so those names get their own byte budget.
    const { offset, extraBytes } = readCentralExtras(view, cursor);
    if (offset > 0x7fffffff) throw invalidStructure('a local file header lies beyond the 2 GiB the reader can address');
    const local = offset + prepended;
    if (local + 30 > view.byteLength) throw invalidStructure('a local file header lies outside the archive');
    localNameBytes += view.getUint16(local + 26, true);
    if (localNameBytes > MAX_CENTRAL_DIRECTORY_BYTES) {
      throw invalidStructure('the local file names exceed the 16 MiB limit');
    }
    extraFieldBytes += extraBytes;
    if (extraFieldBytes > MAX_EXTRA_FIELD_BYTES) {
      throw invalidStructure('the central directory extra fields exceed the 1 MiB limit');
    }
    cursor = next;
  }
}

/** DEFLATE cannot expand input by more than about 1032:1 (STORE is 1:1), so a
 *  declared size beyond that is forged and must not size the output buffer. */
const MAX_DEFLATE_RATIO = 1032;
const DEFLATE_RATIO_SLACK_BYTES = 1024;
/** JSZip compression identifiers (the ZIP method field as a 2-byte string). */
const STORE_MAGIC = '\x00\x00';
const DEFLATE_MAGIC = '\x08\x00';

/** JSZip's internal per-entry metadata (`CompressedObject`); not declared in
 * its public types, so every field is validated before use. */
function zipEntryData(entry: JSZip.JSZipObject): {
  compressedSize?: number;
  uncompressedSize?: number;
  compression?: { magic?: string };
} | undefined {
  const data = (entry as unknown as { _data?: unknown })._data;
  if (typeof data !== 'object' || data === null) return undefined;
  // JSZip drops the metadata of a zero-length entry and keeps its (empty)
  // content as a promise. Sizing it as 0 is safe: any streamed byte would
  // overrun the empty output and be refused.
  if (typeof (data as { then?: unknown }).then === 'function') {
    return { compressedSize: 0, uncompressedSize: 0, compression: { magic: STORE_MAGIC } };
  }
  return data;
}

/** JSZip reads 32-bit sizes as signed integers, so 2 GiB and above arrive
 * negative; reinterpret them as the unsigned field they came from. */
function asSize(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined;
  if (value < 0) return value >= -0x80000000 ? value + 0x100000000 : undefined;
  return value;
}

/** Central-directory uncompressed size, only when it is a usable allocation bound. */
export function declaredUncompressedSize(entry: JSZip.JSZipObject): number | undefined {
  return asSize(zipEntryData(entry)?.uncompressedSize);
}

/** Largest output the entry's compressed bytes can produce: STORE is 1:1,
 * DEFLATE is capped by its maximum ratio, anything else is unknown. */
export function maxProducibleSize(entry: JSZip.JSZipObject): number | undefined {
  const data = zipEntryData(entry);
  // JSZip read a negative (2 GiB+) compressed size as a negative slice, so
  // its data is not what the entry declares.
  if (typeof data?.compressedSize !== 'number' || data.compressedSize < 0) return undefined;
  const compressed = asSize(data.compressedSize);
  if (compressed === undefined) return undefined;
  switch (data?.compression?.magic) {
    case STORE_MAGIC: return compressed;
    case DEFLATE_MAGIC: return compressed * MAX_DEFLATE_RATIO + DEFLATE_RATIO_SLACK_BYTES;
    default: return undefined;
  }
}
