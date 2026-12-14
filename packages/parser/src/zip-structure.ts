/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type JSZip from 'jszip';

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x05054b50;

/** IFCZIP has one model and a bounded set of resources; larger directory
 * structures are not useful model containers and are unsafe to materialize. */
const MAX_ARCHIVE_ENTRIES = 4096;
const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024;
/** JSZip builds an object per 4-byte extra-field header, so their total is
 * capped separately (real writers use tens of bytes per entry). */
const MAX_EXTRA_FIELD_BYTES = 1024 * 1024;

function invalidStructure(detail: string): Error {
  return new Error(`This .ifcZIP archive has an invalid ZIP structure: ${detail}.`);
}

/** Locate the end record exactly as JSZip does (the LAST signature in the
 * buffer), so the record validated here is the one JSZip will parse. */
function findEndRecord(view: DataView): number {
  for (let offset = view.byteLength - 4; offset >= 0; offset--) {
    if (view.getUint32(offset, true) === END_OF_CENTRAL_DIRECTORY) {
      if (offset + 22 > view.byteLength) throw invalidStructure('the end-of-directory record is truncated');
      return offset;
    }
  }
  throw invalidStructure('the end-of-directory record is missing');
}

/** An entry's local-header offset, resolving its ZIP64 extra field the way
 * JSZip does: the last 0x0001 field inside the extra region, read in the
 * order uncompressed size, compressed size, offset for each sentinel field.
 * JSZip keeps only 32 bits of those values, so larger ones are refused. */
function localHeaderOffset(view: DataView, cursor: number): number {
  const fields = [cursor + 24, cursor + 20, cursor + 42];
  if (fields.every((at) => view.getUint32(at, true) !== 0xffffffff)) return view.getUint32(cursor + 42, true);
  const extraStart = cursor + 46 + view.getUint16(cursor + 28, true);
  const extraEnd = extraStart + view.getUint16(cursor + 30, true);
  let value: number | undefined;
  let valueEnd = 0;
  for (let field = extraStart; field + 4 < extraEnd;) {
    const fieldEnd = field + 4 + view.getUint16(field + 2, true);
    if (view.getUint16(field, true) === 0x0001) { value = field + 4; valueEnd = fieldEnd; }
    field = fieldEnd;
  }
  let offset = view.getUint32(cursor + 42, true);
  for (const at of fields) {
    if (view.getUint32(at, true) !== 0xffffffff) continue;
    if (value === undefined || value + 8 > valueEnd || value + 8 > view.byteLength) {
      throw invalidStructure('a central-directory entry has unreadable ZIP64 fields');
    }
    if (view.getUint32(value + 4, true) !== 0) throw invalidStructure('ZIP64 files are unsupported');
    if (at === cursor + 42) offset = view.getUint32(value, true);
    value += 8;
  }
  return offset;
}

/**
 * Bound and validate the directory before JSZip creates an object per entry.
 * ZIP64 end-of-directory fields are rejected instead of letting
 * sentinel fields bypass these limits; per-entry ZIP64 extras stay readable.
 */
export function validateZipStructure(buffer: ArrayBuffer): void {
  const view = new DataView(buffer);
  const endRecord = findEndRecord(view);
  // JSZip ignores the disk fields unless they hold ZIP64 sentinels.
  const disk = view.getUint16(endRecord + 4, true);
  const directoryDisk = view.getUint16(endRecord + 6, true);
  const entriesOnDisk = view.getUint16(endRecord + 8, true);
  const entryCount = view.getUint16(endRecord + 10, true);
  const directoryBytes = view.getUint32(endRecord + 12, true);
  const directoryOffset = view.getUint32(endRecord + 16, true);

  if (disk === 0xffff || directoryDisk === 0xffff || entriesOnDisk === 0xffff || entryCount === 0xffff ||
      directoryBytes === 0xffffffff || directoryOffset === 0xffffffff) {
    throw invalidStructure('ZIP64 files are unsupported');
  }
  if (entryCount > MAX_ARCHIVE_ENTRIES) {
    throw invalidStructure(`the central directory contains more than ${MAX_ARCHIVE_ENTRIES} entries`);
  }
  if (directoryBytes > MAX_CENTRAL_DIRECTORY_BYTES) {
    throw invalidStructure('the central directory exceeds the 16 MiB limit');
  }

  // Like JSZip, treat a gap before the end record as prepended data (e.g. a
  // self-extracting stub) and shift the directory by it; the directory must
  // still end exactly at the end record.
  const prepended = endRecord - (directoryOffset + directoryBytes);
  if (prepended < 0) {
    throw invalidStructure('the central directory bounds do not match the end record');
  }
  const directoryEnd = endRecord;

  // JSZip reads the offset fields as signed 32-bit integers.
  if (directoryOffset > 0x7fffffff) throw invalidStructure('the central directory starts beyond the 2 GiB the reader can address');
  let cursor = directoryOffset + prepended;
  let extraFieldBytes = 0;
  let localNameBytes = 0;
  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > directoryEnd || view.getUint32(cursor, true) !== CENTRAL_DIRECTORY_ENTRY) {
      throw invalidStructure('a central-directory entry is missing or truncated');
    }
    const next = cursor + 46
      + view.getUint16(cursor + 28, true)
      + view.getUint16(cursor + 30, true)
      + view.getUint16(cursor + 32, true);
    if (next > directoryEnd) {
      throw invalidStructure('a central-directory entry exceeds the declared bounds');
    }
    // JSZip decodes each entry's LOCAL file name, and many central entries may
    // share one local header, so those names get their own byte budget.
    const offset = localHeaderOffset(view, cursor);
    if (offset > 0x7fffffff) throw invalidStructure('a local file header lies beyond the 2 GiB the reader can address');
    const local = offset + prepended;
    if (local + 30 > view.byteLength) throw invalidStructure('a local file header lies outside the archive');
    localNameBytes += view.getUint16(local + 26, true);
    if (localNameBytes > MAX_CENTRAL_DIRECTORY_BYTES) {
      throw invalidStructure('the local file names exceed the 16 MiB limit');
    }
    extraFieldBytes += view.getUint16(cursor + 30, true);
    if (extraFieldBytes > MAX_EXTRA_FIELD_BYTES) {
      throw invalidStructure('the central directory extra fields exceed the 1 MiB limit');
    }
    cursor = next;
  }

  // The optional central-directory digital signature is bounded by the same
  // byte budget and does not represent another materialized archive entry.
  if (cursor + 6 <= directoryEnd &&
      view.getUint32(cursor, true) === CENTRAL_DIRECTORY_SIGNATURE) {
    cursor += 6 + view.getUint16(cursor + 4, true);
  }
  if (cursor !== directoryEnd) {
    throw invalidStructure('the entry count does not match the central directory');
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
  const compressed = asSize(data?.compressedSize);
  if (compressed === undefined) return undefined;
  switch (data?.compression?.magic) {
    case STORE_MAGIC: return compressed;
    case DEFLATE_MAGIC: return compressed * MAX_DEFLATE_RATIO + DEFLATE_RATIO_SLACK_BYTES;
    default: return undefined;
  }
}
