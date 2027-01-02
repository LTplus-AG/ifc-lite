/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { propertyTableFromColumns } from './property-table.js';
import { quantityTableFromColumns } from './quantity-table.js';
import { StringTable } from './string-table.js';
import { PropertyValueType, QuantityType } from './types.js';

// #15631: a restored table keeps equal texts in several slots, and its columns
// may name any of them. Slots 1 and 4 both read 'Set', 2 and 3 both 'Length'.
const texts = ['', 'Set', 'Length', 'Length', 'Set', 'Other'];
const sets = [1, 1, 4, 5];
const names = [3, 2, 3, 2];
const ids = [1, 2, 3, 4];
const values = [2, 5, 11, 100];

it('finds quantity rows whichever slot holds their set and name', () => {
  const table = quantityTableFromColumns({
    count: 4,
    entityId: Uint32Array.from(ids),
    qsetName: Uint32Array.from(sets),
    qsetGlobalId: new Uint32Array(4),
    quantityName: Uint32Array.from(names),
    quantityType: new Uint8Array(4).fill(QuantityType.Length),
    value: Float64Array.from(values),
    unitId: new Int32Array(4).fill(-1),
    formula: new Uint32Array(4),
  }, StringTable.fromArray(texts));

  expect(ids.map((id) => table.getQuantityValue(id, 'Set', 'Length'))).toEqual([2, 5, 11, null]);
  // In row order, not one slot after the other.
  expect(table.findByQuantity?.('Length', '>', 0, 'Set')).toEqual([1, 2, 3]);
  expect(table.findByQuantity?.('Length', '>', 0)).toEqual([1, 2, 3, 4]);
  expect(table.sumByType('Length')).toBe(118);
  expect(table.findByQuantity?.('Length', '>', 0, 'Unknown')).toEqual([]);
  expect(table.findByQuantity?.('Unknown', '>', 0)).toEqual([]);
  expect(table.sumByType('Unknown')).toBe(0);
});

it('finds property rows whichever slot holds their set and name', () => {
  const table = propertyTableFromColumns({
    count: 4,
    entityId: Uint32Array.from(ids),
    psetName: Uint32Array.from(sets),
    psetGlobalId: new Uint32Array(4),
    propName: Uint32Array.from(names),
    propType: new Uint8Array(4).fill(PropertyValueType.Real),
    valueString: new Uint32Array(4),
    valueReal: Float64Array.from(values),
    valueInt: new Int32Array(4),
    valueBool: new Uint8Array(4).fill(255),
    unitId: new Int32Array(4).fill(-1),
  }, StringTable.fromArray(texts));

  expect(ids.map((id) => table.getPropertyValue(id, 'Set', 'Length'))).toEqual([2, 5, 11, null]);
  expect(table.findByProperty('Length', '>', 0, 'Set')).toEqual([1, 2, 3]);
  expect(table.findByProperty('Length', '>', 0)).toEqual([1, 2, 3, 4]);
  expect(table.findByProperty('Length', '>', 0, 'Unknown')).toEqual([]);
  expect(table.findByProperty('Unknown', '>', 0)).toEqual([]);
});
