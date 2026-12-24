/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Creating a set again replaces one of the session and adds to one of the file: listing, lookup, undo and replay agree (#14735). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';

const type = PropertyValueType.Real, quantityType = QuantityType.Count, NAMES = ['A', 'B', 'C'];
type Members = Record<string, number>;

const kinds = {
  property: {
    set: (view: MutablePropertyView, name: string, value: number) => { view.setProperty(1, 'P', name, value, type); },
    delete: (view: MutablePropertyView, name: string) => { view.deleteProperty(1, 'P', name); },
    create: (view: MutablePropertyView, members: Members) => view.createPropertySet(1, 'P', Object.entries(members).map(([name, value]) => ({ name, value, type }))),
    drop: (view: MutablePropertyView) => { view.deletePropertySet(1, 'P'); },
    list: (view: MutablePropertyView) => view.getForEntity(1).flatMap(set => set.properties.map(p => [p.name, p.value] as const)),
    edit: (view: MutablePropertyView, name: string) => view.getPropertyMutation(1, 'P', name),
  },
  quantity: {
    set: (view: MutablePropertyView, name: string, value: number) => { view.setQuantity(1, 'P', name, value, quantityType); },
    delete: (view: MutablePropertyView, name: string) => { view.deleteQuantity(1, 'P', name); },
    create: (view: MutablePropertyView, members: Members) => view.createQuantitySet(1, 'P', Object.entries(members).map(([name, value]) => ({ name, value, quantityType }))),
    drop: (view: MutablePropertyView) => { view.deleteQuantitySet(1, 'P'); },
    list: (view: MutablePropertyView) => view.getQuantitiesForEntity(1).flatMap(set => set.quantities.map(q => [q.name, q.value] as const)),
    edit: (view: MutablePropertyView, name: string) => view.getQuantityMutation(1, 'P', name),
  },
};

it('finds the value that the list shows after another set took the row of a member', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'g', properties: [{ name: 'X:B', value: 0, type }] }]);
  view.createPropertySet(1, 'P', [{ name: 'X:B', value: 9, type }]);
  view.setProperty(1, 'P:X', 'B', 3, type);
  expect(view.getForEntity(1).find(set => set.name === 'P')?.properties.map(p => p.value)).toEqual([0]);
  expect(view.getPropertyValue(1, 'P', 'X:B')).toBe(0);
});

it.each([['late', false], ['before', true]] as const)('leaves a row that another set can own when a quantity set is deleted, reader %s', (_when, first) => {
  const view = new MutablePropertyView(null, 'm');
  const install = () => view.setQuantityExtractor(() => [['P', 'B'], ['P:X', 'A']].map(([name, member]) => ({ name, globalId: `g-${name}`, quantities: [{ name: member, value: 2, type: quantityType }] })));
  if (first) install();
  else view.createQuantitySet(1, 'P', []);
  view.setQuantity(1, 'P', 'X:A', 7, quantityType);
  view.deleteQuantitySet(1, 'P');
  if (!first) install();
  // As before #14735: a member of the session's own set goes with it, one added to a set of the file stays.
  expect(view.getQuantitiesForEntity(1).find(set => set.name === 'P:X')?.quantities[0].value).toBe(first ? 7 : 2);
});

