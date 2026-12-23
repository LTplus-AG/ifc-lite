/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `P` with `X:A` and `P:X` with `A` share a row key: undo gives the other set its edit back (#14584). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { Mutation } from './types.js';

const type = PropertyValueType.Real, quantityType = QuantityType.Count;
const SETS: Record<string, string[]> = { P: ['A', 'X:A', 'X:B'], 'P:X': ['A', 'B'] }, NAMES = Object.keys(SETS);
type Kind = 'property' | 'quantity';

const kinds = {
  property: {
    set: (view: MutablePropertyView, set: string, name: string, value: number) => view.setProperty(1, set, name, value, type),
    create: (view: MutablePropertyView, set: string, names: string[], value: number) => view.createPropertySet(1, set, names.map(name => ({ name, value, type }))),
    drop: (view: MutablePropertyView, set: string) => view.deletePropertySet(1, set),
    list: (view: MutablePropertyView) => view.getForEntity(1).map(set => [set.name, Object.fromEntries(set.properties.map(p => [p.name, p.value]))] as const),
    edit: (view: MutablePropertyView, set: string, name: string) => view.getPropertyMutation(1, set, name),
  },
  quantity: {
    set: (view: MutablePropertyView, set: string, name: string, value: number) => view.setQuantity(1, set, name, value, quantityType),
    create: (view: MutablePropertyView, set: string, names: string[], value: number) => view.createQuantitySet(1, set, names.map(name => ({ name, value, quantityType }))),
    drop: (view: MutablePropertyView, set: string) => view.deleteQuantitySet(1, set),
    list: (view: MutablePropertyView) => view.getQuantitiesForEntity(1).map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))] as const),
    edit: (view: MutablePropertyView, set: string, name: string) => view.getQuantityMutation(1, set, name),
  },
};
function open(file: Record<string, string[]>): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm'), sets = Object.entries(file);
  view.setOnDemandExtractor(() => sets.map(([name, members]) => ({ name, globalId: `g-${name}`, properties: members.map(member => ({ name: member, value: 0, type })) })));
  view.setQuantityExtractor(() => sets.map(([name, members]) => ({ name, globalId: `g-${name}`, quantities: members.map(member => ({ name: member, value: 0, type: quantityType })) })));
  return view;
}
/** What the listing shows and what a lookup finds, of both sets. */
const state = (view: MutablePropertyView, kind: Kind) => ({
  listed: Object.fromEntries(kinds[kind].list(view)),
  found: NAMES.map(set => SETS[set].map(name => { const edit = kinds[kind].edit(view, set, name); return edit && [edit.operation, edit.value]; })),
});

describe.each(['property', 'quantity'] as const)('a %s edit that takes the row of another set', kind => {
  const act = kinds[kind];
  it.each([
    ['a deletion of the set', (view: MutablePropertyView) => act.drop(view, 'P')],
    ['a creation of the set', (view: MutablePropertyView) => act.create(view, 'P', ['X:A'], 7)],
    ...(kind === 'quantity' ? [
      ['a deleted quantity', (view: MutablePropertyView) => view.deleteQuantity(1, 'P', 'X:A')!] as const,
      ['a quantity that is set', (view: MutablePropertyView) => view.setQuantity(1, 'P', 'X:A', 7, quantityType)] as const,
    ] : []),
  ] as Array<[string, (view: MutablePropertyView) => Mutation]>)('gives it back on undo and takes it again on redo: %s', (_what, run) => {
    const view = open(SETS);
    act.set(view, 'P:X', 'A', 9);
    const before = state(view, kind);
    const { setOverlay } = run(view);
    const after = state(view, kind);
    expect(after).not.toEqual(before);
    expect(setOverlay!.before.displaced).toHaveLength(1);
    for (let round = 0; round < 2; round++) {
      view.restoreSetOverlay(setOverlay!.before);
      expect(state(view, kind)).toEqual(before);
      view.restoreSetOverlay(setOverlay!.after);
      expect(state(view, kind)).toEqual(after);
    }
  });

  it('keeps a later edit of the other set, and records nothing where no row was taken', () => {
    const view = open({ P: ['X:A'], 'P:X': ['A', 'B'] });
    act.set(view, 'P:X', 'B', 4);
    expect(act.drop(view, 'P').setOverlay!.before.displaced).toBeUndefined();
    const other = open(SETS);
    act.set(other, 'P:X', 'A', 9);
    const { before } = act.drop(other, 'P').setOverlay!;
    act.set(other, 'P:X', 'A', 5);
    other.restoreSetOverlay(before);
    expect(act.edit(other, 'P:X', 'A')?.value).toBe(5);
  });

  it('gives it back after the session was saved and opened again', () => {
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const view = open(SETS), reopened = open(SETS);
    act.set(view, 'P:X', 'A', 9);
    const before = state(view, kind);
    act.drop(view, 'P');
    const saved = snapshotOverlay(view, options);
    restoreOverlay(reopened, saved, options);
    reopened.restoreSetOverlay(reopened.getMutations().at(-1)!.setOverlay!.before);
    expect(state(reopened, kind)).toEqual(before);
    for (const displaced of ['x', [['1:P:X:A', { operation: 'SET' }]], [['1:P:X:A', 3, ['P:X', 'A']]], [['1:P:X:A', null, ['P:X']]]]) {
      const dto = JSON.parse(saved);
      dto.journal.at(-1).setOverlay.before.displaced = displaced;
      expect(() => restoreOverlay(open(SETS), JSON.stringify(dto), options)).toThrow(TypeError);
    }
  });

  it('undoes and redoes any edit of a whole set in 600 fixed random sessions', () => {
    let seed = 9;
    const next = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % below;
    };
    const some = (names: string[]) => names.filter(() => next(3));
    for (let index = 0; index < 600; index++) {
      const view = open(Object.fromEntries(NAMES.filter(() => next(2)).map(set => [set, some(SETS[set])])));
      const steps: string[] = [`case ${index}`];
      const step = (whole: boolean) => {
        const set = NAMES[next(2)], what = whole ? 1 + next(2) : next(4), value = 1 + next(9);
        steps.push(`${['set', 'create', 'drop', 'set'][what]} ${set}`);
        return what === 1 ? act.create(view, set, some(SETS[set]), value) : what === 2 ? act.drop(view, set) : act.set(view, set, SETS[set][next(SETS[set].length)], value);
      };
      for (let count = next(4); count > 0; count--) step(false);
      const before = state(view, kind);
      const { setOverlay } = step(true);
      const after = state(view, kind);
      view.restoreSetOverlay(setOverlay!.before);
      expect(state(view, kind), `undo, ${steps.join(', ')}`).toEqual(before);
      view.restoreSetOverlay(setOverlay!.after);
      expect(state(view, kind), `redo, ${steps.join(', ')}`).toEqual(after);
    }
  });
});
