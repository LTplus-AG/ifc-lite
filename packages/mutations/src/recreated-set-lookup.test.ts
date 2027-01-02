/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A lookup finds only what the list shows after a set was created again, also without a file reader (#14735). */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import type { Mutation } from './types.js';

const WALL = 7, { Real } = PropertyValueType, { Length } = QuantityType;
type Members = Array<[name: string, value: unknown]>;

interface Kind {
  create(view: MutablePropertyView, set: string, members: Array<[string, number]>): Mutation;
  write(view: MutablePropertyView, set: string, name: string, value: number): void;
  remove(view: MutablePropertyView, set: string, name: string): void;
  removeSet(view: MutablePropertyView, set: string): void;
  /** Attach a reader for a file with these sets. `onRead` runs in the reader. */
  attach(view: MutablePropertyView, file: Record<string, Array<[string, number]>>, onRead?: () => void): void;
  find(view: MutablePropertyView, set: string, name: string): unknown;
  list(view: MutablePropertyView, set: string): Members;
}

const KINDS: Record<string, Kind> = {
  properties: {
    create: (view, set, members) => view.createPropertySet(WALL, set, members.map(([name, value]) => ({ name, value, type: Real }))),
    write: (view, set, name, value) => { view.setProperty(WALL, set, name, value, Real); },
    remove: (view, set, name) => { view.deleteProperty(WALL, set, name); },
    removeSet: (view, set) => { view.deletePropertySet(WALL, set); },
    attach: (view, file, onRead) => view.setOnDemandExtractor(() => {
      onRead?.();
      return Object.entries(file).map(([name, members]) => ({ name, globalId: `p-${name}`, properties: members.map(([member, value]) => ({ name: member, type: Real, value })) }));
    }),
    find: (view, set, name) => view.getPropertyValue(WALL, set, name),
    list: (view, set) => view.getForEntity(WALL).filter(({ name }) => name === set).flatMap(({ properties }) => properties.map(({ name, value }): [string, unknown] => [name, value])),
  },
  quantities: {
    create: (view, set, members) => view.createQuantitySet(WALL, set, members.map(([name, value]) => ({ name, value, quantityType: Length }))),
    write: (view, set, name, value) => { view.setQuantity(WALL, set, name, value, Length); },
    remove: (view, set, name) => { view.deleteQuantity(WALL, set, name); },
    removeSet: (view, set) => { view.deleteQuantitySet(WALL, set); },
    attach: (view, file, onRead) => view.setQuantityExtractor(() => {
      onRead?.();
      return Object.entries(file).map(([name, members]) => ({ name, quantities: members.map(([member, value]) => ({ name: member, type: Length, value })) }));
    }),
    find: (view, set, name) => view.getQuantityMutation(WALL, set, name)?.value ?? null,
    list: (view, set) => view.getQuantitiesForEntity(WALL).filter(({ name }) => name === set).flatMap(({ quantities }) => quantities.map(({ name, value }): [string, unknown] => [name, value])),
  },
};

/** A fixed sequence of numbers below `limit`. */
function numbers(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % limit;
  };
}

it('finds a replaced quantity edit for a caller that reads the file itself', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantity(WALL, 'Set', 'A', 1, Length, null);
  view.createQuantitySet(WALL, 'Set', [{ name: 'C', value: 3, quantityType: Length }]);
  expect(view.getQuantityMutation(WALL, 'Set', 'A')).toBeUndefined();
  expect(view.getQuantityMutation(WALL, 'Set', 'A', { includeReplaced: true })).toMatchObject({ value: 1, unitRemoved: true });
  expect(view.getQuantityMutation(WALL, 'Set', 'B', { includeReplaced: true })).toBeUndefined();
});

it('gives out a replaced List value only when asked, and then as a copy (#15628)', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setProperty(WALL, 'Set', 'Tags', ['A'], PropertyValueType.List);
  view.createPropertySet(WALL, 'Set', [{ name: 'C', value: ['C'], type: PropertyValueType.List }]);
  view.setOnDemandExtractor(() => []);
  expect(view.getPropertyValue(WALL, 'Set', 'Tags')).toBeNull();
  expect(view.getPropertyMutation(WALL, 'Set', 'Tags')).toBeUndefined();
  const replaced = () => view.getPropertyMutation(WALL, 'Set', 'Tags', { includeReplaced: true })?.value;
  for (const value of [replaced(), view.getPropertyValue(WALL, 'Set', 'C')]) (value as unknown[])[0] = 'changed';
  expect(replaced()).toEqual(['A']);
  expect(view.getPropertyValue(WALL, 'Set', 'C')).toEqual(['C']);
});

