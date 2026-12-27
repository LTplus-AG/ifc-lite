/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { deepStrictEqual, strictEqual } from 'node:assert';
import { it } from 'vitest';
import { PropertyTableBuilder, propertyTableFromColumns, propertyTableToColumns } from './property-table.js';
import { StringTable } from './string-table.js';
import { PropertyValueType } from './types.js';

it('keeps adjacent nanosecond readings distinct in IfcNumericMeasure rows across column transport', () => {
  const strings = new StringTable();
  const builder = new PropertyTableBuilder(strings);
  const psetName = 'SensorTelemetry';
  const propName = 'SampleTimeNs';
  const first = '1735689600000000000';
  const second = '1735689600000000001';
  const add = (entityId: number, value: string | number) => builder.add({
    entityId, psetName, psetGlobalId: '', propName, propType: PropertyValueType.Real,
    dataType: 'IFCNUMERICMEASURE', value,
  });
  add(41, first);
  add(42, second);
  add(43, 12.5);

  const table = builder.build();
  const restored = propertyTableFromColumns(structuredClone(propertyTableToColumns(table)), StringTable.fromArray(strings.getAll()));
  for (const rows of [table, restored]) {
    strictEqual(rows.getPropertyValue(42, psetName, propName), second);
    strictEqual(rows.getForEntity(41)[0].properties[0].value, first);
    strictEqual(rows.getPropertyValue(43, psetName, propName), 12.5);
    deepStrictEqual(rows.findByProperty(propName, '=', first), [41]);
    deepStrictEqual(rows.findByProperty(propName, '>', first), [42]);
  }
});
