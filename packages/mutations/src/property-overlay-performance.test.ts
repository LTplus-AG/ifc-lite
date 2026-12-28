/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic work-count and parity regressions for repeated property and
 * quantity edits on `MutablePropertyView` (#15344).
 *
 * Uses exact operation counts (`Array.prototype.find` / `findIndex` calls and
 * base-extractor invocations) rather than wall-clock timings, and imports only
 * base public APIs so the revert oracle observes every regression cleanly.
 */

import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { OverlaySnapshotV1 } from './overlay-snapshot-types.js';

const SNAPSHOT_HASH = `sha256:${'a'.repeat(64)}`;

describe('MutablePropertyView repeated-edit work bounds (#15344)', () => {
  it('avoids quadratic linear scans when adding and updating properties in a new property set', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_Own', 'P0', 0, PropertyValueType.Integer);

    const findSpy = vi.spyOn(Array.prototype, 'find');
    const findIndexSpy = vi.spyOn(Array.prototype, 'findIndex');
    let finds = 0;
    let findIndexes = 0;
    try {
      for (let i = 1; i <= 200; i++) {
        view.setProperty(1, 'Pset_Own', `P${i}`, i, PropertyValueType.Integer);
      }
      for (let i = 0; i < 50; i++) {
        view.setProperty(1, 'Pset_Own', 'P100', 1000 + i, PropertyValueType.Integer);
      }
      // Updating P0 itself still replaces slot 0 cleanly without duplicating it.
      view.setProperty(1, 'Pset_Own', 'P0', 999, PropertyValueType.Integer);
      finds = findSpy.mock.calls.length;
      findIndexes = findIndexSpy.mock.calls.length;
    } finally {
      findSpy.mockRestore();
      findIndexSpy.mockRestore();
    }

    // O(1) lookup uses the per-array Map index instead of calling Array#find /
    // Array#findIndex on every edit (200 + 251 linear scans before this fix).
    expect(finds).toBe(0);
    expect(findIndexes).toBe(0);

    const finalProps = view.getForEntity(1)[0].properties;
    expect(finalProps).toHaveLength(201);
    expect(finalProps[0]).toMatchObject({ name: 'P0', value: 999 });
    expect(finalProps[100]).toMatchObject({ name: 'P100', value: 1049 });
    expect(finalProps[200]).toMatchObject({ name: 'P200', value: 200 });
  });

  it('avoids quadratic linear scans when adding and updating quantities in a new quantity set', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantity(1, 'Qto_Own', 'Q0', 0, QuantityType.Length);

    const findSpy = vi.spyOn(Array.prototype, 'find');
    const findIndexSpy = vi.spyOn(Array.prototype, 'findIndex');
    let finds = 0;
    let findIndexes = 0;
    try {
      for (let i = 1; i <= 200; i++) {
        view.setQuantity(1, 'Qto_Own', `Q${i}`, i, QuantityType.Length);
      }
      for (let i = 0; i < 50; i++) {
        view.setQuantity(1, 'Qto_Own', 'Q100', 1000 + i, QuantityType.Length);
      }
      view.setQuantity(1, 'Qto_Own', 'Q0', 999, QuantityType.Length);
      finds = findSpy.mock.calls.length;
      findIndexes = findIndexSpy.mock.calls.length;
    } finally {
      findSpy.mockRestore();
      findIndexSpy.mockRestore();
    }

    expect(finds).toBe(0);
    expect(findIndexes).toBe(0);

    const finalQuants = view.getQuantitiesForEntity(1)[0].quantities;
    expect(finalQuants).toHaveLength(201);
    expect(finalQuants[0]).toMatchObject({ name: 'Q0', value: 999 });
    expect(finalQuants[100]).toMatchObject({ name: 'Q100', value: 1049 });
    expect(finalQuants[200]).toMatchObject({ name: 'Q200', value: 200 });
  });

  it('isolates internal newPsets and newQsets from external mutations of returned sets', () => {
    // Case 1: mutating returned member name ('A' -> 'C') or pushing does not poison internal state or index.
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_Own', 'A', 1, PropertyValueType.Integer);
    view.setProperty(1, 'Pset_Own', 'B', 2, PropertyValueType.Integer);
    const exposedProp = view.getForEntity(1)[0];
    exposedProp.properties[0].name = 'C';
    exposedProp.properties.push({ name: 'Ghost', type: PropertyValueType.Integer, value: 99 });

    const createdProp = view.setProperty(1, 'Pset_Own', 'C', 3, PropertyValueType.Integer);
    expect(createdProp.type).toBe('CREATE_PROPERTY');
    expect(view.getForEntity(1)[0].properties.map(p => [p.name, p.value])).toEqual([
      ['A', 1],
      ['B', 2],
      ['C', 3],
    ]);

    view.setQuantity(1, 'Qto_Own', 'A', 1, QuantityType.Length);
    view.setQuantity(1, 'Qto_Own', 'B', 2, QuantityType.Length);
    const exposedQty = view.getQuantitiesForEntity(1)[0];
    exposedQty.quantities[0].name = 'C';
    exposedQty.quantities.push({ name: 'Ghost', type: QuantityType.Length, value: 99 });

    const createdQty = view.setQuantity(1, 'Qto_Own', 'C', 3, QuantityType.Length);
    expect(createdQty.type).toBe('CREATE_QUANTITY');
    expect(view.getQuantitiesForEntity(1)[0].quantities.map(q => [q.name, q.value])).toEqual([
      ['A', 1],
      ['B', 2],
      ['C', 3],
    ]);

    // Reversing the returned array moves A from first to last only on the copy.
    const ordered = new MutablePropertyView(null, 'm');
    ordered.createPropertySet(1, 'Pset_Order', [
      { name: 'A', value: 1, type: PropertyValueType.Integer },
      { name: 'B', value: 2, type: PropertyValueType.Integer },
      { name: 'C', value: 3, type: PropertyValueType.Integer },
    ]);
    ordered.setProperty(1, 'Pset_Order', 'A', 10, PropertyValueType.Integer);
    ordered.getForEntity(1)[0].properties.reverse();

    ordered.setProperty(1, 'Pset_Order', 'A', 100, PropertyValueType.Integer);
    expect(ordered.getForEntity(1)[0].properties.map(p => [p.name, p.value])).toEqual([
      ['A', 100],
      ['B', 2],
      ['C', 3],
    ]);

    const dupView = new MutablePropertyView(null, 'm');
    dupView.createQuantitySet(1, 'Qto_Dup', [
      { name: 'A', value: 1, quantityType: QuantityType.Length },
      { name: 'B', value: 2, quantityType: QuantityType.Length },
      { name: 'B', value: 3, quantityType: QuantityType.Length },
    ]);
    dupView.setQuantity(1, 'Qto_Dup', 'B', 20, QuantityType.Length);
    dupView.getQuantitiesForEntity(1)[0].quantities.reverse();

    dupView.setQuantity(1, 'Qto_Dup', 'B', 200, QuantityType.Length);
    expect(dupView.getQuantitiesForEntity(1)[0].quantities.map(q => [q.name, q.value])).toEqual([
      ['A', 1],
      ['B', 200],
      ['B', 3],
    ]);
  });

  it('heals a legacy duplicate at its last position and reindexes shifted members (#15349)', () => {
    const options = { sourceContentHash: SNAPSHOT_HASH };
    const seed = new MutablePropertyView(null, 'm');
    seed.createPropertySet(1, 'Pset_Own', ['A', 'B', 'C', 'D'].map((name, i) => ({
      name, value: i + 1, type: PropertyValueType.Integer,
    })));

    // Older writers kept both members, but the SET row held the last C's value.
    const snapshot: OverlaySnapshotV1 = JSON.parse(snapshotOverlay(seed, options));
    const creation = snapshot.journal[0];
    const after = creation.setOverlay?.after;
    const rows: unknown = creation.newValue;
    if (after?.kind !== 'property' || !after.created || !Array.isArray(rows)) throw new Error('Missing creation rows');
    const shadowed = { name: 'C', value: 0, type: PropertyValueType.Integer };
    snapshot.state.createdSets.property[0][1].properties.splice(1, 0, shadowed);
    after.created.properties.splice(1, 0, shadowed);
    rows.splice(1, 0, shadowed);

    const restored = new MutablePropertyView(null, 'm');
    restoreOverlay(restored, JSON.stringify(snapshot), options);
    const members = () => restored.getForEntity(1)[0].properties.map(p => [p.name, p.value]);
    restored.setProperty(1, 'Pset_Own', 'D', 40, PropertyValueType.Integer);
    expect(members()).toEqual([['A', 1], ['C', 0], ['B', 2], ['C', 3], ['D', 40]]);
    restored.setProperty(1, 'Pset_Own', 'C', 30, PropertyValueType.Integer);
    expect(members()).toEqual([['A', 1], ['B', 2], ['C', 30], ['D', 40]]);
    restored.setProperty(1, 'Pset_Own', 'D', 400, PropertyValueType.Integer);
    restored.setProperty(1, 'Pset_Own', 'C', 300, PropertyValueType.Integer);
    expect(members()).toEqual([['A', 1], ['B', 2], ['C', 300], ['D', 400]]);
  });

  it('reads base property sets once per setProperty, deleteProperty, createPropertySet, and deletePropertySet', () => {
    const view = new MutablePropertyView(null, 'm');
    const askedChecks: Array<{ own: boolean; wall: boolean }> = [];
    const extractor = vi.fn((_id: number, _view?: MutablePropertyView, _occ?: number, options?: { asked?: (name: string) => boolean }) => {
      const asked = options?.asked;
      if (asked) {
        askedChecks.push({
          own: asked('Pset_Own'),
          wall: asked('Pset_WallCommon'),
        });
      }
      const all = [
        {
          name: 'Pset_WallCommon',
          globalId: 'g-wall',
          properties: [{ name: 'IsExternal', type: PropertyValueType.Boolean, value: true }],
        },
        {
          name: 'Pset_Other',
          globalId: 'g-other',
          properties: [{ name: 'AcousticRating', type: PropertyValueType.Label, value: 'STC50' }],
        },
      ];
      return asked ? all.filter(s => asked(s.name)) : all;
    });
    view.setOnDemandExtractor(extractor, { readsByName: true });
    view.setPredefinedSetNames(() => []);

    // 1. New property set write: exactly 1 base read, scoped to Pset_Own.
    view.setProperty(10, 'Pset_Own', 'Code', 'A1');
    expect(extractor).toHaveBeenCalledTimes(1);
    expect(askedChecks[0]).toEqual({ own: true, wall: false });

    // 2. Second write to the same new set: still 1 base read.
    extractor.mockClear();
    view.setProperty(10, 'Pset_Own', 'Tag', 'T2');
    expect(extractor).toHaveBeenCalledTimes(1);

    // 3. Edit existing base property set: 1 base read, scoped to Pset_WallCommon.
    extractor.mockClear();
    askedChecks.length = 0;
    view.setProperty(10, 'Pset_WallCommon', 'IsExternal', false, PropertyValueType.Boolean);
    expect(extractor).toHaveBeenCalledTimes(1);
    expect(askedChecks[0]).toEqual({ own: false, wall: true });

    // 4. Delete property from base set: 1 base read (not 4).
    extractor.mockClear();
    view.deleteProperty(10, 'Pset_WallCommon', 'IsExternal');
    expect(extractor).toHaveBeenCalledTimes(1);

    // 5. Replace an existing new set via createPropertySet: 1 base read (not 2).
    extractor.mockClear();
    view.createPropertySet(10, 'Pset_Own', [{ name: 'Replaced', value: 'yes' }]);
    expect(extractor).toHaveBeenCalledTimes(1);

    // 6. Delete an entire base set via deletePropertySet: 1 base read (not 2).
    extractor.mockClear();
    view.deletePropertySet(10, 'Pset_WallCommon');
    expect(extractor).toHaveBeenCalledTimes(1);
  });

  it('reads base property sets once per setProperty with a plain (non-readsByName) extractor', () => {
    const view = new MutablePropertyView(null, 'm');
    const extractor = vi.fn(() => [
      {
        name: 'Pset_WallCommon',
        globalId: 'g-wall',
        properties: [{ name: 'FireRating', type: PropertyValueType.Label, value: 'REI30' }],
      },
    ]);
    view.setOnDemandExtractor(extractor);

    view.setProperty(7, 'Pset_WallCommon', 'FireRating', 'REI60');
    expect(extractor).toHaveBeenCalledTimes(1);

    extractor.mockClear();
    view.setProperty(7, 'Pset_Custom', 'Note', 'ok');
    expect(extractor).toHaveBeenCalledTimes(1);
  });

  it('preserves predefined-set refusals, deletes, snapshots, atomic rollback, and cross-set rename unit resets', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor((_id, _v, _occ, options) => {
      const asked = options?.asked;
      const sets = [
        {
          name: 'Door Lining',
          globalId: 'g-lining',
          predefined: true as const,
          properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 0.1 }],
        },
        {
          name: 'Pset_Source',
          globalId: 'g-src',
          properties: [{ name: 'Thickness', type: PropertyValueType.Real, value: 200, unit: 'mm', dataType: 'IFCLENGTHMEASURE' }],
        },
      ];
      return asked ? sets.filter(s => s.predefined || asked(s.name)) : sets;
    }, { readsByName: true });
    view.setPredefinedSetNames(() => ['Door Lining']);

    // Predefined set stays refused under single-read path.
    expect(() => view.setProperty(1, 'Door Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);
    expect(() => view.deleteProperty(1, 'Door Lining', 'LiningDepth')).toThrow(/predefined property set/);
    expect(() => view.deletePropertySet(1, 'Door Lining')).toThrow(/predefined property set/);
    expect(() => view.createPropertySet(1, 'Door Lining', [{ name: 'X', value: 1 }])).toThrow(/predefined property set/);

    // Delete + re-add + update in a new pset keeps clean index state and no extra own keys.
    view.setProperty(1, 'Pset_New', 'A', 1, PropertyValueType.Integer);
    view.setProperty(1, 'Pset_New', 'B', 2, PropertyValueType.Integer);
    view.setProperty(1, 'Pset_New', 'C', 3, PropertyValueType.Integer);
    view.deleteProperty(1, 'Pset_New', 'B');
    view.setProperty(1, 'Pset_New', 'C', 30, PropertyValueType.Integer);
    view.setProperty(1, 'Pset_New', 'B', 20, PropertyValueType.Integer);

    const created = view.getForEntity(1).find(s => s.name === 'Pset_New');
    expect(created?.properties.map(p => [p.name, p.value])).toEqual([['A', 1], ['C', 30], ['B', 20]]);
    expect(Object.keys(created ?? {}).sort()).toEqual(['globalId', 'name', 'properties']);

    // Atomic trial rollback leaves live newPset untouched and index consistent.
    expect(() => view.runAtomic(draft => {
      draft.setProperty(1, 'Pset_New', 'C', 999, PropertyValueType.Integer);
      draft.setProperty(1, 'Pset_New', 'D', 4, PropertyValueType.Integer);
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(view.getForEntity(1).find(s => s.name === 'Pset_New')?.properties.map(p => [p.name, p.value]))
      .toEqual([['A', 1], ['C', 30], ['B', 20]]);

    // Snapshot + restore round-trip works cleanly with fresh member arrays.
    const snap = snapshotOverlay(view, { sourceContentHash: SNAPSHOT_HASH });
    const restored = new MutablePropertyView(null, 'm');
    restoreOverlay(restored, snap, { sourceContentHash: SNAPSHOT_HASH });
    restored.setProperty(1, 'Pset_New', 'C', 300, PropertyValueType.Integer);
    expect(restored.getForEntity(1).find(s => s.name === 'Pset_New')?.properties.map(p => [p.name, p.value]))
      .toEqual([['A', 1], ['C', 300], ['B', 20]]);

    // Cross-set rename followed by unit removal (unit: null) still restores file unit from Pset_Source.
    view.renameProperty([1], { psetName: 'Pset_Source', propName: 'Thickness' }, { psetName: 'Pset_Dest', propName: 'WallThickness' });
    view.setProperty(1, 'Pset_Dest', 'WallThickness', 250, PropertyValueType.Real, 'cm');
    expect(view.getForEntity(1).find(s => s.name === 'Pset_Dest')?.properties[0].unit).toBe('cm');
    view.setProperty(1, 'Pset_Dest', 'WallThickness', 250, PropertyValueType.Real, null);
    expect(view.getForEntity(1).find(s => s.name === 'Pset_Dest')?.properties[0].unit).toBe('mm');
  });
});
