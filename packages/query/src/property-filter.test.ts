/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, type PropertySet } from '@ifc-lite/data';
import { describe, expect, it } from 'vitest';
import { matchesPsetFilter } from './property-filter.js';

describe('matchesPsetFilter on integers beyond 2^53 (#14585)', () => {
  const holding = (type: PropertyValueType): PropertySet[] =>
    [{ name: 'P', globalId: '', properties: [{ name: 'N', type, value: '9007199254740993' }] }];

  it('compares the digits of an integer exactly', () => {
    const matches = (operator: string, value: number | string) => matchesPsetFilter(holding(PropertyValueType.Integer), 'P', 'N', operator, value);
    expect(matches('=', 9007199254740992)).toBe(false);
    expect(matches('!=', 9007199254740992)).toBe(true);
    expect(matches('>', 9007199254740992)).toBe(true);
    expect(matches('<', 9007199254740994)).toBe(true);
    expect(matches('>', 10.5)).toBe(true);
    expect(matches('=', '9007199254740993')).toBe(true);
  });

  it('reads a label with the same digits as text', () => {
    const matches = (operator: string, value: number | string) => matchesPsetFilter(holding(PropertyValueType.Label), 'P', 'N', operator, value);
    expect(matches('>', 10)).toBe(false);
    expect(matches('=', '9007199254740993')).toBe(true);
  });
});
