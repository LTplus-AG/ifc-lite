/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Whose rows a whole-set record holds, also one that an earlier version wrote (#14584, #14841). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { quantityKey, type Mutation, type QuantityMutation, type SetOverlaySnapshot } from './types.js';

type Sets = Record<string, Record<string, number>>;
type Kind = SetOverlaySnapshot['kind'];
const quantityType = QuantityType.Count, type = PropertyValueType.Real, options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
function open(file: Sets): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  const sets = Object.entries(file).map(([name, members]) => ({ name, globalId: `g-${name}`, members: Object.entries(members) }));
  view.setOnDemandExtractor(() => sets.map(({ members, ...set }) => ({ ...set, properties: members.map(([name, value]) => ({ name, value, type })) })));
  view.setQuantityExtractor(() => sets.map(({ members, ...set }) => ({ ...set, quantities: members.map(([name, value]) => ({ name, value, type: quantityType })) })));
  return view;
}
const listed = (view: MutablePropertyView, kind: Kind = 'quantity', id = 1): Record<string, Record<string, unknown>> => Object.fromEntries(kind === 'property'
  ? view.getForEntity(id).map(set => [set.name, Object.fromEntries(set.properties.map(p => [p.name, p.value]))])
  : view.getQuantitiesForEntity(id).map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))]));
const create = (view: MutablePropertyView, members: Record<string, number>) => view.createQuantitySet(1, 'Q',
  Object.entries(members).map(([name, value]) => ({ name, value, quantityType }))).setOverlay!;
const sidesOf = (view: MutablePropertyView) => (view.getMutations().at(-1) as Mutation).setOverlay!;

describe('rows of a set whose name starts with the edited one', () => {
  it.each(['create', 'delete'] as const)('keep every later edit when a set is undone and redone: %s', what => {
    const view = open({ Q: { B: 1 }, 'Q:X': { A: 2, C: 3 } });
    view.setQuantity(1, 'Q:X', 'A', 9);
    const { before, after } = what === 'create' ? create(view, { B: 5 }) : view.deleteQuantitySet(1, 'Q').setOverlay!;
    // One edit changed since, one added since.
    view.setQuantity(1, 'Q:X', 'A', 10);
    view.setQuantity(1, 'Q:X', 'C', 11);
    for (const side of [before, after, before, after]) {
      view.restoreSetOverlay(side);
      expect(listed(view)['Q:X']).toEqual({ A: 10, C: 11 });
    }
  });

  it('stay reset when the edit was undone in between', () => {
    const view = open({ 'Q:X': { A: 2 } });
    view.setQuantity(1, 'Q:X', 'A', 9);
    const { before } = create(view, { B: 5 });
    view.removeQuantityMutation(1, 'Q:X', 'A');
    view.restoreSetOverlay(before);
    expect(listed(view)).toEqual({ 'Q:X': { A: 2 } });
  });

  it.each(['before', 'after'] as const)('stay reset in a saved session that is opened again: %s', side => {
    const file = { 'Q:X': { A: 2 } }, session = open(file), reopened = open(file);
    session.setQuantity(1, 'Q:X', 'A', 9);
    create(session, { B: 5 });
    session.removeQuantityMutation(1, 'Q:X', 'A');
    restoreOverlay(reopened, snapshotOverlay(session, options), options);
    reopened.restoreSetOverlay(sidesOf(reopened)[side]);
    expect(listed(reopened)).toEqual({ 'Q:X': { A: 2 }, ...(side === 'after' && { Q: { B: 5 } }) });
  });

  it.each(['in place', 'as a new row'])('stay when a host writes the same joined name into the recorded state %s', how => {
    const view = open({ 'Q:X': { A: 2 } });
    view.setQuantity(1, 'Q:X', 'A', 9);
    const { after } = create(view, { 'X:A': 5 });
    if (after.kind !== 'quantity') throw new Error('Expected a quantity set');
    if (how === 'in place') after.entries.forEach(([, row]) => { row.value = 7; });
    else after.entries = [[quantityKey(1, 'Q', 'X:A'), { operation: 'SET', value: 7, quantityType }]];
    view.restoreSetOverlay(after);
    expect(view.getQuantityMutation(1, 'Q', 'X:A')?.value).toBe(7);
    expect(listed(view)['Q:X']).toEqual({ A: 9 });
  });
});

