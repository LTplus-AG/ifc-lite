/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14755: an edit recorded a unit the file states as "no unit", so undoing the edit removed that unit. */
import { describe, expect, it } from 'vitest';
import { QuantityType, type Quantity } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation } from './types.js';

const SET = 'Qto_Own';
const NAMED: Quantity = { name: 'Length', type: QuantityType.Length, value: 30, explicitUnit: 'mm', explicitUnitSiScale: 1e-3 };
const UNREADABLE: Quantity = { name: 'Length', type: QuantityType.Length, value: 30, explicitUnitUnresolved: true };

function open(quantity: Quantity) {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => [{ name: SET, quantities: [quantity] }]);
  return {
    view,
    set: (value: number, type = QuantityType.Length, unit?: string | null) => view.setQuantity(1, SET, 'Length', value, type, unit),
    replay: (mutation: Mutation, direction: 'undo' | 'redo', skipHistory = true) =>
      replayQuantityMutation(view, JSON.parse(JSON.stringify(mutation)), direction, skipHistory),
    read: () => view.getQuantitiesForEntity(1)[0].quantities[0],
    row: () => view.getQuantityMutation(1, SET, 'Length'),
  };
}

describe.each([['with a symbol', NAMED], ['that cannot be read', UNREADABLE]])('a unit of the file %s', (_, source) => {
  it.each([
    ['the value', QuantityType.Length, undefined],
    ['the unit', QuantityType.Length, 'cm'],
    ['the unit away', QuantityType.Length, null],
    ['the kind', QuantityType.Area, undefined],
  ] as const)('is back after undoing an edit of %s, and each redo repeats the edit', (_name, type, unit) => {
    const { set, replay, read, row } = open(source);
    const edit = set(31, type, unit);
    const edited = read(), editedRow = row();
    for (let round = 0; round < 2; round++) {
      replay(edit, 'undo');
      expect(read()).toEqual({ ...source, unit: undefined });
      expect(row()).toMatchObject({ value: 30, unitRemoved: false });
      replay(edit, 'redo');
      expect(read()).toEqual(edited);
      expect(row()).toEqual(editedRow);
    }
  });

  it('is back after undoing two edits one by one', () => {
    const { set, replay, read } = open(source);
    const first = set(31), second = set(32, QuantityType.Length, 'cm');
    replay(second, 'undo');
    expect(read()).toEqual({ ...source, value: 31, unit: undefined });
    replay(first, 'undo');
    expect(read()).toEqual({ ...source, unit: undefined });
  });
});

describe.each([['with a symbol', NAMED], ['that cannot be read', UNREADABLE]])('a recorded undo to a unit of the file %s', (_, source) => {
  it.each([['named another unit', 'cm'], ['removed the unit', null]] as const)('of an edit that %s keeps its own old values', (_name, unit) => {
    const { view, set, replay, read } = open(source);
    const edit = set(3, QuantityType.Length, unit), edited = read();
    replay(edit, 'undo', false);
    expect(read()).toEqual({ ...source, unit: undefined });
    const recorded = view.getMutations().at(-1)!;
    expect(recorded).toMatchObject({ oldValue: 3, oldUnit: unit, newValue: 30, unitFromFile: true });
    expect(recorded.unit).toBe(source.explicitUnit);

    // The journal alone gives the same quantity to a view that starts from the file.
    const imported = open(source);
    imported.view.applyMutations(JSON.parse(JSON.stringify(view.getMutations())));
    expect(imported.read()).toEqual({ ...source, unit: undefined });

    replay(recorded, 'undo');
    expect(read()).toEqual(edited);
    replay(recorded, 'redo');
    expect(read()).toEqual({ ...source, unit: undefined });
  });
});

it('a target that cannot ask for the unit of the file gets its symbol, and is refused a unit without one', () => {
  for (const [source, unit] of [[NAMED, 'mm'], [UNREADABLE, undefined]] as const) {
    const edit = open(source).set(3, QuantityType.Length, 'cm'), calls: unknown[][] = [];
    const undo = () => replayQuantityMutation({ setQuantity: (...args: unknown[]) => calls.push(args) }, edit, 'undo', true);
    if (unit) undo(); else expect(undo).toThrow('Cannot restore the unit of quantity "Qto_Own.Length" on #1');
    expect(calls).toEqual(unit ? [[1, SET, 'Length', 30, QuantityType.Length, unit, true]] : []);
  }
});

it('undo still restores a unit an edit named or removed, and leaves a quantity without a unit without one', () => {
  const { set, replay, read, row } = open(NAMED);
  set(3, QuantityType.Length, 'cm');
  const second = set(4);
  replay(second, 'undo');
  expect(read()).toEqual({ name: 'Length', type: QuantityType.Length, value: 3, unit: 'cm' });
  set(5, QuantityType.Length, null);
  const last = set(6, QuantityType.Length, 'mm');
  replay(last, 'undo');
  expect(read()).toEqual({ name: 'Length', type: QuantityType.Length, value: 5, unit: undefined });
  expect(row()?.unitRemoved).toBe(true);

  const bare = open({ name: 'Length', type: QuantityType.Length, value: 30 });
  const edit = bare.set(31);
  expect(edit).toMatchObject({ oldUnit: null });
  expect(edit.oldUnitFromFile).toBeUndefined();
  bare.replay(edit, 'undo');
  expect(bare.read()).toEqual({ name: 'Length', type: QuantityType.Length, value: 30, unit: undefined });
});
