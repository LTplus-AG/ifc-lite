/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { matchesCondition } from './engine.js';
import type { ListDataProvider, PropertyCondition } from './types.js';

// `Number('')` and `Number('  ')` are 0, so an element whose text is empty
// used to satisfy `< 5` and `<= 0` as though it held the number zero.
function provider(text: string): ListDataProvider {
  return {
    getPropertySets: () => [{ name: 'Pset_X', properties: [{ name: 'Width', type: 0, value: text }] }],
    getQuantitySets: () => [],
  } as unknown as ListDataProvider;
}
const cond = (operator: PropertyCondition['operator'], value: string | number): PropertyCondition =>
  ({ source: 'property', psetName: 'Pset_X', propertyName: 'Width', operator, value }) as PropertyCondition;

describe('numeric comparison on a blank text value (#12128)', () => {
  it.each(['', '   '])('%j is not the number 0', (blank) => {
    expect(matchesCondition(1, cond('lt', 5), provider(blank))).toBe(false);
    expect(matchesCondition(1, cond('lte', 0), provider(blank))).toBe(false);
    expect(matchesCondition(1, cond('gte', 0), provider(blank))).toBe(false);
  });

  it('a blank threshold is not the number 0', () => {
    expect(matchesCondition(1, cond('gt', ''), provider('7'))).toBe(false);
  });

  it('real numbers still compare', () => {
    expect(matchesCondition(1, cond('lt', 5), provider('3'))).toBe(true);
    expect(matchesCondition(1, cond('gte', 0), provider('0'))).toBe(true);
  });
});
