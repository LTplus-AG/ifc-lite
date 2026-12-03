/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePropertySetLists, type DisplayPropertySet } from './mergePropertySetLists.js';

const set = (name: string, prop: string, predefined?: true): DisplayPropertySet => ({
  name,
  properties: [{ name: prop, value: 1, isMutated: false }],
  isNewPset: false,
  ...(predefined ? { predefined } : {}),
});

test('a predefined and an ordinary set of one name stay separate, in either order (#12375)', () => {
  for (const [base, incoming] of [
    [set('Door Lining', 'A'), set('Door Lining', 'B', true)],
    [set('Door Lining', 'B', true), set('Door Lining', 'A')],
  ]) {
    const merged = mergePropertySetLists([base], [incoming]);
    assert.equal(merged.length, 2);
    assert.deepEqual(merged.map(m => [!!m.predefined, m.properties.map(p => p.name)]).sort(),
      [[false, ['A']], [true, ['B']]]);
  }
});

test('control: two ordinary sets of one name still merge their properties', () => {
  const merged = mergePropertySetLists([set('Pset_X', 'A')], [set('Pset_X', 'B')]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].properties.map(p => p.name), ['A', 'B']);
});
