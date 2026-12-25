/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Listing and lookup agree after a copied edit is replayed, undone and redone (#14584). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { propertyKey, quantityKey } from './types.js';

const NAMES = ['A', 'B', 'C'], CASES = 400, type = PropertyValueType.Real, quantityType = QuantityType.Count;

/** The same sequence of numbers on every run. */
function numbers(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >> 8) % below;
  };
}

function open(inFile: boolean): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  if (inFile) install(view);
  return view;
}
function install(view: MutablePropertyView): void {
  view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'g', properties: ['A', 'B'].map(name => ({ name, type, value: 0 })) }]);
  view.setQuantityExtractor(() => [{ name: 'P', globalId: 'g', quantities: ['A', 'B'].map(name => ({ name, type: quantityType, value: 0 })) }]);
}

/** One interface for both kinds of set. */
const kinds = {
  property: {
    set: (view: MutablePropertyView, name: string, value: number) => view.setProperty(1, 'P', name, value, type),
    delete: (view: MutablePropertyView, name: string) => view.deleteProperty(1, 'P', name),
    create: (view: MutablePropertyView, members: Array<{ name: string; value: number }>) => view.createPropertySet(1, 'P', members.map(m => ({ ...m, type })), true),
    drop: (view: MutablePropertyView) => view.deletePropertySet(1, 'P'),
    list: (view: MutablePropertyView) => view.getForEntity(1).flatMap(set => set.properties),
    lookup: (view: MutablePropertyView, name: string) => view.getPropertyValue(1, 'P', name),
  },
  quantity: {
    set: (view: MutablePropertyView, name: string, value: number) => view.setQuantity(1, 'P', name, value, quantityType),
    delete: (view: MutablePropertyView, name: string) => view.deleteQuantity(1, 'P', name),
    create: (view: MutablePropertyView, members: Array<{ name: string; value: number }>) => view.createQuantitySet(1, 'P', members.map(m => ({ ...m, quantityType }))),
    drop: (view: MutablePropertyView) => view.deleteQuantitySet(1, 'P'),
    list: (view: MutablePropertyView) => view.getQuantitiesForEntity(1).flatMap(set => set.quantities),
    /** Quantities have no lookup of their own: the edit of the member says what it must be. */
    lookup: (view: MutablePropertyView, name: string) => {
      const edit = view.getQuantityMutation(1, 'P', name);
      return !edit ? kinds.quantity.list(view).find(q => q.name === name)?.value ?? null : edit.operation === 'DELETE' ? null : edit.value;
    },
  },
};

describe.each(['property', 'quantity'] as const)('a copied %s edit without a set of its own', kind => {
  const act = kinds[kind];
  /** Each member as the list shows it and as a lookup finds it. */
  function read(view: MutablePropertyView) {
    const listed = new Map(act.list(view).map(member => [member.name, member.value]));
    return { list: NAMES.map(name => listed.get(name) ?? null), lookup: NAMES.map(name => act.lookup(view, name)) };
  }
  /** What a copy does: write the set, then keep only the edits over the shared one; null deletes. */
  function carry(edits: Array<[name: string, value: number | null]>): MutablePropertyView {
    const session = open(true);
    const after = act.create(session, [{ name: 'A', value: 5 }, { name: 'B', value: 0 }]).setOverlay!.after;
    after.created = null;
    if (after.kind === 'property') after.entries = edits.map(([name, value]) => [propertyKey(1, 'P', name), value === null ? { operation: 'DELETE' } : { operation: 'SET', value, valueType: type }]);
    else after.entries = edits.map(([name, value]) => [quantityKey(1, 'P', name), value === null ? { operation: 'DELETE' } : { operation: 'SET', value, quantityType }]);
    session.restoreSetOverlay(after);
    return session;
  }

  it(`lists and looks up the same values after replay, undo and redo in ${CASES} fixed random cases`, () => {
    const next = numbers(11);
    let compared = 0;
    for (let index = 0; compared < CASES; index++) {
      expect(index, 'most random targets must be usable').toBeLessThan(CASES * 4);
      const edits = NAMES.filter(() => next(2)).map((name): [string, number | null] => [name, next(3) ? 10 + next(5) : null]);
      const inFile = next(3) === 0, target = open(inFile), steps: string[] = [inFile ? 'in file' : 'not in file'];
      for (let count = next(4); count > 0; count--) {
        const step = next(4), name = NAMES[next(3)];
        steps.push(`${['set', 'delete', 'create set', 'delete set'][step]} ${name}`);
        if (step === 0) act.set(target, name, 1 + next(5));
        else if (step === 1) act.delete(target, name);
        else if (step === 3) act.drop(target);
        else if (!act.list(target).length) act.create(target, NAMES.filter(() => next(2)).map(member => ({ name: member, value: 20 })));
      }
      const start = read(target);
      // The target's own edits can already differ, without any replay (#14735).
      if (start.list.some((value, at) => value !== start.lookup[at])) continue;
      compared++;

      const message = `case ${index}: ${steps.join(', ')}; copied ${JSON.stringify(edits)}`;
      target.importMutations(carry(edits).exportMutations());
      const replayed = read(target);
      expect(replayed.list, `replay, ${message}`).toEqual(replayed.lookup);
      const { before, after } = target.getMutations().at(-1)!.setOverlay!;
      target.restoreSetOverlay(before);
      expect(read(target), `undo, ${message}`).toEqual(start);
      target.restoreSetOverlay(after);
      expect(read(target), `redo, ${message}`).toEqual(replayed);
    }
  });

  it('names the set as added in the change list of an element that shows none, also once a reader finds it', () => {
    const target = open(false);
    target.importMutations(carry([['A', 9]]).exportMutations());
    const added = [{ entityId: 1, kind: kind === 'property' ? 'pset-added' : 'qset-added', setName: 'P' }];
    expect(target.getEffectiveChanges(1)).toEqual(added);
    install(target);
    expect(read(target).list).toEqual([9, 0, null]);
    expect(target.getEffectiveChanges(1)).toEqual(added);
  });
});