/** Sessions that the published versions saved: 4.2.3 says nothing about the rows of another set, 5.4.0 lists them in `otherSets`. */
const saved: Record<string, Record<string, Record<Kind, { journal: Mutation[] }>>> = JSON.parse(readFileSync(new URL('./fixtures/shared-row-sessions.json', import.meta.url), 'utf8'));
interface Expected { file: Sets; opened: Sets; undone: Sets; replayed?: Sets }
const scenarios: Record<string, Expected> = {
  'Q:X edited, then Q created': { file: { 'Q:X': { A: 2 } }, opened: { 'Q:X': { A: 9 }, Q: { B: 5 } }, undone: { 'Q:X': { A: 9 } } },
  'Q edited, then Q:X created': { file: { Q: { 'X:A': 1 } }, opened: { Q: { 'X:A': 9 }, 'Q:X': { B: 5 } }, undone: { Q: { 'X:A': 9 } } },
  'Q:X edited, then Q deleted': { file: { Q: { B: 1 }, 'Q:X': { A: 2 } }, opened: { 'Q:X': { A: 9 } }, undone: { Q: { B: 1 }, 'Q:X': { A: 9 } } },
  'Q edited, then Q created': { file: { Q: { 'X:A': 1, B: 1 } }, opened: { Q: { 'X:A': 9, B: 1, C: 5 } }, undone: { Q: { 'X:A': 9, B: 1 } } },
  // That version gave the row to Q, so the edit of Q:X is not in the session. Its journal still has it.
  'Q:X edited, then Q created with the same key': {
    file: { 'Q:X': { A: 2 } }, opened: { 'Q:X': { A: 2 }, Q: { 'X:A': 5 } }, undone: { 'Q:X': { A: 2 } }, replayed: { 'Q:X': { A: 9 }, Q: { 'X:A': 5 } },
  },
};

describe.each(Object.keys(saved))('a session that version %s saved', version => {
  describe.each(Object.entries(scenarios))('%s', (name, { file, opened, undone, replayed = opened }) => {
    it.each(['property', 'quantity'] as const)('opens, undoes and redoes the %s set without a value of another set', kind => {
      let view = open(file);
      restoreOverlay(view, JSON.stringify(saved[version][name][kind]), options);
      expect(listed(view, kind)).toEqual(opened);
      for (const _ of [1, 2]) {
        view.restoreSetOverlay(sidesOf(view).before);
        expect(listed(view, kind)).toEqual(undone);
        // The owner of each row stays known when this version saves the session.
        const session = snapshotOverlay(view, options);
        view = open(file);
        restoreOverlay(view, session, options);
        expect(listed(view, kind)).toEqual(undone);
        view.restoreSetOverlay(sidesOf(view).after);
        expect(listed(view, kind)).toEqual(opened);
      }
    });

    it.each(['property', 'quantity'] as const)('replays its journal of the %s set', kind => {
      const view = open(file);
      view.importMutations(JSON.stringify({ mutations: saved[version][name][kind].journal }));
      expect(listed(view, kind)).toEqual(replayed);
    });
  });
});

