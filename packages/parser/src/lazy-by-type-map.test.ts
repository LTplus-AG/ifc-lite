/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import * as parserIndex from './index.js';
import type { LazyByTypeColumns } from './lazy-by-type-map.js';
import { structuralSourceIds } from './structural-extractor-values.js';

function createLazyByTypeMap(columns: LazyByTypeColumns, orderedKeys?: readonly string[]) {
  expect(parserIndex.LazyByTypeMap).toBeDefined();
  return new parserIndex.LazyByTypeMap(columns, orderedKeys);
}

function makeColumns(): LazyByTypeColumns {
  return {
    expressIds: Uint32Array.from([10, 20, 30, 40, 50]),
    typeIndices: Uint16Array.from([0, 1, 2, 0, 1]),
    typeStrings: ['IFCWALL', 'IfcCartesianPoint', 'IfcWall'],
  };
}

describe('LazyByTypeMap', () => {
  it('exposes size, has, and keys without materializing untouched types', () => {
    const map = createLazyByTypeMap(makeColumns(), ['IFCCARTESIANPOINT', 'IFCWALL']);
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
    const map = createLazyByTypeMap(makeColumns());
    expect(map.get('IFCWALL')).toEqual([10, 30, 40]);
    expect(map.get('IFCCARTESIANPOINT')).toEqual([20, 50]);
    expect(map.get('IFCSLAB')).toBeUndefined();
    // Repeated reads return the cached array.
    expect(map.get('IFCWALL')).toBe(map.get('IFCWALL'));
    expect(map.isPristineColumnsView).toBe(true);
  });

  it('supports Map mutations and marks pristine view false', () => {
    const map = createLazyByTypeMap(makeColumns());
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

  it('structuralSourceIds inspects keys() without materializing buckets', () => {
    const map = createLazyByTypeMap({
      expressIds: Uint32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      typeIndices: Uint16Array.from([0, 1, 0, 1, 0, 0, 0, 0, 0, 0]),
      typeStrings: ['IFCCARTESIANPOINT', 'IFCWALL'],
    });
    let getCalls = 0;
    const origGet = map.get.bind(map);
    map.get = (k: string) => { getCalls++; return origGet(k); };
    expect(map.getCount('IFCCARTESIANPOINT')).toBe(8);
    expect([...map.getTypeCounts()]).toEqual([['IFCCARTESIANPOINT', 8], ['IFCWALL', 2]]);
    // Count helpers and structuralSourceIds must inspect keys() and columns only without calling get().
    expect(structuralSourceIds(map).size).toBe(0);
    expect(getCalls).toBe(0);
  });

  it('supports live delete() during iteration without skipping keys', () => {
    const map = createLazyByTypeMap({
      expressIds: Uint32Array.from([1, 2, 3, 4]),
      typeIndices: Uint16Array.from([0, 1, 2, 3]),
      typeStrings: ['IFCWALL', 'IFCSLAB', 'IFCBEAM', 'IFCCOLUMN'],
    });
    const deleted: string[] = [];
    for (const k of map.keys()) {
      deleted.push(k);
      map.delete(k);
    }
    expect(deleted).toEqual(['IFCWALL', 'IFCSLAB', 'IFCBEAM', 'IFCCOLUMN']);
    expect(map.size).toBe(0);
  });

  it('handles empty columns, mixed-case orderedTypeKeys, mismatched lengths, explicit undefined values, and in-place edits', () => {
    const empty = createLazyByTypeMap({
      expressIds: new Uint32Array(0),
      typeIndices: new Uint16Array(0),
      typeStrings: ['IFCWALL'],
    });
    expect(empty.size).toBe(0);
    expect(empty.has('IFCWALL')).toBe(false);
    expect([...empty.keys()]).toEqual([]);

    expect(() => createLazyByTypeMap({
      expressIds: Uint32Array.from([1, 2]),
      typeIndices: Uint16Array.from([0]),
      typeStrings: ['IFCWALL'],
    })).toThrow(/column-length mismatch/);

    const mixedOrder = createLazyByTypeMap(makeColumns(), ['IfcCartesianPoint', 'IfcWall']);
    expect([...mixedOrder.keys()]).toEqual(['IFCCARTESIANPOINT', 'IFCWALL']);
    expect(mixedOrder.getCount('IFCWALL')).toBe(3);

    const unmat = createLazyByTypeMap(makeColumns());
    const matWall = unmat.get('IFCWALL')!;
    expect(unmat.getCount('IFCCARTESIANPOINT')).toBe(2);

    // In-place mutation to a materialized bucket invalidates isPristineColumnsView deterministically
    expect(unmat.isPristineColumnsView).toBe(true);
    matWall.push(999);
    expect(unmat.isPristineColumnsView).toBe(false);
    matWall.pop();
    expect(unmat.isPristineColumnsView).toBe(true);
    matWall[0] = 777;
    expect(unmat.isPristineColumnsView).toBe(false);

    // Explicitly stored undefined values remain visible in get/values/entries/forEach/counts
    const undefMap = createLazyByTypeMap(makeColumns());
    (undefMap as Map<string, number[] | undefined>).set('IFCWALL', undefined);
    expect(undefMap.has('IFCWALL')).toBe(true);
    expect(undefMap.get('IFCWALL')).toBeUndefined();
    expect(undefMap.getCount('IFCWALL')).toBe(0);
    expect(undefMap.getTypeCounts().get('IFCWALL')).toBe(0);
    expect([...undefMap.values()]).toEqual([undefined, [20, 50]]);
    expect([...undefMap.entries()]).toEqual([['IFCWALL', undefined], ['IFCCARTESIANPOINT', [20, 50]]]);
    const visited: Array<[string, number[] | undefined]> = [];
    undefMap.forEach((v, k) => visited.push([k, v]));
    expect(visited).toEqual([['IFCWALL', undefined], ['IFCCARTESIANPOINT', [20, 50]]]);

    // Deterministic equality catches 32-bit-hash-colliding edits like [1, 2] -> [2147483649, 2147483650]
    const collisionMap = createLazyByTypeMap({
      expressIds: Uint32Array.from([1, 2]),
      typeIndices: Uint16Array.from([0, 0]),
      typeStrings: ['IFCWALL'],
    });
    const bucket = collisionMap.get('IFCWALL')!;
    expect(collisionMap.isPristineColumnsView).toBe(true);
    bucket[0] = 2147483649;
    bucket[1] = 2147483650;
    expect(collisionMap.isPristineColumnsView).toBe(false);

    // materializeAll builds all cold buckets in one pass while preserving existing materialized buckets
    const allMap = createLazyByTypeMap(makeColumns());
    const wallsBefore = allMap.get('IFCWALL');
    allMap.materializeAll();
    expect(allMap.get('IFCWALL')).toBe(wallsBefore);
    expect(allMap.get('IFCCARTESIANPOINT')).toEqual([20, 50]);
    expect(allMap.isPristineColumnsView).toBe(true);
  });

  it('keeps single-step iteration lazy and batches full values/entries/forEach walks into one O(N) pass', () => {
    const threeTypeCols: LazyByTypeColumns = {
      expressIds: Uint32Array.from([1, 2, 3, 4, 5, 6]),
      typeIndices: Uint16Array.from([0, 1, 2, 0, 1, 2]),
      typeStrings: ['IFCWALL', 'IFCSLAB', 'IFCBEAM'],
    };

    // Single-step peek materializes only the first cold key without calling materializeAll()
    const peekMap = createLazyByTypeMap(threeTypeCols);
    const peekSpy = vi.spyOn(peekMap, 'materializeAll');
    const iter = peekMap.values();
    expect(iter.next()).toEqual({ value: [1, 4], done: false });
    expect(peekSpy).toHaveBeenCalledTimes(0);
    // Advancing to a second cold key switches to one-pass materializeAll() for the remaining keys
    expect(iter.next()).toEqual({ value: [2, 5], done: false });
    expect(peekSpy).toHaveBeenCalledTimes(1);
    expect(iter.next()).toEqual({ value: [3, 6], done: false });
    expect(iter.next()).toEqual({ value: undefined, done: true });
    expect(peekSpy).toHaveBeenCalledTimes(1);

    // Full entries() and forEach() walks each trigger materializeAll() exactly once
    const entriesMap = createLazyByTypeMap(threeTypeCols);
    const entriesSpy = vi.spyOn(entriesMap, 'materializeAll');
    expect([...entriesMap.entries()]).toEqual([
      ['IFCWALL', [1, 4]],
      ['IFCSLAB', [2, 5]],
      ['IFCBEAM', [3, 6]],
    ]);
    expect(entriesSpy).toHaveBeenCalledTimes(1);

    const forEachMap = createLazyByTypeMap(threeTypeCols);
    const forEachSpy = vi.spyOn(forEachMap, 'materializeAll');
    const seen: Array<[string, number[]]> = [];
    forEachMap.forEach((ids, key) => {
      seen.push([key, ids]);
      // Deleting a subsequent key mid-iteration still respects live Map semantics
      if (key === 'IFCSLAB') forEachMap.delete('IFCBEAM');
    });
    expect(seen).toEqual([
      ['IFCWALL', [1, 4]],
      ['IFCSLAB', [2, 5]],
    ]);
    expect(forEachSpy).toHaveBeenCalledTimes(1);
  });

  it('answers keys() + get(type) over every type in O(N) row reads, not types x N', () => {
    // Callers walk `keys()` and `get(type)` (validation, compare, physical
    // objects, structural ids): one full row scan per cold get would be
    // types x entities. Count every typeIndices row read through a Proxy.
    const typeCount = 40;
    const rows = 4_000;
    const typeStrings = Array.from({ length: typeCount }, (_, i) => `IFCTYPE${i}`);
    const rawTypes = Uint16Array.from({ length: rows }, (_, i) => (i * 7) % typeCount);
    const expressIds = Uint32Array.from({ length: rows }, (_, i) => i + 1);
    let rowReads = 0;
    const typeIndices = new Proxy(rawTypes, {
      get(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) rowReads++;
        const value: unknown = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const map = createLazyByTypeMap({ expressIds, typeIndices, typeStrings });

    const expected = new Map<string, number[]>();
    for (let i = 0; i < rows; i++) {
      const key = typeStrings[rawTypes[i]];
      const list = expected.get(key) ?? [];
      list.push(expressIds[i]);
      expected.set(key, list);
    }
    for (const key of map.keys()) expect(map.get(key)).toEqual(expected.get(key));
    // The first cold gets scan once each, then a count pass + grouping fill pass, then O(bucket).
    expect(rowReads).toBeLessThanOrEqual(10 * rows); // 8 plain scans (COLD_SCANS_BEFORE_GROUPING) + 2
    expect(rowReads).toBeLessThan(typeCount * rows);

    // A single lookup stays a single scan, with no grouped copy built.
    rowReads = 0;
    const single = createLazyByTypeMap({ expressIds, typeIndices, typeStrings });
    expect(single.get('IFCTYPE3')).toEqual(expected.get('IFCTYPE3'));
    expect(rowReads).toBe(rows);
  });

  it('keeps grouped cold reads equal to per-key scans across mixed-case groups and mutations', () => {
    const map = createLazyByTypeMap(makeColumns(), ['IFCCARTESIANPOINT', 'IFCWALL']);
    expect(map.get('IFCCARTESIANPOINT')).toEqual([20, 50]); // direct scan
    map.set('IFCSLAB', [7]);
    expect(map.get('IFCWALL')).toEqual([10, 30, 40]); // IFCWALL + IfcWall in row order
    expect([...map]).toEqual([['IFCCARTESIANPOINT', [20, 50]], ['IFCWALL', [10, 30, 40]], ['IFCSLAB', [7]]]);
  });
});
