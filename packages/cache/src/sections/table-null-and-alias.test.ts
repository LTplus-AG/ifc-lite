/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import {
  PropertyTableBuilder,
  PropertyValueType,
  QuantityTableBuilder,
  QuantityType,
  StringTable,
  propertyTableFromColumns,
  propertyTableToColumns,
  quantityTableFromColumns,
  quantityTableToColumns,
} from '@ifc-lite/data';
import { BufferReader, BufferWriter } from '../utils/buffer-utils.js';
import { readProperties, writeProperties } from './properties.js';
import { readQuantities, writeQuantities } from './quantities.js';
import { readStrings, writeStrings } from './strings.js';

// #15629: without a value of its own the row came back as 0.
it.each([PropertyValueType.Real, PropertyValueType.Integer])('restores a numeric row without a value as null (type %s)', (propType) => {
  const strings = new StringTable();
  const builder = new PropertyTableBuilder(strings);
  const row = { psetName: 'P', psetGlobalId: '', propName: 'Width', propType };
  builder.add({ ...row, entityId: 1, value: null });
  builder.add({ ...row, entityId: 2, value: 0 });
  const built = builder.build(); // interns the names, so it comes before the string section
  const writer = new BufferWriter();
  writeStrings(writer, strings);
  writeProperties(writer, built);
  const reader = new BufferReader(writer.build());
  const cached = readProperties(reader, readStrings(reader));

  expect([1, 2].map((id) => cached.getPropertyValue(id, 'P', 'Width'))).toEqual([null, 0]);
  expect(cached.getForEntity(1)[0].properties[0].value).toBeNull();
  expect(cached.findByProperty('Width', '=', 0, 'P')).toEqual([2]);
});

// #15631: the string section keeps every slot, so equal texts keep theirs.
it('finds the rows of every slot that holds the same text', () => {
  const live = new StringTable();
  const properties = new PropertyTableBuilder(live);
  const quantities = new QuantityTableBuilder(live);
  for (const [entityId, value] of [[1, 2], [2, 5]]) {
    properties.add({ entityId, psetName: 'S', psetGlobalId: '', propName: 'Length', propType: PropertyValueType.Real, value });
    quantities.add({ entityId, qsetName: 'S', quantityName: 'Length', quantityType: QuantityType.Length, value });
  }
  const propertyColumns = propertyTableToColumns(properties.build());
  const quantityColumns = quantityTableToColumns(quantities.build());
  // The second row names a second slot of both texts.
  const strings = StringTable.fromArray([...live.getAll(), 'S', 'Length']);
  const [set, name] = [strings.count - 2, strings.count - 1];
  propertyColumns.psetName[1] = quantityColumns.qsetName[1] = set;
  propertyColumns.propName[1] = quantityColumns.quantityName[1] = name;

  const writer = new BufferWriter();
  writeStrings(writer, strings);
  writeProperties(writer, propertyTableFromColumns(propertyColumns, strings));
  writeQuantities(writer, quantityTableFromColumns(quantityColumns, strings));
  const reader = new BufferReader(writer.build());
  const cachedStrings = readStrings(reader);
  const cachedProperties = readProperties(reader, cachedStrings);
  const cachedQuantities = readQuantities(reader, cachedStrings);

  expect(cachedProperties.getPropertyValue(2, 'S', 'Length')).toBe(5);
  expect(cachedProperties.findByProperty('Length', '>', 0, 'S')).toEqual([1, 2]);
  expect(cachedQuantities.getQuantityValue(2, 'S', 'Length')).toBe(5);
  expect(cachedQuantities.findByQuantity?.('Length', '>', 0, 'S')).toEqual([1, 2]);
  expect(cachedQuantities.sumByType('Length')).toBe(7);
});
