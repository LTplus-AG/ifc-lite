/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { changeSetToOps } from './change-set-to-ops.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayQuantityMutation } from './quantity-replay.js';

const ID = 1, SET = 'Qto_Own';
const attachFile = (view: MutablePropertyView) => view.setQuantityExtractor(() => [{ name: SET, quantities: [
  { name: 'Length', type: QuantityType.Length, value: 30, unit: 'mm' }, { name: 'Area', type: QuantityType.Area, value: 5 },
] }]);
function open() {
  const view = new MutablePropertyView(null, 'm');
  attachFile(view);
  return view;
}
const read = (view: MutablePropertyView, set = SET) => view.getQuantitiesForEntity(ID).filter(q => q.name === set)
  .map(q => Object.fromEntries(q.quantities.map(({ name, value, unit }) => [name, unit === undefined ? value : `${value} ${unit}`])));
const FILE = { Length: '30 mm', Area: 5 };

describe('deleting a quantity the session added (#14826)', () => {
  it.each([
    ['added to a set of the file', SET, 'Added'], ['added to a set of its own', 'Qto_New', 'Added'], ['of the file', SET, 'Length'],
  ])('is replayed from the history without a row too many: a quantity %s', (_, set, name) => {
    const view = open(), copy = open();
    view.setQuantity(ID, set, name, 1);
    view.deleteQuantity(ID, set, name);
    copy.applyMutations(view.getMutations());
    expect(read(copy, set)).toEqual(read(view, set));
    expect(copy.getQuantityMutation(ID, set, name)).toEqual(view.getQuantityMutation(ID, set, name));
    expect(copy.getEffectiveChanges(ID)).toEqual(view.getEffectiveChanges(ID));
  });

  it.each([
    [SET, 'already reads the file'], ['Qto_New', 'already reads the file'], [SET, 'reads the file only later'], ['Qto_New', 'reads the file only later'],
  ])('and written again can be undone and redone in %s, after a replay into a view that %s', (set, reads) => {
    const view = open(), copy = reads === 'already reads the file' ? open() : new MutablePropertyView(null, 'm');
    view.setQuantity(ID, set, 'Added', 1);
    view.deleteQuantity(ID, set, 'Added');
    copy.applyMutations(view.getMutations());
    attachFile(copy);
    const before = read(copy, set), edit = copy.setQuantity(ID, set, 'Added', 2);
    expect(edit).toMatchObject({ type: 'CREATE_QUANTITY', oldValue: null });
    const after = read(copy, set);
    expect(after).toEqual([{ ...(set === SET ? FILE : {}), Added: 2 }]);
    copy.removeQuantityMutation(ID, set, 'Added');
    expect(read(copy, set)).toEqual(before);
    replayQuantityMutation(copy, edit, 'redo', true);
    expect(read(copy, set)).toEqual(after);
  });

  it('a replay into a view that cannot read the file keeps the deletion for later', () => {
    const view = open(), copy = new MutablePropertyView(null, 'm');
    view.setQuantity(ID, SET, 'Length', 1);
    view.deleteQuantity(ID, SET, 'Length');
    copy.applyMutations(view.getMutations());
    attachFile(copy);
    expect(read(copy)).toEqual([{ Area: 5 }]);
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

describe('deleting an added quantity after its set was deleted', () => {
  const publish = (view: MutablePropertyView) => changeSetToOps(
    { id: 'c', name: 'c', createdAt: 0, applied: false, mutations: view.getMutations() }, { globalIdOf: () => 'wall' }).ops;
  const DELETED = [{ op: 'tombstone-component', entity: 'wall', componentKey: `qset:${SET}` }];

  it.each(['the row went with the set', 'a session saved before kept the row'])('does nothing, and the layer deletes the whole set: %s', (row) => {
    const view = open();
    view.setQuantity(ID, SET, 'Added', 1);
    const { before } = view.deleteQuantitySet(ID, SET).setOverlay!;
    if (row === 'a session saved before kept the row') {
      view.restoreSetOverlay({ ...before, masked: true });
      expect(view.getQuantityMutation(ID, SET, 'Added')?.operation).toBe('SET');
    }
    expect(publish(view)).toEqual(DELETED);
    expect(view.deleteQuantity(ID, SET, 'Added')).toBeNull();
    expect(publish(view)).toEqual(DELETED);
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

describe('replaying the deletion of a set and a write into it (#14827)', () => {
  it('gives what the session shows, with Undo and Redo of the next write', () => {
    const view = open(), copy = open();
    view.setQuantity(ID, SET, 'Added', 1);
    view.deleteQuantitySet(ID, SET);
    view.setQuantity(ID, SET, 'Length', 2, QuantityType.Length, 'cm');
    copy.applyMutations(view.getMutations());
    expect(read(copy)).toEqual([{ Length: '2 cm' }]);
    expect(copy.getEffectiveChanges(ID)).toEqual(view.getEffectiveChanges(ID));
    const edit = copy.setQuantity(ID, SET, 'Length', 3, QuantityType.Length);
    expect(edit).toMatchObject({ type: 'UPDATE_QUANTITY', oldValue: 2, oldUnit: 'cm' });
    replayQuantityMutation(copy, edit, 'undo', true);
    expect(read(copy)).toEqual([{ Length: '2 cm' }]);
    replayQuantityMutation(copy, edit, 'redo', true);
    expect(read(copy)).toEqual([{ Length: '3 cm' }]);
  });
});

/**
 * A row's key joins set and member name with ":", so `Q` with `Part:Net` and
 * `Q:Part` with `Net` share one row. An element with such a name keeps the
 * behaviour from before #14826 and #14827 until #14841. The values expected here
 * are the ones the code gave before those fixes: this block passes without them.
 */
describe('an element with a colon in a set or quantity name behaves as before', () => {
  const PART = 'Q:Part';
  const ROWS = [['Q', 'Gross'], ['Q', 'Own'], ['Q', 'Part:Net'], [PART, 'Gross'], ['R', 'Own'], ['R', 'Part:Net']] as const;
  function openTwo(names = ['Q', PART]) {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => names.map(name => ({ name, quantities: [{ name: 'Gross', type: QuantityType.Area, value: 9 }] })));
    return view;
  }
  /** What is shown, and the rows behind it: a value, or `null` for a deletion. */
  const state = (view: MutablePropertyView) => ({
    shown: Object.fromEntries(view.getQuantitiesForEntity(ID).map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))])),
    rows: Object.fromEntries(ROWS.flatMap(([set, name]) => {
      const row = view.getQuantityMutation(ID, set, name);
      return row ? [[`${set}:${name}`, row.value ?? null]] : [];
    })),
  });

  it.each([
    ['a quantity is deleted under the name of the other set', () => {
      const view = openTwo();
      view.setQuantity(ID, PART, 'Net', 7);
      expect(view.deleteQuantity(ID, 'Q', 'Part:Net')).toBeNull();
      return view;
    }, { shown: { Q: { Gross: 9, 'Part:Net': 7 }, [PART]: { Gross: 9, Net: 7 } }, rows: { 'Q:Part:Net': 7 } }],
    ['a set is deleted, brought back and deleted again', () => {
      const view = openTwo();
      view.setQuantity(ID, PART, 'Net', 7);
      view.setQuantity(ID, 'Q', 'Own', 5);
      view.restoreSetOverlay(view.deleteQuantitySet(ID, 'Q').setOverlay!.before);
      view.deleteQuantitySet(ID, 'Q');
      return view;
    }, { shown: { [PART]: { Gross: 9, Net: 7 } }, rows: { 'Q:Gross': null, 'Q:Own': 5, 'Q:Part:Net': 7 } }],
    ['a shared row is written into the deleted set and undone', () => {
      const view = openTwo();
      view.setQuantity(ID, PART, 'Net', 7);
      view.deleteQuantitySet(ID, 'Q');
      const edit = view.setQuantity(ID, 'Q', 'Part:Net', 2);
      expect(edit).toMatchObject({ type: 'UPDATE_QUANTITY', oldValue: 7 });
      replayQuantityMutation(view, edit, 'undo', true);
      return view;
    }, { shown: { [PART]: { Gross: 9, Net: 7 } }, rows: { 'Q:Gross': null, 'Q:Part:Net': 7 } }],
    ['writes into the deleted set are followed by its deletion', () => {
      const view = openTwo();
      view.deleteQuantitySet(ID, 'Q');
      view.setQuantity(ID, 'Q', 'Own', 5);
      view.setQuantity(ID, 'Q', 'Part:Net', 2);
      view.setQuantity(ID, PART, 'Net', 7);
      view.deleteQuantity(ID, 'Q', 'Part:Net');
      view.deleteQuantitySet(ID, 'Q');
      return view;
    }, { shown: { [PART]: { Gross: 9, Net: 7 } }, rows: { 'Q:Gross': null, 'Q:Own': 5, 'Q:Part:Net': 7 } }],
    ['the deleted set is created again and deleted again', () => {
      const view = openTwo();
      view.deleteQuantitySet(ID, 'Q');
      view.createQuantitySet(ID, 'Q', [{ name: 'Part:Net', value: 2, quantityType: QuantityType.Area }]);
      view.setQuantity(ID, PART, 'Net', 7);
      view.deleteQuantitySet(ID, 'Q');
      return view;
    }, { shown: { [PART]: { Gross: 9 } }, rows: { 'Q:Gross': null } }],
    ['a deletion under the name of the other set is replayed', () => {
      const session = openTwo(['R']), view = openTwo();
      session.setQuantity(ID, 'Q', 'Part:Net', 2);
      session.deleteQuantity(ID, 'Q', 'Part:Net');
      view.setQuantity(ID, PART, 'Net', 7);
      view.applyMutations(session.getMutations());
      return view;
    }, { shown: { Q: { Gross: 9 }, [PART]: { Gross: 9 } }, rows: { 'Q:Part:Net': null } }],
    ['a set has such a name only for a moment', () => {
      const names = ['Q', 'R'], view = openTwo(names);
      names[1] = PART;
      view.setQuantity(ID, PART, 'Net', 7);
      names[1] = 'R';
      view.setQuantity(ID, 'Q', 'Own', 5);
      view.deleteQuantitySet(ID, 'Q');
      view.setQuantity(ID, 'Q', 'Own', 6);
      names[1] = PART;
      return view;
    }, { shown: { [PART]: { Gross: 9, Net: 7 } }, rows: { 'Q:Gross': null, 'Q:Own': 6, 'Q:Part:Net': 7 } }],
    ['the row of such a name is gone, but an undo can bring it back', () => {
      const view = openTwo(['Q', 'R']);
      view.setQuantity(ID, 'R', 'Part:Net', 7);
      const { before } = view.deleteQuantitySet(ID, 'R').setOverlay!;
      view.removeQuantityMutation(ID, 'R', 'Part:Net');
      view.deleteQuantitySet(ID, 'Q');
      view.setQuantity(ID, 'Q', 'Own', 6);
      view.restoreSetOverlay(before);
      return view;
    }, { shown: { R: { Gross: 9, 'Part:Net': 7 } }, rows: { 'Q:Gross': null, 'Q:Own': 6, 'R:Part:Net': 7 } }],
  ])('%s', (_, run, expected) => {
    expect(state(run())).toEqual(expected);
  });

  it('another element without such a name is not affected', () => {
    const view = openTwo(['Q']);
    view.setQuantity(ID, PART, 'Net', 7);
    view.setQuantity(ID + 1, 'Q', 'Own', 5);
    expect(view.deleteQuantity(ID + 1, 'Q', 'Own')?.type).toBe('DELETE_QUANTITY');
    expect(view.getQuantityMutation(ID + 1, 'Q', 'Own')).toBeUndefined();
  });
});
