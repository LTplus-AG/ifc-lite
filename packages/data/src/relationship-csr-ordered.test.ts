/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { buildCSR } from './relationship-graph.js';

it('keeps stable scatter and shadowed IDs when ordered sparse rows recur (#15259)', () => {
  const high = 0xffff_ffff;
  const backing = Uint32Array.of(81, 0, high, 0, high, 0, 17);
  const before = backing.slice();
  const rows = buildCSR(5, backing.subarray(1), [7, 8, 9, 10, 11], [1, 2, 3, 4, 5],
    [70, 80, 90, 100, 110], new Map([[1, [81, 82]], [4, [111]]]));

  expect([...rows.counts]).toEqual([[0, 3], [high, 2]]);
  expect([...rows.offsets]).toEqual([[0, 0], [high, 3]]);
  expect([...rows.edgeTargets]).toEqual([7, 9, 11, 8, 10]);
  expect([...rows.edgeTypes]).toEqual([1, 3, 5, 2, 4]);
  expect([...rows.edgeRelIds]).toEqual([70, 90, 110, 80, 100]);
  expect(rows.shadowedEdgeIndex).toEqual(Uint32Array.of(2, 3));
  expect(rows.shadowedGroupOffsets).toEqual(Uint32Array.of(0, 1, 3));
  expect(rows.shadowedRelIds).toEqual(Uint32Array.of(111, 81, 82));
  expect(backing).toEqual(before);
});

it('sorts a late inversion and keeps non-u32 keys distinct (#15259)', () => {
  const keys = [0, 1000, 0, 999, -1, 0.5, 0x1_0000_0000, Infinity];
  const values = keys.map((_, i) => i);
  const rows = buildCSR(keys.length, keys, values, values, values, new Map());
  expect([...rows.offsets]).toEqual([
    [-1, 0], [0, 1], [0.5, 3], [999, 4], [1000, 5], [0x1_0000_0000, 6], [Infinity, 7],
  ]);
  expect([...rows.edgeTargets]).toEqual([4, 0, 2, 5, 3, 1, 6, 7]);
});

it('keeps holes separate from zero and groups repeated NaN keys (#15259)', () => {
  const keys = new Array<number>(6);
  keys[0] = 0;
  keys[2] = 9000;
  keys[3] = NaN;
  keys[4] = 0;
  keys[5] = NaN;
  const values = [10, 11, 12, 13, 14, 15];
  const rows = buildCSR(keys.length, keys, values, values, values, new Map());
  // The numeric sort leaves NaN tied and places the missing value last.
  expect([...rows.counts]).toEqual([[0, 2], [9000, 1], [NaN, 2], [undefined, 1]]);
  expect([...rows.edgeTargets]).toEqual([10, 14, 12, 13, 15, 11]);
  expect(1 in keys).toBe(false);
});

// Count writes only to the actual published histogram, excluding scatter cursors.
function histogramWrites(keys: number[]) {
  const values = keys.map((_, i) => i);
  const set = vi.spyOn(Map.prototype, 'set');
  try {
    const rows = buildCSR(keys.length, keys, values, values, values, new Map());
    const counts = rows.counts;
    return { rows, writes: set.mock.contexts.filter(map => map === counts).length };
  } finally {
    set.mockRestore();
  }
}

it('retains the sparse histogram when only repeated keys go backwards (#15259)', () => {
  const n = 1024;
  const ids = Array.from({ length: n }, (_, i) => i * 100_000);
  const reversed = [...ids].reverse();
  const control = histogramWrites([...reversed, ...ids]);
  expect(control.writes).toBe(3 * n);
  expect(control.rows.getTargets(0)).toEqual([n - 1, n]);

  const ordered = histogramWrites([...ids, ...reversed]);
  expect([...ordered.rows.counts]).toEqual([...control.rows.counts]);
  expect([...ordered.rows.offsets]).toEqual([...control.rows.offsets]);
  expect(ordered.rows.getTargets(0)).toEqual([0, 2 * n - 1]);
  expect(ordered.writes).toBe(2 * n);
});
