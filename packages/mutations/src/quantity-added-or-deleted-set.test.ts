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

// A row's key joins set and member name with ":", so `Q` with `Part:Net` and `Q:Part` with `Net` share one row.
describe('set names with a colon keep what may belong to the other set', () => {
  const PART = 'Q:Part';
  function openTwo(names = ['Q', PART]) {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => names.map(name => ({ name, quantities: [{ name: 'Gross', type: QuantityType.Area, value: 9 }] })));
    return view;
  }

  it.each([[[PART]], [['Q', PART]]])('deleting "Part:Net" of Q leaves the added Net of Q:Part (file sets %j)', names => {
    const view = openTwo(names);
    view.setQuantity(ID, PART, 'Net', 7);
    expect(view.deleteQuantity(ID, 'Q', 'Part:Net')).toBeNull();
    expect(read(view, PART)).toEqual([{ Gross: 9, Net: 7 }]);
  });

  it('deleting Q, undoing that and deleting it again leaves the added Net of Q:Part', () => {
    const view = openTwo();
    view.setQuantity(ID, PART, 'Net', 7);
    view.setQuantity(ID, 'Q', 'Own', 5);
    const deletion = view.deleteQuantitySet(ID, 'Q');
    expect(view.getQuantityMutation(ID, 'Q', 'Own')).toBeUndefined();
    expect(read(view, PART)).toEqual([{ Gross: 9, Net: 7 }]);
    view.restoreSetOverlay(deletion.setOverlay!.before);
    expect(read(view, 'Q')).toMatchObject([{ Gross: 9, Own: 5 }]);
    view.deleteQuantitySet(ID, 'Q');
    expect(read(view, 'Q')).toEqual([]);
    expect(read(view, PART)).toEqual([{ Gross: 9, Net: 7 }]);
  });

  it('a write into the deleted Q keeps the value of Q:Part as its old value, so Undo brings it back', () => {
    const view = openTwo();
    view.setQuantity(ID, PART, 'Net', 7);
    view.deleteQuantitySet(ID, 'Q');
    const edit = view.setQuantity(ID, 'Q', 'Part:Net', 2);
    expect(edit).toMatchObject({ type: 'UPDATE_QUANTITY', oldValue: 7 });
    replayQuantityMutation(view, edit, 'undo', true);
    expect(read(view, PART)).toEqual([{ Gross: 9, Net: 7 }]);
    expect(read(view, 'Q')).toEqual([]);
  });

  // Q is deleted and started again; then Q gets `Part:Net` and Q:Part gets `Net`.
  function startedAgain() {
    const view = openTwo();
    view.deleteQuantitySet(ID, 'Q');
    view.setQuantity(ID, 'Q', 'Own', 5);
    view.setQuantity(ID, 'Q', 'Part:Net', 2);
    view.setQuantity(ID, PART, 'Net', 7);
    return view;
  }

  it('deleting the Q that was started again leaves the Net of Q:Part, also after Undo and Redo', () => {
    const view = startedAgain();
    const deletion = view.deleteQuantitySet(ID, 'Q');
    const expectDeleted = () => {
      expect(read(view, 'Q')).toEqual([]);
      expect(view.getQuantityMutation(ID, 'Q', 'Own')).toBeUndefined();
      expect(read(view, PART)).toEqual([{ Gross: 9, Net: 7 }]);
    };
    expectDeleted();
    view.restoreSetOverlay(deletion.setOverlay!.before);
    expect(read(view, 'Q')).toMatchObject([{ Own: 5 }]);
    view.restoreSetOverlay(deletion.setOverlay!.after);
    expectDeleted();
  });

  it('deleting only "Part:Net" of the Q that was started again leaves the Net of Q:Part', () => {
    const view = startedAgain();
    expect(view.deleteQuantity(ID, 'Q', 'Part:Net')?.type).toBe('DELETE_QUANTITY');
    expect(read(view, 'Q')).toEqual([{ Own: 5 }]);
    expect(read(view, PART)).toEqual([{ Gross: 9, Net: 7 }]);
  });

  it.each(['deleteQuantity', 'deleteQuantitySet'] as const)('%s on a set of the session removes what was written into it', how => {
    const view = openTwo([PART]);
    view.setQuantity(ID, 'Q', 'Part:Net', 2);
    if (how === 'deleteQuantity') view.deleteQuantity(ID, 'Q', 'Part:Net');
    else view.deleteQuantitySet(ID, 'Q');
    expect(read(view, 'Q')).toEqual([]);
    expect(read(view, PART)).toEqual([{ Gross: 9 }]);
  });

  it('a set whose name has a colon works like any other', () => {
    const view = openTwo();
    view.setQuantity(ID, PART, 'Gross', 8);
    view.deleteQuantitySet(ID, PART);
    expect(read(view, PART)).toEqual([]);
    expect(read(view, 'Q')).toEqual([{ Gross: 9 }]);
  });
});
