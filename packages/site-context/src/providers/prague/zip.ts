/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inflateMember } from '../zip-member.js';

export interface PragueZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const MAX_CD_ENTRIES = 64;
const STORED_CHUNK_BYTES = 64 * 1024;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  for (let bit = 0; bit < 8; bit++) index = (index >>> 1) ^ ((index & 1) ? 0xedb88320 : 0);
  return index;
});

/** Compute IEEE 802.3 CRC-32 for stored (method 0) ZIP member verification. */
export function crc32Bytes(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Parse ZIP Central Directory entries from a complete Prague archive buffer.
 * Refuses malformed, multi-disk, or ZIP64-overflowing layouts.
 */
export function parseZipCentralDirectory(zip: Uint8Array): PragueZipEntry[] {
  if (zip.length < 22) throw new Error('Truncated Prague ZIP archive');
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (u32(i) === EOCD_SIG && i + 22 + u16(i + 20) === zip.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Prague ZIP end-of-central-directory marker not found');
  const disk = u16(eocd + 4);
  const cdDisk = u16(eocd + 6);
  const entryCount = u16(eocd + 10);
  const cdSize = u32(eocd + 12);
  const cdOffset = u32(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || entryCount === 0 || entryCount > MAX_CD_ENTRIES
    || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('Unsupported Prague ZIP central directory layout');
  }
  if (cdOffset + cdSize > eocd) {
    throw new Error('Prague ZIP central directory exceeds archive bounds');
  }
  const entries: PragueZipEntry[] = [];
  const decoder = new TextDecoder('utf-8');
  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdOffset + cdSize || u32(cursor) !== CD_SIG) {
      throw new Error('Corrupt Prague ZIP central directory entry');
    }
    const method = u16(cursor + 10);
    const crc = u32(cursor + 16);
    const compressedSize = u32(cursor + 20);
    const uncompressedSize = u32(cursor + 24);
    const nameLen = u16(cursor + 28);
    const extraLen = u16(cursor + 30);
    const commentLen = u16(cursor + 32);
    const localHeaderOffset = u32(cursor + 42);
    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('Truncated Prague ZIP directory record');
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error('Unsupported ZIP64 entry in Prague archive');
    }
    const name = decoder.decode(zip.subarray(cursor + 46, cursor + 46 + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, crc32: crc, localHeaderOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Stream a single-GML Prague terrain TIN ZIP (`TER_*_gml.zip`).
 * - Stored (method 0, standard for IPR Praha TIN sheets): verifies exact IEEE 802.3 CRC-32 and
 *   yields 64 KiB slices without copying the whole GML string at once.
 * - Deflated (method 8): slices strictly to `compressedSize` from the Central Directory so trailing
 *   ZIP descriptors or bytes never trip browser `DecompressionStream('deflate-raw')`, and delegates
 *   to the shared `inflateMember` integrity verifier.
 */
export async function* streamSingleGmlZip(
  zip: Uint8Array,
  maxExpanded: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const entries = parseZipCentralDirectory(zip).filter(entry => !entry.name.endsWith('/'));
  const gmlEntries = entries.filter(entry => entry.name.toLowerCase().endsWith('.gml'));
  if (gmlEntries.length !== 1 || entries.length > 4) {
    throw new Error('Prague TIN ZIP must contain exactly one GML member');
  }
  const [gml] = gmlEntries;
  if (gml.uncompressedSize < 1 || gml.uncompressedSize > maxExpanded) {
    throw new RangeError('Prague TIN GML exceeds expanded byte budget');
  }
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const off = gml.localHeaderOffset;
  if (off + 30 > zip.length || view.getUint32(off, true) !== LOCAL_SIG) {
    throw new Error('Invalid Prague TIN ZIP local header');
  }
  const dataStart = off + 30 + view.getUint16(off + 26, true) + view.getUint16(off + 28, true);
  const dataEnd = dataStart + gml.compressedSize;
  if (dataEnd > zip.length) throw new Error('Truncated Prague TIN ZIP member');

  if (gml.method === 0) {
    if (gml.compressedSize !== gml.uncompressedSize) {
      throw new Error('Invalid stored Prague TIN ZIP member');
    }
    const stored = zip.subarray(dataStart, dataEnd);
    if (crc32Bytes(stored) !== gml.crc32) {
      throw new Error('Prague stored TIN ZIP member failed integrity check');
    }
    for (let cursor = 0; cursor < stored.length; cursor += STORED_CHUNK_BYTES) {
      signal.throwIfAborted();
      yield stored.subarray(cursor, Math.min(stored.length, cursor + STORED_CHUNK_BYTES));
    }
    return;
  }
  if (gml.method !== 8) {
    throw new Error(`Unsupported Prague TIN ZIP compression method ${gml.method}`);
  }
  yield* inflateMember(
    { compressed: zip.subarray(dataStart, dataEnd), size: gml.uncompressedSize, checksum: gml.crc32 },
    'Prague',
    signal,
  );
}
