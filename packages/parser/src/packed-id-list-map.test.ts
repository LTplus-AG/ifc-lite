/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as publication from './worker-index-publication.js';

function makePacked() {
  expect(publication.LazyPackedIdListMap).toBeDefined();
  return new publication.LazyPackedIdListMap({
    keys: Uint32Array.of(10, 25, 100),
    offsets: Uint32Array.of(0, 2, 2, 5),
    values: Uint32Array.of(50, 51, 70, 71, 72),
  });
}

describe('LazyPackedIdListMap', () => {
  it('answers size, has, and keys without materializing value lists', () => {
    const map = makePacked();
    expect(map.size).toBe(3);
    expect(map.isPristine).toBe(true);
    expect(map.materializedCount).toBe(0);
    expect(map.has(10)).toBe(true);
    expect(map.has(25)).toBe(true);
    expect(map.has(99)).toBe(false);
    expect(map.has(-1)).toBe(false);
    expect(map.has(NaN)).toBe(false);
    expect([...map.keys()]).toEqual([10, 25, 100]);
    expect(map.materializedCount).toBe(0);
  });

  it('materializes and caches value lists on demand with stable references', () => {
    const map = makePacked();
    const first = map.get(10);
    expect(first).toEqual([50, 51]);
    expect(map.get(10)).toBe(first);
    expect(map.get(25)).toEqual([]);
    expect(map.get(100)).toEqual([70, 71, 72]);
    expect(map.get(42)).toBeUndefined();
    expect(map.materializedCount).toBe(3);
    expect(map.size).toBe(3);
  });

  it('supports set, delete, re-insert, clear, and iteration faithfully', () => {
    const map = makePacked();
    expect(map.delete(25)).toBe(true);
    expect(map.delete(25)).toBe(false);
    expect(map.size).toBe(2);
    expect(map.has(25)).toBe(false);
    expect(map.get(25)).toBeUndefined();
    expect(map.isPristine).toBe(false);

    // Re-insert deleted base key and add an out-of-range key.
    // Standard Map semantics: re-inserting a deleted key places it at the end of insertion order.
    map.set(25, [99]);
    map.set(200, [1, 2]);
    expect(map.size).toBe(4);
    expect(map.get(25)).toEqual([99]);
    expect(map.get(200)).toEqual([1, 2]);
    expect([...map.entries()]).toEqual([
      [10, [50, 51]],
      [100, [70, 71, 72]],
      [25, [99]],
      [200, [1, 2]],
    ]);

    // Delete a materialized base key and an extra key
    expect(map.delete(10)).toBe(true);
    expect(map.delete(200)).toBe(true);
    expect(map.size).toBe(2);
    expect([...map.keys()]).toEqual([100, 25]);
    // Deleting the re-inserted base key a second time works cleanly
    expect(map.delete(25)).toBe(true);
    expect(map.delete(25)).toBe(false);
    expect(map.size).toBe(1);
    expect([...map.keys()]).toEqual([100]);

    map.clear();
    expect(map.size).toBe(0);
    expect(map.has(100)).toBe(false);
    expect([...map.entries()]).toEqual([]);
    map.set(7, [8]);
    expect(map.size).toBe(1);
    expect(map.get(7)).toEqual([8]);
  });

  it('canonicalizes -0 to +0 per Map SameValueZero semantics without corrupting size', () => {
    expect(publication.LazyPackedIdListMap).toBeDefined();
    const map = new publication.LazyPackedIdListMap({
      keys: Uint32Array.of(0, 5),
      offsets: Uint32Array.of(0, 1, 2),
      values: Uint32Array.of(42, 99),
    });
    expect(map.has(-0)).toBe(true);
    expect(map.get(-0)).toEqual([42]);
    expect(map.size).toBe(2);
    expect(map.materializedCount).toBe(1);

    map.set(-0, [77]);
    expect(map.size).toBe(2);
    expect(map.get(0)).toEqual([77]);
    expect(Object.is([...map.keys()][0], 0)).toBe(true);

    expect(map.delete(-0)).toBe(true);
    expect(map.delete(0)).toBe(false);
    expect(map.size).toBe(1);
    expect([...map.keys()]).toEqual([5]);
  });

  it('stops yielding base keys when clear() is called mid-iteration', () => {
    const map = makePacked();
    const seen: number[] = [];
    for (const k of map.keys()) {
      seen.push(k);
      if (k === 10) {
        map.clear();
        map.set(999, [1]);
      }
    }
    expect(seen).toEqual([10, 999]);
  });

  it('rejects malformed CSR columns in the constructor', () => {
    expect(publication.LazyPackedIdListMap).toBeDefined();
    const Ctor = publication.LazyPackedIdListMap;
    // Mismatched offsets length
    expect(() => new Ctor({
      keys: Uint32Array.of(1, 2),
      offsets: Uint32Array.of(0, 1),
      values: Uint32Array.of(10),
    })).toThrow(/invalid CSR offsets/);
    // Non-zero offsets[0]
    expect(() => new Ctor({
      keys: Uint32Array.of(1),
      offsets: Uint32Array.of(1, 1),
      values: Uint32Array.of(10),
    })).toThrow(/invalid CSR offsets/);
    // offsets[n] !== values.length
    expect(() => new Ctor({
      keys: Uint32Array.of(1),
      offsets: Uint32Array.of(0, 2),
      values: Uint32Array.of(10),
    })).toThrow(/invalid CSR offsets/);
    // Non-monotonic offsets
    expect(() => new Ctor({
      keys: Uint32Array.of(1, 2),
      offsets: Uint32Array.of(0, 2, 1),
      values: Uint32Array.of(10),
    })).toThrow(/non-decreasing/);
    // Non-ascending keys
    expect(() => new Ctor({
      keys: Uint32Array.of(2, 2),
      offsets: Uint32Array.of(0, 1, 2),
      values: Uint32Array.of(10, 20),
    })).toThrow(/strictly ascending/);
    // Malformed insertion order length or permutation
    expect(() => new Ctor({
      keys: Uint32Array.of(1, 2),
      offsets: Uint32Array.of(0, 1, 2),
      values: Uint32Array.of(10, 20),
      order: Uint32Array.of(0),
    })).toThrow(/insertion order length/);
    expect(() => new Ctor({
      keys: Uint32Array.of(1, 2),
      offsets: Uint32Array.of(0, 1, 2),
      values: Uint32Array.of(10, 20),
      order: Uint32Array.of(1, 1),
    })).toThrow(/insertion order permutation/);

    // Valid insertion order permutation preserves original insertion order across iteration
    const ordered = new Ctor({
      keys: Uint32Array.of(10, 20, 30),
      offsets: Uint32Array.of(0, 1, 2, 3),
      values: Uint32Array.of(1, 2, 3),
      order: Uint32Array.of(2, 0, 1), // insertion order: 30, 10, 20
    });
    expect([...ordered.keys()]).toEqual([30, 10, 20]);
    expect([...ordered.entries()]).toEqual([[30, [3]], [10, [1]], [20, [2]]]);
    expect(ordered.get(20)).toEqual([2]);
  });

  it('preserves explicitly stored undefined values in values(), entries(), and forEach()', () => {
    const map = makePacked();
    (map as Map<number, number[] | undefined>).set(25, undefined);
    expect(map.has(25)).toBe(true);
    expect(map.get(25)).toBeUndefined();
    expect([...map.values()]).toEqual([[50, 51], undefined, [70, 71, 72]]);
    expect([...map.entries()]).toEqual([[10, [50, 51]], [25, undefined], [100, [70, 71, 72]]]);
    const visited: Array<[number, number[] | undefined]> = [];
    map.forEach((v, k) => visited.push([k, v]));
    expect(visited).toEqual([[10, [50, 51]], [25, undefined], [100, [70, 71, 72]]]);
  });
});
