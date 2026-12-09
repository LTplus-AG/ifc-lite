/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as parser from './index.js';

describe('forEachTypeId & sampleTypeIds', () => {
  it('scans and samples cold LazyByTypeMap buckets (single and mixed-case groups) without materializing', () => {
    expect(parser.forEachTypeId).toBeDefined();
    expect(parser.sampleTypeIds).toBeDefined();
    const map = new parser.LazyByTypeMap({
      expressIds: Uint32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      typeIndices: Uint16Array.from([0, 1, 0, 2, 0, 0, 2, 0, 0, 1]),
      typeStrings: ['IFCCARTESIANPOINT', 'IFCWALL', 'IfcCartesianPoint'],
    });
    let getCalls = 0;
    const origGet = map.get.bind(map);
    map.get = (k: string) => {
      getCalls++;
      return origGet(k);
    };

    const visited: number[] = [];
    parser.forEachTypeId(map, 'IFCCARTESIANPOINT', (id) => visited.push(id));
    expect(visited).toEqual([1, 3, 4, 5, 6, 7, 8, 9]);
    // Cold single-index group (`group.length === 1`) path
    const coldWalls: number[] = [];
    parser.forEachTypeId(map, 'IFCWALL', (id) => coldWalls.push(id));
    expect(coldWalls).toEqual([2, 10]);
    expect(parser.sampleTypeIds(map, 'IFCWALL', 1)).toEqual([2]);
    expect(parser.sampleTypeIds(map, 'IFCWALL', 2)).toEqual([2, 10]);
    expect(parser.sampleTypeIds(map, 'IFCWALL', 2, new Map([[2, true], [10, true]]))).toEqual([]);
    parser.forEachTypeId(map, 'IFCMISSING', (id) => visited.push(id));
    expect(getCalls).toBe(0);

    const exclude = new Map<number, boolean>([[1, true], [5, true]]);
    // Remaining 6 IDs: [3, 4, 6, 7, 8, 9]; strided 3 -> indices 0, 2, 4 -> [3, 6, 8]
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', 3, exclude)).toEqual([3, 6, 8]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', 2.5, exclude)).toEqual([3, 7]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', 0.5, exclude)).toEqual([]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', -1, exclude)).toEqual([]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', 100, exclude)).toEqual([3, 4, 6, 7, 8, 9]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', 0)).toEqual([]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', Number.NaN)).toEqual([]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', Infinity, exclude)).toEqual([3, 4, 6, 7, 8, 9]);
    expect(parser.sampleTypeIds(map, 'IFCMISSING', 5)).toEqual([]);
    expect(getCalls).toBe(0);

    // Lazily materialized key (`get` + in-place push) falls back cleanly to the cached array
    origGet('IFCCARTESIANPOINT')!.push(99);
    const afterMat: number[] = [];
    parser.forEachTypeId(map, 'IFCCARTESIANPOINT', (id) => afterMat.push(id));
    expect(afterMat).toEqual([1, 3, 4, 5, 6, 7, 8, 9, 99]);
    expect(parser.sampleTypeIds(map, 'IFCCARTESIANPOINT', 100, exclude)).toEqual([3, 4, 6, 7, 8, 9, 99]);

    // Mutated keys (`set`/`delete`) and plain Maps fall back cleanly to materialized entries
    map.set('IFCWALL', [100, 200, 300, 400]);
    const walls: number[] = [];
    parser.forEachTypeId(map, 'IFCWALL', (id) => walls.push(id));
    expect(walls).toEqual([100, 200, 300, 400]);
    expect(parser.sampleTypeIds(map, 'IFCWALL', 2)).toEqual([100, 300]);

    map.delete('IFCWALL');
    expect(parser.sampleTypeIds(map, 'IFCWALL', 2)).toEqual([]);

    const plain = new Map<string, number[]>([['IFCWALL', [10, 20, 30, 40]]]);
    const plainVisited: number[] = [];
    parser.forEachTypeId(plain, 'IFCWALL', (id) => plainVisited.push(id));
    expect(plainVisited).toEqual([10, 20, 30, 40]);
    expect(parser.sampleTypeIds(plain, 'IFCWALL', 2, new Map([[20, true]]))).toEqual([10, 30]);
    expect(parser.sampleTypeIds(plain, 'IFCWALL', 2.5)).toEqual([10, 30]);
    expect(parser.sampleTypeIds(plain, 'IFCWALL', 0.5)).toEqual([]);
    expect(parser.sampleTypeIds(plain, 'IFCWALL', -1)).toEqual([]);
    expect(parser.sampleTypeIds(plain, 'IFCWALL', 2, new Map([[10, true], [20, true], [30, true], [40, true]]))).toEqual([]);
  });
});
