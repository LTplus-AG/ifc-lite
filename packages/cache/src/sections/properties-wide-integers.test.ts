/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyTableBuilder, PropertyValueType, StringTable } from '@ifc-lite/data';
import { BufferReader, BufferWriter } from '../utils/buffer-utils.js';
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
