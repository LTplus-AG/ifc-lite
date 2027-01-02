/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { groupPropertySetsByInstance } from './group-property-sets.js';
import { groupQuantitySetsByInstance } from './group-quantity-sets.js';
import { PropertyTableBuilder } from './property-table.js';
import { QuantityTableBuilder } from './quantity-table.js';
import { StringTable } from './string-table.js';
import { PropertyValueType, QuantityType } from './types.js';

// Check both readers against the original grouping rule on the supplied row
// order. The row number as the value distinguishes even identical members.
function checkGrouping(
  strings: StringTable,
  names: Uint32Array,
  ids: Uint32Array,
  rows: number[],
) {
  const byPair = new Map<string, Map<string, { name: string; globalId: string; values: number[] }>>();
  const expected: Array<{ name: string; globalId: string; values: number[] }> = [];
  for (const row of rows) {
    const name = strings.get(names[row]), globalId = strings.get(ids[row]);
    let byId = byPair.get(name);
    if (!byId) {
      byId = new Map();
      byPair.set(name, byId);
    }
    let group = byId.get(globalId);
    if (!group) {
      group = { name, globalId, values: [] };
      byId.set(globalId, group);
      expected.push(group);
    }
    group.values.push(row);
  }

  const members = new Uint32Array(names.length);
  const types = new Uint8Array(names.length);
  const visits: number[] = [];
  const properties = groupPropertySetsByInstance(rows, names, ids, members,
    types.fill(PropertyValueType.Real), strings, (row) => {
      visits.push(row);
      return row;
    });
  expect(visits).toEqual(rows);
  const quantities = groupQuantitySetsByInstance(rows, names, ids, members,
    types.fill(QuantityType.Length), Float64Array.from(members, (_, i) => i), members, strings);
  expect(properties.map(({ name, globalId, properties }) => ({
    name, globalId, values: properties.map(p => p.value),
  }))).toStrictEqual(expected);
  expect(quantities.map(({ name, globalId, quantities }) => ({
    name, globalId, values: quantities.map(q => q.value),
  }))).toStrictEqual(expected);
}

