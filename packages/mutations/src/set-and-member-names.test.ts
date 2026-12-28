/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Q:X` with the member `A` and `Q` with the member `X:A` are different values, and an edit of one
 * never reads, changes or removes the other (#14841). Each case runs for properties and quantities:
 * in one view, after a journal export and import, and with the session saved and opened after every step.
 */

import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MutablePropertyView, prepareMutationViewMerge, replayPropertyMutation, replayQuantityMutation, restoreOverlay, snapshotOverlay } from './index.js';
import type { Mutation, SetOverlaySnapshot } from './types.js';

type Sets = Record<string, Record<string, number>>;
type Kind = SetOverlaySnapshot['kind'];
const KINDS: Kind[] = ['property', 'quantity'];
const ID = 1;
const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
const parts = (members: Record<string, number>) => Object.entries(members);

/** One model with one element, whose sets are edited as properties or as quantities. */
class Model {
  view: MutablePropertyView;
  constructor(readonly kind: Kind, public file: Sets, private readonly reopenAlways = false, private readonly id = 'm') { this.view = this.fresh(); }

  private fresh(): MutablePropertyView {
    const view = new MutablePropertyView(null, this.id);
    view.setOnDemandExtractor(() => Object.entries(this.kind === 'property' ? this.file : {}).map(([name, members]) => ({
      name, globalId: `g-${name}`, properties: parts(members).map(([member, value]) => ({ name: member, value, type: PropertyValueType.Real })),
    })));
    view.setQuantityExtractor(() => Object.entries(this.kind === 'quantity' ? this.file : {}).map(([name, members]) => ({
      name, globalId: `g-${name}`, quantities: parts(members).map(([member, value]) => ({ name: member, value, type: QuantityType.Count })),
    })));
    return view;
  }
  private step(write: () => unknown): this { write(); return this.reopenAlways ? this.reopen() : this; }
  reopen(): this { return this.open(snapshotOverlay(this.view, options)); }
  open(session: string): this { this.view = this.fresh(); restoreOverlay(this.view, session, options); return this; }
  importJournal(json = this.view.exportMutations()): this { this.view = this.fresh(); this.view.importMutations(json); return this; }

  set(set: string, name: string, value: number, skipHistory = false): this {
    return this.step(() => this.kind === 'property' ? this.view.setProperty(ID, set, name, value, PropertyValueType.Real, undefined, skipHistory)
      : this.view.setQuantity(ID, set, name, value, QuantityType.Count, undefined, skipHistory));
  }
  create(set: string, members: Record<string, number>): this {
    return this.step(() => this.kind === 'property' ? this.view.createPropertySet(ID, set, parts(members).map(([name, value]) => ({ name, value, type: PropertyValueType.Real })))
      : this.view.createQuantitySet(ID, set, parts(members).map(([name, value]) => ({ name, value, quantityType: QuantityType.Count }))));
  }
  drop(set: string): this { return this.step(() => this.kind === 'property' ? this.view.deletePropertySet(ID, set) : this.view.deleteQuantitySet(ID, set)); }
  delete(set: string, name: string): this { return this.step(() => this.kind === 'property' ? this.view.deleteProperty(ID, set, name) : this.view.deleteQuantity(ID, set, name)); }
  forget(set: string, name: string): this { return this.step(() => this.kind === 'property' ? this.view.removePropertyMutation(ID, set, name) : this.view.removeQuantityMutation(ID, set, name)); }
  replay(direction: 'undo' | 'redo', set: string, name?: string): this {
    const found = this.view.getMutations().filter(row => row.psetName === set && row.propName === name).at(-1);
    expect(found, `a record of ${set} ${name ?? ''}`).toBeDefined();
    return this.apply(found as Mutation, direction);
  }
  private apply(record: Mutation, direction: 'undo' | 'redo'): this {
    return this.step(() => record.setOverlay ? this.view.restoreSetOverlay(record.setOverlay[direction === 'undo' ? 'before' : 'after'])
      : this.kind === 'property' ? replayPropertyMutation(this.view, record, direction, true) : replayQuantityMutation(this.view, record, direction, true));
  }
  undo(set: string, name?: string): this { return this.replay('undo', set, name); }
  redo(set: string, name?: string): this { return this.replay('redo', set, name); }
  undoAll(): this { for (const record of [...this.view.getMutations()].reverse()) this.apply(record, 'undo'); return this; }

  row(set: string, name: string) { return this.kind === 'property' ? this.view.getPropertyMutation(ID, set, name) : this.view.getQuantityMutation(ID, set, name); }
  shown(): Sets {
    const sets = this.kind === 'property'
      ? this.view.getForEntity(ID).map(set => [set.name, set.properties.map(member => [member.name, member.value])] as const)
      : this.view.getQuantitiesForEntity(ID).map(set => [set.name, set.quantities.map(member => [member.name, member.value])] as const);
    const shown = Object.fromEntries(sets.map(([name, members]) => [name, Object.fromEntries(members) as Record<string, number>]));
    expect(sets).toHaveLength(Object.keys(shown).length);
    // Looking a property up says the same as the list.
    if (this.kind === 'property') for (const [set, members] of Object.entries(shown)) for (const [name, value] of parts(members)) {
      expect(this.view.getPropertyValue(ID, set, name), `${set} / ${name}`).toBe(value);
    }
    return shown;
  }
}

interface Case {
  file: Sets;
  edits: (model: Model) => unknown;
  /** Undo and redo, and edits that no journal carries. */
  later?: (model: Model) => unknown;
  expected: Sets;
}

const cases: Record<string, Case> = {
  'two values with one joined name each keep their own': {
    file: {}, edits: m => m.set('Q:X', 'A', 9).set('Q', 'X:A', 7),
    expected: { 'Q:X': { A: 9 }, Q: { 'X:A': 7 } },
  },
  'also as edits of the file': {
    file: { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } }, edits: m => m.set('Q', 'X:A', 7).set('Q:X', 'A', 9),
    expected: { Q: { 'X:A': 7 }, 'Q:X': { A: 9 } },
  },
  'undoing the later one leaves the earlier one': {
    file: { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } }, edits: m => m.set('Q:X', 'A', 9).set('Q', 'X:A', 7), later: m => m.undo('Q', 'X:A'),
    expected: { Q: { 'X:A': 1 }, 'Q:X': { A: 9 } },
  },
  'undoing the earlier one leaves the later one': {
    file: { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } }, edits: m => m.set('Q:X', 'A', 9).set('Q', 'X:A', 7), later: m => m.undo('Q:X', 'A'),
    expected: { Q: { 'X:A': 7 }, 'Q:X': { A: 2 } },
  },
  'undo and redo of Q.X:A leave another edit of Q': {
    file: { Q: { B: 1 } }, edits: m => m.set('Q', 'X:A', 9), later: m => m.set('Q', 'B', 5, true).undo('Q', 'X:A').redo('Q', 'X:A'),
    expected: { Q: { B: 5, 'X:A': 9 } },
  },
  'a set does not show the quantity of a set whose name goes on after a colon': {
    file: { Q: { Gross: 9 }, 'Q:Part': { Gross: 9 } }, edits: m => m.set('Q:Part', 'Net', 7),
    expected: { Q: { Gross: 9 }, 'Q:Part': { Gross: 9, Net: 7 } },
  },
  'deleting a set created again leaves the row of the other set': {
    file: { Q: { B: 1 }, 'Q:Part': { A: 2 } }, edits: m => m.drop('Q').create('Q', { 'Part:Net': 2 }).set('Q:Part', 'Net', 7).drop('Q'),
    expected: { 'Q:Part': { A: 2, Net: 7 } },
  },
  'deleting a set written again leaves the row of the other set': {
    file: { Q: { B: 1 }, 'Q:Part': { A: 2 } }, edits: m => m.drop('Q').set('Q', 'Part:Net', 2).set('Q:Part', 'Net', 7).drop('Q'),
    expected: { 'Q:Part': { A: 2, Net: 7 } },
  },
  'deleting a set leaves a row that the file’s new name of another set brought': {
    file: { Q: { B: 1 }, R: { A: 2 } },
    edits: m => {
      m.drop('Q').set('Q', 'Own', 5).set('Q', 'Part:Net', 2);
      m.file = { Q: { B: 1 }, 'Q:Part': { A: 2 } };
      m.set('Q:Part', 'Net', 7).drop('Q');
    },
    expected: { 'Q:Part': { A: 2, Net: 7 } },
  },
  'undoing the creation of Q:X leaves the row of Q': {
    file: { Q: { 'X:A': 2 } }, edits: m => m.set('Q', 'X:A', 9).create('Q:X', { B: 5 }), later: m => m.forget('Q:X', 'A').undo('Q:X'),
    expected: { Q: { 'X:A': 9 } },
  },
  'undoing the creation of Q leaves the row of Q:X': {
    file: { 'Q:X': { A: 2 } }, edits: m => m.set('Q:X', 'A', 9).create('Q', { B: 5 }), later: m => m.forget('Q', 'X:A').undo('Q'),
    expected: { 'Q:X': { A: 9 } },
  },
  'undoing a deletion in Q leaves the deletion in Q:X': {
    file: { 'Q:X': { B: 1, C: 2 } }, edits: m => m.delete('Q:X', 'B').set('Q', 'A', 4).delete('Q', 'A'), later: m => m.forget('Q', 'X:B').undo('Q', 'A'),
    expected: { 'Q:X': { C: 2 }, Q: { A: 4 } },
  },
  'undoing the creation of Q removes nothing of a deleted set Q:X and brings nothing of it to Q': {
    file: { Q: { B: 1 }, 'Q:X': { A: 2 } }, edits: m => m.drop('Q:X').create('Q', { C: 5 }),
    later: m => {
      m.set('Q:X', 'A', 7, true).undo('Q');
      expect(m.row('Q:X', 'A')?.value).toBe(7);
      expect(m.row('Q', 'X:A')).toBeUndefined();
    },
    expected: { Q: { B: 1 }, 'Q:X': { A: 7 } },
  },
  'a creation that names X:A leaves the value of Q:X, also after undo and redo': {
    file: { 'Q:X': { A: 2 } }, edits: m => m.set('Q:X', 'A', 9).create('Q', { 'X:A': 5 }), later: m => m.undo('Q').redo('Q'),
    expected: { 'Q:X': { A: 9 }, Q: { 'X:A': 5 } },
  },
};

describe('sets and members whose joined names are the same (#14841)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  for (const kind of KINDS) describe(kind, () => {
    for (const [name, { file, edits, later, expected }] of Object.entries(cases)) {
      it(`${name}: in one view`, () => {
        const model = new Model(kind, file);
        edits(model); later?.(model);
        expect(model.shown()).toEqual(expected);
      });
      it(`${name}: after a journal export and import`, () => {
        const model = new Model(kind, file);
        edits(model); model.importJournal(); later?.(model);
        expect(model.shown()).toEqual(expected);
      });
      it(`${name}: saved and opened after every step`, () => {
        const model = new Model(kind, file, true);
        edits(model); later?.(model);
        expect(model.shown()).toEqual(expected);
      });
    }

    it('lists both edits, and finds each under its own set', () => {
      const model = new Model(kind, { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } }).set('Q', 'X:A', 7).set('Q:X', 'A', 9);
      for (const read of [model, model.reopen()]) {
        expect(read.row('Q', 'X:A')?.value).toBe(7);
        expect(read.row('Q:X', 'A')?.value).toBe(9);
        expect(read.view.getEffectiveChanges().map(({ setName, name, previousValue, newValue }) => [setName, name, previousValue, newValue]))
          .toEqual([['Q:X', 'A', '2', '9'], ['Q', 'X:A', '1', '7']]);
      }
    });

    it('merges two views that each edited one of the two', () => {
      const first = new Model(kind, { Q: { 'X:A': 1 }, 'Q:X': { A: 2 } }).set('Q', 'X:A', 7);
      const second = new Model(kind, first.file, false, 'other').set('Q:X', 'A', 9);
      prepareMutationViewMerge(first.view, [second.view]).commit();
      expect(first.shown()).toEqual({ Q: { 'X:A': 7 }, 'Q:X': { A: 9 } });
    });

    it('keeps the text of the recorded rows and marks them as those of their set', () => {
      const model = new Model(kind, { 'Q:X': { A: 2 } }).set('Q:X', 'A', 9).create('Q', { 'X:B': 5 });
      const { before, after } = (model.view.getMutations().at(-1) as Mutation).setOverlay!;
      expect(before).toMatchObject({ entries: [], ownRows: true });
      expect(after).toMatchObject({ entries: [['1:Q:X:B', { value: 5 }]], ownRows: true });
      expect([before, after].some(side => 'otherSets' in side)).toBe(false);
    });

    it('refuses a saved session with another value as the mark', () => {
      const model = new Model(kind, {}).create('Q', { A: 5 });
      const session = snapshotOverlay(model.view, options);
      expect(session).toContain('"ownRows":true');
      expect(() => new Model(kind, {}).open(session.replace('"ownRows":true', '"ownRows":1'))).toThrow(TypeError);
    });

    it('no two sets and members share a row, whatever characters their names have', () => {
      // A fixed seed, so that a failure can be repeated.
      let seed = 14841;
      const next = (below: number) => { seed = (seed * 48271) % 2147483647; return seed % below; };
      const word = () => Array.from({ length: 1 + next(4) }, () => ':\\:\\AB1,"\0/é'[next(11)]).join('');
      type Names = Map<string, Map<string, number>>;
      const put = (names: Names, set: string, name: string, value: number) => names.set(set, (names.get(set) ?? new Map<string, number>()).set(name, value));
      const plain = (names: Names): Sets => Object.fromEntries([...names].map(([set, members]) => [set, Object.fromEntries(members)]));
      for (let round = 0; round < 12; round++) {
        const wanted: Names = new Map();
        for (let value = 1; value <= 20; value++) put(wanted, word(), word(), -value);
        const file = plain(wanted), model = new Model(kind, file), edits: [string, string][] = [];
        for (let value = 1; value <= 40; value++) {
          // Often a name that an edit before joined differently.
          const [set, name] = edits.length && next(2) ? edits[next(edits.length)] : [word(), word()];
          const joined = `${set}:${name}`, cuts = [...joined].flatMap((char, at) => char === ':' && at > 0 && at < joined.length - 1 ? [at] : []);
          const cut = cuts[next(cuts.length)];
          edits.push([joined.slice(0, cut), joined.slice(cut + 1)]);
          model.set(...edits.at(-1)!, value);
          put(wanted, ...edits.at(-1)!, value);
        }
        const expected = plain(wanted), session = snapshotOverlay(model.view, options), journal = model.view.exportMutations();
        expect(model.shown()).toEqual(expected);
        expect(model.importJournal(journal).shown()).toEqual(expected);
        expect(model.open(session).shown()).toEqual(expected);
        expect(model.undoAll().shown()).toEqual(file);
        // Deleting one set at a time takes only its own members.
        model.open(session);
        for (const set of wanted.keys()) {
          model.drop(set);
          delete expected[set];
          expect(model.shown()).toEqual(expected);
        }
      }
    });
  });
});
