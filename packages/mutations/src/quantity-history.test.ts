/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, expectTypeOf, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation, QuantityMutation } from './types.js';

// The invariant is a source-backed length quantity with an explicit unit.
// Replay must distinguish omitted metadata from an intentional unit removal.
function sourceView() {
  const view = new MutablePropertyView(null, 'model');
  view.setQuantityExtractor(() => [{ name: 'Qto_Source', quantities: [
    { name: 'Length', type: QuantityType.Length, value: 12, unit: 'METRE' },
  ] }]);
  return view;
}

it('#6232 omitted setter unit retains source inheritance while null explicitly clears it', () => {
  const view = sourceView();
  const valueOnly = view.setQuantity(7, 'Qto_Source', 'Length', 13, QuantityType.Length);
  expect(view.getQuantitiesForEntity(7)[0].quantities[0]).toMatchObject({ value: 13, unit: 'METRE' });
  expect(valueOnly.unitRemoved).toBe(false);
  const edit = view.setQuantity(7, 'Qto_Source', 'Length', 14, QuantityType.Volume, null);
  expect(edit.oldQuantityType).toBe(QuantityType.Length);
  expect(edit.oldUnit).toBe('METRE');
  expect(view.getQuantitiesForEntity(7)[0].quantities[0].unit).toBeUndefined();
  const later = view.setQuantity(7, 'Qto_Source', 'Length', 15, QuantityType.Volume);
  expect(later.unitRemoved).toBe(true);
  expect(view.getQuantitiesForEntity(7)[0].quantities[0].unit).toBeUndefined();
  expectTypeOf<QuantityMutation['unit']>().toEqualTypeOf<string | undefined>();
});

it('#6232 serialized journal replay preserves explicit unit clearing and typed Undo/Redo', () => {
  const source = sourceView();
  const mutation = source.setQuantity(7, 'Qto_Source', 'Length', 7, QuantityType.Volume, null);
  const journal: Mutation[] = JSON.parse(JSON.stringify([mutation]));
  const target = sourceView();
  target.applyMutations(journal);
  const read = () => target.getQuantitiesForEntity(7)[0].quantities[0];
  expect(read()).toEqual({ name: 'Length', type: QuantityType.Volume, value: 7, unit: undefined });
  replayQuantityMutation(target, journal[0], 'undo', true);
  expect(read()).toEqual({ name: 'Length', type: QuantityType.Length, value: 12, unit: 'METRE' });
  replayQuantityMutation(target, journal[0], 'redo', true);
  expect(read()).toEqual({ name: 'Length', type: QuantityType.Volume, value: 7, unit: undefined });
});


it('#6232 omitted setter unit preserves an authored quantity unit', () => {
  const view = new MutablePropertyView(null, 'model');
  view.createQuantitySet(7, 'Qto_Authored', [{ name: 'Area', value: 12, quantityType: QuantityType.Area, unit: 'm2' }]);
  const edit = view.setQuantity(7, 'Qto_Authored', 'Area', 14, QuantityType.Area);
  expect(view.getQuantitiesForEntity(7)[0].quantities[0]).toEqual({ name: 'Area', value: 14, type: QuantityType.Area, unit: 'm2' });
  expect(edit.unit).toBe('m2');
  expect(edit.unitRemoved).toBe(false);
});

it('#6232 forward replay remains compatible with a write-only quantity target', () => {
  const source = sourceView(), target = sourceView();
  const mutation = source.setQuantity(7, 'Qto_Source', 'Length', 7, QuantityType.Volume, null);
  const writeOnly = { setQuantity: target.setQuantity.bind(target) };
  replayQuantityMutation(writeOnly, mutation);
  expect(target.getQuantitiesForEntity(7)[0].quantities[0]).toEqual({ name: 'Length', type: QuantityType.Volume, value: 7, unit: undefined });
  delete mutation.quantityType;
  replayQuantityMutation(writeOnly, mutation);
  expect(target.getQuantitiesForEntity(7)[0].quantities[0].type).toBe(QuantityType.Count);
});

