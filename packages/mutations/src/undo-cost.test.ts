/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo and redo of many edits do work for the edits they concern only (#15033). Counted in steps, not in time. */

import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType, type QuantitySet } from '@ifc-lite/data';
import { purgeEntityHistory, replaceHistoryRow } from './indexed-mutation-history.js';
import { MutablePropertyView } from './mutable-property-view.js';
import type { QuantityOverlayContext } from './quantity-overlay-ops.js';
import type { Mutation } from './types.js';

const EDITS = 40;
const names = Array.from({ length: EDITS }, (_, i) => `A${i}`);

/** What the view gives to the functions that read its overlay. */
function overlayOf(view: MutablePropertyView): QuantityOverlayContext & { mutationHistory: Mutation[] } {
  const context: unknown = Reflect.get(view, 'overlayContext');
  if (typeof context !== 'function') throw new Error('MutablePropertyView has no overlayContext');
  return context.call(view) as QuantityOverlayContext & { mutationHistory: Mutation[] };
}

describe('undo and redo that name their record', () => {
  it('ask for the state of the overlay only when an earlier edit may show again', () => {
    const view = new MutablePropertyView(null, 'm');
    const prototype: { overlayContext(): unknown } = MutablePropertyView.prototype as never;
    const contexts = vi.spyOn(prototype, 'overlayContext');
    const steps = (run: () => void) => { contexts.mockClear(); run(); return contexts.mock.calls.length; };
    const undo = (row: Mutation, value?: string) => view.replayRecord(row, 'undo', () => value === undefined
      ? view.removeAttributeMutation(row.entityId, 'Name') : view.setAttribute(row.entityId, 'Name', value, undefined, true));
    try {
      const rows = names.map((_, i) => view.setAttribute(i + 1, 'Name', 'New', 'Old'));
      expect(steps(() => { for (const row of rows) undo(row); })).toBe(0);
      expect(view.getMutations().every(row => row.undone)).toBe(true);

      const write = steps(() => { for (const row of rows) view.setAttribute(row.entityId, 'Name', 'Other', undefined, true); });
      expect(steps(() => { for (const row of rows) view.replayRecord(row, 'redo', () => view.setAttribute(row.entityId, 'Name', 'New', undefined, true)); }))
        .toBeLessThanOrEqual(write);
      expect(view.getMutations().some(row => row.undone)).toBe(false);

      // Out of order: undoing the later edit shows the earlier one again.
      const [first] = rows, second = view.setAttribute(1, 'Name', 'Newer', 'New');
      undo(first, 'Old');
      expect(view.getMutationsForEntity(1).map(row => Boolean(row.undone))).toEqual([true, true]);
      undo(second, 'New');
      expect(view.getMutationsForEntity(1).map(row => Boolean(row.undone))).toEqual([false, true]);

      // Distinct properties on one entity: `hides` and `keepDeletion` inspect only this member's rows without building the overlay.
      const props = names.map(name => [name, view.setProperty(200, 'Pset_A', name, 'v', PropertyValueType.String)] as const);
      expect(steps(() => { for (const [name, row] of props) view.replayRecord(row, 'undo', () => view.removePropertyMutation(200, 'Pset_A', name)); })).toBe(0);
      expect(view.getMutationsForEntity(200).every(each => each.undone)).toBe(true);

      // Blind undo (`keepDeletion`) stays linear in distinct members rather than scanning all earlier edits on the entity (#14977).
      const countReads = (withReader: boolean) => {
        const v = new MutablePropertyView(null, 'm');
        if (withReader) v.setOnDemandExtractor(() => []);
        const batch = Array.from({ length: 100 }, (_, i) => v.setProperty(300, 'Pset_A', `K${i}`, 'v', PropertyValueType.String));
        let reads = 0;
        for (const row of batch) {
          const val = row.psetName;
          Object.defineProperty(row, 'psetName', { get() { reads++; return val; }, enumerable: true, configurable: true });
        }
        for (const row of [...batch].reverse()) v.replayRecord(row, 'undo', () => v.removePropertyMutation(300, 'Pset_A', row.propName!));
        return reads;
      };
      expect(countReads(false) - countReads(true)).toBeLessThanOrEqual(500); // quadratic scan adds ~4,950 reads for 100 newest-first undos

      // Restoring a record's own snapshot names it (#15136) and needs no overlay when no earlier edit can show.
      const snapshots = names.flatMap((_, i) => {
        const snap = view.deletePropertySet(i + 100, 'Pset_A').setOverlay?.before;
        return snap ? [snap] : [];
      });
      expect(snapshots).toHaveLength(EDITS);
      expect(steps(() => { for (const snapshot of snapshots) view.restoreSetOverlay(snapshot); })).toBe(0);
      expect(names.every((_, i) => view.getMutationsForEntity(i + 100).every(each => each.undone))).toBe(true);
    } finally {
      contexts.mockRestore();
    }
  });

  it('do not copy the rows of a renamed property into a record that is not kept', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [{ name: 'Pset_A', globalId: 'p', properties: [{ name: 'Code', type: PropertyValueType.String, value: 'x' }] }]);
    view.renameProperty([1], { psetName: 'Pset_A', propName: 'Code' }, { psetName: 'Pset_A', propName: 'Kode' });
    expect(view.setProperty(1, 'Pset_A', 'Kode', 'y', PropertyValueType.String).rows).toBeDefined();
    expect(view.setProperty(1, 'Pset_A', 'Kode', 'z', PropertyValueType.String, undefined, true).rows).toBeUndefined();
    expect(view.deleteProperty(1, 'Pset_A', 'Kode', true)).not.toHaveProperty('rows');
  });
});

