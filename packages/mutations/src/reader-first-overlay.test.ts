/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * With the reader of the file attached first, the list of a set and the lookup of one member
 * agree: after direct edits, and after a journal was loaded on its own or on another file (#14735).
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation } from './types.js';

const SET = 'P', NAMES = ['A', 'B', 'C', 'D'], { Real } = PropertyValueType, { Count } = QuantityType;
type Members = Record<string, number>;
type View = MutablePropertyView;
type Step = (view: View) => unknown;
/** The members that the file has in the set, or null for a file without the set. */
type File = Members | null;

interface Kind {
  attach(view: View, file: File): void;
  set(name: string, value: number): Step;
  remove(name: string): Step;
  create(members: Members): Step;
  drop: Step;
  list(view: View): Array<readonly [string, unknown]>;
  edit(view: View, name: string): { operation: string; value?: unknown } | undefined;
}

const KINDS: Record<'property' | 'quantity', Kind> = {
  property: {
    attach: (view, file) => view.setOnDemandExtractor(() => file
      ? [{ name: SET, globalId: 'g', properties: Object.entries(file).map(([name, value]) => ({ name, value, type: Real })) }] : []),
    set: (name, value) => view => view.setProperty(1, SET, name, value, Real),
    remove: name => view => view.deleteProperty(1, SET, name),
    create: members => view => view.createPropertySet(1, SET, Object.entries(members).map(([name, value]) => ({ name, value, type: Real }))),
    drop: view => view.deletePropertySet(1, SET),
    list: view => view.getForEntity(1).flatMap(set => set.properties.map(p => [p.name, p.value] as const)),
    edit: (view, name) => view.getPropertyMutation(1, SET, name),
  },
  quantity: {
    attach: (view, file) => view.setQuantityExtractor(() => file
      ? [{ name: SET, globalId: 'g', quantities: Object.entries(file).map(([name, value]) => ({ name, value, type: Count })) }] : []),
    set: (name, value) => view => view.setQuantity(1, SET, name, value, Count),
    remove: name => view => view.deleteQuantity(1, SET, name),
    create: members => view => view.createQuantitySet(1, SET, Object.entries(members).map(([name, value]) => ({ name, value, quantityType: Count }))),
    drop: view => view.deleteQuantitySet(1, SET),
    list: view => view.getQuantitiesForEntity(1).flatMap(set => set.quantities.map(q => [q.name, q.value] as const)),
    edit: (view, name) => view.getQuantityMutation(1, SET, name),
  },
};

const HAS_A: File = { A: 0 }, HAS_C: File = { C: 0 }, NONE: File = null;
const lastOf = (view: View): Mutation => view.getMutations().at(-1)!;

