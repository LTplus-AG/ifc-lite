/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { describe, expect, it, vi } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayOrder } from './rename-replay.js';

describe('sparse effective changes (#15259)', () => {
  it.each([1, 4])('skips untouched members with %i edits of each kind per owner', edits => {
    let propertyReads = 0;
    let quantityReads = 0;
    const psets = Array.from({ length: 12 }, (_, i) => ({
      name: `P:${i}`, globalId: `p${i}`,
      properties: Array.from({ length: 16 }, (_, j) => ({
        get name() { propertyReads++; return `M:${j}`; },
        value: j, type: PropertyValueType.Integer,
      })),
    }));
    const qsets = Array.from({ length: 3 }, (_, i) => ({
      name: `Q:${i}`, globalId: `q${i}`,
      quantities: Array.from({ length: 8 }, (_, j) => ({
        get name() { quantityReads++; return `M:${j}`; },
        value: j, type: QuantityType.Count,
      })),
    }));
    // Supply resolved sets directly so extractor normalization is outside the count.
    class HostView extends MutablePropertyView {
      override hasPropertyBase() { return true; }
      override getBasePropertiesForEntity() { return psets; }
    }
    const view = new HostView(null, 'm');
    view.setQuantityExtractor(() => qsets);
    const owners = [1, 2, 10, 11];
    for (const id of owners) {
      for (let j = 0; j < edits; ++j) {
        view.setProperty(id, 'P:11', `M:${j}`, id + j, PropertyValueType.Integer);
        view.setQuantity(id, 'Q:2', `M:${j}`, id + j, QuantityType.Count);
      }
    }

    propertyReads = 0;
    quantityReads = 0;
    const changes = view.getEffectiveChanges();
    // One pass over each touched set, plus the name copied into each emitted row.
    expect(propertyReads).toBeLessThanOrEqual(owners.length * (16 + edits));
    expect(quantityReads).toBeLessThanOrEqual(owners.length * (8 + edits));
    const expected = owners.flatMap(entityId => {
      const members = Array.from({ length: edits }, (_, j) => ({
        entityId, name: `M:${j}`, previousValue: String(j), newValue: String(entityId + j),
      }));
      return [
        ...members.map(row => ({ ...row, kind: 'property', setName: 'P:11' })),
        ...members.map(row => ({ ...row, kind: 'quantity', setName: 'Q:2' })),
      ];
    });
    expect(changes).toEqual(expected);
  });

  it('keeps duplicates, appends and colon-separated paths distinct across the four-key cutoff', () => {
    const view = new MutablePropertyView(null, 'm');
    const property = (name: string, value: number) => ({ name, value, type: PropertyValueType.Integer });
    view.setOnDemandExtractor(() => [
      { name: 'A:B', globalId: 'pre', predefined: true, properties: [property('C', 0)] },
      { name: 'A:B', globalId: 'one', properties: [property('C', 1)] },
      { name: 'A:B', globalId: 'two', properties: [property('C', 2)] },
      { name: 'A', globalId: 'short', properties: [property('Same', 3)] },
      { name: 'Masked', globalId: 'masked', properties: [property('Gone', 4)] },
    ]);
    view.setProperty(1, 'A', 'B:C', 5, PropertyValueType.Integer);
    view.setProperty(1, 'A', 'Same', 3, PropertyValueType.Integer);
    view.deletePropertySet(1, 'Masked');
    view.setProperty(1, 'A:B', 'C', 6, PropertyValueType.Integer);
    const expected = [
      { entityId: 1, kind: 'property', setName: 'A', name: 'B:C', newValue: '5' },
      ...['1', '2'].map(previousValue => ({
        entityId: 1, kind: 'property', setName: 'A:B', name: 'C', previousValue, newValue: '6',
      })),
      { entityId: 1, kind: 'pset-deleted', setName: 'Masked' },
    ];
    expect(view.getEffectiveChanges()).toEqual(expected);
    view.setProperty(1, 'A:B', 'Added', 7, PropertyValueType.Integer);
    expect(view.getEffectiveChanges()).toEqual([
      { entityId: 1, kind: 'property', setName: 'A:B', name: 'Added', newValue: '7' },
      ...expected,
    ]);
  });

  it('reports an appended quantity and a deletion in different sets with the same joined name', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => [
      { name: 'Q', globalId: 'short', quantities: [{ name: 'Same', value: 1, type: QuantityType.Count }] },
      { name: 'Q:X', globalId: 'long', quantities: [{ name: 'N', value: 2, type: QuantityType.Count }] },
    ]);
    view.setQuantity(1, 'Q', 'Same', 1);
    view.setQuantity(1, 'Q', 'X:N', 3);
    view.deleteQuantity(1, 'Q:X', 'N');
    expect(view.getEffectiveChanges()).toEqual([
      { entityId: 1, kind: 'quantity', setName: 'Q:X', name: 'N', previousValue: '2', deleted: true },
      { entityId: 1, kind: 'quantity', setName: 'Q', name: 'X:N', newValue: '3' },
    ]);
  });
});

describe('rename replay work and ordering (#15259)', () => {
  it('never stores ordinary history rows in a map', () => {
    const view = new MutablePropertyView(null, 'm');
    const rows = Array.from({ length: 64 }, (_, i) => [
      view.setProperty(i + 1, 'P', 'A', 'first'),
      view.setProperty(i + 1, 'P', 'A', 'second'),
    ]).flat();
    const inputs = new Set<unknown>(rows);
    const writes = vi.spyOn(Map.prototype, 'set');
    let ordered: ReturnType<typeof replayOrder>;
    let rowWrites: number;
    try {
      ordered = replayOrder(rows);
      rowWrites = writes.mock.calls.filter(([, value]) => inputs.has(value)).length;
    } finally {
      writes.mockRestore();
    }
    expect(rowWrites).toBe(0);
    expect(ordered).toBe(rows);
  });

  it('breaks adjacency only for the edited owner and delays its later edits until the group is complete', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [{
      name: 'P', globalId: 'shared', properties: [{ name: 'A', type: PropertyValueType.Integer, value: 1 }],
    }]);
    view.renameProperty([1, 2], { psetName: 'P' }, { psetName: 'Moved' });
    const rows = view.getMutations();
    const [a, b] = rows.filter(row => row.entityId === 1);
    const [c, d] = rows.filter(row => row.entityId === 2);
    const same = view.setProperty(1, 'Other', 'Note', 'later');
    const other = view.setProperty(3, 'Other', 'Note', 'earlier');
    expect(() => replayOrder([a, same, b, c, d])).toThrow(/expected a paired write and removal per owner/);
    expect(replayOrder([a, other, b, same, d, c])).toEqual([
      other, expect.objectContaining({ owners: [1, 2], path: a.renamedPath }), same,
    ]);
  });
});
