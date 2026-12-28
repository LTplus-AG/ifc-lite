/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  EntityTableBuilder,
  PropertyTableBuilder,
  PropertyValueType,
  StringTable,
  type PropertyValue,
} from '@ifc-lite/data';
import { CsvConnector, MutablePropertyView, type DataMapping } from '../src/index.js';

const mapping: DataMapping = {
  matchStrategy: { type: 'property', psetName: 'P', propName: 'Key', column: 'Key' },
  propertyMappings: [
    { sourceColumn: 'Note', targetPset: 'P', targetProperty: 'Note', valueType: PropertyValueType.String },
  ],
};

interface Key { value: PropertyValue; type?: PropertyValueType; dataType?: string }

/** Walls #17, #18, … each with one `P.Key`. */
function connector(...keys: Key[]) {
  const strings = new StringTable();
  const entities = new EntityTableBuilder(keys.length, strings);
  const properties = new PropertyTableBuilder(strings);
  keys.forEach(({ value, type = PropertyValueType.Real, dataType }, i) => {
    entities.add(17 + i, 'IFCWALL', `guid-${i}`, `Wall ${i}`, '', '', false, false);
    properties.add({ entityId: 17 + i, psetName: 'P', psetGlobalId: '', propName: 'Key', propType: type, value, dataType });
  });
  const view = new MutablePropertyView(properties.build(), 'm');
  return new CsvConnector(entities.build(), view, strings);
}

const numeric = (value: string): Key => ({ value, dataType: 'IFCNUMERICMEASURE' });
const matched = (keys: Key[], cell: string) => connector(...keys).match([{ Key: cell }], mapping)[0].matchedEntityIds;

// #15627: 2^53 and 2^53 + 1 are one double.
describe('matching CSV rows on numbers beyond 2^53', () => {
  it('does not import onto the neighbour of the key', () => {
    const stats = connector(numeric('9007199254740993')).import('Key,Note\n9007199254740992,approved', mapping);
    expect(stats).toMatchObject({ matchedRows: 0, unmatchedRows: 1, mutationsCreated: 0, errors: [] });
  });

  it('matches the exact integer, whatever its sign, leading zeros or notation', () => {
    const keys = [numeric('9007199254740992'), numeric('9007199254740993'), numeric('-9007199254740993')];
    expect(matched(keys, '9007199254740993')).toEqual([18]);
    expect(matched(keys, ' +0009007199254740993 ')).toEqual([18]);
    expect(matched(keys, '9007199254740993.0')).toEqual([18]);
    expect(matched(keys, '9.007199254740993e15')).toEqual([18]);
    expect(matched(keys, '-9007199254740993')).toEqual([19]);
    // Reads as the double of #17, but names no integer.
    expect(matched(keys, '9007199254740992.5')).toEqual([]);
  });

  it('matches Integer properties the same way', () => {
    const key = (value: PropertyValue): Key => ({ value, type: PropertyValueType.Integer });
    const keys = [key('9007199254740992'), key('9007199254740993'), key(7)];
    expect(matched(keys, '9007199254740993')).toEqual([18]);
    expect(matched(keys, '007')).toEqual([19]);
    expect(matched(keys, '7.0')).toEqual([]);
  });

  it('matches a double by its exact value and by the text it is printed as', () => {
    const keys: Key[] = [{ value: 2 ** 60 }, { value: 1e21 }];
    expect(matched(keys, '1152921504606846976')).toEqual([17]);
    expect(matched(keys, String(2 ** 60))).toEqual([17]);
    expect(matched(keys, '1152921504606846977')).toEqual([]);
    expect(matched(keys, String(1e21))).toEqual([18]);
    expect(matched(keys, '1000000000000000000000')).toEqual([18]);
  });

  // 2^60 is 1152921504606846976, but prints as the integer another wall holds.
  it('gives a printed double up to the element that holds exactly that integer', () => {
    const integer = (value: PropertyValue): Key => ({ value, type: PropertyValueType.Integer });
    const double = 2 ** 60;
    const printed = String(double);
    expect(printed).toBe('1152921504606847000');
    for (const [rounded, exact] of [
      [integer(double), integer(printed)],
      [{ value: double }, numeric(printed)],
      [{ value: double }, integer(printed)],
      [integer(double), numeric(printed)],
    ]) {
      expect(matched([rounded, exact], printed)).toEqual([18]);
      expect(matched([exact, rounded], printed)).toEqual([17]);
      expect(matched([rounded, exact], '1152921504606846976')).toEqual([17]);
    }
    const stats = connector(integer(double), integer(printed)).import(`Key,Note\n${printed},approved`, mapping);
    expect(stats).toMatchObject({ matchedRows: 1, mutationsCreated: 1, warnings: [], errors: [] });
    // The same double twice is a real ambiguity, and both still match.
    expect(matched([integer(double), integer(double)], printed)).toEqual([17, 18]);
  });

  it('still compares ordinary numbers by value', () => {
    const keys: Key[] = [{ value: 60 }, { value: 0.1 }, { value: 0 }, { value: -2.5 }];
    expect(matched(keys, '60.0')).toEqual([17]);
    expect(matched(keys, '6e1')).toEqual([17]);
    expect(matched(keys, '.10')).toEqual([18]);
    expect(matched(keys, '-0')).toEqual([19]);
    expect(matched(keys, '-2.50')).toEqual([20]);
  });
});