describe.each(['property', 'quantity'] as const)('%s edits', kind => {
  const act = KINDS[kind], { set, remove, create, drop } = act;
  function session(file: File, ...steps: Step[]): View {
    const view = new MutablePropertyView(null, 'm');
    act.attach(view, file);
    for (const step of steps) step(view);
    return view;
  }
  /** The journal of `from`, loaded on `file` with the reader attached first. */
  function loaded(from: View, file: File): View {
    const view = session(file);
    view.importMutations(from.exportMutations());
    return view;
  }
  /** The listed members. A lookup must find every edited one with that value, and none that is not listed. */
  function shown(view: View, what = ''): Members {
    const listed = Object.fromEntries(act.list(view)) as Members;
    for (const name of NAMES) {
      const edit = act.edit(view, name);
      if (edit) expect(edit.operation === 'DELETE' ? undefined : edit.value, `edit of ${name} ${what}`).toBe(listed[name]);
      if (kind === 'property') expect(view.getPropertyValue(1, SET, name), `value of ${name} ${what}`).toBe(listed[name] ?? null);
    }
    return listed;
  }

  it.each([['a member of the file', 'A'], ['a new member', 'D']])('shows %s that is written after its set was deleted, alone in a new set', (_what, name) => {
    const view = session({ A: 0, C: 0 }, drop, set(name, 3));
    expect(shown(view)).toEqual({ [name]: 3 });
    set(name, 4)(view);
    set('B', 5)(view);
    expect(shown(view)).toEqual({ [name]: 4, B: 5 });
    expect(shown(loaded(view, { A: 0, C: 0 }))).toEqual({ [name]: 4, B: 5 });
    remove(name)(view);
    expect(shown(view)).toEqual({ B: 5 });
  });

  it('forgets a member that the session added when the set of the file is deleted', () => {
    const view = session(HAS_A, set('D', 7), drop);
    expect(shown(view)).toEqual({});
    expect(act.edit(view, 'D')).toBeUndefined();
    view.restoreSetOverlay(lastOf(view).setOverlay!.before);
    expect(shown(view)).toEqual({ A: 0, D: 7 });
  });

  it('shows a member that was edited before its set was deleted and written again after', () => {
    const view = session(HAS_A, set('D', 3), drop, set('D', 4));
    expect(shown(view)).toEqual({ D: 4 });
    expect(shown(loaded(view, HAS_A))).toEqual({ D: 4 });
  });

  it('does not bring back an edit that a new set replaced, on a file without the set', () => {
    const view = loaded(session(HAS_C, set('D', 7), create({ C: 9 })), NONE);
    expect(shown(view)).toEqual({ C: 9 });
    expect(act.edit(view, 'D')).toBeUndefined();
    set('D', 8)(view);
    expect(lastOf(view)).toMatchObject({ type: kind === 'property' ? 'CREATE_PROPERTY' : 'CREATE_QUANTITY', oldValue: null });
  });

  it('does not bring back a replaced edit where the target had deleted the set', () => {
    const view = session(HAS_A, drop);
    view.importMutations(session(HAS_C, set('D', 7), create({ C: 9 })).exportMutations());
    expect(shown(view)).toEqual({ C: 9 });
  });

  it('keeps the edits before a new set on a file that has the set', () => {
    const source = session(HAS_C, set('D', 7), create({ C: 9 }));
    expect(shown(loaded(source, HAS_C))).toEqual({ C: 9, D: 7 });
    expect(shown(loaded(source, HAS_A))).toEqual({ A: 0, C: 9, D: 7 });
  });

  it('agrees in 1000 fixed random sessions, also with the journal on the same and on another file', () => {
    let state = 14735;
    const next = (below: number) => { // mulberry32
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % below;
    };
    const FILES: File[] = [NONE, HAS_A, HAS_C, { A: 0, C: 0 }];
    const step = (what: string[]): Step => {
      const name = NAMES[next(4)], value = 1 + next(9), at = next(6);
      if (at < 2) { what.push(`${name}=${value}`); return set(name, value); }
      if (at === 2) { what.push(`delete ${name}`); return remove(name); }
      if (at === 3) { what.push('drop'); return drop; }
      const members = Object.fromEntries(NAMES.filter(() => next(3) === 0).concat(name).map(member => [member, 1 + next(9)]));
      what.push(`create ${JSON.stringify(members)}`);
      return create(members);
    };
    for (let index = 0; index < 1000; index++) {
      const source = FILES[next(4)], other = FILES[next(4)], what = [`session ${index}, source ${JSON.stringify(source)}, other ${JSON.stringify(other)}`];
      const view = session(source, ...Array.from({ length: 2 + next(4) }, () => step(what))), text = what.join(', ');
      expect(shown(loaded(view, source), text), text).toEqual(shown(view, text));
      shown(loaded(view, other), `${text}, on the other file`);
    }
  });

  // Known limit, see docs/guide/mutations.md: attach the reader before loading edits. These cases work without it.
  describe('loaded before the reader is attached', () => {
    const late = (from: View, file: File): View => {
      const view = new MutablePropertyView(null, 'm');
      view.importMutations(from.exportMutations());
      act.attach(view, file);
      return view;
    };

    it('keep the edit from before a new set, on a file that has the set', () => {
      const view = late(session(HAS_A, set('C', 3), create({ B: 2 })), HAS_A);
      expect(shown(view)).toEqual({ A: 0, B: 2, C: 3 });
    });

    it('show the last value of an overwritten member, on a file that has the set', () => {
      const view = late(session(HAS_A, set('C', 3), create({ B: 2 }), set('C', 9)), HAS_A);
      expect(shown(view)).toEqual({ A: 0, B: 2, C: 9 });
    });

    it('show a member written after the set was deleted', () => {
      const view = late(session(HAS_A, drop, set('D', 3)), HAS_A);
      expect(shown(view)).toEqual({ D: 3 });
    });
  });
});

it('undoes and redoes a quantity that was written after its set was deleted', () => {
  const view = new MutablePropertyView(null, 'm'), { attach, drop, set, list } = KINDS.quantity;
  attach(view, HAS_A);
  drop(view);
  for (const name of ['A', 'D']) {
    set(name, 3)(view);
    const record = lastOf(view);
    replayQuantityMutation(view, record, 'undo', true);
    expect(list(view)).toEqual([]);
    expect(view.isQuantitySetDeleted(1, SET)).toBe(true);
    expect(view.getQuantityMutation(1, SET, name)?.operation).toBe(name === 'A' ? 'DELETE' : undefined);
    replayQuantityMutation(view, record, 'redo', true);
    expect(list(view)).toEqual([[name, 3]]);
    replayQuantityMutation(view, record, 'undo', true);
  }
});

