/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { exactDecimal, withSign } from './decimal.js';

describe('exact decimals of the ETIM importer (LTplus-AG/ifcx-param#94)', () => {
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
