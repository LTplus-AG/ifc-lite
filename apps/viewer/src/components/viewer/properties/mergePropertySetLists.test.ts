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

test('distinct predefined records of one name stay distinct, whichever list carries them (#12375)', () => {
  const names = (merged: DisplayPropertySet[]) => merged.map(m => m.properties.map(p => p.name));
  // The second record alone in `incoming` must not graft its members onto the first.
  assert.deepEqual(names(mergePropertySetLists([set('Twin', 'A', true), set('Twin', 'B', true)], [set('Twin', 'B', true)])), [['A'], ['B']]);
  assert.deepEqual(names(mergePropertySetLists([set('Twin', 'B', true)], [set('Twin', 'A', true), set('Twin', 'B', true)])), [['B'], ['A']]);
  assert.deepEqual(names(mergePropertySetLists([set('Twin', 'A', true)], [set('Twin', 'B', true)])), [['A'], ['B']]);
  // A record both lists carry is still one.
  assert.deepEqual(names(mergePropertySetLists([set('Twin', 'A', true), set('Twin', 'B', true)], [set('Twin', 'A', true), set('Twin', 'B', true)])), [['A'], ['B']]);
});

test('distinct predefined records with equal names and values stay distinct by GlobalId (#12375)', () => {
  const twin = (globalId: string): DisplayPropertySet => ({ ...set('Twin', 'A', true), globalId });
  assert.equal(mergePropertySetLists([twin('g1')], [twin('g2')]).length, 2);
  assert.equal(mergePropertySetLists([], [twin('g1'), twin('g2')]).length, 2);
  // The same record in both lists is still one.
  assert.equal(mergePropertySetLists([twin('g1')], [twin('g1')]).length, 1);
  // Two differently named records that share a GlobalId (a malformed file) stay two.
  const panel: DisplayPropertySet = { ...set('Panel', 'B', true), globalId: 'g1' };
  assert.equal(mergePropertySetLists([], [twin('g1'), panel]).length, 2);
});
