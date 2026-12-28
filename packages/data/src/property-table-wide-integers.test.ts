/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14585: `valueInt` is 32 bits wide, so a wider integer wrapped around, and one beyond 2^53 lost digits. */

import { describe, expect, it } from 'vitest';
import { PropertyTableBuilder } from './property-table.js';
import { comparePropertyValues } from './property-table-value.js';
import { StringTable } from './string-table.js';
import { PropertyValueType } from './types.js';

const BIG = '1234567890123456789';

describe('wide integers in the property table (#14585)', () => {
  it.each([0, 7, -7, 2147483647, -2147483648, 2147483648, 4294967297, -4294967297, Number.MAX_SAFE_INTEGER, BIG, `-${BIG}`])('reads %s back as stored', (value) => {
    const builder = new PropertyTableBuilder(new StringTable());
    builder.add({ entityId: 1, psetName: 'P', psetGlobalId: '', propName: 'N', propType: PropertyValueType.Integer, value });
    const table = builder.build();
    expect(table.getForEntity(1)[0].properties[0].value).toBe(value);
    expect(table.getPropertyValue(1, 'P', 'N')).toBe(value);
    expect(table.findByProperty('N', '=', value)).toEqual([1]);
  });

  const { Integer, Real, Label, String: Text } = PropertyValueType;
  const matching = (stored: string | number, value: string | number, type = Integer) =>
    ['<', '<=', '=', '==', '!=', '>=', '>'].filter((operator) => comparePropertyValues(stored, operator, value, type));
  const LESS = ['<', '<=', '!='], EQUAL = ['<=', '=', '==', '>='], GREATER = ['!=', '>=', '>'];

  it.each([
    // The digits against the double next to them: 2^53 + 1 is no double, and neither is BIG.
    ['9007199254740993', 9007199254740992, GREATER],
    ['9007199254740993', 9007199254740994, LESS],
    ['-9007199254740993', -9007199254740992, LESS],
    ['9007199254740994', 9007199254740994, EQUAL],
    // The double nearest to BIG is 1234567890123456768, though it prints as 1234567890123456800.
    [BIG, Number(BIG), GREATER],
    [BIG, 10, GREATER],
    [`-${BIG}`, 10, LESS],
    // Decimal and infinite bounds.
    [BIG, 0.5, GREATER],
    [`-${BIG}`, -0.5, LESS],
    ['9007199254740993', 4503599627370495.5, GREATER],
    [BIG, Infinity, LESS],
    ['9'.repeat(400), Infinity, LESS],
    [BIG, NaN, ['!=']],
    // Digits as the filter value, against digits and against a stored number.
    [BIG, '1234567890123456788', GREATER],
    [BIG, BIG, EQUAL],
    [BIG, `+${BIG}`, EQUAL],
    [9007199254740992, '9007199254740993', LESS],
    [10, `-${BIG}`, GREATER],
  ])('compares the integer %s with %s exactly', (stored, value, expected) => {
    expect(matching(stored, value)).toEqual(expected);
    // An IfcNumericMeasure reads as Real and holds such an integer as text too.
    expect(matching(stored, value, Real)).toEqual(expected);
  });

  it('never reads a text as a number, whatever its digits', () => {
    for (const type of [Label, Text, PropertyValueType.Identifier, PropertyValueType.Text, PropertyValueType.Enum, undefined]) {
      for (const value of [10, Number(BIG), '1234567890123456788']) {
        expect(['<', '<=', '>=', '>'].filter((operator) => comparePropertyValues(BIG, operator, value, type))).toEqual([]);
      }
      expect(comparePropertyValues(BIG, '=', Number(BIG), type)).toBe(false);
      expect(comparePropertyValues(BIG, '!=', 10, type)).toBe(false);
      expect(comparePropertyValues(BIG, '=', BIG, type)).toBe(true);
      expect(comparePropertyValues(BIG, 'contains', '789', type)).toBe(true);
    }
    expect(comparePropertyValues(BIG, 'contains', '789', Integer)).toBe(true);
  });

  it('finds integers exactly, and no label with the same digits', () => {
    const builder = new PropertyTableBuilder(new StringTable());
    const add = (entityId: number, propType: PropertyValueType, value: string | number) =>
      builder.add({ entityId, psetName: 'P', psetGlobalId: '', propName: 'N', propType, value });
    add(1, Integer, '9007199254740993'); add(2, Integer, 9007199254740992); add(3, Label, '9007199254740993'); add(4, Integer, 7);
    const table = builder.build();
    expect(table.findByProperty('N', '=', 9007199254740992)).toEqual([2]);
    expect(table.findByProperty('N', '>', 9007199254740992)).toEqual([1]);
    expect(table.findByProperty('N', '>', 10)).toEqual([1, 2]);
    expect(table.findByProperty('N', '=', '9007199254740993')).toEqual([1, 3]);
  });
});
