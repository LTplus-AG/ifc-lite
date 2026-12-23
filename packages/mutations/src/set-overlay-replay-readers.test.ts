/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Listing and lookup agree after a copied edit is replayed, undone and redone (#14584). */
import { expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { propertyKey, type PropertyMutation } from './types.js';

const NAMES = ['A', 'B', 'C'], CASES = 400, type = PropertyValueType.Real;

/** The same sequence of numbers on every run. */
function numbers(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >> 8) % below;
  };
}

function open(inFile: boolean): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  if (inFile) view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'g', properties: ['A', 'B'].map(name => ({ name, type, value: 0 })) }]);
  return view;
}

/** Each member as the list shows it and as a lookup finds it. */
function read(view: MutablePropertyView) {
  const listed = new Map(view.getForEntity(1).flatMap(set => set.properties.map(p => [p.name, p.value] as const)));
  return {
    list: NAMES.map(name => listed.get(name) ?? null),
    lookup: NAMES.map(name => view.getPropertyValue(1, 'P', name)),
  };
}

it(`lists and looks up the same values after replay, undo and redo in ${CASES} fixed random cases`, () => {
  const next = numbers(11);
  let compared = 0;
  for (let index = 0; compared < CASES; index++) {
    expect(index, 'most random targets must be usable').toBeLessThan(CASES * 4);
    // What a copy does: write the set, then keep only the edits over the shared one.
    const session = open(true);
    const copied = session.createPropertySet(1, 'P', [{ name: 'A', value: 5, type }, { name: 'B', value: 0, type }], true).setOverlay!.after;
    if (copied.kind !== 'property') throw new Error('Expected a property set');
    copied.created = null;
    copied.entries = NAMES.filter(() => next(2)).map((name): [string, PropertyMutation] => [propertyKey(1, 'P', name),
      next(3) ? { operation: 'SET', value: 10 + next(5), valueType: type } : { operation: 'DELETE' }]);
    session.restoreSetOverlay(copied);

    const inFile = next(3) === 0, target = open(inFile), steps: string[] = [inFile ? 'in file' : 'not in file'];
    for (let count = next(4); count > 0; count--) {
      const step = next(4), name = NAMES[next(3)];
      steps.push(`${['set', 'delete', 'create set', 'delete set'][step]} ${name}`);
      if (step === 0) target.setProperty(1, 'P', name, 1 + next(5), type);
      else if (step === 1) target.deleteProperty(1, 'P', name);
      else if (step === 3) target.deletePropertySet(1, 'P');
      else if (!target.getForEntity(1).length) target.createPropertySet(1, 'P', NAMES.filter(() => next(2)).map(member => ({ name: member, value: 20, type })));
    }
    const start = read(target);
    // The target's own edits can already differ, without any replay (#14735).
    if (start.list.some((value, at) => value !== start.lookup[at])) continue;
    compared++;

    const message = `case ${index}: ${steps.join(', ')}; copied ${JSON.stringify(copied.entries)}`;
    target.importMutations(session.exportMutations());
    const replayed = read(target);
    expect(replayed.list, `replay, ${message}`).toEqual(replayed.lookup);
    const { before, after } = target.getMutations().at(-1)!.setOverlay!;
    target.restoreSetOverlay(before);
    expect(read(target), `undo, ${message}`).toEqual(start);
    target.restoreSetOverlay(after);
    expect(read(target), `redo, ${message}`).toEqual(replayed);
  }
});