describe.each(Object.entries(KINDS))('looking up %s after a set was created again', (_kind, { create, write, remove, removeSet, attach, find, list }) => {
  /** A session without a reader: `Set` had A and B, and was created again with C. */
  function recreated() {
    const view = new MutablePropertyView(null, 'm');
    create(view, 'Set', [['A', 1], ['B', 2]]);
    return { view, again: create(view, 'Set', [['C', 3]]) };
  }

  it('does not find the replaced members', () => {
    const { view } = recreated();
    expect(list(view, 'Set')).toEqual([['C', 3]]);
    expect(find(view, 'Set', 'A')).toBeNull();
    expect(find(view, 'Set', 'B')).toBeNull();
    expect(find(view, 'Set', 'C')).toBe(3);
  });

  it('does not find a single edit that the new set replaced', () => {
    const view = new MutablePropertyView(null, 'm');
    write(view, 'Set', 'A', 1);
    expect(find(view, 'Set', 'A')).toBe(1);
    create(view, 'Set', [['C', 3]]);
    expect(find(view, 'Set', 'A')).toBeNull();
    write(view, 'Set', 'A', 5);
    expect(find(view, 'Set', 'A')).toBe(5);
    expect(list(view, 'Set')).toEqual([['C', 3], ['A', 5]]);
  });

  it('finds them again after undo, and not after redo', () => {
    const { view, again } = recreated();
    view.restoreSetOverlay(again.setOverlay!.before);
    expect(list(view, 'Set')).toEqual([['A', 1], ['B', 2]]);
    expect([find(view, 'Set', 'A'), find(view, 'Set', 'C')]).toEqual([1, null]);
    view.restoreSetOverlay(again.setOverlay!.after);
    expect([find(view, 'Set', 'A'), find(view, 'Set', 'C')]).toEqual([null, 3]);
  });

  it('finds nothing after the last new member was deleted', () => {
    const { view } = recreated();
    remove(view, 'Set', 'C');
    expect(list(view, 'Set')).toEqual([]);
    expect(find(view, 'Set', 'A')).toBeNull();
    expect(find(view, 'Set', 'C')).toBeNull();
  });

  it('does the same in a draft', () => {
    const view = new MutablePropertyView(null, 'm');
    create(view, 'Set', [['A', 1]]);
    view.runAtomic(draft => {
      create(draft, 'Set', [['C', 3]]);
      expect(find(draft, 'Set', 'A')).toBeNull();
    });
    expect(find(view, 'Set', 'A')).toBeNull();
    expect(find(view, 'Set', 'C')).toBe(3);
  });

  it('agrees with the list when a reader comes later and its file does not have the set', () => {
    const { view } = recreated();
    attach(view, { Other: [['A', 9]] });
    expect(list(view, 'Set')).toEqual([['C', 3]]);
    expect(find(view, 'Set', 'A')).toBeNull();
    expect(find(view, 'Set', 'C')).toBe(3);
  });

  it('counts the earlier edits again when the file of a later reader has the set', () => {
    const { view } = recreated();
    attach(view, { Set: [['A', 9]] });
    expect(list(view, 'Set')).toEqual(expect.arrayContaining([['A', 1], ['B', 2], ['C', 3]]));
    expect(find(view, 'Set', 'A')).toBe(1);
    expect(find(view, 'Set', 'B')).toBe(2);
  });

  it('lets a reader look up edits of its own view', () => {
    const { view } = recreated();
    let reads = 0;
    attach(view, { Set: [['A', 9]] }, () => {
      if (++reads > 50) throw new Error('The reader calls itself.');
      find(view, 'Set', 'A');
    });
    expect(find(view, 'Set', 'A')).toBe(1);
    expect(find(view, 'Set', 'B')).toBe(2);
  });

  it('finds what the list shows in random sessions, before and after a reader comes', () => {
    const next = numbers(14735), names = ['A', 'B', 'C'], sets = ['Set', 'Set:A'];
    for (let session = 0; session < 150; session++) {
      const view = new MutablePropertyView(null, 'm'), steps: string[] = [];
      const check = (exact: boolean) => {
        for (const set of sets) {
          const shown = new Map(list(view, set));
          for (const name of names) {
            const found = find(view, set, name);
            // A quantity that nobody edited has no edit to find, so with a file only what is found is compared.
            if (exact || found !== null) expect([set, name, found], steps.join(', ')).toEqual([set, name, shown.get(name) ?? null]);
          }
        }
      };
      for (let step = 0; step < 8; step++) {
        const set = sets[next(sets.length)], name = names[next(names.length)], value = step + 1, action = next(5);
        if (action === 0) removeSet(view, set);
        else if (action < 3) write(view, set, name, value);
        else create(view, set, names.slice(next(names.length)).map((member): [string, number] => [member, value]));
        steps.push(`${['delete', 'write', 'write', 'create', 'create'][action]} ${set} ${name} ${value}`);
        check(true);
      }
      attach(view, session % 2 ? { Set: [['A', 90], ['B', 91]] } : { Other: [['A', 92]] });
      check(false);
    }
  });
});
