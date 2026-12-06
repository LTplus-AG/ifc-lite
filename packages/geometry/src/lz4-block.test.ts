/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  compressLz4Block,
  createLz4CompressScratch,
  decompressLz4Block,
  lz4MaxCompressedSize,
} from './lz4-block.js';

describe('lz4-block', () => {
  it('round-trips empty, tiny, repetitive STEP, and incompressible blocks identically', () => {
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

    const scratch = createLz4CompressScratch(65536);
    for (const input of cases) {
      expect(lz4MaxCompressedSize(input.length)).toBeGreaterThanOrEqual(input.length);
      const written = compressLz4Block(input, scratch);
      const out = new Uint8Array(input.length);
      const decoded = decompressLz4Block(scratch.out.subarray(0, written), out);
      expect(decoded).toBe(input.length);
      expect(out).toEqual(input);
    }
    // STEP payloads should compress substantially (< 40% of raw size).
    const stepCompressed = compressLz4Block(stepBytes, scratch);
    expect(stepCompressed).toBeLessThan(stepBytes.length * 0.4);
  });

  it('throws on truncated or out-of-bounds LZ4 blocks', () => {
    const out = new Uint8Array(16);
    expect(() => decompressLz4Block(Uint8Array.from([0x10, 0x41, 0x00, 0x00]), out)).toThrow(/invalid match offset/);
    expect(() => decompressLz4Block(Uint8Array.from([0xf0, 255, 1, 0x41]), out)).toThrow(/exceeds buffer bounds/);
  });
});
