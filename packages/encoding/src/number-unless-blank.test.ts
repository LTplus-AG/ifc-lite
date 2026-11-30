/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12128: `Number('')` and `Number('  ')` are 0, so a blank value satisfied
 * `< 5` and `<= 0` in Lists and strict Rules filters. `numberUnlessBlank` is
 * the one reader both now share.
 */
import { describe, it, expect } from 'vitest';
import { numberUnlessBlank } from './index.js';

describe('numberUnlessBlank (#12128)', () => {
  it('reads blank and whitespace-only text as NaN, not 0', () => {
    for (const blank of ['', ' ', '\t\n ']) expect(numberUnlessBlank(blank)).toBeNaN();
  });
  it('keeps Number for everything else, undefined included', () => {
    expect(numberUnlessBlank('0')).toBe(0);
    expect(numberUnlessBlank(' 2.5 ')).toBe(2.5);
    expect(numberUnlessBlank(3)).toBe(3);
    expect(numberUnlessBlank(true)).toBe(1);
    expect(numberUnlessBlank(undefined)).toBeNaN();
    expect(numberUnlessBlank('abc')).toBeNaN();
  });
});
