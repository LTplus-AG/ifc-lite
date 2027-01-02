/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { ChangeSetManager, MutablePropertyView, type Mutation } from '../src/index.js';

/** Save one change set of `mutations` and load it in another manager. */
function reload(mutations: Mutation[], edit: (json: string) => string = (json) => json): Mutation[] {
  const manager = new ChangeSetManager();
  const { id } = manager.createChangeSet('Quantities');
  for (const mutation of mutations) manager.addMutation(mutation);
  return new ChangeSetManager().importChangeSet(edit(manager.exportChangeSet(id))).mutations;
}

afterEach(() => vi.restoreAllMocks());

// #15630: JSON has no NaN or Infinity, and the null written instead was replayed as 0.
describe('non-finite quantities in a saved change set', () => {
  it.each([Infinity, -Infinity, NaN])('keeps %s, as a new value and as an old one', (value) => {
    const source = new MutablePropertyView(null, 'm');
    const mutations = [
      source.setQuantity(7, 'Q', 'Length', value, QuantityType.Length),
      source.setQuantity(7, 'Q', 'Length', 3, QuantityType.Length),
      source.setQuantity(7, 'Q', 'Width', value, QuantityType.Length),
    ];
    const loaded = reload(mutations);
    expect(loaded.map((m) => [m.oldValue, m.newValue])).toEqual(mutations.map((m) => [m.oldValue, m.newValue]));

    const target = new MutablePropertyView(null, 'm');
    target.applyMutations(loaded);
    expect(target.getQuantitiesForEntity(7)).toEqual(source.getQuantitiesForEntity(7));
  });

  it('skips a quantity whose value an older file lost, and keeps the other edits', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = new MutablePropertyView(null, 'm');
    const loaded = reload([
      source.setQuantity(7, 'Q', 'Length', 5, QuantityType.Length),
      source.setQuantity(7, 'Q', 'Width', 2, QuantityType.Length),
    ], (json) => json.replace('"newValue": 5', '"newValue": null'));
    expect(loaded[0].newValue).toBeNull();

    const target = new MutablePropertyView(null, 'm');
    target.applyMutations(loaded);
    expect(target.getQuantitiesForEntity(7).flatMap((set) => set.quantities.map((q) => [q.name, q.value])))
      .toEqual([['Width', 2]]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"Q.Length" on #7'));
  });
});
