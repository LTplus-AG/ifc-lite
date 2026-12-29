/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14755: a file may call 0.3 m a `FOOT`, and the readers show `ft` for it. A
 * record that kept only `ft` gave the value another size in another file.
 */
import { describe, expect, it } from 'vitest';
import { QuantityType, type Quantity } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation } from './types.js';

const SET = 'Qto_Own';
const length = (explicitUnit?: string, explicitUnitSiScale?: number): Quantity =>
  ({ name: 'Length', type: QuantityType.Length, value: 30, ...(explicitUnit && { explicitUnit, explicitUnitSiScale }) });
const ODD = length('ft', 0.3), FOOT = length('ft', 0.3048);

function open(quantity?: Quantity) {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => [{ name: SET, quantities: quantity ? [quantity] : [] }]);
  return {
    view,
    set: (value: number, unit?: string) => view.setQuantity(1, SET, 'Length', value, QuantityType.Length, unit),
    replay: (mutation: Mutation, direction: 'undo' | 'redo') => replayQuantityMutation(view, JSON.parse(JSON.stringify(mutation)), direction),
    read: () => view.getQuantitiesForEntity(1)[0].quantities[0],
  };
}

/** Records whose undo or redo gives a value in the unit `source` states. */
function records(source: Quantity): [string, Mutation, 'undo' | 'redo'][] {
  const second = open(source);
  second.set(31, source.explicitUnit);
  return [
    ['an edit that names no unit', open(source).set(31), 'redo'],
    ['an edit that repeats the symbol', open(source).set(31, source.explicitUnit), 'redo'],
    ['the undo of an edit that names another unit', open(source).set(3, 'cm'), 'undo'],
    ['the undo of an edit after one that repeats the symbol', second.set(3, 'cm'), 'undo'],
  ];
}

describe.each(records(ODD))('%s, in a file whose foot is 0.3 m', (_, record, direction) => {
  it('is replayed in that file', () => {
    const { replay, read } = open(ODD);
    replay(record, direction);
    expect(read()).toMatchObject({ explicitUnit: 'ft', explicitUnitSiScale: 0.3 });
  });

  it.each([
    ['does not have the quantity', undefined],
    ['states no unit there', length()],
    ['states centimetres there', length('cm', 1e-2)],
    ['states a foot of 0.3048 m there', FOOT],
  ])('is refused, and writes nothing, if another file %s', (_other, quantity) => {
    const { view, replay } = open(quantity);
    const before = view.getQuantitiesForEntity(1);
    expect(() => replay(record, direction)).toThrow('the recorded "ft" is 0.3 in SI units');
    expect(view.getQuantitiesForEntity(1)).toEqual(before);
    expect(view.getMutations()).toEqual([]);
  });
});

it.each(records(FOOT))('%s, in a file with the usual foot, is refused only where a foot is 0.3 m', (_, record, direction) => {
  expect(() => open(ODD).replay(record, direction)).toThrow('the recorded "ft" is 0.3048 in SI units');
  for (const quantity of [undefined, length(), length('ft', 0.30480000001)]) {
    const { replay, read } = open(quantity);
    replay(record, direction);
    expect(read().unit ?? read().explicitUnit).toBe('ft');
  }
});

it('takes the symbol as it is while no file is connected', () => {
  const view = new MutablePropertyView(null, 'm');
  view.applyMutations([open(ODD).set(31)]);
  view.setQuantityExtractor(() => [{ name: SET, quantities: [ODD] }]);
  expect(view.getQuantitiesForEntity(1)[0].quantities[0]).toMatchObject({ value: 31, explicitUnit: 'ft', explicitUnitSiScale: 0.3 });
});

it('replays a record of an earlier version, which has no size', () => {
  const { unitSiScale: _, ...record } = open(FOOT).set(31);
  const { replay, read } = open(length());
  replay(record, 'redo');
  expect(read()).toMatchObject({ value: 31, unit: 'ft' });
});

describe('a target of its own that cannot check a size', () => {
  /** `shows`: what it reads there; left out, it can only write. */
  function plain(shows?: Quantity) {
    const written: unknown[] = [];
    const target = {
      setQuantity: (...args: unknown[]) => { written.push(args.slice(3, 6)); },
      ...(shows && { getQuantitiesForEntity: () => [{ name: SET, quantities: [shows] }] }),
    };
    return { target, written };
  }

  it.each(records(ODD))('refuses %s, and writes nothing, where the symbol means another size', (_, record, direction) => {
    for (const shows of [undefined, length(), FOOT]) {
      const { target, written } = plain(shows);
      expect(() => replayQuantityMutation(target, record, direction)).toThrow('the recorded "ft" is 0.3 in SI units');
      expect(written).toEqual([]);
    }
  });

  it('writes the symbol where it means the recorded size, and for a record without a size', () => {
    const { unitSiScale: _, ...early } = open(ODD).set(31, 'ft');
    for (const [record, shows] of [[open(ODD).set(31, 'ft'), ODD], [open(FOOT).set(31, 'ft'), undefined], [early, undefined]] as const) {
      const { target, written } = plain(shows);
      replayQuantityMutation(target, record);
      expect(written).toEqual([[31, QuantityType.Length, 'ft']]);
    }
  });
});

// #15146: these two methods use different units after an edit. The reader
// shows the overlay, but writing the file's symbol restores its original size.
describe('a wrapper forwarding only the quantity reader and setter', () => {
  function wrapped() {
    const session = open(ODD);
    const { view } = session;
    const target = {
      getQuantitiesForEntity: view.getQuantitiesForEntity.bind(view),
      setQuantity: view.setQuantity.bind(view),
    };
    return { ...session, target };
  }

  it('undoes a change to cm in the native 0.3 m foot', () => {
    const { set, read, target } = wrapped();
    const edit = set(3, 'cm');
    expect(read().unit).toBe('cm');
    expect(read().explicitUnitSiScale).toBeUndefined();
    replayQuantityMutation(target, edit, 'undo', true);
    expect(read()).toMatchObject({ value: 30, explicitUnit: 'ft', explicitUnitSiScale: 0.3 });
  });

  it.each(records(FOOT))('refuses %s before writing when cm hides a different native foot', (_, record, direction) => {
    const { set, read, view, target } = wrapped();
    set(3, 'cm');
    const before = read();
    const history = view.getMutations().length;
    expect(() => replayQuantityMutation(target, record, direction)).toThrow('the recorded "ft" is 0.3048 in SI units');
    expect(read()).toEqual(before);
    expect(view.getMutations()).toHaveLength(history);
  });

  it('resolves a deleted member against its source until its whole set is deleted', () => {
    const { view, target } = wrapped();
    const record = open(FOOT).set(31);
    view.deleteQuantity(1, SET, 'Length');
    expect(() => replayQuantityMutation(target, record)).toThrow('the recorded "ft" is 0.3048 in SI units');
    view.deleteQuantitySet(1, SET);
    expect(() => replayQuantityMutation(target, open(ODD).set(31))).toThrow('the recorded "ft" is 0.3 in SI units');
  });
});
