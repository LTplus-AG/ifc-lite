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

const detailed = (v: MutablePropertyView, setName: string) =>
  v.getQuantitiesForEntity(WALL).find((set) => set.name === setName)?.quantities.map((q) => ({ ...q })) ?? [];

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
    v.setQuantity(WALL, 'Qto_Own', 'Length', 5, QuantityType.Length);
    v.setQuantity(WALL, 'Qto_Own', 'Added', 1, QuantityType.Area, 'm²');
    const shown = detailed(v, 'Qto_Own');
    expect(shown).toEqual([
      expect.objectContaining({ name: 'Length', value: 5, type: QuantityType.Length }),
      expect.objectContaining({ name: 'Added', value: 1, type: QuantityType.Area }),
    ]);
    expect(shown[1]).toMatchObject({ unit: 'm²' });
    const mutation = v.deleteQuantity(WALL, 'Qto_Own', 'Added');
    expect(v.getMutations().at(-1)?.id).toBe(mutation?.id);
    const removed = detailed(v, 'Qto_Own');
    expect(removed).toEqual([shown[0]]);

    for (let round = 0; round < 2; round += 1) {
      v.restoreSetOverlay(mutation!.setOverlay!.before);
      // Type, unit and the edited sibling come back as they were, not only the names and values.
      expect(detailed(v, 'Qto_Own')).toEqual(shown);
      v.restoreSetOverlay(mutation!.setOverlay!.after);
      expect(detailed(v, 'Qto_Own')).toEqual(removed);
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

  it('answers null for a quantity whose set and member names join to the key of another added quantity', () => {
    const v = new MutablePropertyView(null, 'm');
    v.setQuantityExtractor((id) => id === WALL
      ? [
        { name: 'Q', quantities: [{ name: 'Length', type: QuantityType.Length, value: 4 }] },
        { name: 'Q:A', quantities: [{ name: 'Length', type: QuantityType.Length, value: 4 }] },
      ]
      : []);
    v.setQuantity(WALL, 'Q:A', 'B', 1, QuantityType.Length);
    const before = v.getMutations().length;

    expect(v.deleteQuantity(WALL, 'Q', 'A:B')).toBeNull();
    expect(v.getMutations()).toHaveLength(before);
    expect(members(v, 'Q:A')).toEqual(['Length=4', 'B=1']);

    expect(v.deleteQuantity(WALL, 'Q:A', 'B')?.type).toBe('DELETE_QUANTITY');
    expect(members(v, 'Q:A')).toEqual(['Length=4']);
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

  it('answers null for an original quantity of a deleted set, and the other original stays deleted once published', () => {
    const file = { A: 1, B: 2 };
    const v = new MutablePropertyView(null, 'm');
    v.setQuantityExtractor((id) => id === WALL
      ? [{ name: 'Qto_Own', quantities: Object.entries(file).map(([name, value]) => ({ name, type: QuantityType.Length, value })) }]
      : []);
    v.deleteQuantitySet(WALL, 'Qto_Own');
    const before = v.getMutations().length;

    expect(v.deleteQuantity(WALL, 'Qto_Own', 'A')).toBeNull();
    expect(v.getMutations()).toHaveLength(before);
    expect(members(v, 'Qto_Own')).toEqual([]);

    const { ops } = changeSetToOps(
      { id: 'c', name: 'c', createdAt: 0, mutations: v.getMutations(), applied: true },
      { globalIdOf: () => 'wall' },
    );
    // Apply the published layer to the file's set: neither A nor B may come back.
    let applied: Record<string, unknown> = { ...file };
    for (const op of ops) {
      if (op.op === 'tombstone-component') applied = {};
      if (op.op === 'set-component') applied = { ...applied, ...op.values };
    }
    expect(Object.entries(applied).filter(([, value]) => value !== null)).toEqual([]);
    expect(ops).toEqual([expect.objectContaining({ op: 'tombstone-component', componentKey: 'qset:Qto_Own' })]);
  });

  describe('after the source set was detached by GlobalId', () => {
    const SET = 'Qto_Own';
    function detachable(copies: string[]): MutablePropertyView {
      const v = new MutablePropertyView(null, 'm');
      v.setQuantityExtractor((id) => id === WALL
        ? copies.map((globalId) => ({ name: SET, globalId, quantities: [{ name: 'Length', type: QuantityType.Length, value: 4 }] }))
        : []);
      return v;
    }

    it('answers null for a quantity added to the only copy of the set once that copy is detached', () => {
      const v = detachable(['only']);
      v.setQuantity(WALL, SET, 'Added', 1, QuantityType.Length);
      v.deleteQuantitySet(WALL, SET, { globalId: 'only' });
      const before = v.getMutations().length;

      expect(v.deleteQuantity(WALL, SET, 'Added')).toBeNull();
      expect(v.getMutations()).toHaveLength(before);
    });

    it('answers null for a quantity of the file in the only copy once that copy is detached', () => {
      const v = detachable(['only']);
      v.deleteQuantitySet(WALL, SET, { globalId: 'only' });
      expect(v.deleteQuantity(WALL, SET, 'Length')).toBeNull();
    });

    it('still deletes an added quantity while a second set of the same name remains attached', () => {
      const v = detachable(['first', 'second']);
      v.setQuantity(WALL, SET, 'Added', 1, QuantityType.Length);
      v.deleteQuantitySet(WALL, SET, { globalId: 'first' });

      expect(v.deleteQuantity(WALL, SET, 'Added')?.type).toBe('DELETE_QUANTITY');
      expect(v.getQuantityMutation(WALL, SET, 'Added')).toBeUndefined();
    });
  });
});
