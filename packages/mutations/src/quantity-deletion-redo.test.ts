/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo and redo of a replayed quantity deletion, with and without a reader (#14739). */
import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';

const FILE = { A: 1, B: 2 };
const install = (view: MutablePropertyView) => view.setQuantityExtractor(() => [{ name: 'Q', globalId: 'q',
  quantities: Object.entries(FILE).map(([name, value]) => ({ name, value, type: QuantityType.Count })) }]);
const listed = (view: MutablePropertyView) => Object.fromEntries(view.getQuantitiesForEntity(1).flatMap(set => set.quantities.map(q => [q.name, q.value])));

describe.each([
  ['a whole set', (view: MutablePropertyView) => { view.deleteQuantitySet(1, 'Q'); }, {}],
  ['one quantity', (view: MutablePropertyView) => { view.deleteQuantity(1, 'Q', 'A'); }, { B: 2 }],
])('a replayed deletion of %s', (_what, remove, left) => {
  it.each([
    ['with a reader from the start', true, false],
    ['with a reader that comes after redo', false, false],
    ['with a reader that comes after redo, over a set of the target', false, true],
  ])('stays after undo and redo, %s', (_when, early, own) => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    install(session);
    remove(session);
    if (early) install(target);
    if (own) target.createQuantitySet(1, 'Q', [{ name: 'A', value: 7, quantityType: QuantityType.Count }]);
    const start = listed(target);
    target.importMutations(session.exportMutations());
    const { before, after } = target.getMutations().at(-1)!.setOverlay!;
    target.restoreSetOverlay(before);
    expect(listed(target)).toEqual(start);
    target.restoreSetOverlay(after);
    if (!early) install(target);
    expect(listed(target)).toEqual(left);
  });

  it('keeps a quantity that the target added to the set', () => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    install(session);
    session.deleteQuantity(1, 'Q', 'A');
    target.setQuantity(1, 'Q', 'C', 9, QuantityType.Count);
    target.importMutations(session.exportMutations());
    const { before, after } = target.getMutations().at(-1)!.setOverlay!;
    target.restoreSetOverlay(before);
    expect(listed(target)).toEqual({ C: 9 });
    target.restoreSetOverlay(after);
    expect(listed(target)).toEqual({ C: 9 });
    install(target);
    expect(target.getQuantityMutation(1, 'Q', 'A')).toEqual({ operation: 'DELETE' });
    expect(listed(target)).toEqual({ B: 2, C: 9 });
  });

  it('shows the file again when a reader comes after undo', () => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    install(session);
    remove(session);
    target.importMutations(session.exportMutations());
    target.restoreSetOverlay(target.getMutations().at(-1)!.setOverlay!.before);
    install(target);
    expect(listed(target)).toEqual(FILE);
  });
});
