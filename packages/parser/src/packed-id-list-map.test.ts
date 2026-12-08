/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { LazyPackedIdListMap } from './packed-id-list-map.js';

function makePacked(): LazyPackedIdListMap {
  return new LazyPackedIdListMap({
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

    // Re-insert deleted base key and add an out-of-range key
    map.set(25, [99]);
    map.set(200, [1, 2]);
    expect(map.size).toBe(4);
    expect(map.get(25)).toEqual([99]);
    expect(map.get(200)).toEqual([1, 2]);
    expect([...map.entries()]).toEqual([
      [10, [50, 51]],
      [25, [99]],
      [100, [70, 71, 72]],
      [200, [1, 2]],
    ]);

    // Delete a materialized base key and an extra key
    expect(map.delete(10)).toBe(true);
    expect(map.delete(200)).toBe(true);
    expect(map.size).toBe(2);
    expect([...map.keys()]).toEqual([25, 100]);

    map.clear();
    expect(map.size).toBe(0);
    expect(map.has(100)).toBe(false);
    expect([...map.entries()]).toEqual([]);
    map.set(7, [8]);
    expect(map.size).toBe(1);
    expect(map.get(7)).toEqual([8]);
  });
});
