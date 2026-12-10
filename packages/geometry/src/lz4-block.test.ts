/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as stitch from './shard-stitch.js';

describe('lz4-block', () => {
  it('round-trips empty, tiny, repetitive STEP, and incompressible blocks identically', () => {
    expect(stitch.compressLz4Block).toBeDefined();
    expect(stitch.decompressLz4Block).toBeDefined();
    const stepText = Array.from(
      { length: 900 },
      (_, i) => `#${i + 1}=IFCCARTESIANPOINT((${(i * 0.25).toFixed(2)},${(i * 1.5).toFixed(2)},0.));\n`,
    ).join('');
    const stepBytes = new TextEncoder().encode(stepText);
    const pseudoRandom = new Uint8Array(4096);
    let state = 0x12345678;
    for (let i = 0; i < pseudoRandom.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      pseudoRandom[i] = state >>> 24;
    }

    const cases = [
      new Uint8Array(0),
      Uint8Array.from([42]),
      new TextEncoder().encode('#1=IFCPROJECT(\'abc\');'),
      new Uint8Array(8192).fill(0x41),
      stepBytes,
      pseudoRandom,
    ];

    const scratch = stitch.createLz4CompressScratch(65536);
    // Reference LZ4 raw block format encodes an empty block as a single 0x00 token byte.
    const emptyLen = stitch.compressLz4Block(new Uint8Array(0), scratch);
    expect(emptyLen).toBe(1);
    expect([...scratch.out.subarray(0, emptyLen)]).toEqual([0x00]);
    for (const input of cases) {
      expect(stitch.lz4MaxCompressedSize(input.length)).toBeGreaterThanOrEqual(input.length);
      const written = stitch.compressLz4Block(input, scratch);
      const out = new Uint8Array(input.length);
      const decoded = stitch.decompressLz4Block(scratch.out.subarray(0, written), out);
      expect(decoded).toBe(input.length);
      expect(out).toEqual(input);
    }
    // STEP payloads should compress substantially (< 40% of raw size).
    const stepCompressed = stitch.compressLz4Block(stepBytes, scratch);
    expect(stepCompressed).toBeLessThan(stepBytes.length * 0.4);
  });

  it('throws on truncated, unterminated-varint, or out-of-bounds LZ4 blocks and undersized scratch', () => {
    expect(stitch.decompressLz4Block).toBeDefined();
    expect(stitch.compressLz4Block).toBeDefined();
    const out = new Uint8Array(512);
    expect(() => stitch.decompressLz4Block(Uint8Array.from([0x10, 0x41, 0x00, 0x00]), out)).toThrow(/invalid match offset/);
    expect(() => stitch.decompressLz4Block(Uint8Array.from([0xf0, 255, 1, 0x41]), out)).toThrow(/exceeds buffer bounds/);
    // Truncated literal-length varint (EOF without <255 terminator)
    expect(() => stitch.decompressLz4Block(Uint8Array.from([0xf0]), out)).toThrow(/truncated literal length/);
    expect(() => stitch.decompressLz4Block(Uint8Array.from([0xf0, 0xff]), out)).toThrow(/truncated literal length/);
    // Truncated match-length varint (EOF without <255 terminator)
    expect(() => stitch.decompressLz4Block(Uint8Array.from([0x1f, 0x41, 0x01, 0x00]), out)).toThrow(/truncated match length/);
    expect(() => stitch.decompressLz4Block(Uint8Array.from([0x1f, 0x41, 0x01, 0x00, 0xff]), out)).toThrow(/truncated match length/);

    // Undersized scratch buffers throw RangeError instead of silently truncating
    const sample = new Uint8Array(64).fill(0x41);
    const smallOut = { hashTable: new Int32Array(4096), out: new Uint8Array(10) };
    expect(() => stitch.compressLz4Block(sample, smallOut)).toThrow(RangeError);
    const smallHash = { hashTable: new Int32Array(16), out: new Uint8Array(stitch.lz4MaxCompressedSize(64)) };
    expect(() => stitch.compressLz4Block(sample, smallHash)).toThrow(RangeError);
  });
});
