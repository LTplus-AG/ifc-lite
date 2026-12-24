/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo and redo of `Q` leave the rows of `Q:X` alone, whose keys start the same (#14584). */
import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayQuantityMutation } from './quantity-replay.js';
import { quantityKey, type SetOverlaySnapshot } from './types.js';

const quantityType = QuantityType.Count, options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
function open(file: Record<string, Record<string, number>>): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => Object.entries(file).map(([name, members]) => ({ name, globalId: `g-${name}`,
    quantities: Object.entries(members).map(([member, value]) => ({ name: member, value, type: quantityType })) })));
  return view;
}
const listed = (view: MutablePropertyView) => Object.fromEntries(view.getQuantitiesForEntity(1)
  .map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))]));
const create = (view: MutablePropertyView, members: Record<string, number>) => view.createQuantitySet(1, 'Q',
  Object.entries(members).map(([name, value]) => ({ name, value, quantityType }))).setOverlay!;
/** The state as versions before #14584 recorded it: the same rows, without saying whose they are. */
const asBefore = ({ otherSets: _, ...side }: SetOverlaySnapshot) => side as SetOverlaySnapshot;

describe('rows of a set whose name starts with the edited one', () => {
  it.each(['create', 'delete'] as const)('keep every later edit when a set is undone and redone: %s', what => {
    const view = open({ Q: { B: 1 }, 'Q:X': { A: 2, C: 3 } });
    view.setQuantity(1, 'Q:X', 'A', 9);
    const { before, after } = what === 'create' ? create(view, { B: 5 }) : view.deleteQuantitySet(1, 'Q').setOverlay!;
    expect(before.otherSets).toEqual([[quantityKey(1, 'Q:X', 'A'), expect.objectContaining({ value: 9 })]]);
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
    reopened.restoreSetOverlay(reopened.getMutations().at(-1)!.setOverlay![side]);
    expect(listed(reopened)).toEqual({ 'Q:X': { A: 2 }, ...(side === 'after' && { Q: { B: 5 } }) });
  });

  it('do not make undo slow when there are thousands of them', () => {
    const view = open({});
    for (let i = 0; i < 10_000; i++) view.setQuantity(1, 'Q:X', `A${i}`, i, quantityType, undefined, true);
    const { before } = create(view, { B: 5 });
    expect(before.otherSets).toHaveLength(10_000);
    // Against the same undo without marks, so that a busy machine slows both.
    const fastest = (side: SetOverlaySnapshot) => Math.min(...[1, 2, 3].map(() => {
      const start = performance.now();
      view.restoreSetOverlay(side);
      return performance.now() - start;
    }));
    const marked = fastest(before);
    expect(marked).toBeLessThan(10 * fastest(asBefore(before)));
  });
});

describe('a key that two sets share', () => {
  it('is not said to belong to the other set where the edited one has such a member', () => {
    const inFile = open({ Q: { 'X:A': 1 }, 'Q:X': { A: 2 } });
    inFile.setQuantity(1, 'Q:X', 'A', 9);
    expect(inFile.deleteQuantitySet(1, 'Q').setOverlay!.before.otherSets).toBeUndefined();
    const added = open({ 'Q:X': { A: 2 } });
    added.setQuantity(1, 'Q:X', 'A', 9);
    const { before, after } = create(added, { 'X:A': 5 });
    expect([before.otherSets, after.otherSets]).toEqual([undefined, undefined]);
    // The creation took the row, so undo gives it back, also after the row was removed and the session opened again.
    added.removeQuantityMutation(1, 'Q', 'X:A');
    const reopened = open({ 'Q:X': { A: 2 } });
    restoreOverlay(reopened, snapshotOverlay(added, options), options);
    for (const view of [added, reopened]) {
      view.restoreSetOverlay(before);
      expect(listed(view)).toEqual({ 'Q:X': { A: 9 } });
    }
  });

  it('comes back in a saved session for the set with the shorter name when it was removed under the longer one', () => {
    const file = { Q: { 'X:A': 1 } }, session = open(file), reopened = open(file);
    session.setQuantity(1, 'Q', 'X:A', 9);
    session.createQuantitySet(1, 'Q:X', [{ name: 'B', value: 5, quantityType }]);
    session.removeQuantityMutation(1, 'Q:X', 'A');
    restoreOverlay(reopened, snapshotOverlay(session, options), options);
    reopened.restoreSetOverlay(reopened.getMutations().at(-1)!.setOverlay!.before);
    expect(listed(reopened).Q).toEqual({ 'X:A': 9 });
  });

  it.each(['in place', 'as a new row'])('takes the value that a host writes into the recorded state %s', how => {
    const view = open({ 'Q:X': { A: 2 } });
    view.setQuantity(1, 'Q:X', 'A', 9);
    const { after } = create(view, { B: 5 });
    if (after.kind !== 'quantity') throw new Error('Expected a quantity set');
    if (how === 'in place') after.entries.forEach(([, row]) => { row.value = 7; });
    else after.entries = after.entries.map(([key, row]) => [key, { ...row, value: 7 }]);
    view.restoreSetOverlay(after);
    expect(view.getQuantityMutation(1, 'Q', 'X:A')?.value).toBe(7);
  });

  it('keeps its value in a session that an earlier version saved', () => {
    const session = open({ 'Q:X': { A: 2 } }), reopened = open({ 'Q:X': { A: 2 } });
    session.setQuantity(1, 'Q:X', 'A', 9);
    create(session, { B: 5 });
    const saved = JSON.parse(snapshotOverlay(session, options));
    const { setOverlay } = saved.journal.at(-1);
    saved.journal.at(-1).setOverlay = { before: asBefore(setOverlay.before), after: asBefore(setOverlay.after) };
    restoreOverlay(reopened, JSON.stringify(saved), options);
    const { before, after } = reopened.getMutations().at(-1)!.setOverlay!;
    expect(before.otherSets).toBeUndefined();
    for (const side of [before, after, before, after]) {
      reopened.restoreSetOverlay(side);
      expect(listed(reopened)).toEqual({ 'Q:X': { A: 9 }, ...(side === after && { Q: { B: 5 } }) });
    }
  });

  it('brings back one value, not the whole set, when a single edit is undone', () => {
    const view = open({ Q: { 'X:A': 1, B: 1 }, 'Q:X': { A: 2 } });
    view.setQuantity(1, 'Q:X', 'A', 9);
    const edit = view.setQuantity(1, 'Q', 'X:A', 7);
    expect(edit.setOverlay).toBeUndefined();
    view.setQuantity(1, 'Q', 'B', 5, quantityType, undefined, true);
    for (const direction of ['undo', 'redo', 'undo', 'redo'] as const) {
      replayQuantityMutation(view, edit, direction, true);
      expect(listed(view).Q).toEqual({ 'X:A': direction === 'undo' ? 9 : 7, B: 5 });
    }
  });
});

it('refuses a saved session whose list of other rows is malformed', () => {
  const session = open({});
  create(session, { B: 5 });
  for (const otherSets of ['x', ['x'], [['x']], [['x', 1]], null]) {
    const saved = JSON.parse(snapshotOverlay(session, options));
    saved.journal.at(-1).setOverlay.before.otherSets = otherSets;
    expect(() => restoreOverlay(open({}), JSON.stringify(saved), options)).toThrow(TypeError);
  }
});
