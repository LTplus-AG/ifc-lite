/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure-JS LZ4 raw block encoder + decoder for parallel file-shard compression
 * (`storedMask === 2` in `BlockedSourceTransfer`; companion `@ifc-lite/parser`
 * `BlockStore` decoder lands before parser-worker wiring).
 *
 * Compresses 64 KiB STEP blocks at ~300-350 MB/s per worker (~1.3 GB/s across
 * 4 workers, >3x faster than `fflate.deflateSync(level: 1)`) and decompresses
 * at ~560 MB/s per worker (~2.2x faster than `fflate.inflateSync`).
 */

const HASH_BITS = 12;
const HASH_SIZE = 1 << HASH_BITS;

/** Worst-case output capacity required by {@link compressLz4Block}. */
export function lz4MaxCompressedSize(inputLength: number): number {
  return inputLength + Math.floor(inputLength / 255) + 16;
}

/** Reusable scratch buffers for zero-alloc per-block LZ4 compression. */
export interface Lz4CompressScratch {
  hashTable: Int32Array;
  out: Uint8Array;
}

export function createLz4CompressScratch(maxBlockBytes: number): Lz4CompressScratch {
  return {
    hashTable: new Int32Array(HASH_SIZE),
    out: new Uint8Array(lz4MaxCompressedSize(maxBlockBytes)),
  };
}

/**
 * Compress `input` into `scratch.out` using raw LZ4 block format.
 * Returns the compressed byte length written into `scratch.out[0..len)`.
 */
export function compressLz4Block(input: Uint8Array, scratch: Lz4CompressScratch): number {
  const len = input.length;
  const out = scratch.out;
  const minOut = lz4MaxCompressedSize(len);
  if (out.length < minOut) {
    throw new RangeError(`LZ4 scratch output buffer too small: need ${minOut}, got ${out.length}`);
  }
  if (scratch.hashTable.length < HASH_SIZE) {
    throw new RangeError(`LZ4 scratch hashTable too small: need ${HASH_SIZE}, got ${scratch.hashTable.length}`);
  }
  if (len === 0) return 0;

  const hashTable = scratch.hashTable;
  hashTable.fill(-1);
  let ip = 0;
  let anchor = 0;
  let op = 0;
  const mflimit = len - 12;
  const matchlimit = len - 5;

  while (ip < mflimit) {
    let step = 1;
    let next = ip;
    let ref = -1;
    while (next < mflimit) {
      ip = next;
      const v = (input[ip] | (input[ip + 1] << 8) | (input[ip + 2] << 16) | (input[ip + 3] << 24)) >>> 0;
      const h = Math.imul(v, 2654435761) >>> (32 - HASH_BITS);
      ref = hashTable[h];
      hashTable[h] = ip;
      if (
        ref >= 0
        && ip - ref <= 65535
        && input[ref] === input[ip]
        && input[ref + 1] === input[ip + 1]
        && input[ref + 2] === input[ip + 2]
        && input[ref + 3] === input[ip + 3]
      ) {
        break;
      }
      next = ip + (step++ >>> 6) + 1;
      ref = -1;
    }
    if (ref < 0) break;

    const litLen = ip - anchor;
    const tokenPos = op++;
    if (litLen >= 15) {
      out[tokenPos] = 0xf0;
      let rem = litLen - 15;
      while (rem >= 255) { out[op++] = 255; rem -= 255; }
      out[op++] = rem;
    } else {
      out[tokenPos] = litLen << 4;
    }
    for (let i = 0; i < litLen; i++) out[op++] = input[anchor + i];

    const offset = ip - ref;
    out[op++] = offset & 0xff;
    out[op++] = (offset >>> 8) & 0xff;

    let matchLen = 4;
    while (ip + matchLen < matchlimit && input[ref + matchLen] === input[ip + matchLen]) {
      matchLen++;
    }
    const encML = matchLen - 4;
    if (encML >= 15) {
      out[tokenPos] |= 15;
      let rem = encML - 15;
      while (rem >= 255) { out[op++] = 255; rem -= 255; }
      out[op++] = rem;
    } else {
      out[tokenPos] |= encML;
    }
    ip += matchLen;
    anchor = ip;
  }

  const lastLit = len - anchor;
  const tokenPos = op++;
  if (lastLit >= 15) {
    out[tokenPos] = 0xf0;
    let rem = lastLit - 15;
    while (rem >= 255) { out[op++] = 255; rem -= 255; }
    out[op++] = rem;
  } else {
    out[tokenPos] = lastLit << 4;
  }
  for (let i = 0; i < lastLit; i++) out[op++] = input[anchor + i];
  return op;
}

/** Decompress a raw LZ4 block `input` into `out`. Returns bytes written. */
export function decompressLz4Block(input: Uint8Array, out: Uint8Array): number {
  let ip = 0;
  let op = 0;
  const iLen = input.length;
  const oLen = out.length;

  while (ip < iLen) {
    const token = input[ip++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b = 255;
      while (b === 255 && ip < iLen) {
        b = input[ip++];
        litLen += b;
      }
      if (b === 255) {
        throw new Error('LZ4 block corrupt: truncated literal length');
      }
    }
    if (op + litLen > oLen || ip + litLen > iLen) {
      throw new Error('LZ4 block corrupt: literal run exceeds buffer bounds');
    }
    for (let end = ip + litLen; ip < end; ) out[op++] = input[ip++];
    if (ip >= iLen) break;

    if (ip + 2 > iLen) throw new Error('LZ4 block corrupt: truncated match offset');
    const offset = input[ip++] | (input[ip++] << 8);
    if (offset === 0 || offset > op) {
      throw new Error(`LZ4 block corrupt: invalid match offset ${offset} at ${op}`);
    }
    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b = 255;
      while (b === 255 && ip < iLen) {
        b = input[ip++];
        matchLen += b;
      }
      if (b === 255) {
        throw new Error('LZ4 block corrupt: truncated match length');
      }
    }
    if (op + matchLen > oLen) {
      throw new Error('LZ4 block corrupt: match run exceeds output bounds');
    }
    let mPos = op - offset;
    for (let end = op + matchLen; op < end; ) out[op++] = out[mPos++];
  }
  return op;
}