describe('undo of a quantity that was not there before (#14666)', () => {
  const read = (view: MutablePropertyView) => view.getQuantitiesForEntity(7).map(set => [set.name, set.quantities.map(q => [q.name, q.value])]);

  it.each([
    ['of the file, after its deletion', 'Qto_Source', 'Length', (view: MutablePropertyView) => { view.deleteQuantity(7, 'Qto_Source', 'Length'); }],
    ['of an added set, after its deletion', 'Qto_New', 'A', (view: MutablePropertyView) => {
      view.createQuantitySet(7, 'Qto_New', ['A', 'B'].map(name => ({ name, value: 1, quantityType: QuantityType.Length })));
      view.deleteQuantity(7, 'Qto_New', 'A');
    }],
    ['added to a set of the file', 'Qto_Source', 'More', () => {}],
    ['in a new set', 'Qto_New', 'A', () => {}],
  ])('removes it again: %s', (_case, set, name, prepare) => {
    const view = sourceView();
    prepare(view);
    const before = read(view), rows = view.getQuantityMutation(7, set, name);
    const edit = view.setQuantity(7, set, name, 5, QuantityType.Length);
    const after = read(view);
    expect(edit).toMatchObject({ type: 'CREATE_QUANTITY', oldValue: null });
    replayQuantityMutation(view, edit, 'undo', true);
    expect(read(view)).toEqual(before);
    expect(view.getQuantityMutation(7, set, name)).toEqual(rows);
    replayQuantityMutation(view, edit, 'redo', true);
    expect(read(view)).toEqual(after);
  });

  it.each([true, false])('undoes a quantity written without a reader without deleting the file member or leaving it in export (skipHistory=%s)', skipHistory => {
    const view = new MutablePropertyView(null, 'model');
    const edit = view.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    const base = () => [{ name: 'Qto_Source', quantities: [{ name: 'Length', type: QuantityType.Length, value: 12 }] }];
    view.setQuantityExtractor(base);
    replayQuantityMutation(view, edit, 'undo', skipHistory);
    expect(read(view)).toEqual([['Qto_Source', [['Length', 12]]]]);
    expect(view.getQuantityMutation(7, 'Qto_Source', 'Length')).toBeUndefined();
    const exported = view.exportMutations();
    expect(JSON.parse(exported).mutations).toEqual([]);
    const fresh = new MutablePropertyView(null, 'model');
    fresh.setQuantityExtractor(base);
    fresh.importMutations(exported);
    expect(read(fresh)).toEqual([['Qto_Source', [['Length', 12]]]]);
  });

  it('marks a quantity as deleted again when the deletion was imported without a reader', () => {
    const session = sourceView(), view = new MutablePropertyView(null, 'model');
    session.deleteQuantity(7, 'Qto_Source', 'Length');
    session.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    view.importMutations(session.exportMutations());
    const edit = view.getMutations().at(-1)!;
    expect(edit).toMatchObject({ type: 'CREATE_QUANTITY', oldDeleted: true, newValue: 5 });
    replayQuantityMutation(view, edit, 'undo', true);
    expect(view.getQuantityMutation(7, 'Qto_Source', 'Length')).toEqual({ operation: 'DELETE' });
    view.setQuantityExtractor(() => [{ name: 'Qto_Source', quantities: [{ name: 'Length', type: QuantityType.Length, value: 12 }] }]);
    expect(view.getQuantitiesForEntity(7).flatMap(set => set.quantities)).toEqual([]);
    replayQuantityMutation(view, edit, 'redo', true);
    expect(read(view)).toEqual([['Qto_Source', [['Length', 5]]]]);
  });

  it('undoes the record of an earlier version, which called it an update', () => {
    const view = sourceView();
    view.deleteQuantity(7, 'Qto_Source', 'Length');
    const before = read(view), edit = view.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    replayQuantityMutation(view, { ...edit, type: 'UPDATE_QUANTITY', oldDeleted: undefined }, 'undo', true);
    expect(read(view)).toEqual(before);

    // Also keeps the deletion marker when undone before a reader connects.
    const late = new MutablePropertyView(null, 'model');
    const lateEdit = late.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    replayQuantityMutation(late, { ...lateEdit, type: 'UPDATE_QUANTITY', oldValue: null, oldUnit: null, oldDeleted: undefined }, 'undo', true);
    expect(late.getQuantityMutation(7, 'Qto_Source', 'Length')).toEqual({ operation: 'DELETE' });
    late.setQuantityExtractor(() => [{ name: 'Qto_Source', quantities: [{ name: 'Length', type: QuantityType.Length, value: 12 }] }]);
    expect(late.getQuantitiesForEntity(7).flatMap(set => set.quantities)).toEqual([]);
  });

  it('omits an undone rewrite of a deleted quantity from export when target lacks that member (skipHistory=false)', () => {
    const session = sourceView();
    session.deleteQuantity(7, 'Qto_Source', 'Length');
    session.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    const otherFile = () => [{ name: 'Qto_Source', quantities: [{ name: 'Other', type: QuantityType.Length, value: 2 }] }];
    const target = new MutablePropertyView(null, 'model');
    target.setQuantityExtractor(otherFile);
    target.importMutations(session.exportMutations());
    const edit = target.getMutations().at(-1)!;
    expect(edit).toMatchObject({ type: 'CREATE_QUANTITY', oldDeleted: true, newValue: 5 });
    replayQuantityMutation(target, edit, 'undo');
    expect(read(target)).toEqual([['Qto_Source', [['Other', 2]]]]);
    const exported = target.exportMutations();
    expect(JSON.parse(exported).mutations.some((row: { type: string }) => row.type === 'CREATE_QUANTITY')).toBe(false);
    const fresh = new MutablePropertyView(null, 'model');
    fresh.setQuantityExtractor(otherFile);
    fresh.importMutations(exported);
    expect(read(fresh)).toEqual([['Qto_Source', [['Other', 2]]]]);
  });

  it('keeps a redone rewritten quantity in export after default-history undo', () => {
    const view = sourceView();
    view.deleteQuantity(7, 'Qto_Source', 'Length');
    const edit = view.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    replayQuantityMutation(view, edit, 'undo');
    expect(view.getQuantitiesForEntity(7).flatMap(set => set.quantities)).toEqual([]);
    replayQuantityMutation(view, edit, 'redo', true);
    expect(read(view)).toEqual([['Qto_Source', [['Length', 5]]]]);
    const fresh = sourceView();
    fresh.importMutations(view.exportMutations());
    expect(read(fresh)).toEqual([['Qto_Source', [['Length', 5]]]]);
  });

  it('keeps the deletion in export when default-history undoes an external record the view does not hold', () => {
    const origin = sourceView();
    origin.deleteQuantity(7, 'Qto_Source', 'Length');
    const external = origin.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    const other = sourceView();
    replayQuantityMutation(other, external, 'undo');
    expect(other.getQuantitiesForEntity(7).flatMap(set => set.quantities)).toEqual([]);
    const fresh = sourceView();
    fresh.importMutations(other.exportMutations());
    expect(fresh.getQuantitiesForEntity(7).flatMap(set => set.quantities)).toEqual([]);
  });
});

