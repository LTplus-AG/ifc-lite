/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PropertyValueType, QuantityType, type PropertySet } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { deletedMembers, type DeletedMember } from './deleted-members.js';

const SET = 'Pset_WallCommon', QSET = 'Qto_Wall', { String: TEXT } = PropertyValueType;
const FIRE = { entityId: 7, componentKey: `pset:${SET}`, member: 'FireRating' };

function viewOf(inFile: Record<string, string> = {}): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  const properties = Object.entries(inFile).map(([name, value]) => ({ name, value, type: TEXT }));
  const sets: PropertySet[] = properties.length > 0 ? [{ name: SET, globalId: 'g', properties }] : [];
  view.setOnDemandExtractor(() => structuredClone(sets));
  view.setQuantityExtractor(() => []);
  return view;
}
const added = (members: DeletedMember[]) =>
  members
    .filter(({ isOnlyOurs }) => isOnlyOurs)
    .map((member) => {
      const rest: Partial<DeletedMember> = { ...member };
      delete rest.isOnlyOurs;
      return rest;
    });
const listed = (view: MutablePropertyView) => added(deletedMembers(view.getMutations()));

describe('deletedMembers (#14827)', () => {
  it('lists a property that was added, changed and deleted, but none that is still there', () => {
    const view = viewOf();
    view.setProperty(7, SET, 'FireRating', 'F90');
    view.setProperty(7, SET, 'FireRating', 'F120');
    view.setProperty(7, SET, 'Reference', 'W1');
    assert.deepEqual(listed(view), []);
    view.deleteProperty(7, SET, 'FireRating');
    assert.deepEqual(listed(view), [FIRE]);
    view.setProperty(7, SET, 'FireRating', 'F30');
    assert.deepEqual(listed(view), []);
  });

  it('lists a list value too', () => {
    const view = viewOf();
    view.setProperty(7, SET, 'Zones', ['A', 'B'], PropertyValueType.List);
    view.deleteProperty(7, SET, 'Zones');
    assert.deepEqual(listed(view), [{ ...FIRE, member: 'Zones' }]);
  });

  it('does not list a property of the file', () => {
    const view = viewOf({ FireRating: 'F30' });
    view.setProperty(7, SET, 'FireRating', 'F90');
    view.deleteProperty(7, SET, 'FireRating');
    assert.deepEqual(listed(view), []);
  });

  it('follows quantities, and members of sets that were created as a whole', () => {
    const view = viewOf();
    view.setQuantity(7, QSET, 'Length', 5, QuantityType.Length);
    view.deleteQuantity(7, QSET, 'Length');
    view.createQuantitySet(8, QSET, [{ name: 'Length', value: 5, quantityType: QuantityType.Length }]);
    view.deleteQuantity(8, QSET, 'Length');
    view.createPropertySet(9, SET, [{ name: 'FireRating', value: 'F90', type: TEXT }]);
    view.deleteProperty(9, SET, 'FireRating');
    assert.deepEqual(listed(view), [
      { entityId: 7, componentKey: `qset:${QSET}`, member: 'Length' },
      { entityId: 8, componentKey: `qset:${QSET}`, member: 'Length' },
      { ...FIRE, entityId: 9 },
    ]);
  });

  it('does not list a value that came without a record, also where it replaced or was replaced by one', () => {
    const over = viewOf();
    over.setProperty(7, SET, 'FireRating', 'F90');
    over.setProperty(7, SET, 'FireRating', 'F60', TEXT, undefined, true);
    over.deleteProperty(7, SET, 'FireRating');
    assert.deepEqual(listed(over), []);

    const changed = viewOf();
    changed.setProperty(7, SET, 'FireRating', 'F60', TEXT, undefined, true);
    changed.setProperty(7, SET, 'FireRating', 'F90');
    changed.deleteProperty(7, SET, 'FireRating');
    assert.deepEqual(listed(changed), []);

    const replaced = viewOf();
    replaced.setProperty(7, SET, 'FireRating', 'F60', TEXT, undefined, true);
    replaced.createPropertySet(7, SET, [{ name: 'FireRating', value: 'F90', type: TEXT }]);
    replaced.deleteProperty(7, SET, 'FireRating');
    assert.deepEqual(listed(replaced), []);

    const quantity = viewOf();
    quantity.setQuantity(7, QSET, 'Length', 5, QuantityType.Length);
    quantity.setQuantity(7, QSET, 'Length', 4, QuantityType.Length, undefined, true);
    quantity.deleteQuantity(7, QSET, 'Length');
    assert.deepEqual(listed(quantity), []);
  });

  it('leaves out undone records, and knows the edits of a session that was opened again', () => {
    const view = viewOf();
    view.setProperty(7, SET, 'FireRating', 'F90');
    const again = viewOf();
    again.importMutations(view.exportMutations());
    again.deleteProperty(7, SET, 'FireRating');
    assert.deepEqual(listed(again), [FIRE]);
    const rows = again.getMutations();
    assert.deepEqual(added(deletedMembers(rows.map(row => (row.type === 'DELETE_PROPERTY' ? { ...row, undone: true as const } : row)))), []);
  });

  it('lists the first name of an added property that was renamed, not the new one', () => {
    const view = viewOf();
    view.setProperty(7, SET, 'FireRating', 'F90');
    view.renameProperty([7], { psetName: SET, propName: 'FireRating' }, { psetName: SET, propName: 'Rating' });
    assert.deepEqual(listed(view), [FIRE]);
    view.deleteProperty(7, SET, 'Rating');
    assert.deepEqual(listed(view), [FIRE, { ...FIRE, member: 'Rating' }]);
  });
});
