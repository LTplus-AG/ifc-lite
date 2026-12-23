/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayQuantityMutation } from './quantity-replay.js';

const ID = 1, SET = 'Qto_Own';
function open() {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => [{ name: SET, quantities: [
    { name: 'Length', type: QuantityType.Length, value: 30, unit: 'mm' }, { name: 'Area', type: QuantityType.Area, value: 5 },
  ] }]);
  return view;
}
const read = (view: MutablePropertyView, set = SET) => view.getQuantitiesForEntity(ID).filter(q => q.name === set)
  .map(q => Object.fromEntries(q.quantities.map(({ name, value, unit }) => [name, unit === undefined ? value : `${value} ${unit}`])));
const FILE = { Length: '30 mm', Area: 5 };

describe('deleting a quantity the session added (#14826)', () => {
  it('to a set of the file: only that quantity goes, and Undo and Redo work', () => {
    const view = open();
    view.setQuantity(ID, SET, 'Added', 1, QuantityType.Length, 'cm');
    const deletion = view.deleteQuantity(ID, SET, 'Added');
    expect(deletion).toMatchObject({ type: 'DELETE_QUANTITY', entityId: ID, psetName: SET, propName: 'Added' });
    expect(read(view)).toEqual([FILE]);
    expect(view.getMutations().at(-1)?.id).toBe(deletion!.id);
    expect(view.getEffectiveChanges(ID)).toEqual([]);
    view.restoreSetOverlay(deletion!.setOverlay!.before);
    expect(read(view)).toEqual([{ ...FILE, Added: '1 cm' }]);
    view.restoreSetOverlay(deletion!.setOverlay!.after);
    expect(read(view)).toEqual([FILE]);
  });

  it('is replayed from the history', () => {
    const view = open(), copy = open();
    view.setQuantity(ID, SET, 'Added', 1);
    view.deleteQuantity(ID, SET, 'Added');
    copy.applyMutations(view.getMutations());
    expect(read(copy)).toEqual([FILE]);
  });

  it('to a set of its own: the empty set goes too', () => {
    const view = open();
    view.setQuantity(ID, 'Qto_New', 'Added', 1);
    expect(view.deleteQuantity(ID, 'Qto_New', 'Added')?.type).toBe('DELETE_QUANTITY');
    expect(read(view, 'Qto_New')).toEqual([]);
  });

  it('does nothing for a quantity that is not there, was deleted already, or went with its set', () => {
    const view = open();
    expect(view.deleteQuantity(ID, SET, 'Missing')).toBeNull();
    view.setQuantity(ID, SET, 'Added', 1);
    view.deleteQuantity(ID, SET, 'Added');
    expect(view.deleteQuantity(ID, SET, 'Added')).toBeNull();
    view.setQuantity(ID, SET, 'Added', 1);
    view.deleteQuantitySet(ID, SET);
    expect(view.deleteQuantity(ID, SET, 'Added')).toBeNull();
    expect(read(view)).toEqual([]);
  });
});

describe('writing a quantity into a deleted set of the file (#14827)', () => {
  it.each([
    ['a new name', 'Added', undefined, { Added: 2 }], ['a name the old set had', 'Length', undefined, { Length: 2 }],
    ['a name the old set had, with a unit', 'Length', 'cm', { Length: '2 cm' }],
  ])('starts a new set with only that quantity: %s', (_, name, unit, members) => {
    const view = open();
    view.deleteQuantitySet(ID, SET);
    const edit = view.setQuantity(ID, SET, name, 2, QuantityType.Length, unit);
    expect(edit).toMatchObject({ type: 'CREATE_QUANTITY', oldValue: null, oldUnit: null });
    expect(read(view)).toEqual([members]);
    expect(view.isQuantitySetDeleted(ID, SET)).toBe(true);
    // Undo and Redo as a host does them.
    view.removeQuantityMutation(ID, SET, name);
    expect(read(view)).toEqual([]);
    replayQuantityMutation(view, edit, 'redo', true);
    expect(read(view)).toEqual([members]);
  });

  it('a second write joins the new set, and a second edit has the first one as its old value', () => {
    const view = open();
    view.deleteQuantitySet(ID, SET);
    view.setQuantity(ID, SET, 'Length', 2, QuantityType.Length, 'cm');
    view.setQuantity(ID, SET, 'Added', 3);
    expect(view.setQuantity(ID, SET, 'Length', 4, QuantityType.Length)).toMatchObject({ type: 'UPDATE_QUANTITY', oldValue: 2, oldUnit: 'cm' });
    expect(read(view)).toEqual([{ Length: '4 cm', Added: 3 }]);
  });

  it('a quantity added before the set was deleted leaves nothing behind', () => {
    const view = open();
    view.setQuantity(ID, SET, 'Added', 1, QuantityType.Length, 'cm');
    view.setQuantity(ID, SET, 'Second', 7);
    const deletion = view.deleteQuantitySet(ID, SET);
    expect(view.getQuantityMutation(ID, SET, 'Second')).toBeUndefined();
    expect(view.setQuantity(ID, SET, 'Added', 2, QuantityType.Length)).toMatchObject({ type: 'CREATE_QUANTITY', oldValue: null, oldUnit: null });
    expect(read(view)).toEqual([{ Added: 2 }]);
    view.restoreSetOverlay(deletion.setOverlay!.before);
    expect(read(view)).toEqual([{ ...FILE, Added: '1 cm', Second: 7 }]);
  });
});
