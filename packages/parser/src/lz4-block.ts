/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure-JS LZ4 raw block decompressor for {@link BlockStore} (`storedMask === 2`).
 *
 * Roughly 2.2x faster than `fflate.inflateSync` on 64 KiB STEP blocks in V8
 * with zero WASM or external dependencies, letting both main-thread on-demand
 * reads and worker parses stream through 1 GB+ blocked sources cleanly.
 */

/**
 * Decompress a raw LZ4 block `input` into `out` (sized to the known
 * uncompressed block length). Returns the number of bytes written.
 */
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
      if (b === 255) throw new Error('LZ4 block corrupt: truncated literal length');
    }
    if (op + litLen > oLen || ip + litLen > iLen) {
      throw new Error('LZ4 block corrupt: literal run exceeds buffer bounds');
    }
    for (let end = ip + litLen; ip < end; ) {
      out[op++] = input[ip++];
    }
    if (ip >= iLen) {
      if ((token & 0x0f) !== 0) {
        throw new Error('LZ4 block corrupt: trailing match length without offset');
      }
      break;
    }

    if (ip + 2 > iLen) {
      throw new Error('LZ4 block corrupt: truncated match offset');
    }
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
      if (b === 255) throw new Error('LZ4 block corrupt: truncated match length');
    }
    if (op + matchLen > oLen) {
      throw new Error('LZ4 block corrupt: match run exceeds output bounds');
    }
    let mPos = op - offset;
    for (let end = op + matchLen; op < end; ) {
      out[op++] = out[mPos++];
    }
  }
  return op;
}
