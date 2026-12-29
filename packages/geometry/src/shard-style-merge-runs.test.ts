/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { mergeShardStyleSlices, type StylesSlice } from './shard-style-merge.js';

function words(column: Float32Array): Uint32Array {
  return new Uint32Array(column.buffer, column.byteOffset, column.length);
}

it('copies consecutive shard styles with at most one view per column (#15259)', () => {
  const n = 256;
  const orphanIds = Uint32Array.from({ length: n }, (_, i) => n - i);
  const geomIds = Uint32Array.from({ length: n }, (_, i) => i * 7);
  const orphanColors = Float32Array.from({ length: n * 4 }, (_, i) => -i / 10);
  const geomColors = Float32Array.from({ length: n * 4 }, (_, i) => i / 13);
  const geomFinishes = Float32Array.from({ length: n * 2 }, (_, i) => i / 512);
  // Include a noncanonical NaN payload and signed zero in the transferred data.
  words(geomFinishes)[13] = 0x7fc01234;
  words(geomColors)[17] = 0x80000000;
  const views = [
    vi.spyOn(orphanIds, 'subarray'), vi.spyOn(orphanColors, 'subarray'),
    vi.spyOn(geomIds, 'subarray'), vi.spyOn(geomColors, 'subarray'), vi.spyOn(geomFinishes, 'subarray'),
  ];
  try {
    const result = mergeShardStyleSlices([{ orphanIds, orphanColors, geomIds, geomColors, geomFinishes }]);
    const counts = views.map(view => view.mock.calls.length);
    expect([...result.orphanIds]).toEqual([...orphanIds]);
    expect([...result.geomIds]).toEqual([...geomIds]);
    expect(words(result.orphanColors)).toEqual(words(orphanColors));
    expect(words(result.geomColors)).toEqual(words(geomColors));
    expect(words(result.geomFinishes)).toEqual(words(geomFinishes));
    for (const count of counts) expect(count).toBeLessThanOrEqual(1);
  } finally {
    for (const view of views) view.mockRestore();
  }
});

it('splits runs at duplicate IDs and keeps partial rows in their original lanes (#15259)', () => {
  const first: StylesSlice = {
    orphanIds: new Uint32Array([5]), orphanColors: new Float32Array([1, 2, 3, 4]),
    geomIds: new Uint32Array([3, 1]), geomColors: new Float32Array([3, 0, 0, 1, 1, 0, 0, 1]),
  };
  const next: StylesSlice = {
    orphanIds: new Uint32Array([5, 3, 4, 5, 7]),
    orphanColors: new Float32Array([9, 9, 9, 9, 3, 1, 2, 3, 4, 1, 2, 3, 9, 9, 9, 9, 7]),
    geomIds: new Uint32Array([3, 4, 5, 5, 6, 7, 1]),
    geomColors: new Float32Array([
      9, 9, 9, 9, 4, 1, 2, 3, 5, 1, 2, 3, 9, 9, 9, 9, 6, 1, 2, 3, 7, 1,
    ]),
    geomFinishes: new Float32Array([9, 9, 4, 0, 5, 0, 9, 9, 6, 0, 7]),
  };
  const result = mergeShardStyleSlices([first, null, next, first]);
  expect([...result.orphanIds]).toEqual([5, 3, 4, 7]);
  expect([...result.orphanColors]).toEqual([1, 2, 3, 4, 3, 1, 2, 3, 4, 1, 2, 3, 7, 0, 0, 0]);
  expect([...result.geomIds]).toEqual([3, 1, 4, 5, 6, 7]);
  expect([...result.geomColors]).toEqual([
    3, 0, 0, 1, 1, 0, 0, 1, 4, 1, 2, 3, 5, 1, 2, 3, 6, 1, 2, 3, 7, 1, 0, 0,
  ]);
  expect([...result.geomFinishes]).toEqual([NaN, NaN, NaN, NaN, 4, 0, 5, 0, 6, 0, NaN, NaN]);
  const empty = mergeShardStyleSlices([null]);
  for (const column of Object.values(empty)) expect(column).toHaveLength(0);
});
