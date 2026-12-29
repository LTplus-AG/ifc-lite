/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-block `#id` reference Bloom filter for {@link BlockStore} (#15459).
 *
 * Built once during off-thread block compression (`compressSource`) in one
 * linear pass over uncompressed source bytes. A reverse-reference query tests
 * every block's filter in microseconds and inflates only matching blocks.
 *
 * Zero-false-negative invariant:
 * - Every `#<digits>` token not followed by ASCII whitespace + `=` (LHS entity
 *   definition) is inserted into every block its bytes touch (`b0..b1`).
 * - Strings and comments are intentionally NOT skipped so an unterminated quote
 *   or comment earlier in a malformed file can never suppress a later reference.
 *   Callers verify candidate records with the exact STEP reference scanner.
 *
 * Memory: 2 KiB per 64 KiB block, 1/32 of the uncompressed source (about 10.7 MB
 * for a 342 MB model), held for as long as the compressed source is.
 */

const HASH = 0x23;  // '#'
const ZERO = 0x30;  // '0'
const NINE = 0x39;  // '9'
const EQ = 0x3d;    // '='
const MIN_BLOOM_BYTES = 8;
const MAX_BLOOM_BYTES = 2048;
const HASH_COUNT = 4;

/**
 * Raise this with any change to the hashes, the filter width or the token rule.
 * Stored snapshots keep the version they were written with, and a filter read
 * under other rules would miss references without any error.
 */
export const REF_BLOOM_VERSION = 1;

function nextPow2(value: number): number {
  let v = 1;
  while (v < value) v <<= 1;
  return v;
}

/** Power-of-2 Bloom filter byte width per block (2 KiB = 16,384 bits for 64 KiB blocks). */
export function bloomBytesForBlockSize(blockSize: number): number {
  return Math.min(MAX_BLOOM_BYTES, Math.max(MIN_BLOOM_BYTES, nextPow2(Math.ceil(blockSize / 32))));
}

function mix1(id: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function mix2(id: number): number {
  let h = Math.imul(id ^ 0x7f4a7c15, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x165667b1);
  return ((h ^ (h >>> 16)) >>> 0) | 1;
}

function isAsciiSpace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

/** The filter of every block, back to back, as it travels with the blocks (workers, OPFS). */
export interface RefBloom {
  readonly bytes: Uint8Array;
  /** Power-of-2 filter width of one block. */
  readonly bytesPerBlock: number;
  /** {@link REF_BLOOM_VERSION} of the writer. */
  readonly version: number;
}

/**
 * The filter to query, or undefined without one or with one of another version:
 * its bits mean something else, so it could hide a reference. A filter of this
 * version that does not fit the blocks is refused like any other bad payload.
 */
export function usableRefBloom(bloom: RefBloom | undefined, blockCount: number): RefBloom | undefined {
  if (!bloom || bloom.version !== REF_BLOOM_VERSION) return undefined;
  const { bytes, bytesPerBlock: width } = bloom;
  if (!(bytes instanceof Uint8Array) || !Number.isInteger(width) || width < MIN_BLOOM_BYTES
    || (width & (width - 1)) !== 0 || bytes.byteLength !== blockCount * width) {
    throw new Error(`BlockStore: refBloom has ${bytes?.byteLength} bytes at ${width} per block for ${blockCount} blocks`);
  }
  return bloom;
}

/** Build the per-block `#id` reference Bloom filter in one linear byte pass. */
export function buildBlockRefBloom(source: Uint8Array, blockSize: number): RefBloom {
  const len = source.byteLength;
  const blockCount = Math.ceil(len / blockSize);
  const bytesPerBlock = bloomBytesForBlockSize(blockSize);
  const bytes = new Uint8Array(blockCount * bytesPerBlock);
  const bitMask = (bytesPerBlock << 3) - 1;
  let i = 0;
  while (i < len) {
    if (source[i] !== HASH) { i++; continue; }
    const refStart = i;
    i++;
    if (i >= len || source[i] < ZERO || source[i] > NINE) continue;
    let id = source[i] - ZERO;
    i++;
    while (i < len && source[i] >= ZERO && source[i] <= NINE) {
      id = id * 10 + (source[i] - ZERO);
      i++;
    }
    if (id <= 0 || id > 0xffffffff) continue;
    let peek = i;
    while (peek < len && isAsciiSpace(source[peek])) peek++;
    if (peek < len && source[peek] === EQ) continue;

    const h1 = mix1(id), h2 = mix2(id);
    const b0 = Math.floor(refStart / blockSize);
    const b1 = Math.floor((i - 1) / blockSize);
    for (let b = b0; b <= b1; b++) {
      for (let k = 0; k < HASH_COUNT; k++) {
        const bit = (h1 + Math.imul(k, h2)) & bitMask;
        bytes[b * bytesPerBlock + (bit >>> 3)] |= 1 << (bit & 7);
      }
    }
  }
  return { bytes, bytesPerBlock, version: REF_BLOOM_VERSION };
}

/** Ascending indices of blocks whose filter admits `targetId`, or null for an id the filter does not hold. */
export function matchingBloomBlocks({ bytes, bytesPerBlock }: RefBloom, blockCount: number, targetId: number): number[] | null {
  if (!Number.isInteger(targetId) || targetId <= 0 || targetId > 0xffffffff) return null;
  const bitMask = (bytesPerBlock << 3) - 1;
  const h1 = mix1(targetId), h2 = mix2(targetId);
  const out: number[] = [];
  for (let b = 0; b < blockCount; b++) {
    let k = 0;
    while (k < HASH_COUNT) {
      const bit = (h1 + Math.imul(k, h2)) & bitMask;
      if ((bytes[b * bytesPerBlock + (bit >>> 3)] & (1 << (bit & 7))) === 0) break;
      k++;
    }
    if (k === HASH_COUNT) out.push(b);
  }
  return out;
}
