/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF archive size/entry resource caps and bounded streaming entry reader.
 */

import type JSZip from 'jszip';
import { BCFArchiveFormatError, BCFResourceLimitError } from './archive-errors.js';
import { decodeXmlBytes } from './xml-decode.js';

/**
 * Resource caps guarding against a malicious (zip-bomb) .bcfzip: a tiny
 * compressed archive that expands to gigabytes, or one with a pathological
 * entry count, would OOM the tab. A real BCF is well under these bounds.
 */
export const MAX_BCF_ARCHIVE_BYTES = 250 * 1024 * 1024; // 250 MB compressed input
export const MAX_BCF_ENTRIES = 20_000; // total zip entries
export const MAX_BCF_EXPANDED_BYTES = 1024 * 1024 * 1024; // 1 GB total uncompressed

/** Running total of ACTUAL decompressed output, shared across all entry reads. */
export interface ExpansionBudget {
  used: number;
  limit: number;
}

/** The subset of JSZip's (untyped) internal stream API the budget reader uses. */
interface EntryStream {
  on(event: 'data', cb: (chunk: Uint8Array) => void): this;
  on(event: 'error', cb: (error: Error) => void): this;
  on(event: 'end', cb: () => void): this;
  resume(): this;
  pause(): this;
}
interface StreamableEntry {
  // Only 'uint8array' is ever requested: byte chunks keep the expansion
  // budget exact (string chunks are UTF-16 code units, not bytes).
  internalStream(type: 'uint8array'): EntryStream;
}

function isStreamableEntry(entry: JSZip.JSZipObject): entry is JSZip.JSZipObject & StreamableEntry {
  return typeof Reflect.get(entry, 'internalStream') === 'function';
}

function readDeclaredUncompressedSize(entry: JSZip.JSZipObject): unknown {
  const data: unknown = Reflect.get(entry, '_data');
  if (typeof data !== 'object' || data === null) return 0;
  return Reflect.get(data, 'uncompressedSize') ?? 0;
}

/**
 * Decompress one zip entry while charging every ACTUAL output chunk against a
 * shared budget, aborting mid-stream once the cap is crossed.
 *
 * The central-directory `uncompressedSize` an attacker writes can understate
 * the real inflate output, so a declared-size pre-check alone is bypassable;
 * only counting the bytes as they come out of the decompressor is sound.
 */
export function readEntryCapped(entry: JSZip.JSZipObject, type: 'string', budget: ExpansionBudget): Promise<string>;
export function readEntryCapped(entry: JSZip.JSZipObject, type: 'uint8array', budget: ExpansionBudget): Promise<Uint8Array>;
export function readEntryCapped(
  entry: JSZip.JSZipObject,
  type: 'string' | 'uint8array',
  budget: ExpansionBudget,
): Promise<string | Uint8Array> {
  if (!isStreamableEntry(entry)) {
    return Promise.reject(new BCFArchiveFormatError('BCF archive entry does not support streaming decompression'));
  }
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    // Always stream raw bytes, even for string reads: JSZip's 'string' chunks
    // are UTF-16 code units, which under-charge the budget by up to 3x for
    // multi-byte UTF-8 (a text bomb would get that much headroom past the
    // cap). Byte chunks make the accounting exact; decode at the end (see decodeXmlBytes).
    const stream = entry.internalStream('uint8array');
    stream
      .on('data', (chunk: Uint8Array) => {
        budget.used += chunk.length;
        if (budget.used > budget.limit) {
          stream.pause();
          reject(new BCFResourceLimitError(
            `BCF archive rejected: decompressed output exceeds cap ${budget.limit} bytes (zip bomb?)`,
          ));
          return;
        }
        chunks.push(chunk);
      })
      .on('error', reject)
      .on('end', () => {
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.length;
        }
        resolve(type === 'string' ? decodeXmlBytes(out) : out);
      })
      .resume();
  });
}

/** Read an optional entry within the remaining budget, returning `null` if it exceeds the cap. */
export async function readOptionalEntryCapped(entry: JSZip.JSZipObject, budget: ExpansionBudget): Promise<Uint8Array | null> {
  const declared = readDeclaredUncompressedSize(entry);
  if (typeof declared !== 'number' || !Number.isFinite(declared) || declared < 0 || declared > budget.limit - budget.used) return null;
  try { return await readEntryCapped(entry, 'uint8array', budget); }
  catch (error) {
    if (error instanceof BCFResourceLimitError) return null;
    throw error;
  }
}

/**
 * Count raw zip records by scanning the buffer for local-file-header and
 * central-directory signatures. JSZip's `files` map is keyed by pathname, so
 * 20,001 records sharing one name dedupe to a single visible entry; counting
 * signatures in the raw bytes is independent of that. Random payload bytes can
 * only over-count (~2^-32 per position), which errs toward rejection.
 */
export function countRawZipRecords(bytes: Uint8Array): number {
  let localHeaders = 0;
  let centralRecords = 0;
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b) {
      if (bytes[i + 2] === 0x03 && bytes[i + 3] === 0x04) localHeaders++;
      else if (bytes[i + 2] === 0x01 && bytes[i + 3] === 0x02) centralRecords++;
    }
  }
  return Math.max(localHeaders, centralRecords);
}

/**
 * Reject an archive whose entry count or declared expanded size exceeds the
 * caps, before any entry is decompressed. Declared sizes are attacker
 * controlled (and the pinned JSZip surfaces >0x7fffffff as negative), so an
 * invalid declaration is itself grounds for rejection; the enforceable bound
 * on real output is {@link readEntryCapped}'s actual-bytes budget.
 */
export function assertArchiveWithinLimits(zip: JSZip, maxEntries: number, maxExpandedBytes: number): void {
  let entries = 0;
  let declared = 0;
  zip.forEach((relativePath, entry) => {
    entries++;
    const size = readDeclaredUncompressedSize(entry);
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
      throw new BCFResourceLimitError(`BCF archive rejected: entry "${relativePath}" declares an invalid size`);
    }
    declared += size;
  });
  if (entries > maxEntries) {
    throw new BCFResourceLimitError(`BCF archive rejected: ${entries} entries exceeds cap ${maxEntries}`);
  }
  if (declared > maxExpandedBytes) {
    throw new BCFResourceLimitError(
      `BCF archive rejected: declares ${declared} expanded bytes, exceeds cap ${maxExpandedBytes}`,
    );
  }
}
