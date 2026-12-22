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

  it('compares digits with a number as numbers and with digits exactly', () => {
    expect(comparePropertyValues(BIG, '>', 10)).toBe(true);
    expect(comparePropertyValues(10, '>=', BIG)).toBe(false);
    expect(comparePropertyValues(BIG, '>', '1234567890123456788')).toBe(true);
    expect(comparePropertyValues(BIG, '<', '1234567890123456788')).toBe(false);
    expect(comparePropertyValues(BIG, '=', '1234567890123456788')).toBe(false);
    expect(comparePropertyValues(BIG, 'contains', '789')).toBe(true);
  });
});
