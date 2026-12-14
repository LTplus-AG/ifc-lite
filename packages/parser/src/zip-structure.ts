/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x05054b50;

/** IFCZIP has one model and a bounded set of resources; larger directory
 * structures are not useful model containers and are unsafe to materialize. */
const MAX_ARCHIVE_ENTRIES = 4096;
const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024;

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

/**
 * Bound and validate the directory before JSZip creates an object per entry.
 * ZIP64 and multipart containers are unnecessary for a bounded IFC model and
 * are rejected instead of letting sentinel fields bypass these limits.
 */
export function validateZipStructure(buffer: ArrayBuffer): void {
  const view = new DataView(buffer);
  const endRecord = findEndRecord(view);
  const disk = view.getUint16(endRecord + 4, true);
  const directoryDisk = view.getUint16(endRecord + 6, true);
  const entriesOnDisk = view.getUint16(endRecord + 8, true);
  const entryCount = view.getUint16(endRecord + 10, true);
  const directoryBytes = view.getUint32(endRecord + 12, true);
  const directoryOffset = view.getUint32(endRecord + 16, true);

  if (disk !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) {
    throw invalidStructure('multipart ZIP files are unsupported');
  }
  if (entryCount === 0xffff || directoryBytes === 0xffffffff || directoryOffset === 0xffffffff) {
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

  let cursor = directoryOffset + prepended;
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
