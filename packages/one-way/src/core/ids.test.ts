/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { houseFile, ID } from '../../contract/house.js';
import { open } from '../index.js';
import { fileOf } from '../model.js';
import { readIds } from './ids.js';

/** Rows as the parser gives them: in groups, not in the order of the file. */
function table(rows: readonly (readonly [key: number, ifcClass: string, id: string, place: number])[]) {
  const by = new Map(rows.map((row) => [row[0], row]));
  const text = (key: number, column: 1 | 2) => by.get(key)?.[column] ?? '';
  return {
    sourceKind: 'step' as const,
    entities: {
      count: rows.length, expressId: new Uint32Array(rows.map((row) => row[0])),
      getGlobalId: (key: number) => text(key, 2), getTypeName: (key: number) => text(key, 1),
    },
    entityIndex: { byId: { get: (key: number) => { const row = by.get(key); return row && { byteOffset: row[3] }; } } },
  };
}

it('of two equal ids, the one that comes first in the file keeps it', () => {
  const { ids, notes } = readIds(table([[90, 'IfcBuildingStorey', 'A', 900], [20, 'IfcWall', 'A', 200], [30, 'IfcWall', 'A', 300], [40, 'IfcWall', 'B', 400]]));
  expect([20, 30, 90, 40].map((key) => ids.id(key))).toEqual(['A', 'A~2', 'A~3', 'B']);
  expect([ids.key('A'), ids.key('A~2'), ids.key('A~3')]).toEqual([20, 30, 90]);
  expect(notes.map(({ code, ids: named }) => [code, named])).toEqual([['same-id', ['A~2', 'A~3']]]);
});

it('a made-up id never takes one that stands in the file', () => {
  const { ids } = readIds(table([[1, 'IfcWall', 'A', 1], [2, 'IfcWall', 'A', 2], [3, 'IfcWall', 'A~2', 3], [4, 'IfcWall', '', 4], [5, 'IfcWall', '#4', 5]]));
  const names = [1, 2, 3, 4, 5].map((key) => ids.id(key));
  expect(names).toEqual(['A', 'A~3', 'A~2', '#4~2', '#4']);
  expect(names.map((id) => ids.key(id ?? ''))).toEqual([1, 2, 3, 4, 5]);
});

it('units, property sets and relations are no elements, and nobody misses their id', async () => {
  const file = fileOf(await open(houseFile(), { shapes: 'none' }));
  const { ids } = await file.now();
  for (const key of [1, 2, 5, 41, 52, 54, 999]) expect(ids.id(key), `#${key}`).toBeUndefined();
  expect(ids.id(30)).toBe(ID.wallType);
  expect([ids.record(20), ids.record(999)]).toEqual([20, null]);
  expect(await file.reports.all()).toEqual([]);
});
