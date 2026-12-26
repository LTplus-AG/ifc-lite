/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type JSZip from 'jszip';

// JSZip 3.10 exposes neither _data nor internalStream in JSZipObject's types.
// Keep the assumptions about those two entry internals together here.
interface StreamingEntry extends JSZip.JSZipObject {
  internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
}

function canStream(entry: JSZip.JSZipObject): entry is StreamingEntry {
  return 'internalStream' in entry && typeof entry.internalStream === 'function';
}

export function zipEntryStream(entry: JSZip.JSZipObject): JSZip.JSZipStreamHelper<Uint8Array> {
  if (!canStream(entry)) throw new TypeError('The ZIP reader does not support streaming entries.');
  return entry.internalStream('uint8array');
}

/** DEFLATE cannot expand input by more than about 1032:1 (STORE is 1:1), so a
 *  declared size beyond that is forged and must not size the output buffer. */
const MAX_DEFLATE_RATIO = 1032;
const DEFLATE_RATIO_SLACK_BYTES = 1024;
/** JSZip compression identifiers (the ZIP method field as a 2-byte string). */
const STORE_MAGIC = '\x00\x00';
const DEFLATE_MAGIC = '\x08\x00';

function zipEntryData(entry: JSZip.JSZipObject) {
  const data = '_data' in entry ? entry._data : undefined;
  if (typeof data !== 'object' || data === null) return undefined;
  // JSZip drops the metadata of a zero-length entry and keeps its (empty)
  // content as a promise. Sizing it as 0 is safe: any streamed byte would
  // overrun the empty output and be refused. Its CRC is dropped too, so 0, the
  // CRC of no bytes, stands in: an empty entry has no content to be altered.
  if ('then' in data && typeof data.then === 'function') {
    return { compressedSize: 0, uncompressedSize: 0, crc32: 0, magic: STORE_MAGIC };
  }
  const compression = 'compression' in data ? data.compression : undefined;
  return {
    compressedSize: 'compressedSize' in data ? data.compressedSize : undefined,
    uncompressedSize: 'uncompressedSize' in data ? data.uncompressedSize : undefined,
    crc32: 'crc32' in data ? data.crc32 : undefined,
    magic: compression && typeof compression === 'object' && 'magic' in compression ? compression.magic : undefined,
  };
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

/** Central-directory CRC-32 of the uncompressed bytes. JSZip reads it as a
 *  signed integer. */
export function declaredCrc32(entry: JSZip.JSZipObject): number | undefined {
  const crc = zipEntryData(entry)?.crc32;
  return typeof crc === 'number' ? crc >>> 0 : undefined;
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
  switch (data.magic) {
    case STORE_MAGIC: return compressed;
    case DEFLATE_MAGIC: return compressed * MAX_DEFLATE_RATIO + DEFLATE_RATIO_SLACK_BYTES;
    default: return undefined;
  }
}
