/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyTableBuilder, propertyTableFromColumns, propertyTableToColumns } from './property-table.js';
import { StringTable } from './string-table.js';
import { PropertyValueType } from './types.js';

// #15629: a typed row without a value is not a row that says 0.
describe.each([
  ['Real', PropertyValueType.Real],
  ['Integer', PropertyValueType.Integer],
])('%s rows without a value', (_name, propType) => {
  function tables() {
    const strings = new StringTable();
    const builder = new PropertyTableBuilder(strings);
    const row = { psetName: 'P', psetGlobalId: '', propName: 'Width', propType };
    builder.add({ ...row, entityId: 1, value: null });
    builder.add({ ...row, entityId: 2, value: 0 });
    builder.add({ ...row, entityId: 3, value: -4 });
    const live = builder.build();
    const restored = propertyTableFromColumns(
      structuredClone(propertyTableToColumns(live)), StringTable.fromArray(strings.getAll()));
    return { live, restored };
  }

  it.each(['live', 'restored'] as const)('stay apart from 0 in every read of the %s table', (which) => {
    const table = tables()[which];
    expect([1, 2, 3].map((id) => table.getPropertyValue(id, 'P', 'Width'))).toEqual([null, 0, -4]);
    expect([1, 2, 3].map((id) => table.getForEntity(id)[0].properties[0].value)).toEqual([null, 0, -4]);
    expect(table.findByProperty('Width', '=', 0, 'P')).toEqual([2]);
    expect(table.findByProperty('Width', '<=', 0)).toEqual([2, 3]);
    expect(table.findByProperty('Width', '!=', 5)).toEqual([2, 3]);
  });
});

it('keeps a bounded display text, whose double is NaN as well', () => {
  const builder = new PropertyTableBuilder(new StringTable());
  const row = { entityId: 1, psetName: 'P', psetGlobalId: '', propType: PropertyValueType.Real };
  builder.add({ ...row, propName: 'Range', structure: 'bounded', value: '5 [2 – 9]' });
  builder.add({ ...row, propName: 'Open', structure: 'bounded', value: null });
  const table = builder.build();
  expect(table.getPropertyValue(1, 'P', 'Range')).toBe('5 [2 – 9]');
  expect(table.getPropertyValue(1, 'P', 'Open')).toBeNull();
});
