/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14826: a quantity the session added to a set of the file exists only as an
 * edit of that set. `deleteQuantity` removes it like any other quantity: the
 * set keeps its other members, nothing of it is left to save, and the deletion
 * is recorded with its set's overlay so Undo and Redo restore it.
 */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { changeSetToOps } from './change-set-to-ops.js';

const WALL = 7;

function view(): MutablePropertyView {
  const v = new MutablePropertyView(null, 'm');
  v.setQuantityExtractor((id) => id === WALL
    ? [{ name: 'Qto_Own', quantities: [{ name: 'Length', type: QuantityType.Length, value: 4 }] }]
    : []);
  return v;
}

const members = (v: MutablePropertyView, setName: string): string[] =>
  v.getQuantitiesForEntity(WALL).find((set) => set.name === setName)?.quantities.map((q) => `${q.name}=${q.value}`) ?? [];

describe('deleteQuantity of a quantity added in the session (#14826)', () => {
  it('removes a quantity added to a set of the file and keeps the rest of the set', () => {
    const v = view();
    v.setQuantity(WALL, 'Qto_Own', 'Added', 1, QuantityType.Length);
    expect(members(v, 'Qto_Own')).toEqual(['Length=4', 'Added=1']);

    const mutation = v.deleteQuantity(WALL, 'Qto_Own', 'Added');

    expect(mutation?.type).toBe('DELETE_QUANTITY');
    expect(members(v, 'Qto_Own')).toEqual(['Length=4']);
    expect(v.getQuantityMutation(WALL, 'Qto_Own', 'Added')).toBeUndefined();
    expect(v.getQuantityMutation(WALL, 'Qto_Own', 'Length')).toBeUndefined();
    expect(v.hasChanges(WALL)).toBe(false);
  });

  it('records the deletion so that Undo brings the added quantity back and Redo removes it again', () => {
    const v = view();
    v.setQuantity(WALL, 'Qto_Own', 'Added', 1, QuantityType.Length);
    const mutation = v.deleteQuantity(WALL, 'Qto_Own', 'Added');
    expect(v.getMutations().at(-1)?.id).toBe(mutation?.id);

    for (let round = 0; round < 2; round += 1) {
      v.restoreSetOverlay(mutation!.setOverlay!.before);
      expect(members(v, 'Qto_Own')).toEqual(['Length=4', 'Added=1']);
      v.restoreSetOverlay(mutation!.setOverlay!.after);
      expect(members(v, 'Qto_Own')).toEqual(['Length=4']);
    }
  });

  it('removes a quantity added to a set made in the session', () => {
    const v = view();
    v.createQuantitySet(WALL, 'Qto_New', [{ name: 'Volume', value: 2, quantityType: QuantityType.Volume }]);
    v.setQuantity(WALL, 'Qto_New', 'Added', 1, QuantityType.Length);
    expect(members(v, 'Qto_New')).toEqual(['Volume=2', 'Added=1']);

    expect(v.deleteQuantity(WALL, 'Qto_New', 'Added')?.type).toBe('DELETE_QUANTITY');
    expect(members(v, 'Qto_New')).toEqual(['Volume=2']);
    expect(v.getQuantityMutation(WALL, 'Qto_New', 'Added')).toBeUndefined();
  });

  it('still answers null for a quantity that does not exist', () => {
    const v = view();
    expect(v.deleteQuantity(WALL, 'Qto_Own', 'Missing')).toBeNull();
    expect(v.getMutations()).toEqual([]);
  });

  it('answers null for a quantity added to a set that was deleted since, and the set stays deleted', () => {
    const v = view();
    v.setQuantity(WALL, 'Qto_Own', 'Added', 1, QuantityType.Length);
    v.deleteQuantitySet(WALL, 'Qto_Own');

    expect(v.deleteQuantity(WALL, 'Qto_Own', 'Added')).toBeNull();

    const { ops } = changeSetToOps(
      { id: 'c', name: 'c', createdAt: 0, mutations: v.getMutations(), applied: true },
      { globalIdOf: () => 'wall' },
    );
    expect(ops).toEqual([expect.objectContaining({ op: 'tombstone-component', componentKey: 'qset:Qto_Own' })]);
  });
});