describe.each(['property', 'quantity'] as const)('creating a %s set again', kind => {
  const act = kinds[kind];
  function install(view: MutablePropertyView): void {
    view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'g', properties: [{ name: 'A', value: 0, type }] }]);
    view.setQuantityExtractor(() => [{ name: 'P', globalId: 'g', quantities: [{ name: 'A', value: 0, type: quantityType }] }]);
  }
  function open(inFile: boolean): MutablePropertyView {
    const view = new MutablePropertyView(null, 'm');
    if (inFile) install(view);
    return view;
  }
  /** The listed members; every edit must be among them, and a deleted member must not. */
  function shown(view: MutablePropertyView, message = ''): Members {
    const listed = Object.fromEntries(act.list(view)) as Members;
    for (const name of NAMES) {
      const edit = act.edit(view, name);
      if (edit) expect(listed[name], `${name} ${message}`).toBe(edit.operation === 'DELETE' ? undefined : edit.value);
      if (kind === 'property') expect(view.getPropertyValue(1, 'P', name), `${name} ${message}`).toBe(listed[name] ?? null);
    }
    return listed;
  }

  it.each([
    ['adds to a set from the file', true, { A: 9, B: 2 }],
    ['replaces a set added in the session', false, { B: 2 }],
  ] as const)('%s, also through undo, redo and replay', (_what, inFile, created) => {
    const view = open(inFile), fresh = open(inFile);
    act.set(view, 'A', 9);
    const { before, after } = act.create(view, { B: 2 }).setOverlay!;
    expect(shown(view)).toEqual(created);
    view.restoreSetOverlay(before);
    expect(shown(view)).toEqual({ A: 9 });
    view.restoreSetOverlay(after);
    expect(shown(view)).toEqual(created);
    fresh.importMutations(view.exportMutations());
    expect(shown(fresh)).toEqual(created);
  });

  it.each([
    ['set', (view: MutablePropertyView) => act.set(view, 'C', 3)],
    ['created', (view: MutablePropertyView) => { act.create(view, { C: 3 }); }],
  ])('keeps a member %s in a set of the file when the reader comes after the replay', (_how, add) => {
    const session = open(true), late = open(false);
    add(session);
    act.create(session, { B: 2 });
    act.create(session, { A: 4 });
    late.importMutations(session.exportMutations());
    install(late);
    expect(shown(session)).toEqual({ A: 4, B: 2, C: 3 });
    expect(shown(late)).toEqual({ A: 4, B: 2, C: 3 });
  });

  it('replaces the session set that stands for a deleted one of the file', () => {
    const view = open(true), fresh = open(true);
    act.drop(view);
    act.create(view, { A: 1, C: 1 });
    const { before, after } = act.create(view, { B: 2 }).setOverlay!;
    fresh.importMutations(view.exportMutations());
    expect(shown(view)).toEqual({ B: 2 });
    expect(shown(fresh)).toEqual({ B: 2 });
    view.restoreSetOverlay(before);
    expect(shown(view)).toEqual({ A: 1, C: 1 });
    view.restoreSetOverlay(after);
    expect(shown(view)).toEqual({ B: 2 });
  });

  it('leaves no edit behind when a set of the file is deleted', () => {
    const view = open(true);
    act.set(view, 'C', 3);
    act.drop(view);
    expect(act.edit(view, 'C')).toBeUndefined();
    act.create(view, { B: 2 });
    expect(shown(view)).toEqual({ B: 2 });
  });

  it('lists a member that is set after its set of the file was deleted', () => {
    const view = open(true), fresh = open(true);
    act.drop(view);
    act.set(view, 'C', 3);
    fresh.importMutations(view.exportMutations());
    expect(shown(view)).toEqual({ C: 3 });
    expect(shown(fresh)).toEqual({ C: 3 });
    act.delete(view, 'C');
    expect(shown(view)).toEqual({});
  });

  it('undoes an edit that brings back a member of the deleted set', () => {
    const view = open(true);
    act.drop(view);
    act.set(view, 'A', 3);
    expect(shown(view)).toEqual({ A: 3 });
    const mutation = view.getMutations().at(-1)!;
    // As the viewer undoes a creation: only that member goes, whatever else was set since.
    expect([mutation.type, mutation.setOverlay]).toEqual([kind === 'property' ? 'CREATE_PROPERTY' : 'CREATE_QUANTITY', undefined]);
    act.set(view, 'C', 5);
    if (kind === 'property') view.deleteProperty(1, 'P', 'A', true);
    else view.deleteQuantity(1, 'P', 'A', true);
    expect(shown(view)).toEqual({ C: 5 });
  });

  it('takes the order of the new set', () => {
    const view = open(false);
    act.create(view, { A: 1, B: 1 });
    act.create(view, { C: 3, A: 2 });
    expect(act.list(view)).toEqual([['C', 3], ['A', 2]]);
  });

  it('starts anew after the set was deleted, and keeps a set without members', () => {
    const view = open(false), fresh = open(false);
    act.create(view, { A: 1 });
    act.drop(view);
    act.create(view, { B: 2 });
    expect(shown(view)).toEqual({ B: 2 });
    act.drop(view);
    act.create(view, {});
    fresh.importMutations(view.exportMutations());
    for (const each of [view, fresh]) {
      expect((kind === 'property' ? each.getForEntity(1) : each.getQuantitiesForEntity(1)).map(set => set.name)).toEqual(['P']);
      expect(shown(each)).toEqual({});
    }
  });

  it('replaces the session set of a replay target, and undo brings that one back', () => {
    const session = open(false), target = open(false);
    act.create(session, { A: 1 });
    const cursor = session.getMutationCount();
    act.create(session, { B: 2 });
    act.create(target, { A: 9, C: 3 });
    target.applyMutations(session.getMutations(cursor));
    expect(shown(target)).toEqual({ B: 2 });
    const { before, after } = target.getMutations().at(-1)!.setOverlay!;
    target.restoreSetOverlay(before);
    expect(shown(target)).toEqual({ A: 9, C: 3 });
    target.restoreSetOverlay(after);
    expect(shown(target)).toEqual({ B: 2 });
  });

  it('keeps the edits that a replay target made in a set of its file', () => {
    const session = open(false), target = open(true);
    act.create(session, { A: 1 });
    const cursor = session.getMutationCount();
    act.create(session, { B: 2 });
    act.set(target, 'A', 9);
    target.applyMutations(session.getMutations(cursor));
    expect(shown(target)).toEqual({ A: 9, B: 2 });
  });

  it('drops the edit of a file set when a copied set hides that set', () => {
    const session = open(false), target = open(true);
    const copied = act.create(session, { B: 2 }).setOverlay!.after;
    copied.masked = true;
    session.restoreSetOverlay(copied);
    act.set(target, 'A', 9);
    target.importMutations(session.exportMutations());
    expect(shown(target)).toEqual({ B: 2 });
  });

  it('agrees in 400 fixed random sessions, their replay and the replay onto another session', () => {
    let seed = 23;
    const next = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % below;
    };
    const edit = (view: MutablePropertyView, steps: string[]) => {
      for (let count = 1 + next(5); count > 0; count--) {
        const step = next(5), name = NAMES[next(3)], value = 1 + next(9);
        steps.push(`${['set', 'delete', 'create', 'create', 'drop'][step]} ${name}`);
        if (step === 0) act.set(view, name, value);
        else if (step === 1) act.delete(view, name);
        else if (step === 4) act.drop(view);
        else act.create(view, Object.fromEntries(NAMES.filter(() => next(2)).map(member => [member, 1 + next(9)])));
        shown(view, steps.join(', '));
      }
    };
    for (let index = 0; index < 400; index++) {
      const inFile = next(2) === 0, steps = [`case ${index}, ${inFile ? 'in file' : 'new'}`];
      const session = open(inFile), fresh = open(inFile), other = open(inFile);
      edit(session, steps);
      fresh.importMutations(session.exportMutations());
      expect(shown(fresh, steps.join(', ')), steps.join(', ')).toEqual(shown(session));
      edit(other, steps);
      other.importMutations(session.exportMutations());
      shown(other, `replayed onto another session: ${steps.join(', ')}`);
    }
  });
});