/** The journal says whose a row was at each edit; the rows at the end do not. */
describe.each(Object.keys(saved))('an earlier edit in a session that version %s saved', version => {
  const reopen = (name: string, kind: Kind, file: Sets) => {
    const view = open(file);
    restoreOverlay(view, JSON.stringify(saved[version][name][kind]), options);
    return { view, undo: (index: number) => view.restoreSetOverlay(view.getMutations()[index].setOverlay!.before) };
  };

  it.each(['property', 'quantity'] as const)('gives no set a %s of one that was deleted later', kind => {
    const { view, undo } = reopen('Q:X added, Q created, then Q:X deleted', kind, { Q: { B: 1 } });
    expect(listed(view, kind)).toEqual({ Q: { B: 1, C: 5 } });
    undo(2);
    expect(listed(view, kind)).toEqual({ Q: { B: 1, C: 5 }, 'Q:X': { A: 9 } });
    undo(1);
    expect(listed(view, kind)).toEqual({ Q: { B: 1 }, 'Q:X': { A: 9 } });
  });

  it.each(['property', 'quantity'] as const)('gives a set back its own %s when another set wrote the same joined name later', kind => {
    const { view, undo } = reopen('Q edited, Q created, then Q:X edited', kind, { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } });
    if (kind === 'property') view.removePropertyMutation(1, 'Q:X', 'A'); else view.removeQuantityMutation(1, 'Q:X', 'A');
    undo(1);
    expect(listed(view, kind)).toEqual({ Q: { 'X:A': 9 }, 'Q:X': { A: 2 } });
  });

  it.each(['property', 'quantity'] as const)('leaves the %s with its set after a creation of another set was undone', kind => {
    const { view } = reopen('Q:X edited, then a creation of Q undone', kind, { 'Q:X': { A: 2 } });
    expect(listed(view, kind)).toEqual({ 'Q:X': { A: 9 } });
    expect(view.getEffectiveChanges(1)).toMatchObject([{ setName: 'Q:X' }]);
  });

  // `Q.X:A` and `Q:X.A` both became 9, with another unit (quantity) or value type (property).
  it.each((['property', 'quantity'] as const).flatMap(kind => ['then a creation of Q undone', 'the later undone, then Q created'].map(what => [kind, what] as const))
    .filter(([kind, what]) => saved[version][`the same value in both, ${what}`][kind]))('tells two edits of the same value apart by the rest of the %s: %s', (kind, what) => {
    const { view, undo } = reopen(`the same value in both, ${what}`, kind, { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } });
    const rows = () => (kind === 'property' ? [view.getPropertyMutation(1, 'Q', 'X:A'), view.getPropertyMutation(1, 'Q:X', 'A')]
      : [view.getQuantityMutation(1, 'Q', 'X:A'), view.getQuantityMutation(1, 'Q:X', 'A')]);
    const second = { value: 9, ...(kind === 'property' ? { valueType: PropertyValueType.Integer } : { quantityType: QuantityType.Length, unit: 'mm' }) };
    expect(rows()).toEqual([undefined, expect.objectContaining(second)]);
    undo(2);
    expect(rows()).toEqual([undefined, expect.objectContaining(second)]);
  });

  it('undoes an imported deletion of a quantity that no reader showed', () => {
    const view = new MutablePropertyView(null, 'm');
    view.importMutations(JSON.stringify({ mutations: saved[version]['Q:X edited, then Q.B deleted'].quantity.journal }));
    const file = { Q: { B: 1, C: 3 }, 'Q:X': { A: 2 } };
    view.setQuantityExtractor(() => open(file).getQuantitiesForEntity(1));
    expect(listed(view)).toEqual({ Q: { C: 3 }, 'Q:X': { A: 9 } });
    const { before, after } = sidesOf(view);
    for (const [side, Q] of [[before, file.Q], [after, { C: 3 }]] as const) {
      view.restoreSetOverlay(side);
      expect(listed(view)).toEqual({ Q, 'Q:X': { A: 9 } });
      expect(view.getQuantityMutation(1, 'Q', 'X:A')).toBeUndefined();
    }
  });
});