describe('undo/redo of omitted ($) quantity edits (#16209)', () => {
  const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

  function missingSourceView(unit?: string) {
    const view = new MutablePropertyView(null, 'model');
    view.setQuantityExtractor(() => {
      const q = { name: 'Length', type: QuantityType.Length, value: 0, ...(unit ? { unit, explicitUnit: unit } : {}) };
      Object.defineProperty(q, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
      return [{ name: 'Qto_Source', quantities: [q] }];
    });
    return view;
  }

  it.each([undefined, 'mm'])('restores omitted ($) state on undo of "$" -> "0." and restores explicit "0." on redo (unit=%s)', (unit) => {
    const view = missingSourceView(unit);
    const first = view.setQuantity(7, 'Qto_Source', 'Length', 0, QuantityType.Length);
    expect(first).toMatchObject({ type: 'UPDATE_QUANTITY', oldValue: null, oldFromFile: true, newValue: 0 });
    expect(Reflect.get(view.getQuantitiesForEntity(7)[0].quantities[0], MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();
    expect(view.getEffectiveChanges(7)).toMatchObject([
      { entityId: 7, kind: 'quantity', setName: 'Qto_Source', name: 'Length', newValue: '0' },
    ]);

    const second = view.setQuantity(7, 'Qto_Source', 'Length', 5, QuantityType.Length);
    expect(second).toMatchObject({ type: 'UPDATE_QUANTITY', oldValue: 0, newValue: 5 });
    expect(second.oldFromFile).toBeUndefined();

    // Undoing 0 -> 5 restores measured 0 (not $).
    replayQuantityMutation(view, JSON.parse(JSON.stringify(second)), 'undo', true);
    expect(view.getQuantitiesForEntity(7)[0].quantities[0].value).toBe(0);
    expect(Reflect.get(view.getQuantitiesForEntity(7)[0].quantities[0], MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();

    // Undoing $ -> 0 restores missing ($) state (and clears pending changes).
    replayQuantityMutation(view, JSON.parse(JSON.stringify(first)), 'undo', true);
    const restored = view.getQuantitiesForEntity(7)[0].quantities[0];
    expect(Reflect.get(restored, MISSING_MEASUREMENT_SYMBOL)).toBe(true);
    expect(restored.unit).toBe(unit);
    expect(view.getEffectiveChanges(7)).toEqual([]);
    expect(JSON.parse(view.exportMutations()).mutations).toEqual([]);

    // Redoing $ -> 0 restores measured 0 (no missing marker).
    replayQuantityMutation(view, JSON.parse(JSON.stringify(first)), 'redo', true);
    const redone = view.getQuantitiesForEntity(7)[0].quantities[0];
    expect(redone.value).toBe(0);
    expect(Reflect.get(redone, MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();
    expect(redone.unit).toBe(unit);
  });
});
