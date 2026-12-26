/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { selectMedian } from './bvh-selection.js';
import { BVH, type MeshWithBounds } from './bvh.js';

const ascending = (a: number, b: number) => a - b;

/** Compare to a full sort, but allow either side of the pivot to be unordered. */
function checkRank(input: number[], rank: number, compare = ascending): void {
  const expected = input.slice().sort(compare);
  const values = [-1, ...input, -2];
  const target = rank + 1;
  for (const _ of selectMedian(values, 1, values.length - 1, target, compare)) { /* drain */ }
  const pivot = values[target];
  expect(values[0]).toBe(-1);
  expect(values.at(-1)).toBe(-2);
  expect(compare(pivot, expected[rank])).toBe(0);
  expect(values.slice(1, target).every(item => compare(item, pivot) <= 0)).toBe(true);
  expect(values.slice(target + 1, -1).every(item => compare(item, pivot) >= 0)).toBe(true);
  expect(values.slice(1, -1).sort(ascending)).toEqual(input.slice().sort(ascending));
}

describe('selectMedian', () => {
  it('orders a pair with just one bounds comparison and leaves empty slices alone', () => {
    const values = [9, 2, 1, 0];
    let comparisons = 0;
    const compare = (a: number, b: number) => {
      comparisons++;
      return a - b;
    };
    for (const _ of selectMedian(values, 1, 1, 1, compare)) { /* drain */ }
    for (const _ of selectMedian(values, 1, 3, 2, compare)) { /* drain */ }
    expect(values).toEqual([9, 1, 2, 0]);
    expect(comparisons).toBe(1);
  });

  it('partitions every rank of short slices with all arrangements of three keys', () => {
    for (let n = 1; n <= 5; n++) {
      for (let code = 0; code < 3 ** n; code++) {
        const keys = Array.from({ length: n }, (_, i) => Math.floor(code / 3 ** i) % 3);
        for (let k = 0; k < n; k++) checkRank(keys, k);
      }
    }
  });

  it('preserves sorted runs and checkpoints throughout the descending scan (#5252)', () => {
    const n = 200_000;
    const values = Array.from({ length: n }, (_, i) => i);
    let comparisons = 0, checkpoints = 0;
    for (const _ of selectMedian(values, 0, n, n / 2, (a, b) => {
      comparisons++;
      return a - b;
    })) checkpoints++;
    expect(values.every((value, i) => value === i)).toBe(true);
    expect(comparisons).toBeLessThanOrEqual(n + 12);
    expect(checkpoints).toBe(Math.floor(n / 1024));
  });

  it('selects the upper median of a large reverse-sorted range', () => {
    checkRank(Array.from({ length: 100_000 }, (_, i) => 99_999 - i), 50_000);
  });

  it('groups equal keys in one scan and respects index ties for coincident centers', () => {
    const indices = Array.from({ length: 10_000 }, (_, i) => 9999 - i);
    let comparisons = 0;
    for (const _ of selectMedian(indices, 0, indices.length, 17, () => {
      comparisons++;
      return 0;
    })) { /* drain */ }
    expect(comparisons).toBeLessThanOrEqual(indices.length + 12);
    expect(indices.every((value, i) => value === 9999 - i)).toBe(true);

    const byCenter = (a: number, b: number) => (a % 7) - (b % 7);
    for (const k of [0, 17, 5000, 9999]) {
      checkRank(indices, k, byCenter);
      checkRank(indices, k, (a, b) => byCenter(a, b) || a - b);
    }
  });

  it('matches sorted ranks on seeded random slices across the sampling threshold', () => {
    let seed = 5252;
    for (const n of [127, 128, 129, 10_000]) {
      const keys = Array.from({ length: n }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed;
      });
      for (const k of [0, 1, Math.floor(n / 2), n - 2, n - 1]) checkRank(keys, k);
    }
  });

  it('keeps BVH center and index order through underflow, overflow and NaN (#7674)', () => {
    // Only x varies. The sum overflows for ±1e308, and halving MIN_VALUE
    // rounds to zero. Both cases must tie with their respective neighbors.
    const spans = [
      [Infinity, Infinity], [NaN, NaN], [1e307, 1e307], [0, Number.MIN_VALUE],
      [-1e308, -1e308], [-Infinity, -Infinity], [-0, -0], [-1e307, -1e307],
      [-Infinity, Infinity], [1e308, 1e308], [-4, 4], [0, 0], [1e307, 3e307],
    ];
    const meshes: MeshWithBounds[] = spans.map(([min, max], expressId) => ({
      expressId, bounds: { min: [min, 0, 0], max: [max, 0, 0] },
    }));
    // The NaN box misses, but the unbounded span has a NaN center and hits last.
    expect(BVH.build(meshes).queryAABB({
      min: [-Infinity, 0, 0], max: [Infinity, 0, 0],
    })).toEqual([4, 5, 7, 3, 6, 10, 11, 2, 12, 0, 9, 8]);
  });

  it('bounds adversarial partition work and leaves the exact median partition', () => {
    // The organ-pipe order repeatedly defeats median-of-three quickselect.
    const n = 20_001;
    const values = Array.from({ length: n }, (_, i) => i <= n / 2 ? i : n - i);
    const expected = [...values].sort((a, b) => a - b);
    let comparisons = 0;
    let checkpoints = 0;
    for (const _ of selectMedian(values, 0, n, Math.floor(n / 2), (a, b) => {
      comparisons++;
      return a - b;
    })) checkpoints++;
    const target = Math.floor(n / 2);
    expect(values[target]).toBe(expected[target]);
    expect(values.slice(0, target).every(v => v <= values[target])).toBe(true);
    expect(values.slice(target + 1).every(v => v >= values[target])).toBe(true);
    expect(values.slice().sort((a, b) => a - b)).toEqual(expected);
    expect(comparisons).toBeLessThan(1_000_000);
    expect(checkpoints).toBeGreaterThan(0);
  });

  it('respects subarray boundaries, equal keys, and 1024-item checkpoints', () => {
    const values = [999, ...Array.from({ length: 1025 }, (_, i) => 1024 - i), -999];
    const start = 1, end = values.length - 1, target = 1 + 512;
    for (const _ of selectMedian(values, start, end, target, (a, b) => a - b)) { /* drain */ }
    expect(values[0]).toBe(999);
    expect(values.at(-1)).toBe(-999);
    expect(values[target]).toBe(512);
    const equal = Array(2049).fill(7);
    for (const _ of selectMedian(equal, 0, equal.length, 1024, (a, b) => a - b)) { /* drain */ }
    expect(equal).toEqual(Array(2049).fill(7));
  });

  it('keeps the worst-case fallback resumable and exact when the work cap is reached', () => {
    const n = 20_001;
    const values = Array.from({ length: n }, (_, i) => n - 1 - i);
    let comparisons = 0, checkpoints = 0;
    // A zero cap forces the fallback before any partition. This verifies
    // the bounded path directly, without relying on a machine-speed threshold.
    for (const _ of selectMedian(values, 0, n, Math.floor(n / 2), (a, b) => {
      comparisons++;
      return a - b;
    }, 0)) checkpoints++;
    expect(values[Math.floor(n / 2)]).toBe(Math.floor(n / 2));
    expect(values).toEqual(Array.from({ length: n }, (_, i) => i));
    expect(comparisons).toBeGreaterThan(100_000);
    expect(checkpoints).toBeGreaterThan(100);
  });
});
