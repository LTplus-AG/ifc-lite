/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inflateMember } from '../zip-member.js';

export interface ZipDirectoryEntry {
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
const MAX_CD_ENTRIES = 128;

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
 * Parse ZIP Central Directory entries from a tail slice of an archive (`tail` starts at `tailStart`
 * in the full archive). Refuses malformed or ZIP64-overflowing layouts.
 */
export function parseZipCentralDirectory(tail: Uint8Array, tailStart: number): ZipDirectoryEntry[] {
  if (tail.length < 22) throw new Error('Truncated Montréal ZIP tail');
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  let eocd = -1;
  for (let i = tail.length - 22; i >= Math.max(0, tail.length - 65_557); i--) {
    if (u32(i) === EOCD_SIG && i + 22 + u16(i + 20) === tail.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Montréal ZIP end-of-central-directory marker not found');
  const entryCount = u16(eocd + 10);
  const cdSize = u32(eocd + 12);
  const cdOffset = u32(eocd + 16);
  if (entryCount === 0 || entryCount > MAX_CD_ENTRIES || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('Unsupported Montréal ZIP central directory layout');
  }
  const cdLocal = cdOffset - tailStart;
  if (cdLocal < 0 || cdLocal + cdSize > eocd) {
    throw new Error('Montréal ZIP central directory exceeds fetched tail');
  }
  const entries: ZipDirectoryEntry[] = [];
  const decoder = new TextDecoder('utf-8');
  let cursor = cdLocal;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdLocal + cdSize || u32(cursor) !== CD_SIG) {
      throw new Error('Corrupt Montréal ZIP central directory entry');
    }
    const method = u16(cursor + 10);
    const crc = u32(cursor + 16);
    const compressedSize = u32(cursor + 20);
    const uncompressedSize = u32(cursor + 24);
    const nameLen = u16(cursor + 28);
    const extraLen = u16(cursor + 30);
    const commentLen = u16(cursor + 32);
    const localHeaderOffset = u32(cursor + 42);
    if (cursor + 46 + nameLen + extraLen + commentLen > cdLocal + cdSize) {
      throw new Error('Truncated Montréal ZIP directory record');
    }
    const name = decoder.decode(tail.subarray(cursor + 46, cursor + 46 + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, crc32: crc, localHeaderOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Stream a complete single-member GML ZIP (such as a 2015 MNT TIN archive) using the shared
 * `inflateMember` verifier for deflated members and CRC-32 verification for stored members.
 */
export async function* inflateSingleGmlZip(
  zip: Uint8Array,
  maxExpanded: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const entries = parseZipCentralDirectory(zip, 0).filter(entry => !entry.name.endsWith('/'));
  const gmlEntries = entries.filter(entry => entry.name.toLowerCase().endsWith('.gml'));
  if (gmlEntries.length !== 1 || entries.length > 4) {
    throw new Error('Montréal TIN ZIP must contain exactly one GML member');
  }
  const [gml] = gmlEntries;
  if (gml.uncompressedSize < 1 || gml.uncompressedSize > maxExpanded) {
    throw new RangeError('Montréal TIN GML exceeds expanded byte budget');
  }
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const off = gml.localHeaderOffset;
  if (off + 30 > zip.length || view.getUint32(off, true) !== LOCAL_SIG) {
    throw new Error('Invalid Montréal TIN ZIP local header');
  }
  const dataStart = off + 30 + view.getUint16(off + 26, true) + view.getUint16(off + 28, true);
  const dataEnd = dataStart + gml.compressedSize;
  if (dataEnd > zip.length) throw new Error('Truncated Montréal TIN ZIP member');
  if (gml.method === 0) {
    if (gml.compressedSize !== gml.uncompressedSize) throw new Error('Invalid stored Montréal TIN ZIP member');
    const stored = zip.subarray(dataStart, dataEnd);
    if (crc32Bytes(stored) !== gml.crc32) throw new Error('Montréal stored TIN ZIP member failed integrity check');
    yield stored;
    return;
  }
  if (gml.method !== 8) throw new Error(`Unsupported Montréal TIN ZIP compression method ${gml.method}`);
  yield* inflateMember(
    { compressed: zip.subarray(dataStart, dataEnd), size: gml.uncompressedSize, checksum: gml.crc32 },
    'Montréal',
    signal,
  );
}

export interface InflatedLocalPrefix {
  name: string;
  data: Uint8Array;
  truncated: boolean;
}

/**
 * Inflate one local ZIP entry (method 8 deflate-raw or method 0 stored) up to `maxExpanded` bytes.
 * Slices the compressed stream to `knownCompressedSize` (from Central Directory or local header)
 * when available so trailing entries or garbage bytes never fail raw-deflate decoding; when bit 3
 * leaves the local compressed size at 0, tolerates trailing-data errors once complete chunks have
 * been emitted.
 */
export async function inflateLocalEntryPrefix(
  buffer: Uint8Array,
  maxExpanded: number,
  signal: AbortSignal,
  knownCompressedSize?: number,
): Promise<InflatedLocalPrefix> {
  if (buffer.length < 30) throw new Error('Truncated Montréal ZIP local header');
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (view.getUint32(0, true) !== LOCAL_SIG) throw new Error('Invalid Montréal ZIP local header signature');
  const flags = view.getUint16(6, true);
  const method = view.getUint16(8, true);
  const localCompressed = (flags & 0x8) === 0 ? view.getUint32(18, true) : 0;
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const dataStart = 30 + nameLen + extraLen;
  if (dataStart > buffer.length) throw new Error('Truncated Montréal ZIP local header metadata');
  const name = new TextDecoder('utf-8').decode(buffer.subarray(30, 30 + nameLen));
  const declaredCompressed = knownCompressedSize && knownCompressedSize > 0
    ? knownCompressedSize
    : localCompressed;
  const rawPayload = buffer.subarray(dataStart);
  const payload = declaredCompressed > 0 && rawPayload.length > declaredCompressed
    ? rawPayload.subarray(0, declaredCompressed)
    : rawPayload;

  if (method === 0) {
    const available = declaredCompressed > 0 ? Math.min(payload.length, declaredCompressed) : payload.length;
    const take = Math.min(available, maxExpanded);
    const truncated = (declaredCompressed > 0 && take < declaredCompressed) || (declaredCompressed === 0 && take === maxExpanded);
    return { name, data: payload.subarray(0, take), truncated };
  }
  if (method !== 8) throw new Error(`Unsupported Montréal ZIP compression method ${method}`);

  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = declaredCompressed > 0 && payload.length < declaredCompressed;
  let trailingRejected = false;
  const abortReader = () => {
    void reader.cancel().catch(() => { /* swallow-ok: abort propagates from signal check */ });
  };
  signal.addEventListener('abort', abortReader, { once: true });

  const feed = (async () => {
    for (let offset = 0; offset < payload.length; offset += 16 * 1024) {
      if (signal.aborted || total >= maxExpanded) break;
      await writer.write(payload.slice(offset, Math.min(payload.length, offset + 16 * 1024)));
    }
    await writer.close();
  })().catch(error => {
    if (signal.aborted) return;
    if (declaredCompressed === 0 && total > 0) trailingRejected = true;
    else if (total > 0 || error instanceof Error) truncated = true;
  });

  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (total >= maxExpanded) {
        truncated = true;
        await reader.cancel().catch(() => { /* swallow-ok: explicit cap stop */ });
        break;
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (total === 0) throw error;
    // Bit-3 entries without known compressed size may have a data descriptor or next ZIP entry
    // immediately after the deflate end-of-block marker, raising a trailing-data TypeError.
    if (declaredCompressed === 0) trailingRejected = true;
    else truncated = true;
  } finally {
    signal.removeEventListener('abort', abortReader);
    await feed;
    reader.releaseLock();
  }

  const length = Math.min(total, maxExpanded);
  const out = new Uint8Array(length);
  let cursor = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.byteLength, length - cursor);
    out.set(chunk.subarray(0, take), cursor);
    cursor += take;
  }
  return { name, data: out, truncated: truncated && !trailingRejected };
}