describe('a record of an earlier version', () => {
  const file = { 'Q:X': { A: 2 } };
  const session = () => structuredClone(saved['4.2.3']['Q:X edited, then Q created'].quantity) as { journal: Mutation[]; state: Record<string, unknown[]> };
  const reopen = (dto: unknown) => { const view = open(file); restoreOverlay(view, JSON.stringify(dto), options); return view; };

  it('is marked once opened, so that a later edit of the other set changes nothing', () => {
    const view = reopen(session());
    const { before, after } = sidesOf(view);
    expect([before.entries.length, after.entries.length]).toEqual([0, 1]);
    view.removeQuantityMutation(1, 'Q:X', 'A');
    view.restoreSetOverlay(before);
    expect(view.getQuantityMutation(1, 'Q', 'X:A')).toBeUndefined();
    expect(listed(view)).toEqual({ 'Q:X': { A: 2 } });
  });

  it('has a row of its own set where the journal does not say who wrote it', () => {
    const dto = session();
    dto.journal.shift();
    const view = reopen(dto);
    view.restoreSetOverlay(sidesOf(view).before);
    expect(view.getQuantityMutation(1, 'Q', 'X:A')?.value).toBe(9);
  });

  it('has a row that its set wrote, also where the record lists it for another set', () => {
    const dto = structuredClone(saved['5.4.0']['Q edited, Q created, then Q:X edited'].quantity), sides = dto.journal[1].setOverlay!;
    for (const side of [sides.before, sides.after]) Object.assign(side, { otherSets: side.entries.filter(([key]) => key === '1:Q:X:A') });
    const view = reopen(dto);
    view.restoreSetOverlay(view.getMutations()[1].setOverlay!.before);
    expect(view.getQuantityMutation(1, 'Q', 'X:A')?.value).toBe(9);
  });

  it('of properties since 5.3 has only rows of its own', () => {
    const view = reopen(saved['5.4.0']['Q created and redone, then Q deleted'].property);
    view.restoreSetOverlay(sidesOf(view).before);
    expect(listed(view, 'property')).toEqual({ Q: { 'X:A': 9 }, 'Q:X': { A: 2 } });
    expect(view.getPropertyMutation(1, 'Q', 'X:A')?.value).toBe(9);
  });

  it('is read the same for an added element that was deleted', () => {
    const { journal, state, ...dto } = session();
    const { quantities, createdSets } = state as unknown as { quantities: unknown[]; createdSets: { quantity: [number, unknown][] } };
    const rows = {
      properties: [], quantities, attributes: [], positional: [], retype: null, deletedSets: { property: [], quantity: [] },
      createdSets: { property: [], quantity: createdSets.quantity.map(([, set]) => set) }, journal,
    };
    const view = reopen({ ...dto, journal: [], state: { ...state, quantities: [], createdSets: { property: [], quantity: [] }, forgotten: [{ expressId: 1, rows }] } });
    view.restoreNewEntity({ expressId: 1, type: 'IfcWall', attributes: [] });
    expect(listed(view)).toEqual({ 'Q:X': { A: 9 }, Q: { B: 5 } });
    view.restoreSetOverlay(sidesOf(view).before);
    expect(view.getQuantityMutation(1, 'Q', 'X:A')).toBeUndefined();
    expect(listed(view)).toEqual({ 'Q:X': { A: 9 } });
  });

  it('is refused when its list of other rows is malformed', () => {
    for (const otherSets of ['x', ['x'], [['x']], [['x', 1]], null]) {
      const dto = session();
      Object.assign(dto.journal.at(-1)!.setOverlay!.before, { otherSets });
      expect(() => reopen(dto)).toThrow(TypeError);
    }
  });

  it('keeps a row for the latest writer when a set name repeats in the journal', () => {
    const dto = session();
    const first = dto.journal[0]!;
    const createQ = dto.journal[1]!;
    const row: QuantityMutation = { operation: 'SET', value: 9, quantityType, unit: 'm' };
    if (createQ.setOverlay!.before.kind !== 'quantity') throw new Error('Expected a quantity set');
    createQ.setOverlay!.before.entries = [['1:Q:X:A', row]];
    dto.journal = [
      { ...first, id: 'm-q-1', psetName: 'Q', propName: 'X:A', newValue: 9 },
      { ...first, id: 'm-qx-2', psetName: 'Q:X', propName: 'A', newValue: 9, unit: 'm' },
      { ...first, id: 'm-q-3', psetName: 'Q', propName: 'X:A', newValue: 9, unit: 'm' },
      createQ,
    ];
    dto.state.quantities = [[1, 'Q', 'X:A', row]];
    const view = reopen(dto);
    view.restoreSetOverlay(sidesOf(view).before);
    expect(view.getQuantityMutation(1, 'Q', 'X:A')?.value).toBe(9);
  });

  it('refuses non-string journal target names in live and forgotten journals without touching the view', () => {
    for (const field of ['psetName', 'propName'] as const) {
      const dto = session();
      Object.assign(dto.journal[0]!, { [field]: 7 });
      const live = open(file);
      live.setQuantity(1, 'Q:X', 'A', 42);
      const rev = live.getMutationRevision();
      expect(() => restoreOverlay(live, JSON.stringify(dto), { ...options, replace: true })).toThrow(TypeError);
      expect(live.getQuantityMutation(1, 'Q:X', 'A')?.value).toBe(42);
      expect(live.getMutationRevision()).toBe(rev);

      const { journal, state, ...rest } = session();
      Object.assign(journal[0]!, { [field]: 7 });
      const rows = {
        properties: [], quantities: [], attributes: [], positional: [], retype: null,
        deletedSets: { property: [], quantity: [] }, createdSets: { property: [], quantity: [] }, journal,
      };
      const withForgotten = { ...rest, journal: [], state: { ...state, quantities: [], createdSets: { property: [], quantity: [] }, forgotten: [{ expressId: 1, rows }] } };
      expect(() => reopen(withForgotten)).toThrow(TypeError);
    }
  });

  it.each(['property', 'quantity'] as const)('does not move a live %s row on #1 because of an unrelated pre-ownRows whole-set edit on #2', kind => {
    const both = { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } };
    const session = open(both);
    if (kind === 'property') {
      session.setProperty(1, 'Q:X', 'A', 9, type);
      session.removePropertyMutation(1, 'Q:X', 'A');
      session.setProperty(1, 'Q', 'X:A', 9, type, undefined, true);
      session.createQuantitySet(2, 'Z', [{ name: 'L', value: 1, quantityType: QuantityType.Length }]);
    } else {
      session.setQuantity(1, 'Q:X', 'A', 9, quantityType);
      session.removeQuantityMutation(1, 'Q:X', 'A');
      session.setQuantity(1, 'Q', 'X:A', 9, quantityType, undefined, true);
      session.createPropertySet(2, 'Z', [{ name: 'L', value: 1, type }]);
    }
    const dto = JSON.parse(snapshotOverlay(session, options)) as { journal: Mutation[] };
    // Simulate a 5.4.0 (pre-ownRows) whole-set record on #2.
    for (const row of dto.journal) if (row.setOverlay) {
      delete row.setOverlay.before.ownRows;
      delete row.setOverlay.after.ownRows;
    }
    const reopened = open(both);
    restoreOverlay(reopened, JSON.stringify(dto), options);
    expect(listed(reopened, kind)).toEqual({ Q: { 'X:A': 9 }, 'Q:X': { A: 2 } });

    // Even if Q:X.A = 9 is still active (not undone) and another entity has an old whole-set record, #1's Q.X:A = 9 stays with Q.
    delete dto.journal[0]!.undone;
    const reopenedActive = open(both);
    restoreOverlay(reopenedActive, JSON.stringify(dto), options);
    expect(listed(reopenedActive, kind)).toEqual({ Q: { 'X:A': 9 }, 'Q:X': { A: 2 } });
  });

  it.each(['property', 'quantity'] as const)('ignores undone %s writes when settling a live row, while still repairing genuine legacy misattribution', kind => {
    const both = { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } };
    const base = structuredClone(saved['4.2.3']['Q:X edited, then a creation of Q undone'][kind]) as { journal: Mutation[] };
    // Genuine legacy misattribution (writer Q:X is active) is still repaired to Q:X.A = 9.
    const repaired = open(both);
    restoreOverlay(repaired, JSON.stringify(base), options);
    expect(listed(repaired, kind)).toEqual({ Q: { 'X:A': 1 }, 'Q:X': { A: 9 } });

    // Once Q:X's write is marked undone, it must not steal the live Q.X:A = 9 row even with Q's legacy record on #1.
    const withUndone = structuredClone(base);
    withUndone.journal[0]!.undone = true;
    const kept = open(both);
    restoreOverlay(kept, JSON.stringify(withUndone), options);
    expect(listed(kept, kind)).toEqual({ Q: { 'X:A': 9 }, 'Q:X': { A: 2 } });
  });

  it.each([
    ['quantity', '5.4.0'],
    ['property', '4.2.3'],
  ] as const)('does not fall back to an active %s writer with incompatible unit/type after the matching writer was undone', (kind, ver) => {
    const both = { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } };
    const dto = structuredClone(saved[ver]['the same value in both, then a creation of Q undone'][kind]) as { journal: Mutation[] };
    // Make journal[0] an active Q:X write with the same number (9) but a different unit (cm vs mm) or valueType (Real vs Integer),
    // and mark journal[1] (the matching 9 mm / 9 Integer write on Q:X) undone.
    dto.journal[0]!.psetName = 'Q:X';
    dto.journal[0]!.propName = 'A';
    dto.journal[0]!.oldValue = 2;
    dto.journal[1]!.undone = true;
    const reopened = open(both);
    restoreOverlay(reopened, JSON.stringify(dto), options);
    expect(listed(reopened, kind)).toEqual({ Q: { 'X:A': 9 }, 'Q:X': { A: 2 } });
  });
});
