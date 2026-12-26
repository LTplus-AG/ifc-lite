/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15109: a quantity whose file unit cannot be read (or has a non-standard SI
 * scale, such as a 0.3 m FOOT) must not silently inherit another file's unit
 * when the journal is loaded before `setQuantityExtractor` connects that file.
 */

import { describe, expect, it } from 'vitest';
import { QuantityType, type Quantity } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayQuantityMutation } from './quantity-replay.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { Mutation } from './types.js';

const SET = 'Q';
const HASH = 'a'.repeat(64);
const open = (q?: Quantity) => [{ name: SET, quantities: q ? [q] : [] }];
const length = (extra: Partial<Quantity> = {}): Quantity => ({ name: 'L', type: QuantityType.Length, value: 30, ...extra });

const UNREADABLE = length({ explicitUnitUnresolved: true });
const CM = length({ explicitUnit: 'cm', explicitUnitSiScale: 1e-2 });
const MM = length({ explicitUnit: 'mm', explicitUnitSiScale: 1e-3 });
const ODD = length({ explicitUnit: 'ft', explicitUnitSiScale: 0.3 });
const FOOT = length({ explicitUnit: 'ft', explicitUnitSiScale: 0.3048 });
const AREA_CM2: Quantity = { name: 'L', type: QuantityType.Area, value: 30, explicitUnit: 'cm²', explicitUnitSiScale: 1e-4 };

function connected(q?: Quantity) {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => open(q));
  return view;
}

/** Records whose undo or redo writes a value in the unit `source` states. */
function recordsFor(source: Quantity): Array<[string, Mutation, 'undo' | 'redo']> {
  const make = () => connected(source);
  const repeatedUndo = make();
  repeatedUndo.setQuantity(1, SET, 'L', 31, QuantityType.Length, source.explicitUnit);
  return [
    ['value-only edit', make().setQuantity(1, SET, 'L', 31, QuantityType.Length), 'redo'],
    ...(source.explicitUnit ? [['repeated symbol edit', make().setQuantity(1, SET, 'L', 31, QuantityType.Length, source.explicitUnit), 'redo'] as [string, Mutation, 'undo' | 'redo']] : []),
    ['undo of unit change', make().setQuantity(1, SET, 'L', 3, QuantityType.Length, 'cm'), 'undo'],
    ...(source.explicitUnit ? [['undo after repeated symbol', repeatedUndo.setQuantity(1, SET, 'L', 3, QuantityType.Length, 'cm'), 'undo'] as [string, Mutation, 'undo' | 'redo']] : []),
  ];
}