describe('property and quantity set grouping', () => {
  it('returns no sets for empty tables and absent entities', () => {
    const strings = new StringTable();
    expect(new PropertyTableBuilder(strings).build().getForEntity(42)).toStrictEqual([]);
    expect(new QuantityTableBuilder(strings).build().getForEntity(42)).toStrictEqual([]);
    checkGrouping(strings, new Uint32Array([0]), new Uint32Array([0]), []);
  });

  it('keeps member values, units, measures and formulas in a contiguous set', () => {
    const strings = new StringTable();
    const properties = new PropertyTableBuilder(strings);
    const quantities = new QuantityTableBuilder(strings);
    const p = { entityId: 7, psetName: 'Dimensions', psetGlobalId: '' };
    const q = { entityId: 7, qsetName: 'Dimensions', quantityType: QuantityType.Length };
    properties.add({ ...p, propName: 'Width', propType: PropertyValueType.Real,
      value: 2.5, dataType: 'IFCLENGTHMEASURE', unitSymbol: 'm' });
    properties.add({ ...p, propName: 'Label', propType: PropertyValueType.String, value: ' Étage Ω ' });
    quantities.add({ ...q, quantityName: 'Width', value: 2500, unitSymbol: 'mm', formula: 'W * 1000' });
    quantities.add({ ...q, qsetGlobalId: '', quantityName: 'Height', value: 3 });

    expect(properties.build().getForEntity(7)).toStrictEqual([{
      name: 'Dimensions', globalId: '', properties: [
        { name: 'Width', type: PropertyValueType.Real, value: 2.5, dataType: 'IFCLENGTHMEASURE', unit: 'm', unitSiScale: 1 },
        { name: 'Label', type: PropertyValueType.String, value: ' Étage Ω ' },
      ],
    }]);
    expect(quantities.build().getForEntity(7)).toStrictEqual([{
      name: 'Dimensions', globalId: '', quantities: [
        { name: 'Width', type: QuantityType.Length, value: 2500, unit: 'mm', formula: 'W * 1000' },
        { name: 'Height', type: QuantityType.Length, value: 3, formula: undefined },
      ],
    }]);
  });

  it('keeps same-named instances separate across interleaved rows and express IDs (#3603, #3606)', () => {
    const strings = new StringTable();
    const properties = new PropertyTableBuilder(strings);
    const quantities = new QuantityTableBuilder(strings);
    for (const [entityId, globalId, value] of [[9, 'B', 1], [8, 'B', 2], [9, 'A', 3], [9, 'B', 4]] as const) {
      properties.add({ entityId, psetName: 'Same', psetGlobalId: globalId,
        propName: 'Count', propType: PropertyValueType.Integer, value });
      quantities.add({ entityId, qsetName: 'Same', qsetGlobalId: globalId,
        quantityName: 'Count', quantityType: QuantityType.Count, value });
    }
    const p = properties.build(), q = quantities.build();
    for (const entity of [9, 8, 7]) {
      const expected = entity === 9 ? [['B', [1, 4]], ['A', [3]]] : entity === 8 ? [['B', [2]]] : [];
      expect(p.getForEntity(entity).map(s => [s.globalId, s.properties.map(m => m.value)])).toEqual(expected);
      expect(q.getForEntity(entity).map(s => [s.globalId, s.quantities.map(m => m.value)])).toEqual(expected);
    }
  });

  it('merges aliased cache slots and missing indices in both small and indexed groups', () => {
    const strings = StringTable.fromArray(['', 'A', 'B', 'A', 'X', 'X', '', 'Y', 'Z']);
    const names = new Uint32Array([1, 3, 0, 6, 2, 2, 2, 2, 2, 1, 0xffffffff, 2]);
    const ids = new Uint32Array([4, 5, 0, 0xffffffff, 4, 5, 7, 8, 0, 0, 6, 0xffffffff]);
    checkGrouping(strings, names, ids, [0, 2, 1, 3, 4, 6, 7, 8, 5, 9, 10, 11, 4, 7, 6, 6, 0]);
  });

  it('preserves the original grouping of truncated GlobalId columns', () => {
    const strings = StringTable.fromArray(['', 'A', 'B', 'C', 'undefined']);
    const names = new Uint32Array([1, 2, 3, 3, 1]);
    checkGrouping(strings, names, new Uint32Array([4, 0, 4]), [0, 1, 2, 3, 4]);
  });

  it('rechecks a missing slot if a property reader fills it between rows', () => {
    const strings = new StringTable();
    const sets = groupPropertySetsByInstance(
      [0, 1], new Uint32Array([1, 1]), new Uint32Array(2), new Uint32Array(2),
      new Uint8Array(2), strings, row => {
        if (row === 0) strings.intern('Added');
        return row;
      },
    );
    expect(sets.map(s => [s.name, s.properties.map(p => p.value)])).toEqual([['', [0]], ['Added', [1]]]);
  });

  it('keeps distinct (name, globalId) pairs separate even with embedded NUL characters', () => {
    const strings = StringTable.fromArray(['', 'A\0B', 'C', 'A', 'B\0C', 'D', 'E']);
    const names = new Uint32Array([1, 3, 5, 6]);
    const ids = new Uint32Array([2, 4, 0, 0]);
    checkGrouping(strings, names, ids, [0, 2, 1, 3, 0]);
    checkGrouping(strings, names, ids, [2, 3, 1, 0, 1]);
  });

  it('reads each set name and GlobalId once per run across a batch of entities', () => {
    class CountingStrings extends StringTable {
      setReads = 0;
      override get(idx: number): string {
        const value = super.get(idx);
        if (value === 'Dimensions' || value === 'A' || value === 'B') this.setReads++;
        return value;
      }
    }
    const strings = new CountingStrings();
    const properties = new PropertyTableBuilder(strings);
    const quantities = new QuantityTableBuilder(strings);
    const entities = 256;
    for (let row = 0; row < 32; row++) {
      const id = row < 16 ? 'A' : 'B';
      for (let entityId = 1; entityId <= entities; entityId++) {
        const value = entityId * 32 + row;
        properties.add({ entityId, psetName: 'Dimensions', psetGlobalId: id,
          propName: 'Width', propType: PropertyValueType.Real, value });
        quantities.add({ entityId, qsetName: 'Dimensions', qsetGlobalId: id,
          quantityName: 'Width', quantityType: QuantityType.Length, value });
      }
    }
    const p = properties.build(), q = quantities.build();
    strings.setReads = 0;
    for (let entity = 1; entity <= entities; entity++) {
      const expected = [0, 16].map(start => Array.from({ length: 16 }, (_, i) => entity * 32 + start + i));
      expect(p.getForEntity(entity).map(s => s.properties.map(m => m.value))).toEqual(expected);
      expect(q.getForEntity(entity).map(s => s.quantities.map(m => m.value))).toEqual(expected);
    }
    // Two columns per run, two runs per entity, two readers.
    expect(strings.setReads).toBeLessThanOrEqual(2 * 2 * entities * 2);
  });

  it('keeps first-seen and member order across a large batch with repeated runs and many sets', () => {
    const strings = new StringTable();
    const rows = Array.from({ length: 8192 }, (_, i) => i);
    const names = Uint32Array.from(rows, i => strings.intern('Set' + (Math.floor(i / 8) % 37)));
    const ids = Uint32Array.from(rows, i => strings.intern('Id' + (Math.floor(i / 8) % 13)));
    checkGrouping(strings, names, ids, rows.reverse());
  });
});
