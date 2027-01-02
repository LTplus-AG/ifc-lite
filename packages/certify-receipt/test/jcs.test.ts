/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { canonicalize } from '../src/jcs.js';

describe('canonicalize (RFC 8785)', () => {
  it('reproduces the example of section 3.2.2 and 3.2.3', () => {
    const input = JSON.parse(String.raw`{
      "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
      "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
      "literals": [null, true, false]
    }`);
    expect(canonicalize(input)).toBe(
      String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`,
    );
  });

  it('sorts keys by UTF-16 code unit, as in section 3.2.3', () => {
    const input = { '\u20ac': 'Euro Sign', '\r': 'Carriage Return', '\ufb33': 'Hebrew Letter Dalet With Dagesh', '1': 'One', '\ud83d\ude00': 'Emoji: Grinning Face', '\u0080': 'Control', '\u00f6': 'Latin Small Letter O With Diaeresis' };
    expect(Object.values(JSON.parse(canonicalize(input)) as object).sort()).toEqual(Object.values(input).sort());
    const order = [...canonicalize(input).matchAll(/:"(\w+)/g)].map(match => match[1]);
    expect(order).toEqual(['Carriage', 'One', 'Control', 'Latin', 'Euro', 'Emoji', 'Hebrew']);
  });

  it('does not depend on key order and leaves absent values out', () => {
    expect(canonicalize({ b: 1, a: undefined, c: { y: -0, x: [] } })).toBe('{"b":1,"c":{"x":[],"y":0}}');
    expect(canonicalize({ c: { x: [], y: 0 }, b: 1 })).toBe('{"b":1,"c":{"x":[],"y":0}}');
  });

  it('refuses values without a canonical form', () => {
    for (const value of [Number.NaN, Infinity, '\ud800', { '\udfff': 1 }, [undefined], 1n, new Date(0), () => 1]) {
      expect(() => canonicalize(value)).toThrow(TypeError);
    }
  });
});