describe('#15109 late-connected quantity file units: A-before-B vs B-before-A', () => {
  it('refuses an unreadable file unit when file B (cm) is connected after importMutations', () => {
    const source = connected(UNREADABLE);
    source.setQuantity(1, SET, 'L', 31, QuantityType.Length);
    const journal = source.exportMutations();

    // Order A (file B first, then journal): throws.
    const fileFirst = connected(CM);
    expect(() => fileFirst.importMutations(journal)).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1: the record has no symbol for it, and this file does not state such a unit there.',
    );

    // Order B (journal first, then file B): must refuse the same way and never expose cm.
    const journalFirst = new MutablePropertyView(null, 'm');
    journalFirst.importMutations(journal);
    expect(() => journalFirst.setQuantityExtractor(() => open(CM))).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1: the record has no symbol for it, and this file does not state such a unit there.',
    );
    expect(journalFirst.hasQuantityBase()).toBe(false);
    expect(journalFirst.getQuantitiesForEntity(1)[0].quantities[0].explicitUnit).toBeUndefined();

    // Passing file B directly via baseProvider (including an explicit empty source `() => []`)
    // must refuse identically to `setQuantityExtractor`, while disconnected reads without a baseProvider stay usable.
    expect(() => journalFirst.getQuantitiesForEntity(1, () => open(CM))).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1: the record has no symbol for it, and this file does not state such a unit there.',
    );
    expect(() => journalFirst.getQuantitiesForEntity(1, () => [])).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1: the record has no symbol for it, and this file does not state such a unit there.',
    );
    expect(() => journalFirst.setQuantityExtractor(() => [])).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1: the record has no symbol for it, and this file does not state such a unit there.',
    );
    expect(journalFirst.hasQuantityBase()).toBe(false);
    expect(journalFirst.getQuantitiesForEntity(1)[0].quantities[0]).toEqual({
      name: 'L', type: QuantityType.Length, value: 31, unit: undefined,
    });
  });

  it.each([
    ['states mm there', MM],
    ['states no unit there', length()],
    ['has another kind there', { ...AREA_CM2, explicitUnit: undefined, explicitUnitSiScale: undefined, explicitUnitUnresolved: true }],
    ['does not have the quantity', undefined],
  ] as const)('refuses an unreadable file unit when late-connected file B %s', (_label, fileB) => {
    const source = connected(UNREADABLE);
    source.setQuantity(1, SET, 'L', 31, QuantityType.Length);

    const view = new MutablePropertyView(null, 'm');
    view.importMutations(source.exportMutations());
    expect(() => view.setQuantityExtractor(() => open(fileB))).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1',
    );
    expect(view.hasQuantityBase()).toBe(false);
  });

  it('accepts an unreadable file unit when the matching unreadable file is connected later', () => {
    const source = connected(UNREADABLE);
    source.setQuantity(1, SET, 'L', 31, QuantityType.Length);
    const journal = source.exportMutations();

    const fileFirst = connected(UNREADABLE);
    fileFirst.importMutations(journal);

    const journalFirst = new MutablePropertyView(null, 'm');
    journalFirst.importMutations(journal);
    journalFirst.setQuantityExtractor(() => open(UNREADABLE));
    expect(journalFirst.getQuantitiesForEntity(1)).toEqual(fileFirst.getQuantitiesForEntity(1));
    expect(journalFirst.getQuantityMutation(1, SET, 'L')).toEqual(fileFirst.getQuantityMutation(1, SET, 'L'));
  });

  describe.each(recordsFor(ODD))('0.3 m FOOT (%s) loaded before another file', (_label, record, direction) => {
    it.each([
      ['states standard 0.3048 m ft', FOOT],
      ['states cm', CM],
      ['states no unit', length()],
      ['does not have the quantity', undefined],
    ] as const)('refuses when late-connected file B %s', (_b, fileB) => {
      const view = new MutablePropertyView(null, 'm');
      replayQuantityMutation(view, JSON.parse(JSON.stringify(record)), direction);
      expect(() => view.setQuantityExtractor(() => open(fileB))).toThrow('the recorded "ft" is 0.3 in SI units');
      expect(view.hasQuantityBase()).toBe(false);
    });

    it('matches connected-first order when the matching 0.3 m FOOT file connects later', () => {
      const fileFirst = connected(ODD);
      replayQuantityMutation(fileFirst, JSON.parse(JSON.stringify(record)), direction);

      const journalFirst = new MutablePropertyView(null, 'm');
      replayQuantityMutation(journalFirst, JSON.parse(JSON.stringify(record)), direction);
      journalFirst.setQuantityExtractor(() => open(ODD));
      expect(journalFirst.getQuantitiesForEntity(1)).toEqual(fileFirst.getQuantitiesForEntity(1));
      expect(journalFirst.getQuantityMutation(1, SET, 'L')).toEqual(fileFirst.getQuantityMutation(1, SET, 'L'));
      // Exported journal after late connect must carry the same unit metadata (refusing FOOT, matching ODD).
      const exported = journalFirst.exportMutations();
      expect(() => connected(FOOT).importMutations(exported)).toThrow('the recorded "ft" is 0.3 in SI units');
      const roundTripped = connected(ODD);
      roundTripped.importMutations(exported);
      expect(roundTripped.getQuantitiesForEntity(1)).toEqual(fileFirst.getQuantitiesForEntity(1));
    });
  });

  describe.each(recordsFor(FOOT))('standard 0.3048 m FOOT (%s) loaded before another file', (_label, record, direction) => {
    it('refuses when late-connected file B states a 0.3 m FOOT', () => {
      const view = new MutablePropertyView(null, 'm');
      replayQuantityMutation(view, JSON.parse(JSON.stringify(record)), direction);
      expect(() => view.setQuantityExtractor(() => open(ODD))).toThrow('the recorded "ft" is 0.3048 in SI units');
      expect(view.hasQuantityBase()).toBe(false);
      expect(() => view.getQuantitiesForEntity(1, () => open(ODD))).toThrow('the recorded "ft" is 0.3048 in SI units');
    });

    it.each([
      ['states cm', CM],
      ['states no unit', length()],
      ['states standard ft', FOOT],
      ['does not have the quantity', undefined],
    ] as const)('matches connected-first order when late-connected file B %s', (_b, fileB) => {
      const fileFirst = connected(fileB);
      replayQuantityMutation(fileFirst, JSON.parse(JSON.stringify(record)), direction);

      const journalFirst = new MutablePropertyView(null, 'm');
      replayQuantityMutation(journalFirst, JSON.parse(JSON.stringify(record)), direction);
      journalFirst.setQuantityExtractor(() => open(fileB));
      expect(journalFirst.getQuantitiesForEntity(1)).toEqual(fileFirst.getQuantitiesForEntity(1));
    });
  });

  it('preserves recorded unit constraints across a 2-hop disconnected exportMutations relay', () => {
    for (const [sourceQ, targetQ, expected] of [
      [UNREADABLE, CM, 'the record has no symbol for it'],
      [ODD, FOOT, 'the recorded "ft" is 0.3 in SI units'],
      [FOOT, ODD, 'the recorded "ft" is 0.3048 in SI units'],
    ] as const) {
      const source = connected(sourceQ);
      source.setQuantity(1, SET, 'L', 31, QuantityType.Length);

      const relay = new MutablePropertyView(null, 'm');
      relay.importMutations(source.exportMutations());
      const relayedJournal = relay.exportMutations();

      const target = connected(targetQ);
      expect(() => target.importMutations(relayedJournal)).toThrow(expected);
    }
  });

  it('keeps the constraint across a disconnected value-only edit, and clears it on explicit unit or deletion', () => {
    const source = connected(UNREADABLE);
    source.setQuantity(1, SET, 'L', 31, QuantityType.Length);
    const journal = source.exportMutations();

    // Another value-only edit while still disconnected still depends on File A's unreadable unit.
    const stillUnreadable = new MutablePropertyView(null, 'm');
    stillUnreadable.importMutations(journal);
    stillUnreadable.setQuantity(1, SET, 'L', 40, QuantityType.Length);
    expect(() => stillUnreadable.setQuantityExtractor(() => open(CM))).toThrow('Cannot restore the unit of quantity "Q.L" on #1');

    // Naming an explicit unit (or removing the unit) replaces the unreadable unit -> File B connects cleanly.
    const namedUnit = new MutablePropertyView(null, 'm');
    namedUnit.importMutations(journal);
    namedUnit.setQuantity(1, SET, 'L', 40, QuantityType.Length, 'mm');
    namedUnit.setQuantityExtractor(() => open(CM));
    expect(namedUnit.getQuantitiesForEntity(1)[0].quantities[0]).toEqual({
      name: 'L', type: QuantityType.Length, value: 40, unit: 'mm',
    });

    const removedUnit = new MutablePropertyView(null, 'm');
    removedUnit.importMutations(journal);
    removedUnit.setQuantity(1, SET, 'L', 40, QuantityType.Length, null);
    removedUnit.setQuantityExtractor(() => open(CM));
    expect(removedUnit.getQuantitiesForEntity(1)[0].quantities[0]).toEqual({
      name: 'L', type: QuantityType.Length, value: 40, unit: undefined,
    });

    // Deleting the quantity before connecting File B clears the unreadable-unit constraint,
    // so File B connects cleanly and keeps Q.L deleted (never File A's 31, #14977).
    // Removing that mutation (undo) brings back File B's own quantity and unit, never File A's 31 or constraint.
    const deleted = new MutablePropertyView(null, 'm');
    deleted.importMutations(journal);
    deleted.deleteQuantity(1, SET, 'L');
    deleted.setQuantityExtractor(() => open(CM));
    expect(deleted.getQuantitiesForEntity(1)).toEqual([]);
    expect(deleted.getQuantityMutation(1, SET, 'L')).toEqual({ operation: 'DELETE' });
    deleted.removeQuantityMutation(1, SET, 'L');
    expect(deleted.getQuantitiesForEntity(1)).toEqual(open(CM));

    // Undoing that deletion brings the unreadable-unit edit back, so File B refuses again.
    const undone = new MutablePropertyView(null, 'm');
    undone.importMutations(journal);
    const undoneDel = undone.deleteQuantity(1, SET, 'L')!;
    undone.restoreSetOverlay(undoneDel.setOverlay!.before);
    expect(() => undone.setQuantityExtractor(() => open(CM))).toThrow('Cannot restore the unit of quantity "Q.L" on #1');

    // Dropping the mutation before connecting also reverts to File B's own unmodified quantity.
    const dropped = new MutablePropertyView(null, 'm');
    dropped.importMutations(journal);
    dropped.removeQuantityMutation(1, SET, 'L');
    dropped.setQuantityExtractor(() => open(CM));
    expect(dropped.getQuantitiesForEntity(1)).toEqual(open(CM));
  });

  it('does not carry a disconnected inherited unit across a kind change onto another kind', () => {
    const source = connected(ODD);
    source.setQuantity(1, SET, 'L', 31, QuantityType.Length);

    const view = new MutablePropertyView(null, 'm');
    view.importMutations(source.exportMutations());
    view.setQuantity(1, SET, 'L', 7, QuantityType.Area);
    view.setQuantityExtractor(() => open(AREA_CM2));
    expect(view.getQuantitiesForEntity(1)[0].quantities[0]).toEqual({
      name: 'L', type: QuantityType.Area, value: 7, unit: undefined,
    });
  });

  it('validates all pending rows atomically before mutating state or installing the extractor', () => {
    const s1 = connected(MM);
    s1.setQuantity(1, SET, 'L', 31, QuantityType.Length);
    const s2 = connected(UNREADABLE);
    s2.setQuantity(2, SET, 'L', 41, QuantityType.Length);

    const view = new MutablePropertyView(null, 'm');
    view.importMutations(s1.exportMutations());
    view.importMutations(s2.exportMutations());
    const row1Before = structuredClone(view.getQuantityMutation(1, SET, 'L'));

    expect(() => view.setQuantityExtractor(id => open(id === 1 ? MM : CM))).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #2',
    );
    expect(view.hasQuantityBase()).toBe(false);
    expect(view.getQuantityMutation(1, SET, 'L')).toEqual(row1Before);
  });

  it('preserves deferred unit constraints across snapshotOverlay and restoreOverlay', () => {
    const source = connected(UNREADABLE);
    source.setQuantity(1, SET, 'L', 31, QuantityType.Length);

    const view = new MutablePropertyView(null, 'm');
    view.importMutations(source.exportMutations());
    const snap = snapshotOverlay(view, { sourceContentHash: HASH });

    const restored = new MutablePropertyView(null, 'm');
    restoreOverlay(restored, snap, { sourceContentHash: HASH });
    expect(() => restored.setQuantityExtractor(() => open(CM))).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1',
    );
  });

  it('settles many pending file-unit edits in a single history pass without quadratic rescans', () => {
    const N = 400;
    const source = new MutablePropertyView(null, 'm');
    source.setQuantityExtractor(() => open(ODD));
    for (let id = 1; id <= N; id++) source.setQuantity(id, SET, 'L', 30 + id, QuantityType.Length);
    const journal = source.exportMutations();

    const view = new MutablePropertyView(null, 'm');
    view.importMutations(journal);
    view.setQuantityExtractor(() => open(ODD));
    for (const id of [1, Math.floor(N / 2), N]) {
      expect(view.getQuantitiesForEntity(id)[0].quantities[0]).toMatchObject({
        value: 30 + id, unit: undefined, explicitUnit: 'ft', explicitUnitSiScale: 0.3,
      });
      expect(view.getQuantityMutation(id, SET, 'L')).toMatchObject({ unit: undefined, unitRemoved: false });
    }
    const replayed = new MutablePropertyView(null, 'm');
    replayed.setQuantityExtractor(() => open(FOOT));
    expect(() => replayed.importMutations(view.exportMutations())).toThrow('the recorded "ft" is 0.3 in SI units');
  });

  it('retains recorded unitSiScale after settling against another file so reimport refuses changed unit size', () => {
    const source = connected(FOOT);
    source.setQuantity(1, SET, 'L', 31, QuantityType.Length);
    const journal = source.exportMutations();

    // Order B: disconnected -> settle against cm -> exportMutations -> reimport into 0.3 m ft must refuse.
    const late = new MutablePropertyView(null, 'm');
    late.importMutations(journal);
    late.setQuantityExtractor(() => open(CM));
    const exportedLate = late.exportMutations();
    expect(JSON.parse(exportedLate).mutations[0]).toMatchObject({ unit: 'ft', unitSiScale: 0.3048 });
    expect(() => connected(ODD).importMutations(exportedLate)).toThrow('the recorded "ft" is 0.3048 in SI units');
    const okOnFoot = connected(FOOT);
    okOnFoot.importMutations(exportedLate);
    expect(okOnFoot.getQuantitiesForEntity(1)[0].quantities[0]).toMatchObject({ value: 31, explicitUnit: 'ft', explicitUnitSiScale: 0.3048 });

    // Order A: connected cm -> importMutations -> exportMutations -> reimport into 0.3 m ft must also refuse.
    const early = connected(CM);
    early.importMutations(journal);
    const exportedEarly = early.exportMutations();
    expect(JSON.parse(exportedEarly).mutations[0]).toMatchObject({ unit: 'ft', unitSiScale: 0.3048 });
    expect(() => connected(ODD).importMutations(exportedEarly)).toThrow('the recorded "ft" is 0.3048 in SI units');

    // Override to mm AFTER settlement on cm, then undo, then export/reimport into 0.3 m ft — both connection orders.
    for (const [order, view] of [['late', late], ['early', early]] as const) {
      const override = view.setQuantity(1, SET, 'L', 40, QuantityType.Length, 'mm');
      expect(override, order).toMatchObject({ oldValue: 31, oldUnit: 'ft', oldUnitSiScale: 0.3048 });
      expect(() => replayQuantityMutation(connected(ODD), JSON.parse(JSON.stringify(override)), 'undo')).toThrow(
        'the recorded "ft" is 0.3048 in SI units',
      );
      for (const skipHistory of [false, true] as const) {
        const clone = order === 'late' ? new MutablePropertyView(null, 'm') : connected(CM);
        clone.importMutations(journal);
        if (order === 'late') clone.setQuantityExtractor(() => open(CM));
        const mmEdit = clone.setQuantity(1, SET, 'L', 40, QuantityType.Length, 'mm');
        replayQuantityMutation(clone, JSON.parse(JSON.stringify(mmEdit)), 'undo', skipHistory);
        expect(() => connected(ODD).importMutations(clone.exportMutations())).toThrow('the recorded "ft" is 0.3048 in SI units');
        const okFoot = connected(FOOT);
        okFoot.importMutations(clone.exportMutations());
        expect(okFoot.getQuantitiesForEntity(1)[0].quantities[0]).toMatchObject({ value: 31, explicitUnit: 'ft', explicitUnitSiScale: 0.3048 });
      }
    }
  });

  it.each([true, false] as const)('undoing a disconnected unit override restores the pending unit requirement and journal round-trip (skipHistory=%s)', (skipHistory) => {
    // 1. Unreadable file unit -> write mm -> undo -> connect cm must still refuse; journal round-trip must also refuse cm.
    const srcUnreadable = connected(UNREADABLE);
    srcUnreadable.setQuantity(1, SET, 'L', 31, QuantityType.Length);
    const unreadableJournal = srcUnreadable.exportMutations();

    const view = new MutablePropertyView(null, 'm');
    view.importMutations(unreadableJournal);
    const override = view.setQuantity(1, SET, 'L', 40, QuantityType.Length, 'mm');
    expect(override).toMatchObject({ oldValue: 31, oldUnit: null, oldUnitFromFile: true });
    expect(override.oldUnitRemoved).toBeUndefined();

    replayQuantityMutation(view, JSON.parse(JSON.stringify(override)), 'undo', skipHistory);
    expect(() => view.setQuantityExtractor(() => open(CM))).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1: the record has no symbol for it, and this file does not state such a unit there.',
    );
    expect(view.hasQuantityBase()).toBe(false);

    const exported = view.exportMutations();
    expect(() => connected(CM).importMutations(exported)).toThrow('the record has no symbol for it');
    const okUnreadable = connected(UNREADABLE);
    okUnreadable.importMutations(exported);
    expect(okUnreadable.getQuantitiesForEntity(1)[0].quantities[0]).toMatchObject({ ...UNREADABLE, value: 31 });

    // Connecting cm while mm override is active, then undoing the mm override, must also refuse instead of clearing cm.
    const connectedThenUndo = new MutablePropertyView(null, 'm');
    connectedThenUndo.importMutations(unreadableJournal);
    const activeOverride = connectedThenUndo.setQuantity(1, SET, 'L', 40, QuantityType.Length, 'mm');
    connectedThenUndo.setQuantityExtractor(() => open(CM));
    expect(() => replayQuantityMutation(connectedThenUndo, JSON.parse(JSON.stringify(activeOverride)), 'undo', skipHistory)).toThrow(
      'Cannot restore the unit of quantity "Q.L" on #1: the record has no symbol for it, and this file does not state such a unit there.',
    );

    // 2. 0.3 m FOOT (both inherited and repeated symbol) -> write mm -> undo -> connect standard 0.3048 m ft must still refuse.
    for (const unitArg of [undefined, 'ft'] as const) {
      const srcOdd = connected(ODD);
      srcOdd.setQuantity(1, SET, 'L', 31, QuantityType.Length, unitArg);
      const oddView = new MutablePropertyView(null, 'm');
      oddView.importMutations(srcOdd.exportMutations());
      const oddOverride = oddView.setQuantity(1, SET, 'L', 40, QuantityType.Length, 'mm');
      expect(oddOverride).toMatchObject({ oldValue: 31, oldUnit: 'ft', oldUnitSiScale: 0.3 });
      if (unitArg === undefined) expect(oddOverride.oldUnitFromFile).toBe(true);
      else expect(oddOverride.oldUnitFromFile).toBeUndefined();

      replayQuantityMutation(oddView, JSON.parse(JSON.stringify(oddOverride)), 'undo', skipHistory);
      expect(() => oddView.setQuantityExtractor(() => open(FOOT))).toThrow('the recorded "ft" is 0.3 in SI units');
      expect(oddView.hasQuantityBase()).toBe(false);
      expect(() => connected(FOOT).importMutations(oddView.exportMutations())).toThrow('the recorded "ft" is 0.3 in SI units');
      oddView.setQuantityExtractor(() => open(ODD));
      expect(oddView.getQuantitiesForEntity(1)[0].quantities[0]).toMatchObject({ value: 31, explicitUnit: 'ft', explicitUnitSiScale: 0.3 });
    }
  });
});
