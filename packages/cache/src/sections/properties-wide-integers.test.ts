/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyTableBuilder, PropertyValueType, StringTable } from '@ifc-lite/data';
import { BufferReader, BufferWriter } from '../utils/buffer-utils.js';
import { readStrings, writeStrings } from './strings.js';
import { readProperties, writeProperties } from './properties.js';

describe('cached integers wider than 32 bits (#14585)', () => {
  it.each([7, -2147483648, 4294967297, '1234567890123456789'])('reads %s back as stored', (value) => {
    const strings = new StringTable();
    const builder = new PropertyTableBuilder(strings);
    builder.add({ entityId: 1, psetName: 'P', psetGlobalId: '', propName: 'N', propType: PropertyValueType.Integer, value });
    const writer = new BufferWriter();
    writeProperties(writer, builder.build());
    expect(readProperties(new BufferReader(writer.build()), strings).getPropertyValue(1, 'P', 'N')).toBe(value);
  });

  it('filters a restored table by the type of the property', () => {
    const strings = new StringTable();
    const builder = new PropertyTableBuilder(strings);
    const digits = '9007199254740993';
    builder.add({ entityId: 1, psetName: 'P', psetGlobalId: '', propName: 'N', propType: PropertyValueType.Integer, value: digits });
    builder.add({ entityId: 2, psetName: 'P', psetGlobalId: '', propName: 'N', propType: PropertyValueType.Label, value: digits });
    const writer = new BufferWriter();
    writeProperties(writer, builder.build());
    const table = readProperties(new BufferReader(writer.build()), strings);
    expect(table.findByProperty('N', '>', 10)).toEqual([1]);
    expect(table.findByProperty('N', '=', 9007199254740992)).toEqual([]);
  });
});

it('preserves adjacent IfcNumericMeasure timestamps and ordinary Real values through cache sections', () => {
  const strings = new StringTable();
  const builder = new PropertyTableBuilder(strings);
  const values = ['1735689600000000000', '1735689600000000001', 12.5, 0, -42];
  values.forEach((value, i) => builder.add({
    entityId: 41 + i, psetName: 'SensorTelemetry', psetGlobalId: '', propName: 'SampleTimeNs',
    propType: PropertyValueType.Real, dataType: 'IFCNUMERICMEASURE', value,
  }));
  const table = builder.build();
  const writer = new BufferWriter();
  writeStrings(writer, strings);
  writeProperties(writer, table);
  const reader = new BufferReader(writer.build());
  const cachedStrings = readStrings(reader);
  const cached = readProperties(reader, cachedStrings);

  for (const rows of [table, cached]) {
    expect(rows.findByProperty('SampleTimeNs', '=', '1735689600000000000')).toEqual([41]);
    expect(rows.findByProperty('SampleTimeNs', '>', '1735689600000000000')).toEqual([42]);
    values.forEach((value, i) => {
      expect(rows.getPropertyValue(41 + i, 'SensorTelemetry', 'SampleTimeNs')).toBe(value);
      expect(rows.getForEntity(41 + i)[0].properties[0].value).toBe(value);
    });
  }
});

it('only stores exact Real digits for a declared IfcNumericMeasure, including through cache', () => {
  const strings = new StringTable();
  const builder = new PropertyTableBuilder(strings);
  const digits = '-9007199254740993';
  const rounded = Number(digits);
  const types = ['IFCREAL', 'IFCLENGTHMEASURE', undefined, 'IFCNUMERICMEASURE', 'IfcNumericMeasure'];
  types.forEach((dataType, entityId) => builder.add({
    entityId: entityId + 1, psetName: 'P', psetGlobalId: '', propName: 'N',
    propType: PropertyValueType.Real, value: digits, ...(dataType ? { dataType } : {}),
  }));
  const table = builder.build();
  const writer = new BufferWriter();
  writeStrings(writer, strings);
  writeProperties(writer, table);
  const reader = new BufferReader(writer.build());
  const cached = readProperties(reader, readStrings(reader));

  for (const rows of [table, cached]) {
    [rounded, rounded, rounded, digits, digits].forEach((value, i) => {
      expect(rows.valueReal[i]).toBe(rounded);
      expect(rows.getPropertyValue(i + 1, 'P', 'N')).toBe(value);
      expect(rows.getForEntity(i + 1)[0].properties[0].value).toBe(value);
    });
    expect(rows.findByProperty('N', '<', rounded)).toEqual([4, 5]);
    expect(rows.findByProperty('N', '=', rounded)).toEqual([1, 2, 3]);
  }
});

// #15485: the cache has no separate structure column.
it('restores the bounded marker for digit-only and range displays alongside a scalar', () => {
  const strings = new StringTable();
  const builder = new PropertyTableBuilder(strings);
  const row = {
    entityId: 1, psetName: 'P', psetGlobalId: '', propType: PropertyValueType.Real,
    dataType: 'IFCNUMERICMEASURE', value: '9007199254740993',
  };
  builder.add({ ...row, propName: 'Reading' });
  builder.add({ ...row, propName: 'Limit', structure: 'bounded' });
  builder.add({ ...row, propName: 'Range', structure: 'bounded', value: '5 [2 – 9]' });

  const table = builder.build();
  const writer = new BufferWriter();
  writeStrings(writer, strings);
  writeProperties(writer, table);
  const reader = new BufferReader(writer.build());
  const cached = readProperties(reader, readStrings(reader));
  expect(cached.getPropertyValue(1, 'P', 'Range')).toBe('5 [2 – 9]');
  const properties = cached.getForEntity(1)[0].properties;
  expect(properties.map(p => [p.name, p.value, p.structure])).toEqual([
    ['Reading', row.value, undefined], ['Limit', row.value, 'bounded'], ['Range', '5 [2 – 9]', 'bounded'],
  ]);
});