describe('undo that does not name its record', () => {
  it('looks up the quantity it writes, not the others of the set', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => [{ name: 'Qto_A', globalId: 'q', quantities: names.map((name, i) => ({ name, type: QuantityType.Count, value: i })) }]);
    for (const name of names) view.setQuantity(1, 'Qto_A', name, 1000, QuantityType.Count);
    const lookups = vi.spyOn(overlayOf(view).quantityMutations, 'get');
    for (const name of names) view.removeQuantityMutation(1, 'Qto_A', name);
    expect(lookups.mock.calls.length).toBeLessThanOrEqual(10 * EDITS); // over EDITS * EDITS when each undo builds the whole set
    expect(view.getMutations().every(row => row.undone)).toBe(true);
  });

  it('compares only the rows of its own member, without visiting those of the others', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => [{ name: 'Qto_A', globalId: 'q', quantities: names.map((name, i) => ({ name, type: QuantityType.Count, value: i })) }]);
    let visited = 0;
    for (const name of names) {
      const recorded = view.setQuantity(1, 'Qto_A', name, 1000, QuantityType.Count);
      Object.defineProperty(recorded, 'propName', { enumerable: true, get() { visited++; return name; } });
    }
    view.removeQuantityMutation(1, 'Qto_A', names[0]); // builds the member index
    visited = 0;
    for (const name of names.slice(1)) view.removeQuantityMutation(1, 'Qto_A', name);
    expect(visited).toBeLessThanOrEqual(5 * EDITS); // quadratic when every undo scans all rows of the element
    expect(view.getMutations().every(row => row.undone)).toBe(true);
  });

  it.each(['the file', 'a set of the session', 'a deleted set', 'an edit', 'a new quantity', 'a deletion'])('matches the shown quantity across overlay states: %s', state => {
    const sets: QuantitySet[] = [
      { name: 'Qto_A', globalId: 'type', quantities: [{ name: 'B', type: QuantityType.Count, value: 1 }] },
      { name: 'Qto_A', globalId: 'own', quantities: [{ name: 'A', type: QuantityType.Count, value: 2 }, { name: 'B', type: QuantityType.Count, value: 3 }] },
    ];
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => sets);
    if (state === 'a set of the session' || state === 'a deleted set') view.deleteQuantitySet(1, 'Qto_A');
    if (state === 'a set of the session') view.createQuantitySet(1, 'Qto_A', [{ name: 'B', value: 4, quantityType: QuantityType.Count }]);
    if (state === 'an edit') view.setQuantity(1, 'Qto_A', 'B', 5, QuantityType.Count, 'pcs');
    const name = state === 'a new quantity' ? 'C' : 'B';
    const before = view.getQuantitiesForEntity(1).filter(set => set.name === 'Qto_A').flatMap(set => set.quantities).find(quantity => quantity.name === name);
    const edit = state === 'a deletion'
      ? view.deleteQuantity(1, 'Qto_A', 'B')
      : view.setQuantity(1, 'Qto_A', name, 99, QuantityType.Count);
    expect(edit).not.toBeNull();
    if (state === 'an edit') view.setQuantity(1, 'Qto_A', 'B', 5, QuantityType.Count, 'pcs', true);
    else if (state === 'a set of the session') view.setQuantity(1, 'Qto_A', 'B', 4, QuantityType.Count, undefined, true);
    else view.removeQuantityMutation(1, 'Qto_A', name);
    const after = view.getQuantitiesForEntity(1).filter(set => set.name === 'Qto_A').flatMap(set => set.quantities).find(quantity => quantity.name === name);
    expect(after).toEqual(before);
    expect(view.getMutationsForEntity(1).find(row => row.id === edit?.id)?.undone).toBe(true);
  });

  it('keeps member lookups current while rows are added, marked, moved to another member and removed', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => [{ name: 'Qto_A', globalId: 'q', quantities: [
      { name: 'A', type: QuantityType.Count, value: 1 },
      { name: 'B', type: QuantityType.Count, value: 2 },
    ] }]);
    const history = overlayOf(view).mutationHistory;
    const a1 = view.setQuantity(1, 'Qto_A', 'A', 10, QuantityType.Count);
    const b1 = view.setQuantity(1, 'Qto_A', 'B', 20, QuantityType.Count);
    view.removeQuantityMutation(1, 'Qto_A', 'A'); // builds member index; marks a1 undone
    expect(view.getMutationsForEntity(1).map(row => [row.id, Boolean(row.undone)])).toEqual([[a1.id, true], [b1.id, false]]);

    // Adding a new row for A after the index exists is seen by a subsequent unrecorded undo.
    const a2 = view.setQuantity(1, 'Qto_A', 'A', 30, QuantityType.Count);
    view.removeQuantityMutation(1, 'Qto_A', 'A');
    expect(view.getMutationsForEntity(1).find(row => row.id === a2.id)?.undone).toBe(true);

    // Moving a row to another member via replaceHistoryRow invalidates the member index.
    replaceHistoryRow(history, { ...b1, propName: 'A', oldValue: 1, newValue: 40 });
    view.setQuantity(1, 'Qto_A', 'A', 40, QuantityType.Count, undefined, true);
    view.removeQuantityMutation(1, 'Qto_A', 'A');
    expect(view.getMutationsForEntity(1).find(row => row.id === b1.id)?.undone).toBe(true);

    // Purging a whole-set row keeps member lookups working for later edits.
    view.deleteQuantitySet(1, 'Qto_A');
    purgeEntityHistory(history, 1, 'DELETE_QUANTITY_SET');
    const a3 = view.setQuantity(1, 'Qto_A', 'A', 50, QuantityType.Count);
    view.removeQuantityMutation(1, 'Qto_A', 'A');
    expect(view.getMutationsForEntity(1).find(row => row.id === a3.id)?.undone).toBe(true);
  });
});
