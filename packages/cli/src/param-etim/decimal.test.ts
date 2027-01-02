/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { ETIM_DECIMAL, exactDecimal, withSign } from './decimal.js';

describe('exact decimals of the ETIM importer (LTplus-AG/ifcx-param#94)', () => {
  it('allows at most twelve integer digits and four fractional digits', () => {
    for (const text of ['123456789012', '5.', '-123456789012.3456']) expect(text).toMatch(ETIM_DECIMAL);
    for (const digits of [13, 14, 15, 16]) expect('1'.repeat(digits)).not.toMatch(ETIM_DECIMAL);
    expect('1.23456').not.toMatch(ETIM_DECIMAL);
  });

  it.each([
    ['450', '450'], ['450.0000', '450'], ['007.50', '7.5'], ['5.', '5'], ['0', '0'], ['-0.0', '0'], ['000', '0'], ['-0.5', '-0.5'],
    // More digits than a double keeps.
    ['123456789012.3456', '123456789012.3456'], ['0.1', '0.1'],
  ])('%s is %s', (text, value) => expect(exactDecimal(text)).toBe(value));

  it('turns a sign without touching the digits', () => {
    expect(withSign('123456789012.3456', -1)).toBe('-123456789012.3456');
    expect(withSign('-37.5', -1)).toBe('37.5');
    expect(withSign('0', -1)).toBe('0');
    expect(withSign('-37.5', 1)).toBe('-37.5');
  });
});
