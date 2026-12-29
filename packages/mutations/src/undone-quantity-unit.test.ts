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

function open(quantity?: Quantity) {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => [{ name: SET, quantities: quantity ? [quantity] : [] }]);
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

  it('is still there after two edits of the kind, of which the second is undone', () => {
    const { set, replay, read, row } = open(source);
    set(31, QuantityType.Area);
    const second = set(32, QuantityType.Area);
    replay(second, 'undo');
    expect(read()).toEqual({ name: 'Length', type: QuantityType.Area, value: 31, unit: undefined });
    expect(row()?.unitRemoved).toBe(false);
    set(30);
    expect(read()).toEqual({ ...source, unit: undefined });
  });

  it('is back after undoing and redoing the edit that gives the quantity its kind again', () => {
    const { set, replay, read } = open(source);
    set(7, QuantityType.Area);
    const other = read(), second = set(8);
    replay(second, 'undo');
    expect(read()).toEqual(other);
    replay(second, 'redo');
    expect(read()).toEqual({ ...source, value: 8, unit: undefined });
  });

  it.each([undefined, 'cm', null])('is back in a set created over the one of the file (edit names %s)', unit => {
    const { view, set, replay, read } = open(source);
    view.createQuantitySet(1, SET, [{ name: 'Length', value: 6, quantityType: QuantityType.Length }]);
    const created = read();
    expect(created).toEqual({ ...source, value: 6, unit: undefined });
    replay(set(7, QuantityType.Length, unit), 'undo');
    expect(read()).toEqual(created);
  });

  it('is there after a journal was applied before the file was connected', () => {
    const late = new MutablePropertyView(null, 'm');
    late.applyMutations(JSON.parse(JSON.stringify([open(source).set(31)])));
    late.setQuantityExtractor(() => [{ name: SET, quantities: [source] }]);
    expect(late.getQuantitiesForEntity(1)[0].quantities[0]).toMatchObject({ ...source, value: 31 });
  });
});

describe('a record in the unit of the file, replayed on another file', () => {
  const OTHERS: [string, Quantity | undefined][] = [
    ['does not have the quantity', undefined],
    ['states no unit there', { name: 'Length', type: QuantityType.Length, value: 5 }],
    ['states centimetres there', { name: 'Length', type: QuantityType.Length, value: 5, explicitUnit: 'cm', explicitUnitSiScale: 1e-2 }],
  ];
  const MILLIMETRES: (typeof OTHERS)[number] = ['states millimetres there', NAMED];
  const DIRECTIONS = ['undo', 'redo'] as const;
  const record = (source: Quantity, direction: 'undo' | 'redo') => {
    const { view, set, replay } = open(source), edit = set(3, QuantityType.Length, 'cm');
    if (direction === 'undo') return edit;
    replay(edit, 'undo', false);
    return view.getMutations().at(-1)!;
  };

  it.each(OTHERS)('names the recorded unit if that file %s', (_, quantity) => {
    for (const direction of DIRECTIONS) {
      const { replay, read } = open(quantity);
      replay(record(NAMED, direction), direction);
      expect(read()).toEqual({ name: 'Length', type: QuantityType.Length, value: 30, unit: 'mm' });
    }
    const { view, read } = open(quantity);
    view.applyMutations([open(NAMED).set(31)]);
    expect(read()).toEqual({ name: 'Length', type: QuantityType.Length, value: 31, unit: 'mm' });
  });

  it.each([...OTHERS, MILLIMETRES])('refuses a unit without a symbol and writes nothing if that file %s', (_, quantity) => {
    for (const direction of DIRECTIONS) {
      const { view, replay, row } = open(quantity);
      expect(() => replay(record(UNREADABLE, direction), direction, false)).toThrow('Cannot restore the unit of quantity "Qto_Own.Length" on #1');
      expect(row()).toBeUndefined();
      expect(view.getMutations()).toEqual([]);
    }
  });

  it('does not take a unit the other kind left unused from a file that states one for that kind', () => {
    const { replay, read } = open({ name: 'Length', type: QuantityType.Area, value: 5, explicitUnit: 'cm²', explicitUnitSiScale: 1e-4 });
    replay(open(NAMED).set(7, QuantityType.Area), 'redo');
    expect(read()).toEqual({ name: 'Length', type: QuantityType.Area, value: 7, unit: undefined });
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

it('a target that only has setQuantity gets the symbol for the kind it belongs to, and no unit for another kind', () => {
  const { view, set, read } = open(NAMED), host = { setQuantity: view.setQuantity.bind(view) };
  const first = set(7, QuantityType.Area), other = read(), second = set(8);
  const shown = { type: QuantityType.Length, explicitUnit: 'mm', explicitUnitSiScale: 1e-3 };
  replayQuantityMutation(host, second, 'undo', true);
  expect(read()).toEqual(other);
  replayQuantityMutation(host, first, 'undo', true);
  expect(read()).toMatchObject({ ...shown, value: 30 });
  replayQuantityMutation(host, first, 'redo', true);
  expect(read()).toEqual(other);
  replayQuantityMutation(host, second, 'redo', true);
  expect(read()).toMatchObject({ ...shown, value: 8 });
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

describe('the exported journal after an undo that gives the unit of the file back (#14640)', () => {
  const imported = (view: MutablePropertyView) => {
    const fresh = open(NAMED);
    fresh.view.importMutations(view.exportMutations());
    return fresh.read();
  };

  it('leaves out an edit that changed only the unit, undone without naming it', () => {
    const { view, set, read } = open(NAMED);
    set(30, QuantityType.Length, 'cm');
    expect(imported(view).unit).toBe('cm');
    view.setQuantityInFileUnit(1, SET, 'Length', 30, QuantityType.Length, { symbol: 'mm' }, true);
    expect(read()).toEqual({ ...NAMED, unit: undefined });
    expect(view.getMutations().map(row => row.undone)).toEqual([true]);
    expect(imported(view)).toEqual(read());
  });

  it('has an earlier edit in the unit of the file again when a later one is undone', () => {
    const { view, set, replay, read } = open(NAMED);
    const first = set(31), second = set(40, QuantityType.Length, 'cm');
    replay(first, 'undo');
    replay(second, 'redo');
    expect(imported(view)).toEqual(read());
    replay(second, 'undo'); // Its record says 31 in the unit of the file, which is the first edit.
    expect(read()).toMatchObject({ value: 31, explicitUnit: 'mm' });
    expect(imported(view)).toEqual(read());
  });
});
