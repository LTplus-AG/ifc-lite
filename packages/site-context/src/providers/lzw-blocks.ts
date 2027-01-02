/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Pool } from 'geotiff';

/** Unpacks a TIFF LZW block into exactly `size` bytes, and throws where it holds more or fewer, or is damaged. */
function unpackLzw(block: Uint8Array, size: number, label: string): ArrayBuffer {
  const out = new Uint8Array(size);
  // A code stands for bytes that were already written: those of the code before it and the one after them.
  const starts = new Uint32Array(4096), lengths = new Uint32Array(4096);
  let next = 258, bits = 9, at = 0, start = 0, length = 0, buffer = 0, held = 0;
  for (const byte of block) {
    buffer = (buffer << 8 | byte) & 0xffffff;
    held += 8;
    if (held < bits) continue;
    held -= bits;
    const code = buffer >>> held & (1 << bits) - 1;
    if (code === 257) break;
    if (code === 256) {
      next = 258; bits = 9; length = 0;
      continue;
    }
    // 256 clears the table, so the code after it stands for nothing yet.
    if (length && next < 4096) {
      starts[next] = start;
      lengths[next++] = length + 1;
    }
    if (code >= next) throw new Error(`${label} block is damaged`);
    const count = code < 256 ? 1 : lengths[code];
    if (count > size - at) throw new RangeError(`${label} block unpacks to more than its declared size`);
    // Byte by byte: a code may end with the first byte it writes itself.
    if (code < 256) out[at] = code;
    else for (let i = 0; i < count; i++) out[at + i] = out[starts[code] + i];
    start = at;
    length = count;
    at += count;
    // The encoder widens its codes one entry early, and is one entry ahead of the reader.
    if (next + 2 > 1 << bits && bits < 12) bits++;
  }
  if (at !== size) throw new RangeError(`${label} block unpacks to less than its declared size`);
  return out.buffer;
}

/** geotiff unpacks an LZW block whole, whatever its size. This decoder refuses one that does not unpack to exactly `blockBytes`. */
export async function lzwBlocks(blockBytes: number, label: string): Promise<Pool> {
  const { BaseDecoder, Pool: DecoderPool } = await import('geotiff');
  class LzwDecoder extends BaseDecoder {
    override decodeBlock(block: ArrayBufferLike) { return unpackLzw(new Uint8Array(block), blockBytes, label); }
  }
  return new class extends DecoderPool {
    constructor() { super(0); }
    override bindParameters(...[, parameters]: Parameters<Pool['bindParameters']>) { return new LzwDecoder(parameters); }
  }();
}
