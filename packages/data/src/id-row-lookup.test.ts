/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { idRowLookup } from './id-row-lookup.js';

describe('idRowLookup', () => {
  it('answers like a Map filled row by row, on ids that collide and repeat', () => {
    // Strides that share low bits, ids at both ends of u32, and repeats.
    const ids = Uint32Array.from([
      ...Array.from({ length: 4_000 }, (_, i) => (4_000 - i) * 128),
      ...Array.from({ length: 4_000 }, (_, i) => 0xffff_ffff - i * 65_536),
      0, 0xffff_ffff, 128, 256,
    ]);
    const expected = new Map<number, number>();
    ids.forEach((id, row) => expected.set(id, row));
    const rowOf = idRowLookup(ids, ids.length);
    for (const [id, row] of expected) expect(rowOf(id)).toBe(row);
    for (const absent of [1, 127, 129, 4_001 * 128, 0xffff_fffe, -1, 0x1_0000_0000, 1.5, NaN]) {
      expect(rowOf(absent), String(absent)).toBe(-1);
    }
  });

  it('reads only the first `count` ids', () => {
    const rowOf = idRowLookup(Uint32Array.from([7, 3, 9]), 2);
    expect([rowOf(7), rowOf(3), rowOf(9)]).toEqual([0, 1, -1]);
    expect(idRowLookup(new Uint32Array(0), 0)(1)).toBe(-1);
  });
});