it('leaves the edit of "P:X" alone when "P" is deleted', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => ['P', 'P:X'].map(name => ({ name, globalId: name, quantities: [{ name: 'A', value: 0, type: Count }] })));
  view.setQuantity(1, 'P', 'D', 7, Count);
  view.setQuantity(1, 'P:X', 'D', 8, Count);
  view.deleteQuantitySet(1, 'P');
  expect(view.getQuantitiesForEntity(1).map(set => [set.name, set.quantities.map(q => [q.name, q.value])])).toEqual([['P:X', [['A', 0], ['D', 8]]]]);
  expect(view.getQuantityMutation(1, 'P', 'D')).toBeUndefined();
});

it('keeps a quantity deleted when its set is deleted before the reader is attached', () => {
  const session = new MutablePropertyView(null, 'm'), view = new MutablePropertyView(null, 'm'), { attach, remove, drop, list } = KINDS.quantity;
  attach(session, { A: 0, C: 0 });
  remove('A')(session);
  view.importMutations(session.exportMutations());
  drop(view);
  attach(view, { A: 0, C: 0 });
  expect(list(view)).toEqual([['C', 0]]);
});

it.each([['P', 'P:X'], ['P:X', 'P']])('starts a new set "%s" after it was deleted and leaves "%s" alone', (deleted, other) => {
  const open = () => {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => ['P', 'P:X'].map(name => ({ name, globalId: name, quantities: [{ name: 'A', value: 0, type: Count }, { name: 'B', value: 1, type: Count }] })));
    return view;
  };
  const sets = (view: View) => Object.fromEntries(view.getQuantitiesForEntity(1).map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))]));
  const view = open(), rest = { A: 8, B: 1 };
  view.setQuantity(1, other, 'A', 8, Count);
  view.deleteQuantitySet(1, deleted);
  expect(sets(view)).toEqual({ [other]: rest });
  view.setQuantity(1, deleted, 'A', 3, Count);
  const record = lastOf(view);
  expect(record).toMatchObject({ type: 'CREATE_QUANTITY', psetName: deleted, oldValue: null });
  expect(sets(view)).toEqual({ [other]: rest, [deleted]: { A: 3 } });
  replayQuantityMutation(view, record, 'undo', true);
  expect(sets(view)).toEqual({ [other]: rest });
  expect(view.isQuantitySetDeleted(1, deleted)).toBe(true);
  expect(view.isQuantitySetDeleted(1, other)).toBe(false);
  replayQuantityMutation(view, record, 'redo', true);
  expect(sets(view)).toEqual({ [other]: rest, [deleted]: { A: 3 } });
  const again = open();
  again.importMutations(view.exportMutations());
  expect(sets(again)).toEqual({ [other]: rest, [deleted]: { A: 3 } });
});

it('gives a quantity in a new set no unit, value or kind of the deleted set', () => {
  const view = new MutablePropertyView(null, 'm'), { Length, Area } = QuantityType;
  view.setQuantityExtractor(() => [{ name: SET, globalId: 'g', quantities: [{ name: 'A', value: 5, type: Length, unit: 'mm' }, { name: 'B', value: 6, type: Length, unit: 'mm' }] }]);
  view.deleteQuantitySet(1, SET);
  view.setQuantity(1, SET, 'A', 3, Area);
  expect(view.getQuantitiesForEntity(1)).toEqual([{ name: SET, quantities: [{ name: 'A', type: Area, value: 3, unit: undefined }] }]);
  expect(lastOf(view)).toMatchObject({ type: 'CREATE_QUANTITY', oldValue: null, oldUnit: null });
  expect(lastOf(view).unit).toBeUndefined();
  expect(lastOf(view).oldQuantityType).toBeUndefined();
  view.setQuantity(1, SET, 'B', 4, Length, 'cm');
  expect(view.getQuantitiesForEntity(1)[0].quantities[1]).toEqual({ name: 'B', type: Length, value: 4, unit: 'cm' });
});

it('shows an edit of "P:X" in "P:X" only, also when it is new there', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => ['P', 'P:X'].map(name => ({ name, globalId: name, quantities: [{ name: 'A', value: 0, type: Count }] })));
  view.setQuantity(1, 'P:X', 'A', 7, Count);
  view.setQuantity(1, 'P:X', 'D', 8, Count);
  view.setQuantity(1, 'P', 'D', 9, Count);
  expect(view.getQuantitiesForEntity(1).map(set => [set.name, set.quantities.map(q => [q.name, q.value])])).toEqual([['P', [['A', 0], ['D', 9]]], ['P:X', [['A', 7], ['D', 8]]]]);
});
