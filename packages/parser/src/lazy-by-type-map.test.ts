/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { LazyByTypeMap, type LazyByTypeColumns } from './lazy-by-type-map.js';
import { structuralSourceIds } from './structural-extractor-values.js';

function makeColumns(): LazyByTypeColumns {
  return {
    expressIds: Uint32Array.from([10, 20, 30, 40, 50]),
    typeIndices: Uint16Array.from([0, 1, 2, 0, 1]),
    typeStrings: ['IFCWALL', 'IfcCartesianPoint', 'IfcWall'],
  };
}

describe('LazyByTypeMap', () => {
  it('exposes size, has, and keys without materializing untouched types', () => {
    const map = new LazyByTypeMap(makeColumns(), ['IFCCARTESIANPOINT', 'IFCWALL']);
    expect(map.size).toBe(2);
    expect(map.has('IFCWALL')).toBe(true);
    expect(map.has('IFCCARTESIANPOINT')).toBe(true);
    expect(map.has('IFCSLAB')).toBe(false);
    expect([...map.keys()]).toEqual(['IFCCARTESIANPOINT', 'IFCWALL']);
    expect(map.getOrderedKeys()).toEqual(['IFCCARTESIANPOINT', 'IFCWALL']);
    expect(map.getCount('IFCWALL')).toBe(3);
    expect(map.getCount('IFCCARTESIANPOINT')).toBe(2);
    expect(map.getCount('IFCSLAB')).toBe(0);
    expect([...map.getTypeCounts()]).toEqual([['IFCCARTESIANPOINT', 2], ['IFCWALL', 3]]);
    expect(map.isPristineColumnsView).toBe(true);
  });

  it('groups mixed-case spellings under their uppercase key and preserves expressId order', () => {
    const map = new LazyByTypeMap(makeColumns());
    expect(map.get('IFCWALL')).toEqual([10, 30, 40]);
    expect(map.get('IFCCARTESIANPOINT')).toEqual([20, 50]);
    expect(map.get('IFCSLAB')).toBeUndefined();
    // Repeated reads return the cached array.
    expect(map.get('IFCWALL')).toBe(map.get('IFCWALL'));
    expect(map.isPristineColumnsView).toBe(true);
  });

  it('supports Map mutations and marks pristine view false', () => {
    const map = new LazyByTypeMap(makeColumns());
    map.set('IFCSLAB', [99]);
    expect(map.isPristineColumnsView).toBe(false);
    expect(map.size).toBe(3);
    expect(map.get('IFCSLAB')).toEqual([99]);

    expect(map.delete('IFCCARTESIANPOINT')).toBe(true);
    expect(map.delete('IFCCARTESIANPOINT')).toBe(false);
    expect(map.has('IFCCARTESIANPOINT')).toBe(false);
    expect(map.size).toBe(2);
    expect([...map.entries()]).toEqual([
      ['IFCWALL', [10, 30, 40]],
      ['IFCSLAB', [99]],
    ]);

    const visited: Array<[string, number[]]> = [];
    map.forEach((v, k) => visited.push([k, v]));
    expect(visited).toEqual([
      ['IFCWALL', [10, 30, 40]],
      ['IFCSLAB', [99]],
    ]);

    map.clear();
    expect(map.size).toBe(0);
    expect([...map.keys()]).toEqual([]);
  });

  it('forEachId and sampleIds scan columns without materializing buckets', () => {
    const map = new LazyByTypeMap({
      expressIds: Uint32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      typeIndices: Uint16Array.from([0, 1, 0, 1, 0, 0, 0, 0, 0, 0]),
      typeStrings: ['IFCCARTESIANPOINT', 'IFCWALL'],
    });
    const seen: number[] = [];
    map.forEachId('IFCCARTESIANPOINT', (id) => seen.push(id));
    expect(seen).toEqual([1, 3, 5, 6, 7, 8, 9, 10]);

    const exclude = new Map<number, number>([[3, 1], [8, 2]]);
    // Remaining points: [1, 5, 6, 7, 9, 10] (6 items), stride(3) -> indices 0, 2, 4 -> [1, 6, 9]
    expect(map.sampleIds('IFCCARTESIANPOINT', 3, exclude)).toEqual([1, 6, 9]);
    expect(map.sampleIds('IFCCARTESIANPOINT', 10, exclude)).toEqual([1, 5, 6, 7, 9, 10]);
    expect(map.sampleIds('IFCSLAB', 3)).toEqual([]);
    // structuralSourceIds must inspect keys() only and never touch IFCCARTESIANPOINT
    let getCalls = 0;
    const origGet = map.get.bind(map);
    map.get = (k: string) => { getCalls++; return origGet(k); };
    expect(structuralSourceIds(map).size).toBe(0);
    expect(getCalls).toBe(0);
  });
});
