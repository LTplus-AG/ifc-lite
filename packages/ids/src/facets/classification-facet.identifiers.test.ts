/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { checkClassificationFacet } from './classification-facet.js';
import { createMockAccessor } from './test-helpers.js';
import type { IDSClassificationFacet, IDSSimpleValue } from '../types.js';

const sv = (value: string): IDSSimpleValue => ({ type: 'simpleValue', value });

describe('classification system names and codes preserve leading zeros', () => {
  const accessor = createMockAccessor([{
    expressId: 1,
    type: 'IfcWall',
    classifications: [{ system: '01', value: '03' }],
  }]);

  function check(system: string, value: IDSClassificationFacet['value']) {
    return checkClassificationFacet({ type: 'classification', system: sv(system), value }, 1, accessor);
  }

  it('distinguishes codes with the same numeric value', () => {
    expect(check('01', sv('3'))).toMatchObject({
      passed: false,
      failure: { type: 'CLASSIFICATION_VALUE_MISMATCH' },
    });
  });

  it('also compares enumeration members as identifiers', () => {
    const result = check('01', { type: 'enumeration', base: 'xs:string', values: ['3', '04'] });
    expect(result).toMatchObject({
      passed: false,
      failure: { type: 'CLASSIFICATION_VALUE_MISMATCH' },
    });
  });

  it('distinguishes system names even when the code matches', () => {
    expect(check('1', sv('03'))).toMatchObject({
      passed: false,
      failure: { type: 'CLASSIFICATION_SYSTEM_MISMATCH' },
    });
  });

  it('accepts exact codes and matching patterns', () => {
    expect(check('01', sv('03')).passed).toBe(true);
    expect(check('01', { type: 'enumeration', base: 'xs:string', values: ['03'] }).passed).toBe(true);
    expect(check('01', { type: 'pattern', base: 'xs:string', pattern: '0[1-9]' }).passed).toBe(true);
  });
});
