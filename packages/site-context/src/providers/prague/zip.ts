/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { crc32Bytes, inflateMember } from '../zip-member.js';

export interface PragueZipEntry {
  name: string;
  flags: number;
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
/** Permitted ZIP bit flags: deflate compression hints (bits 1-2), bit 3 data descriptor, bit 11 UTF-8. */
const ALLOWED_ZIP_FLAGS = 0x080e;

/**
 * Parse ZIP Central Directory entries from a complete Prague archive buffer.
 * Refuses malformed, multi-disk, encrypted/unsupported-flag, gapped, or ZIP64-overflowing layouts.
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
  const diskEntries = u16(eocd + 8);
  const entryCount = u16(eocd + 10);
  const cdSize = u32(eocd + 12);
  const cdOffset = u32(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || diskEntries !== entryCount
    || entryCount === 0 || entryCount > MAX_CD_ENTRIES
    || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('Unsupported Prague ZIP central directory layout');
  }
  if (cdOffset + cdSize !== eocd) {
    throw new Error('Prague ZIP central directory bounds do not match EOCD');
  }
  const entries: PragueZipEntry[] = [];
  const decoder = new TextDecoder('utf-8');
  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > eocd || u32(cursor) !== CD_SIG) {
      throw new Error('Corrupt Prague ZIP central directory entry');
    }
    const flags = u16(cursor + 8);
    const method = u16(cursor + 10);
    const crc = u32(cursor + 16);
    const compressedSize = u32(cursor + 20);
    const uncompressedSize = u32(cursor + 24);
    const nameLen = u16(cursor + 28);
    const extraLen = u16(cursor + 30);
    const commentLen = u16(cursor + 32);
    const diskStart = u16(cursor + 34);
    const localHeaderOffset = u32(cursor + 42);
    if (cursor + 46 + nameLen + extraLen + commentLen > eocd) {
      throw new Error('Truncated Prague ZIP directory record');
    }
    if (diskStart !== 0) {
      throw new Error('Unsupported multi-disk entry in Prague ZIP archive');
    }
    if ((flags & ~ALLOWED_ZIP_FLAGS) !== 0) {
      throw new Error(`Unsupported Prague ZIP entry flags 0x${flags.toString(16)}`);
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error('Unsupported ZIP64 entry in Prague archive');
    }
    const name = decoder.decode(zip.subarray(cursor + 46, cursor + 46 + nameLen));
    entries.push({ name, flags, method, compressedSize, uncompressedSize, crc32: crc, localHeaderOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  if (cursor !== eocd) {
    throw new Error('Prague ZIP central directory trailing bytes detected');
  }
  return entries;
}

/**
 * Stream a single-GML Prague terrain TIN ZIP (`TER_*_gml.zip`).
 * Cross-checks the local file header against the Central Directory, pins the member filename to
 * `${expectedSheetName}.gml` when provided, verifies stored CRC-32 via shared `crc32Bytes`, and
 * slices deflated members strictly to CD `compressedSize` via shared `inflateMember`.
 */
export async function* streamSingleGmlZip(
  zip: Uint8Array,
  maxExpanded: number,
  signal: AbortSignal,
  expectedSheetName?: string,
): AsyncGenerator<Uint8Array> {
  const entries = parseZipCentralDirectory(zip).filter(entry => !entry.name.endsWith('/'));
  const gmlEntries = entries.filter(entry => entry.name.toLowerCase().endsWith('.gml'));
  if (gmlEntries.length !== 1 || entries.length > 4) {
    throw new Error('Prague TIN ZIP must contain exactly one GML member');
  }
  const [gml] = gmlEntries;
  if (expectedSheetName) {
    const expectedFile = `${expectedSheetName}.gml`.toLowerCase();
    if (gml.name.includes('/') || gml.name.includes('\\') || gml.name.includes('..')
      || gml.name.toLowerCase() !== expectedFile) {
      throw new Error(`Prague TIN ZIP member "${gml.name}" does not match expected sheet "${expectedSheetName}.gml"`);
    }
  }
  if (gml.uncompressedSize < 1 || gml.uncompressedSize > maxExpanded) {
    throw new RangeError('Prague TIN GML exceeds expanded byte budget');
  }
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const off = gml.localHeaderOffset;
  if (off + 30 > zip.length || view.getUint32(off, true) !== LOCAL_SIG) {
    throw new Error('Invalid Prague TIN ZIP local header');
  }
  const localFlags = view.getUint16(off + 6, true);
  const localMethod = view.getUint16(off + 8, true);
  const localCrc = view.getUint32(off + 14, true);
  const localCompressed = view.getUint32(off + 18, true);
  const localUncompressed = view.getUint32(off + 22, true);
  const localNameLen = view.getUint16(off + 26, true);
  const localExtraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + localNameLen + localExtraLen;
  if (dataStart > zip.length) throw new Error('Truncated Prague TIN ZIP local header');
  const localName = new TextDecoder('utf-8').decode(zip.subarray(off + 30, off + 30 + localNameLen));
  if (localFlags !== gml.flags || localMethod !== gml.method || localName !== gml.name) {
    throw new Error('Prague TIN ZIP local header disagrees with central directory');
  }
  if ((localFlags & 0x8) === 0
    && (localCrc !== gml.crc32 || localCompressed !== gml.compressedSize || localUncompressed !== gml.uncompressedSize)) {
    throw new Error('Prague TIN ZIP local header sizes or CRC disagree with central directory');
  }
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
