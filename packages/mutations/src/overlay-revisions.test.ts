/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14770: the shape revision tells an export whether an edit can have changed what the model draws. */

import { describe, expect, it } from 'vitest';
import { MutablePropertyView, recordSessionMutation } from './index.js';

/** Entity 1 is an element with a GlobalId; entity 900 is a record without one. */
function overlay(): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(900);
  view.setAttributeExtractor((id, name) => id === 1 && name === 'GlobalId' ? '0111111111111111111111' : null);
  return view;
}
type Edit = (view: MutablePropertyView) => unknown;
const SHAPELESS: Record<string, Edit> = {
  'property written': (view) => view.setProperty(1, 'Pset', 'A', 1),
  'property deleted': (view) => view.deleteProperty(1, 'Pset_Before', 'A'),
  'property undone': (view) => view.deleteProperty(1, 'Pset_Before', 'A', true),
  'property set created': (view) => view.createPropertySet(1, 'Pset_New', [{ name: 'A', value: 1 }]),
  'property set deleted': (view) => view.deletePropertySet(1, 'Pset_Before'),
  'quantity written': (view) => view.setQuantity(1, 'Qto', 'Length', 2),
  'quantity set created': (view) => view.createQuantitySet(1, 'Qto_New', []),
  'quantity set deleted': (view) => view.deleteQuantitySet(1, 'Qto_Before'),
  'quantity removed': (view) => view.removeQuantityMutation(1, 'Qto_Before', 'Length'),
  'name written': (view) => view.setAttribute(1, 'Name', 'New'),
  'name removed': (view) => view.removeAttributeMutation(1, 'Name'),
  'name written by position': (view) => view.setPositionalAttribute(1, 2, 'New'),
  'description removed by position': (view) => view.removePositionalMutation(1, 3),
  'session history': (view) => recordSessionMutation(view, 1, 'room layout'),
  'transaction that only reads a created record': (view) => view.runAtomic((draft) => { draft.getNewEntity(901)!.attributes.slice(); draft.setQuantity(1, 'Qto', 'Length', 2); }),
  'transaction of names': (view) => view.runAtomic((draft) => { draft.setAttribute(1, 'Name', 'New'); draft.setPositionalAttribute(1, 2, 'New'); draft.getPositionalMutationsForEntity(1)!.set(3, 'New'); }),
  'transaction of properties': (view) => view.runAtomic((draft) => { draft.setProperty(1, 'Pset', 'A', 1); draft.setProperty(1, 'Pset', 'B', 1); }),
};
const SHAPES: Record<string, Edit> = {
  'entity created': (view) => view.createEntity('IfcWall', []),
  'entity deleted': (view) => view.deleteEntity(1),
  'deletion undone': (view) => view.restoreFromTombstone(2),
  'type changed': (view) => view.setEntityType(1, 'IfcColumn'),
  'type change undone': (view) => view.removeTypeMutation(3),
  'other attribute': (view) => view.setAttribute(1, 'PredefinedType', 'SOLIDWALL'),
  'other position': (view) => view.setPositionalAttribute(1, 6, null),
  'other position undone': (view) => view.removePositionalMutation(1, 5),
  'third value of a record without a GlobalId': (view) => view.setPositionalAttribute(900, 2, 5),
  'alias': (view) => view.setEntityAlias(4, 1),
  'edits cleared': (view) => view.clear(),
  // A caller can write into a draft's records; no writer reports that.
  'transaction that moves a created point': (view) => view.runAtomic((draft) => { draft.getNewEntity(901)!.attributes[0] = [10, 0, 0]; }),
  'transaction that moves a created point inside its array': (view) => view.runAtomic((draft) => { (draft.getNewEntity(901)!.attributes[0] as number[])[0] = 10; }),
  'transaction with a property and a moved point': (view) => view.runAtomic((draft) => {
    draft.setProperty(1, 'Pset', 'A', 1); draft.getNewEntity(901)!.attributes[0] = [10, 0, 0]; }),
  'transaction that writes a position directly': (view) => view.runAtomic((draft) => { draft.getPositionalMutationsForEntity(1)!.set(6, null); }),
  'transaction with one deletion': (view) => view.runAtomic((draft) => { draft.setProperty(1, 'Pset', 'A', 1); draft.deleteEntity(1); }),
};
/** What the edits above take back or change. */
function prepared(): MutablePropertyView {
  const view = overlay();
  view.setProperty(1, 'Pset_Before', 'A', 1);
  view.setQuantity(1, 'Qto_Before', 'Length', 1);
  view.setAttribute(1, 'Name', 'Before');
  view.setPositionalAttribute(1, 3, 'Before');
  view.setPositionalAttribute(1, 5, null);
  view.deleteEntity(2);
  view.setEntityType(3, 'IfcSlab');
  expect(view.createEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId).toBe(901);
  return view;
}

describe('the shape revision (#14770)', () => {
  for (const [what, edit] of Object.entries(SHAPELESS)) {
    it(`stays when nothing drawn can change: ${what}`, () => {
      const view = prepared(), shapes = view.getShapeRevision(), all = view.getMutationRevision();
      edit(view);
      expect(view.getMutationRevision()).toBeGreaterThan(all);
      expect(view.getShapeRevision()).toBe(shapes);
    });
  }
  for (const [what, edit] of Object.entries(SHAPES)) {
    it(`rises when a shape can change: ${what}`, () => {
      const view = prepared(), shapes = view.getShapeRevision();
      edit(view);
      expect(view.getShapeRevision()).toBeGreaterThan(shapes);
    });
  }
  it('is not turned back by a copy or a transaction that is given up', () => {
    const view = prepared(), shapes = view.getShapeRevision();
    expect(view.snapshotForInspection().getShapeRevision()).toBe(shapes);
    expect(() => view.runAtomic((draft) => { draft.deleteEntity(1); throw new Error('given up'); })).toThrow('given up');
    expect(view.getShapeRevision()).toBe(shapes);
  });
});
