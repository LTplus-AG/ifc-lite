/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import { applyMutationsBatch, type MutationApplyTarget } from './apply-mutations.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { MutablePropertyView, recordCompoundMutation, restoreOverlay, snapshotOverlay, undoRecordedMutationOperations } from './index.js';
import type { PropertyMutation } from './types.js';
import * as mutationsApi from './index.js';

const set = (psetName: string) => ({ psetName });
const member = (psetName: string, propName: string) => ({ psetName, propName });

function fixture(otherMember = 'Width') {
  const view = new MutablePropertyView(null, 'model');
  const shared = {
    name: 'Common', globalId: 'shared', properties: [
      { name: 'Width', type: PropertyValueType.Real, value: 35, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' },
      { name: 'Unset', type: PropertyValueType.String, value: null },
    ],
  };
  view.setOnDemandExtractor(id => [shared, ...(id === 2 ? [{
    name: 'Other', properties: [{ name: otherMember, type: PropertyValueType.Real, value: 0 }],
  }] : [])]);
  return view;
}

function snapshot(view: MutablePropertyView) {
  return structuredClone({
    rows: [1, 2].map(id => view.getForEntity(id)),
    changes: view.getEffectiveChanges(), history: view.getMutations(),
  });
}

function undo(view: MutablePropertyView) {
  undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected a single compound operation'); });
}

describe('property paths on the effective overlay', () => {
  it('renames across selected owners in one step and restores previous edits and history', () => {
    const view = fixture();
    view.setProperty(1, 'Common', 'Added', 'earlier');
    view.setProperty(2, 'Common', 'Width', 20, PropertyValueType.Real);
    const before = snapshot(view);
    view.renameProperty([1, 2, 1], set('Common'), set('Dimensions'));
    expect(view.getPropertyValue(1, 'Common', 'Added')).toBeNull();
    expect(view.getPropertyValue(1, 'Dimensions', 'Added')).toBe('earlier');
    expect(view.getPropertyValue(2, 'Dimensions', 'Width')).toBe(20);
    expect(view.getForEntity(2).map(s => s.name)).toEqual(['Other', 'Dimensions']);
    undo(view);
    expect(snapshot(view)).toEqual(before);
  });

  it('moves a typed property to a missing set, then renames and undoes each step', () => {
    const view = fixture();
    const before = snapshot(view);
    view.renameProperty([1], member('Common', 'Width'), member('Other', 'Width'));
    const moved = snapshot(view);
    expect(moved.rows[0][1].properties).toEqual([before.rows[0][0].properties[0]]);
    expect(moved.rows[1]).toEqual(before.rows[1]);
    view.renameProperty([1], member('Other', 'Width'), member('Other', 'Size'));
    expect(view.getPropertyValue(1, 'Other', 'Width')).toBeNull();
    expect(view.getForEntity(1)[1].properties[0]).toMatchObject({ name: 'Size', unitSiScale: 0.001, value: 35 });
    undo(view);
    expect(snapshot(view)).toEqual(moved);
    undo(view);
    expect(snapshot(view)).toEqual(before);
  });

  it('undo restores the order of in-session sets and members alongside untouched siblings', () => {
    const view = fixture();
    for (const name of ['First', 'Second']) {
      view.setProperty(1, name, 'Code', name);
      view.setProperty(1, 'Common', name, name);
    }
    const before = snapshot(view);
    view.renameProperty([1], set('First'), set('New'));
    undo(view);
    expect(snapshot(view)).toEqual(before);
    view.renameProperty([1], member('Common', 'First'), member('Common', 'New'));
    undo(view);
    expect(snapshot(view)).toEqual(before);
  });

  it.each([true, false])('bounds rename ordering history with 1,000 unrelated edits (owner first=%s, #13362)', first => {
    const view = fixture();
    const unrelated = () => {
      for (let id = 10; id < 1010; id++) view.setProperty(id, 'Common', 'Width', id, PropertyValueType.Real);
    };
    if (!first) unrelated();
    view.setProperty(1, 'Common', 'Unset', 'specified');
    view.setProperty(1, 'Common', 'Width', 40, PropertyValueType.Real);
    if (first) unrelated();
    const keys = () => [...cooperativeOverlay(view).capture().propertyMutations.keys()];
    const before = keys();
    // Observe the inverse recorded by the actual rename transaction.
    const transaction = vi.spyOn(cooperativeOverlay(view), 'transact');
    try {
      view.renameProperty([1], set('Common'), set('Other'));
      const result = transaction.mock.results[0];
      if (result.type !== 'return' || !result.value.inverse) throw new Error('Missing rename inverse');
      const { maps, sets } = result.value.inverse;
      expect([...maps, ...sets].flatMap(change => change.keyOrder ?? []).length).toBeLessThan(10);
      undo(view);
      expect(keys()).toEqual(before);
    } finally { transaction.mockRestore(); }
  });

  it('restores the order of prior edits deleted and re-added in base order', () => {
    const view = fixture();
    view.setProperty(1, 'Common', 'Unset', 'specified');
    view.setProperty(1, 'Common', 'Width', 40, PropertyValueType.Real);
    const order = () => {
      const state = cooperativeOverlay(view).capture();
      return [[...state.propertyMutations.keys()], [...state.propertyKeysByEntity.get(1) ?? []]];
    };
    const before = order();
    expect(before[0]).toEqual(['1:Common:Unset', '1:Common:Width']);
    view.renameProperty([1], set('Common'), set('Other'));
    undo(view);
    expect(order()).toEqual(before);
  });

  it('checks rename sources against effective paths, including null values and masked sets', () => {
    const view = fixture();
    const path = member('Common', 'Unset');
    expect(view.propertyPathStatus(1, path)).toBe('present');
    view.renameProperty([1], path, member('Common', 'Renamed'));
    expect(view.propertyPathStatus(1, path)).toBe('missing-property');
    view.renameProperty([1], set('Common'), set('Other'));
    expect(view.propertyPathStatus(1, path)).toBe('missing-property-set');
    expect(view.propertyPathStatus(1, member('Other', 'Renamed'))).toBe('present');
  });

  it.each(['empty', 'emptied'])('renames an %s base set and lets it receive properties', kind => {
    const view = fixture();
    if (kind === 'empty') view.setOnDemandExtractor(() => [{ name: 'Common', properties: [] }]);
    else {
      view.deleteProperty(1, 'Common', 'Width');
      view.deleteProperty(1, 'Common', 'Unset');
    }
    expect(view.propertyPathStatus(1, set('Common'))).toBe('present');
    expect(view.propertyPathStatus(1, member('Common', 'Width'))).toBe('missing-property');
    const before = snapshot(view);
    view.renameProperty([1], set('Common'), set('Other'));
    expect(view.getForEntity(1)).toMatchObject([{ name: 'Other', properties: [] }]);
    undo(view);
    expect(snapshot(view)).toEqual(before);
  });

  it('keeps explicit unit scale and offset on edited members moved into a new set', () => {
    const view = fixture();
    view.setOnDemandExtractor(() => [{ name: 'Common', properties: [
      { name: 'Temp', type: PropertyValueType.Real, value: 32, unit: '°F', unitSiScale: 5 / 9, unitSiOffset: 255.372 },
    ] }]);
    view.setProperty(1, 'Common', 'Temp', 50, PropertyValueType.Real);
    view.renameProperty([1], member('Common', 'Temp'), member('Other', 'Air'));
    expect(view.getForEntity(1)[0].properties[0]).toMatchObject({ value: 50, unitSiScale: 5 / 9, unitSiOffset: 255.372 });
  });

  it('moves an unset member into an existing set without losing its siblings', () => {
    const view = fixture();
    view.renameProperty([2], member('Common', 'Unset'), member('Other', 'Unset'));
    expect(view.getForEntity(2).map(s => s.properties.map(p => p.name))).toEqual([['Width'], ['Width', 'Unset']]);
  });

  it('rejects conflicts, including null values, without partially editing earlier owners', () => {
    const view = fixture();
    const before = snapshot(view);
    for (const [from, to] of [
      [set('Common'), set('Other')],
      [member('Common', 'Width'), member('Other', 'Width')],
      [member('Common', 'Width'), member('Common', 'Unset')],
    ]) {
      expect(() => view.renameProperty([1, 2], from, to)).toThrow(/already exists/);
      expect(snapshot(view)).toEqual(before);
    }
  });

  it('rejects mixed set and member paths before looking up the source', () => {
    const view = fixture();
    const path = member('Absent', 'Width');
    expect(() => view.renameProperty([1], path, set('Other'))).toThrow(/both sides/);
    expect(() => view.renameProperty([1], set('Absent'), path)).toThrow(/both sides/);
  });

  it('rejects missing, ambiguous and predefined sources', () => {
    const view = fixture();
    expect(() => view.renameProperty([1], member('Common', 'Absent'), member('Common', 'X'))).toThrow(/not found/);
    const [shared] = view.getForEntity(1);
    view.setOnDemandExtractor(() => [shared, shared]);
    expect(() => view.renameProperty([1], set('Common'), set('Other'))).toThrow(/ambiguous/i);
    view.setOnDemandExtractor(() => [{ ...shared, predefined: true }]);
    expect(() => view.renameProperty([1], set('Common'), set('Other'))).toThrow(/predefined/);
    expect(view.getMutationCount()).toBe(0);
  });

  // #13362: overlay keys join names with ':'.
  it('refuses paths whose overlay keys coincide instead of deleting both', () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'A:B', properties: [{ name: 'C', type: PropertyValueType.String, value: 'kept' }] },
      { name: 'A', properties: [{ name: 'Z', type: PropertyValueType.String, value: 'z' }] },
    ]);
    expect(() => view.renameProperty([1], member('A:B', 'C'), member('A', 'B:C'))).toThrow(/share a storage key/);
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('kept');
  });

  // #13362: a destination key held by an unrelated set would be overwritten.
  it('refuses a destination key that another set already holds', () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'A:B', properties: [{ name: 'C', type: PropertyValueType.String, value: 'kept' }] },
      { name: 'X', properties: [{ name: 'Q', type: PropertyValueType.String, value: 'q' }] },
    ]);
    expect(() => view.renameProperty([1], member('X', 'Q'), member('A', 'B:C'))).toThrow(/share a storage key/);
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('kept');
  });

  // #13362: moving the last member removes the source, even for native sets.
  it('removes a vacated base set from subsequent rename selections', () => {
    const view = fixture();
    const before = snapshot(view);
    view.renameProperty([2], member('Other', 'Width'), member('Dimensions', 'Width'));
    expect(view.propertyPathStatus(2, set('Other'))).toBe('missing-property-set');
    expect(() => view.renameProperty([2], set('Other'), set('Empty'))).toThrow(/not found/);
    expect(view.getPropertyValue(2, 'Dimensions', 'Width')).toBe(0);
    undo(view);
    expect(snapshot(view)).toEqual(before);
  });

  // #13362: a deleted member's key still suppresses its source value.
  it('protects tombstone keys while allowing unrelated destinations', () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'A:B', properties: [{ name: 'C', type: PropertyValueType.String, value: 'deleted' }] },
      { name: 'X', properties: [{ name: 'Q', type: PropertyValueType.String, value: 'q' }] },
    ]);
    view.deleteProperty(1, 'A:B', 'C');
    const before = snapshot(view);
    expect(() => view.renameProperty([1], member('X', 'Q'), member('A', 'B:C'))).toThrow(/share a storage key/);
    expect(snapshot(view)).toEqual(before);
    view.renameProperty([1], member('X', 'Q'), member('A', 'R'));
    expect(view.getPropertyValue(1, 'A', 'R')).toBe('q');
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBeNull();
  });

  // #13362: a rejected group cannot safely be replayed as its individual writes.
  it('propagates a conflicting replay without overwriting either owner', () => {
    const view = fixture();
    view.renameProperty([1, 2], member('Common', 'Width'), member('Other', 'Size'));
    const replayed = fixture('Size'); // Owner 2 already has Other.Size on the destination base.
    const before = snapshot(replayed);
    expect(() => replayed.importMutations(view.exportMutations())).toThrow(/already exists/);
    expect(snapshot(replayed)).toEqual(before);
  });

  it('rolls back edits replayed before a conflicting rename', () => {
    const view = fixture();
    view.setProperty(1, 'Other', 'Code', 'x');
    view.renameProperty([1, 2], member('Common', 'Width'), member('Other', 'Size'));
    const replayed = fixture('Size');
    const before = snapshot(replayed);
    expect(() => replayed.importMutations(view.exportMutations())).toThrow(/already exists/);
    expect(snapshot(replayed)).toEqual(before);
  });

  it('replays a set deletion after a skipped member move into that set', () => {
    const view = new MutablePropertyView(null, 'model');
    const sets = [
      { name: 'A', properties: [{ name: 'x', type: PropertyValueType.Real, value: 1 }] },
      { name: 'B', properties: [{ name: 'kept', type: PropertyValueType.Real, value: 2 }] },
    ];
    view.setOnDemandExtractor(() => sets);
    view.renameProperty([1], member('A', 'x'), member('B', 'y'));
    view.deletePropertySet(1, 'B');
    const replayed = new MutablePropertyView(null, 'model');
    replayed.setOnDemandExtractor(() => [sets[1]]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      replayed.importMutations(view.exportMutations());
    } finally { warn.mockRestore(); }
    expect(replayed.propertyPathStatus(1, set('B'))).toBe('missing-property-set');
  });

  // #13362 review 4904616954. Deleting a skipped destination ends its lifetime.
  it('replays a replacement set after a skipped set rename and deletion', () => {
    const view = fixture();
    view.renameProperty([1], set('Common'), set('Dimensions'));
    view.setProperty(1, 'Dimensions', 'Width', 42, PropertyValueType.Real);
    view.deletePropertySet(1, 'Dimensions');
    view.createPropertySet(1, 'Dimensions', [{ name: 'Code', value: 'replacement' }]);
    const replayed = new MutablePropertyView(null, 'model');
    replayed.importMutations(view.exportMutations());
    expect(replayed.getForEntity(1)).toMatchObject([
      { name: 'Dimensions', properties: [{ name: 'Code', value: 'replacement' }] },
    ]);
    expect(replayed.getMutations().map(row => row.type)).toEqual(['CREATE_PROPERTY_SET']);
  });

  // #13362: owners can be serialized separately even for a shared operation.
  it('orders edits on both sides of a grouped rename in owner-major history', () => {
    const view = fixture();
    view.setProperty(2, 'Common', 'Width', 42, PropertyValueType.Real);
    view.renameProperty([1, 2], set('Common'), set('Dimensions'));
    view.setProperty(1, 'Dimensions', 'Width', 41, PropertyValueType.Real);
    const replayed = fixture();
    replayed.applyMutations([1, 2].flatMap(id => view.getMutations().filter(m => m.entityId === id)));
    expect([1, 2].map(id => replayed.getPropertyValue(id, 'Dimensions', 'Width'))).toEqual([41, 42]);
    expect([1, 2].map(id => replayed.propertyPathStatus(id, set('Common')))).toEqual(['missing-property-set', 'missing-property-set']);
  });

  // #13362: replay repeats a rename as one step, even across owners.
  it('replays a multi-owner rename as one undo step and survives a base that lacks the source', () => {
    const view = fixture();
    view.renameProperty([1, 2], set('Common'), set('Dimensions'));
    const replayed = fixture();
    replayed.importMutations(view.exportMutations());
    const dimensions = {
      name: 'Dimensions', properties: [
        { name: 'Width', type: PropertyValueType.Real, value: 35, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' },
        { name: 'Unset', type: PropertyValueType.String, value: null },
      ],
    };
    expect(replayed.getForEntity(1)).toMatchObject([dimensions]);
    expect(replayed.getForEntity(2)).toMatchObject([
      { name: 'Other', properties: [{ name: 'Width', type: PropertyValueType.Real, value: 0 }] },
      dimensions,
    ]);
    undo(replayed);
    expect([1, 2].map(id => replayed.getForEntity(id).some(s => s.name === 'Common'))).toEqual([true, true]);
    const bare = new MutablePropertyView(null, 'model');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => bare.importMutations(view.exportMutations())).not.toThrow();
      expect(warn).toHaveBeenCalled();
      expect(bare.getMutations()).toEqual([]);
      bare.setOnDemandExtractor(id => view.getBasePropertiesForEntity(id));
      for (const id of [1, 2]) {
        expect(bare.getPropertyValue(id, 'Common', 'Width')).toBe(35);
        expect(bare.propertyPathStatus(id, set('Dimensions'))).toBe('missing-property-set');
      }
    } finally {
      warn.mockRestore();
    }
  });

  // #13362 code review A. Defer the extractor until after replay.
  it('skips dependent edits after a missing rename source', () => {
    const view = fixture();
    view.renameProperty([1], set('Common'), set('Dimensions'));
    view.setProperty(1, 'Dimensions', 'Width', 42, PropertyValueType.Real);
    view.setProperty(1, 'Other', 'Code', 'kept');
    const replayed = new MutablePropertyView(null, 'model');
    replayed.importMutations(view.exportMutations());
    replayed.setOnDemandExtractor(id => view.getBasePropertiesForEntity(id));
    expect(replayed.getPropertyValue(1, 'Other', 'Code')).toBe('kept');
    expect(replayed.getPropertyValue(1, 'Common', 'Width')).toBe(35);
    expect(replayed.propertyPathStatus(1, set('Dimensions'))).toBe('missing-property-set');
  });

  // #13362 review 4906533123. Incomplete, split, or duplicate-owner rename groups must refuse rather than replay halves.
  it('refuses incomplete, split, or duplicate-owner rename groups and leaves the view unchanged (#13362 review 4906533123)', () => {
    const view = fixture();
    view.renameProperty([1], member('Common', 'Width'), member('Common', 'Size'));
    const [write, removal] = view.getMutations();
    const edit = view.setProperty(1, 'Common', 'Size', 42, PropertyValueType.Real);
    const priorEdit = fixture().setProperty(1, 'Common', 'Code', 'kept');

    for (const batch of [
      [write, edit, removal],
      [priorEdit, write],
      [removal],
      [write, removal, write, removal],
      [{ ...write, renamedPath: { ...write.renamedPath!, operation: '' } }],
    ]) {
      const replayed = fixture();
      const before = snapshot(replayed);
      expect(() => replayed.applyMutations(batch)).toThrow(/Incomplete rename history/);
      expect(snapshot(replayed)).toEqual(before);
      expect(replayed.getPropertyValue(1, 'Common', 'Width')).toBe(35);
      expect(replayed.getPropertyValue(1, 'Common', 'Size')).toBeNull();
    }
  });

  it('refuses standalone orphan destination halves and missing operation ids (#13362 Neon r9 finding 3)', () => {
    const propView = fixture();
    propView.renameProperty([1], member('Common', 'Width'), member('Common', 'Size'));
    const [propWrite] = propView.getMutations();

    const setView = fixture();
    setView.renameProperty([1], set('Common'), set('Dimensions'));
    const [setDelete, setWrite] = setView.getMutations();
    expect(setDelete.type).toBe('DELETE_PROPERTY_SET');
    expect(setWrite.type).toBe('CREATE_PROPERTY_SET');

    for (const batch of [
      [propWrite],
      [setWrite],
      [{ ...propWrite, renamedPath: { ...propWrite.renamedPath!, operation: undefined as unknown as string } }],
    ]) {
      const replayed = fixture();
      const before = snapshot(replayed);
      expect(() => replayed.applyMutations(batch)).toThrow(/Incomplete rename history/);
      expect(snapshot(replayed)).toEqual(before);
    }
  });

  it.each([
    'whitespace operation',
    'CREATE_PROPERTY missing renamedPath',
    'CREATE_PROPERTY_SET missing renamedPath',
    'DELETE_PROPERTY renameRemoval missing renamedPath',
  ] as const)('refuses %s without changing the view (#13362 Neon r9 finding 3)', kind => {
    const propView = fixture();
    propView.renameProperty([1], member('Common', 'Width'), member('Common', 'Size'));
    const [propWrite, propRemoval] = propView.getMutations();

    const setView = fixture();
    setView.renameProperty([1], set('Common'), set('Dimensions'));
    const [, setWrite] = setView.getMutations();

    const batch = kind === 'whitespace operation'
      ? [
          { ...propWrite, renamedPath: { ...propWrite.renamedPath!, operation: '   ' } },
          { ...propRemoval, renamedPath: { ...propRemoval.renamedPath!, operation: '   ' } },
        ]
      : kind === 'CREATE_PROPERTY missing renamedPath'
        ? [{ ...propWrite, renamedPath: undefined }]
        : kind === 'CREATE_PROPERTY_SET missing renamedPath'
          ? [{ ...setWrite, renamedPath: undefined }]
          : [{ ...propRemoval, renamedPath: undefined }];

    const replayed = fixture();
    const before = snapshot(replayed);
    const expected = kind === 'whitespace operation'
      ? /Incomplete rename history.*missing operation id/
      : /Incomplete rename history.*missing renamedPath/;
    expect(() => replayed.applyMutations(batch)).toThrow(expected);
    expect(snapshot(replayed)).toEqual(before);
  });

  it('still replays UPDATE_PROPERTY with propertyRename true and no renamedPath after a complete rename (#13362 Neon r9 finding 3)', () => {
    const view = fixture();
    view.renameProperty([1], member('Common', 'Width'), member('Common', 'Size'));
    const [write, removal] = view.getMutations();
    const edit = view.setProperty(1, 'Common', 'Size', 42, PropertyValueType.Real);
    expect(edit.type).toBe('UPDATE_PROPERTY');
    expect(edit.propertyRename).toBe(true);
    expect(edit.renamedPath).toBeUndefined();

    const replayed = fixture();
    replayed.applyMutations([write, removal, edit]);
    expect(replayed.getPropertyValue(1, 'Common', 'Size')).toBe(42);
    expect(replayed.getPropertyValue(1, 'Common', 'Width')).toBeNull();
    expect(replayed.getPropertyMutation(1, 'Common', 'Size')?.renamedFrom).toMatchObject({
      psetName: 'Common',
      property: { name: 'Width' },
      edited: true,
    });
  });

  // #13362 code review C / review 4906533123. The sender moved its only member, the recipient has siblings.
  it('limits a replayed move removal to its source member and refuses the standalone half', () => {
    const view = fixture();
    view.renameProperty([2], member('Other', 'Width'), member('Dimensions', 'Width'));
    const replayed = new MutablePropertyView(null, 'model');
    replayed.setOnDemandExtractor(() => [{ name: 'Other', properties: [
      { name: 'Width', type: PropertyValueType.Real, value: 0 },
      { name: 'Height', type: PropertyValueType.Real, value: 20 },
    ] }]);
    const [, removal] = view.getMutations();
    expect(() => replayed.applyMutations([removal])).toThrow(/Incomplete rename history/);
    expect(replayed.getPropertyValue(2, 'Other', 'Width')).toBe(0);
    expect(replayed.getPropertyValue(2, 'Other', 'Height')).toBe(20);
    expect(replayed.getMutations()).toEqual([]);

    replayed.applyMutations(view.getMutations());
    expect(replayed.getPropertyValue(2, 'Other', 'Width')).toBeNull();
    expect(replayed.getPropertyValue(2, 'Other', 'Height')).toBe(20);
    expect(replayed.getPropertyValue(2, 'Dimensions', 'Width')).toBe(0);
  });

  it('retains siblings exposed after moving the last visible member (#13362 C)', () => {
    const view = fixture();
    view.renameProperty([2], member('Other', 'Width'), member('Dimensions', 'Width'));
    view.setOnDemandExtractor(() => [{ name: 'Other', properties: [
      { name: 'Width', type: PropertyValueType.Real, value: 0 },
      { name: 'Height', type: PropertyValueType.Real, value: 20 },
    ] }]);
    expect(view.getForEntity(2).find(s => s.name === 'Other')?.properties.map(p => p.name)).toEqual(['Height']);
  });

  // #13362 code review F. A grouped step must wait without pulling a later edit forward.
  it('preserves the global order of unrelated edits before a grouped rename', () => {
    const view = fixture();
    view.renameProperty([1, 2], set('Common'), set('Dimensions'));
    const rows = view.getMutations();
    const other = view.setProperty(3, 'Other', 'Code', 'kept');
    const prior = view.setProperty(2, 'Common', 'Width', 42, PropertyValueType.Real);
    const replayed = fixture();
    replayed.applyMutations([...rows.slice(0, 2), other, prior, ...rows.slice(2)]);
    expect(replayed.getMutations().filter(m => !m.renamedPath).map(m => m.entityId)).toEqual([3, 2]);
    expect(replayed.getPropertyValue(2, 'Dimensions', 'Width')).toBe(42);
  });

  // #13362 code review G. A whole-set mask survives reuse of a member key.
  it('reuses keys from a deleted whole set without reviving it', () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'A:B', properties: [{ name: 'C', type: PropertyValueType.String, value: 'deleted' }] },
      { name: 'A', properties: [{ name: 'Existing', type: PropertyValueType.String, value: 'kept' }] },
      { name: 'X', properties: [{ name: 'Q', type: PropertyValueType.String, value: 'q' }] },
    ]);
    view.deletePropertySet(1, 'A:B');
    view.renameProperty([1], member('X', 'Q'), member('A', 'B:C'));
    expect(view.getForEntity(1).map(s => s.name)).toEqual(['A']);
    expect(view.getForEntity(1)[0].properties.map(p => p.name)).toEqual(['Existing', 'B:C']);
    expect(view.getPropertyValue(1, 'A', 'B:C')).toBe('q');
    expect(view.getPropertyMutation(1, 'A:B', 'C')).toBeUndefined();
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBeNull();
  });
});

// #13362 H/L. A colon in a name must not transfer mutations between distinct paths.
describe('colliding property paths', () => {
  function colliding() {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'A', properties: [{ name: 'B:C', type: PropertyValueType.String, value: 'first' }] },
      { name: 'A:B', properties: [{ name: 'C', type: PropertyValueType.String, value: 'second' }] },
      { name: 'X', properties: [{ name: 'y', type: PropertyValueType.String, value: 'third' }] },
    ]);
    return view;
  }

  it('allows a whole-set rename with an unedited colliding source key (#13362)', () => {
    const view = colliding();
    view.renameProperty([1], set('A'), set('Dest'));
    expect(view.getPropertyValue(1, 'Dest', 'B:C')).toBe('first');
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('second');
    expect(view.getForEntity(1).some(s => s.name === 'A')).toBe(false);
  });

  it('allows a member rename with an unedited colliding source key (#13362)', () => {
    const view = colliding();
    view.renameProperty([1], member('A:B', 'C'), member('Dest', 'C'));
    expect(view.getPropertyValue(1, 'Dest', 'C')).toBe('second');
    expect(view.getPropertyValue(1, 'A', 'B:C')).toBe('first');
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBeNull();
  });

  it('refuses a member rename before overwriting another set’s edit (#13362)', () => {
    const view = colliding();
    view.setProperty(1, 'A', 'B:C', 'kept');
    const before = snapshot(view);
    expect(() => view.renameProperty([1], member('A:B', 'C'), member('Dest', 'C'))).toThrow(/share a storage key/);
    expect(snapshot(view)).toEqual(before);
    expect(view.getPropertyValue(1, 'A', 'B:C')).toBe('kept');
  });

  it('refuses a set rename before source tombstones overwrite another edit (#13362 finding 4)', () => {
    const view = colliding();
    view.setProperty(1, 'A:B', 'C', 'kept');
    const before = snapshot(view);
    expect(() => view.renameProperty([1], set('A'), set('Dest'))).toThrow(/Cannot rename.*share a storage key/);
    expect(snapshot(view)).toEqual(before);
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('kept');
  });

  it('keeps edits under a longer set name through set undo and redo (#13362 R)', () => {
    const view = colliding();
    view.setProperty(1, 'A:B', 'C', 'x');
    const change = view.createPropertySet(1, 'A', [{ name: 'Q', value: 'q' }]);
    view.restoreSetOverlay(change.setOverlay!.before);
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('x');
    view.restoreSetOverlay(change.setOverlay!.after);
    expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('x');
  });

  it('keeps a surviving member visible and unedited after deleting its namesake', () => {
    const view = colliding();
    view.deletePropertySet(1, 'A');
    expect(view.getForEntity(1).find(s => s.name === 'A:B')?.properties).toMatchObject([{ value: 'second' }]);
    view.renameProperty([1], member('A:B', 'C'), member('Dest', 'C'));
    expect(view.getPropertyMutation(1, 'Dest', 'C')?.renamedFrom?.edited).toBeUndefined();
  });

  it('does not invent a new member from a longer set prefix', () => {
    const view = fixture();
    view.setProperty(1, 'Common:Extra', 'Code', 'value');
    expect(view.getForEntity(1)[0].properties.map(p => p.name)).toEqual(['Width', 'Unset']);
  });

  it('refuses a later write over a different target’s moved property (#13362 review 4904922500)', () => {
    const view = colliding();
    view.deletePropertySet(1, 'A:B');
    view.deletePropertySet(1, 'A');
    view.renameProperty([1], member('X', 'y'), member('A', 'B:C'));
    const before = snapshot(view);
    const provenance = view.getPropertyMutation(1, 'A', 'B:C')?.renamedFrom;
    expect(provenance).toMatchObject({ psetName: 'X', property: { name: 'y', value: 'third' } });
    expect(() => view.setProperty(1, 'A:B', 'C', 'new')).toThrow(/share a storage key/);
    expect(() => view.createPropertySet(1, 'A:B', [{ name: 'C', value: 'new' }])).toThrow(/share a storage key/);
    expect(view.deleteProperty(1, 'A:B', 'C')).toBeNull();
    expect(view.getPropertyMutation(1, 'A', 'B:C')?.renamedFrom).toEqual(provenance);
    expect(snapshot(view)).toEqual(before);
    view.deletePropertySet(1, 'A:B');
    expect(view.getPropertyMutation(1, 'A', 'B:C')?.renamedFrom).toEqual(provenance);
  });

  it('refuses edits and deletes that would overwrite a colliding rename removal (#13362 review 4904922500)', () => {
    const view = colliding();
    view.renameProperty([1], member('A', 'B:C'), member('Dest', 'Y'));
    const before = snapshot(view);
    expect(() => view.setProperty(1, 'A:B', 'C', 'edited')).toThrow(/share a storage key/);
    expect(() => view.deleteProperty(1, 'A:B', 'C')).toThrow(/share a storage key/);
    expect(() => view.createPropertySet(1, 'A:B', [{ name: 'C', value: 'replaced' }])).toThrow(/share a storage key/);
    expect(view.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
    expect(view.getPropertyValue(1, 'A', 'B:C')).toBeNull();
    expect(snapshot(view)).toEqual(before);
    view.deletePropertySet(1, 'A:B');
    expect(view.propertyPathStatus(1, set('A:B'))).toBe('missing-property-set');
    expect(view.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
    expect(view.getPropertyMutation(1, 'A', 'B:C')?.renameRemoval).toBe('vacated');

    const multi = new MutablePropertyView(null, 'model');
    multi.setOnDemandExtractor(() => [
      {
        name: 'A',
        properties: [
          { name: 'B:C', type: PropertyValueType.String, value: 'first' },
          { name: 'Keep', type: PropertyValueType.String, value: 'keep' },
        ],
      },
      { name: 'A:B', properties: [{ name: 'C', type: PropertyValueType.String, value: 'second' }] },
    ]);
    multi.renameProperty([1], member('A', 'B:C'), member('Dest', 'Y'));
    const multiBefore = snapshot(multi);
    expect(() => multi.setProperty(1, 'A:B', 'C', 'edited')).toThrow(/share a storage key/);
    expect(() => multi.deleteProperty(1, 'A:B', 'C')).toThrow(/share a storage key/);
    expect(multi.getPropertyValue(1, 'A', 'B:C')).toBeNull();
    expect(multi.getPropertyValue(1, 'A', 'Keep')).toBe('keep');
    expect(snapshot(multi)).toEqual(multiBefore);
  });

  it('does not delete A:B.C when deleteProperty targets A.B:C (#13362 review round 8 finding 3)', () => {
    const view1 = colliding();
    view1.deletePropertySet(1, 'A');
    view1.deletePropertySet(1, 'A:B');
    view1.renameProperty([1], member('X', 'y'), member('A:B', 'C'));
    const before1 = snapshot(view1);
    const provenance1 = view1.getPropertyMutation(1, 'A:B', 'C')?.renamedFrom;
    expect(provenance1).toMatchObject({ psetName: 'X', property: { name: 'y', value: 'third' } });
    expect(view1.deleteProperty(1, 'A', 'B:C')).toBeNull();
    expect(view1.getPropertyMutation(1, 'A:B', 'C')?.renamedFrom).toEqual(provenance1);
    expect(snapshot(view1)).toEqual(before1);

    const view3 = colliding();
    view3.renameProperty([1], member('A:B', 'C'), member('Dest', 'Y'));
    const before3 = snapshot(view3);
    expect(() => view3.deleteProperty(1, 'A', 'B:C')).toThrow(/share a storage key/);
    expect(view3.getPropertyValue(1, 'A', 'B:C')).toBe('first');
    expect(view3.getPropertyValue(1, 'A:B', 'C')).toBeNull();
    expect(snapshot(view3)).toEqual(before3);
  });

  it('honors masked-owner exemption across rename, set, delete and replace (#13362 code review B1)', () => {
    const maskedVacatedOwner = () => {
      const view = colliding();
      view.renameProperty([1], member('A', 'B:C'), member('Dest', 'Y'));
      view.renameProperty([1], set('X'), set('A'));
      return view;
    };

    const renamed = maskedVacatedOwner();
    renamed.renameProperty([1], member('A:B', 'C'), member('Dest2', 'Z'));
    expect(renamed.getPropertyValue(1, 'Dest2', 'Z')).toBe('second');
    expect(renamed.getPropertyValue(1, 'A:B', 'C')).toBeNull();
    expect(renamed.getPropertyValue(1, 'A', 'y')).toBe('third');

    const edited = maskedVacatedOwner();
    edited.setProperty(1, 'A:B', 'C', 'edited');
    expect(edited.getPropertyValue(1, 'A:B', 'C')).toBe('edited');
    expect(edited.getPropertyValue(1, 'A', 'B:C')).toBeNull();

    const deleted = maskedVacatedOwner();
    expect(deleted.deleteProperty(1, 'A:B', 'C')).not.toBeNull();
    expect(deleted.getPropertyValue(1, 'A:B', 'C')).toBeNull();
    expect(deleted.getPropertyValue(1, 'A', 'B:C')).toBeNull();

    const replaced = maskedVacatedOwner();
    replaced.createPropertySet(1, 'A:B', [{ name: 'C', value: 'replaced' }]);
    expect(replaced.getPropertyValue(1, 'A:B', 'C')).toBe('replaced');
    expect(replaced.getPropertyValue(1, 'A', 'B:C')).toBeNull();
  });

  it('skips foreign rename tombstones when deleting or renaming a colon-free set (#13362 code review B2)', () => {
    const movedIntoAB = () => {
      const view = colliding();
      view.deletePropertySet(1, 'A');
      view.deletePropertySet(1, 'A:B');
      view.renameProperty([1], member('X', 'y'), member('A:B', 'C'));
      view.createPropertySet(1, 'A', [{ name: 'Other', value: 'o' }]);
      return view;
    };

    const del1 = movedIntoAB();
    del1.deletePropertySet(1, 'A');
    expect(del1.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
    expect(del1.getPropertyValue(1, 'A:B', 'C')).toBe('third');
    expect(del1.getPropertyMutation(1, 'A:B', 'C')?.renamedFrom).toMatchObject({ psetName: 'X', property: { name: 'y' } });

    const ren1 = movedIntoAB();
    ren1.renameProperty([1], set('A'), set('Dest'));
    expect(ren1.getPropertyValue(1, 'Dest', 'Other')).toBe('o');
    expect(ren1.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
    expect(ren1.getPropertyValue(1, 'A:B', 'C')).toBe('third');
    expect(ren1.getPropertyMutation(1, 'A:B', 'C')?.renamedFrom).toMatchObject({ psetName: 'X', property: { name: 'y' } });

    const movedOutOfAB = () => {
      const view = colliding();
      view.renameProperty([1], member('A:B', 'C'), member('Dest', 'Y'));
      return view;
    };

    const del2 = movedOutOfAB();
    const deletion = del2.deletePropertySet(1, 'A');
    expect(del2.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
    expect(del2.propertyPathStatus(1, set('A:B'))).toBe('missing-property-set');
    del2.restoreSetOverlay(deletion.setOverlay!.before);
    expect(del2.getPropertyValue(1, 'A', 'B:C')).toBe('first');
    expect(del2.propertyPathStatus(1, set('A:B'))).toBe('missing-property-set');

    const ren2 = movedOutOfAB();
    ren2.renameProperty([1], set('A'), set('Dest2'));
    expect(ren2.getPropertyValue(1, 'Dest2', 'B:C')).toBe('first');
    expect(ren2.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
    expect(ren2.propertyPathStatus(1, set('A:B'))).toBe('missing-property-set');
  });

  it('treats rename rows without recorded target metadata as foreign (#13362 code review B4)', () => {
    const makeUnmappedMove = (withABMemberC = false) => {
      const view = new MutablePropertyView(null, 'model');
      view.setOnDemandExtractor(() => [
        { name: 'A', properties: [{ name: 'B:C', type: PropertyValueType.String, value: 'first' }] },
        {
          name: 'A:B',
          properties: [{ name: withABMemberC ? 'C' : 'Other', type: PropertyValueType.String, value: withABMemberC ? 'second' : 'o' }],
        },
        { name: 'X', properties: [{ name: 'y', type: PropertyValueType.String, value: 'third' }] },
        { name: 'Z', properties: [{ name: 'w', type: PropertyValueType.String, value: 'fourth' }] },
      ]);
      return view;
    };

    const movedIn = makeUnmappedMove(false);
    movedIn.deletePropertySet(1, 'A');
    movedIn.renameProperty([1], member('X', 'y'), member('A', 'B:C'));
    cooperativeOverlay(movedIn).capture().propertyTargets.delete('1:A:B:C');
    expect(() => movedIn.setProperty(1, 'A:B', 'C', 'new')).toThrow(/share a storage key/);
    expect(() => movedIn.createPropertySet(1, 'A:B', [{ name: 'C', value: 'new' }])).toThrow(/share a storage key/);
    expect(() => movedIn.deleteProperty(1, 'A:B', 'C')).toThrow(/share a storage key/);
    expect(() => movedIn.renameProperty([1], member('Z', 'w'), member('A:B', 'C'))).toThrow(/share a storage key/);

    const movedOut = makeUnmappedMove(true);
    movedOut.renameProperty([1], member('A', 'B:C'), member('Dest', 'Y'));
    cooperativeOverlay(movedOut).capture().propertyTargets.delete('1:A:B:C');
    expect(() => movedOut.setProperty(1, 'A:B', 'C', 'edited')).toThrow(/share a storage key/);
    expect(() => movedOut.createPropertySet(1, 'A:B', [{ name: 'C', value: 'edited' }])).toThrow(/share a storage key/);
    expect(() => movedOut.renameProperty([1], member('Z', 'w'), member('A:B', 'C'))).toThrow(/share a storage key/);
  });

  it('reports the exact operation in storage-key conflict errors (#13362 code review B5)', () => {
    const view1 = colliding();
    view1.renameProperty([1], member('A', 'B:C'), member('Dest', 'Y'));
    expect(() => view1.createPropertySet(1, 'A:B', [{ name: 'C', value: 'replaced' }]))
      .toThrow(/Cannot create property set "A:B" on #1: the paths share a storage key/);

    const view2 = new MutablePropertyView(null, 'model');
    view2.setOnDemandExtractor(() => [
      { name: 'A', properties: [{ name: 'B:C', type: PropertyValueType.String, value: 'first' }] },
      { name: 'A:B', properties: [{ name: 'Other', type: PropertyValueType.String, value: 'o' }] },
      { name: 'X', properties: [{ name: 'y', type: PropertyValueType.String, value: 'third' }] },
    ]);
    view2.deletePropertySet(1, 'A');
    view2.renameProperty([1], member('X', 'y'), member('A', 'B:C'));
    cooperativeOverlay(view2).capture().propertyTargets.delete('1:A:B:C');
    expect(() => view2.renameProperty([1], member('A:B', 'C'), member('Dest2', 'Z')))
      .toThrow(/Cannot rename "A:B" to "Dest2" on #1: the paths share a storage key/);
  });
});

it('preserves set identity when reusing a vacated native name (#13362 I)', () => {
  const view = fixture();
  view.renameProperty([2], member('Other', 'Width'), member('Moved', 'Width'));
  const before = snapshot(view);
  view.renameProperty([2], set('Common'), set('Other'));
  expect(view.getForEntity(2).find(s => s.name === 'Other')).toMatchObject({
    renamedFrom: 'Common', properties: [{ name: 'Width', value: 35 }, { name: 'Unset' }],
  });
  undo(view);
  expect(snapshot(view)).toEqual(before);
});

it('keeps a base set vacated when its last visible member was added in session (#13362 M)', () => {
  const view = fixture();
  view.deleteProperty(2, 'Other', 'Width');
  view.setProperty(2, 'Other', 'Added', 'moved');
  view.renameProperty([2], member('Other', 'Added'), member('Moved', 'Added'));
  expect(view.propertyPathStatus(2, set('Other'))).toBe('missing-property-set');
  expect(view.getPropertyValue(2, 'Moved', 'Added')).toBe('moved');
});

it('refuses an incomplete move removal and keeps complete move removals vacated across replay (#13362 K / review 4906533123)', () => {
  const view = fixture();
  view.renameProperty([2], member('Other', 'Width'), member('Moved', 'Width'));
  const replayed = fixture();
  const before = snapshot(replayed);
  expect(() => replayed.applyMutations(view.getMutations().filter(m => m.type === 'DELETE_PROPERTY')))
    .toThrow(/Incomplete rename history/);
  expect(snapshot(replayed)).toEqual(before);

  replayed.applyMutations(view.getMutations());
  expect(replayed.propertyPathStatus(2, set('Other'))).toBe('missing-property-set');
  replayed.renameProperty([2], set('Common'), set('Other'));
  expect(replayed.getPropertyValue(2, 'Other', 'Width')).toBe(35);
});

it('refuses a set deletion carrying an unpaired rename hint without changing the view (#13362 O / review 4906533123)', () => {
  const view = fixture();
  view.renameProperty([2], member('Other', 'Width'), member('Moved', 'Width'));
  const replayed = fixture();
  const before = snapshot(replayed);
  const deletion = fixture().deletePropertySet(2, 'Common');
  expect(() => replayed.applyMutations([{ ...deletion, renamedPath: view.getMutations()[0].renamedPath }]))
    .toThrow(/Incomplete rename history/);
  expect(snapshot(replayed)).toEqual(before);
  expect(replayed.getPropertyValue(2, 'Other', 'Width')).toBe(0);
  expect(replayed.propertyPathStatus(2, set('Common'))).toBe('present');
});

it('captures a vacated destination before masking it for set replacement (#13362 P)', () => {
  const view = fixture();
  view.renameProperty([2], member('Other', 'Width'), member('Moved', 'Width'));
  view.renameProperty([2], set('Common'), set('Other'));
  const replacement = view.getMutations().at(-1)!.setOverlay!;
  expect(replacement.before.masked).toBe(false);
  expect(replacement.after.masked).toBe(true);
  undo(view);
  undo(view);
  expect(view.getPropertyValue(2, 'Other', 'Width')).toBe(0);
});

function singleMember() {
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [{ name: 'A', properties: [{ name: 'X', value: 'original', type: PropertyValueType.String }] }]);
  return view;
}

function undoProperty(view: MutablePropertyView) {
  undoRecordedMutationOperations(view, 1, (draft, m) => {
    if (m.type === 'CREATE_PROPERTY') draft.deleteProperty(m.entityId, m.psetName!, m.propName!, true);
    else draft.setProperty(m.entityId, m.psetName!, m.propName!, m.oldValue!, m.valueType, undefined, true, m.oldDataType);
  });
}

it.each(['rename', 'delete', 'add'])('restores an explicitly null property after an update (%s, #13362)', action => {
  const view = singleMember();
  if (action === 'rename') view.renameProperty([1], set('A'), set('C'));
  if (action === 'delete') view.deletePropertySet(1, 'A');
  if (action === 'add') view.setProperty(1, 'A', 'Unset', null);
  else view.createPropertySet(1, 'A', [{ name: 'Unset', value: null }, { name: 'Keep', value: 'k' }]);
  const before = structuredClone(view.getForEntity(1));
  const update = view.setProperty(1, 'A', 'Unset', 'specified');
  undoProperty(view);
  expect.soft(update.type).toBe('UPDATE_PROPERTY');
  expect(view.getForEntity(1)).toEqual(before);
});

it.each([null, 'new'])('undo restores a vacated set after recreating its member with %s (#13362)', value => {
  const view = singleMember();
  view.renameProperty([1], member('A', 'X'), member('B', 'Y'));
  const before = snapshot(view);
  view.setProperty(1, 'A', 'X', value);
  undoProperty(view);
  expect(view.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
  expect(snapshot(view)).toEqual(before);
});

it('undo removes a null addition to an existing set (#13362)', () => {
  const view = singleMember();
  view.setProperty(1, 'A', 'Extra', null);
  undoProperty(view);
  expect(view.propertyPathStatus(1, member('A', 'Extra'))).toBe('missing-property');
});

it('replays updates to a replacement after deleting a skipped move destination (#13362)', () => {
  const view = singleMember();
  view.renameProperty([1], member('A', 'X'), member('B', 'Y'));
  view.deletePropertySet(1, 'B');
  view.createPropertySet(1, 'B', [{ name: 'Y', value: 'replacement' }]);
  view.setProperty(1, 'B', 'Y', 'final');
  const replay = new MutablePropertyView(null, 'model');
  replay.importMutations(view.exportMutations());
  expect(replay.getPropertyValue(1, 'B', 'Y')).toBe('final');
  expect(replay.getMutations().map(m => m.type)).toEqual(['DELETE_PROPERTY_SET', 'CREATE_PROPERTY_SET', 'UPDATE_PROPERTY']);
});

it('protects the vacated marker of an overlay-only member against a colon collision (#13362)', () => {
  const view = singleMember();
  view.deleteProperty(1, 'A', 'X');
  view.setProperty(1, 'A', 'B:C', 'added');
  view.renameProperty([1], member('A', 'B:C'), member('Tmp', 'Y'));
  const before = snapshot(view);
  expect(() => view.renameProperty([1], member('Tmp', 'Y'), member('A:B', 'C'))).toThrow(/storage key/);
  expect(view.propertyPathStatus(1, set('A'))).toBe('missing-property-set');
  expect(snapshot(view)).toEqual(before);
});

it('restores property order without rewriting unrelated owners during public undo (#13362)', () => {
  const view = singleMember();
  view.setProperty(1, 'A', 'Added', 'added');
  view.setProperty(1, 'A', 'X', 'edited');
  for (let id = 2; id <= 1001; ++id) view.setProperty(id, 'A', 'X', 'unrelated', undefined, undefined, true);
  const rows = cooperativeOverlay(view).capture().propertyMutations;
  const before = [...rows.keys()];
  view.renameProperty([1], set('A'), set('C'));
  const writes = vi.spyOn(rows, 'set');
  const mapWrites = vi.spyOn(Map.prototype, 'set');
  const keyScans = vi.spyOn(rows, 'keys');
  const entryScans = vi.spyOn(rows, 'entries');
  const iterScans = vi.spyOn(rows, Symbol.iterator);
  try {
    undo(view);
    expect(cooperativeOverlay(view).capture().propertyMutations).toBe(rows);
    expect(writes.mock.calls.length).toBeLessThan(10);
    expect(mapWrites.mock.calls.length).toBeLessThan(50);
    expect(keyScans.mock.calls.length + entryScans.mock.calls.length + iterScans.mock.calls.length).toBe(0);
  } finally {
    writes.mockRestore();
    mapWrites.mockRestore();
    keyScans.mockRestore();
    entryScans.mockRestore();
    iterScans.mockRestore();
  }
  expect([...cooperativeOverlay(view).capture().propertyMutations.keys()]).toEqual(before);
});

it('keeps restored order across multiple undos, anchor deletion, append and inspection (#13362)', () => {
  const view = singleMember();
  for (let id = 1; id <= 4; id++) view.setProperty(id, 'A', 'Extra', 'added');
  const order = (v: MutablePropertyView) => [...cooperativeOverlay(v).capture().propertyMutations.keys()];
  const before = order(view);
  for (const id of [1, 2, 4]) view.renameProperty([id], member('A', 'Extra'), member('B', 'Moved'));
  undoRecordedMutationOperations(view, 3, () => { throw new Error('Expected compound inverse'); });
  expect(order(view)).toEqual(before);
  view.deleteProperty(3, 'A', 'Extra');
  view.setProperty(5, 'A', 'Extra', 'last');
  const expected = ['1:A:Extra', '2:A:Extra', '4:A:Extra', '5:A:Extra'];
  expect(order(view)).toEqual(expected);
  expect(order(view.snapshotForInspection())).toEqual(expected);
});

it('treats an existing property with undefined value as present (#13362 code review 1)', () => {
  const makeView = () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [{
      name: 'A',
      properties: [{ name: 'X', value: undefined, type: PropertyValueType.String }],
    }]);
    return view;
  };

  const delView = makeView();
  const deletion = delView.deleteProperty(1, 'A', 'X');
  expect(deletion).toMatchObject({ type: 'DELETE_PROPERTY', oldValue: null });
  expect(delView.getForEntity(1)).toEqual([]);

  const updateView = makeView();
  const update = updateView.setProperty(1, 'A', 'X', 'filled');
  expect(update.type).toBe('UPDATE_PROPERTY');
  expect(update.oldValue).toBeNull();
  undoProperty(updateView);
  expect(updateView.propertyPathStatus(1, member('A', 'X'))).toBe('present');
  expect(updateView.getPropertyValue(1, 'A', 'X')).toBeNull();
});

it('replays a replacement property and destination rename after deleting a skipped member (#13362 code review 4)', () => {
  const makeOrigin = () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      {
        name: 'A',
        properties: [
          { name: 'X', value: 'original', type: PropertyValueType.String },
          { name: 'Z', value: 'other', type: PropertyValueType.String },
        ],
      },
      { name: 'C', properties: [{ name: 'K', value: 'from-c', type: PropertyValueType.String }] },
    ]);
    return view;
  };

  const view = makeOrigin();
  view.renameProperty([1], member('A', 'X'), member('B', 'Y'));
  view.renameProperty([1], member('A', 'Z'), member('B', 'W'));
  view.deleteProperty(1, 'B', 'Y');
  view.setProperty(1, 'B', 'Y', 'new');
  view.setProperty(1, 'B', 'W', 'stale');

  const replay = new MutablePropertyView(null, 'model');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    replay.importMutations(view.exportMutations());
  } finally { warn.mockRestore(); }
  expect(replay.getPropertyValue(1, 'B', 'Y')).toBe('new');
  expect(replay.getPropertyValue(1, 'B', 'W')).toBeNull();
  expect(replay.getMutations().map(m => m.type)).toEqual(['CREATE_PROPERTY']);

  const renameView = makeOrigin();
  renameView.renameProperty([1], member('A', 'X'), member('B', 'Y'));
  renameView.deleteProperty(1, 'B', 'Y');
  renameView.renameProperty([1], set('C'), set('B'));

  const renameReplay = new MutablePropertyView(null, 'model');
  renameReplay.setOnDemandExtractor(() => [
    { name: 'C', properties: [{ name: 'K', value: 'from-c', type: PropertyValueType.String }] },
  ]);
  const warn2 = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    renameReplay.importMutations(renameView.exportMutations());
  } finally { warn2.mockRestore(); }
  expect(renameReplay.getPropertyValue(1, 'B', 'K')).toBe('from-c');
});

it('omits sourceId when extractor supplies no expressId so JSON snapshots compare equal (#13362 code review 5)', () => {
  const withoutIds = fixture();
  withoutIds.renameProperty([1], member('Common', 'Width'), member('Common', 'Size'));
  const originWithoutId = withoutIds.getPropertyMutation(1, 'Common', 'Size')!.renamedFrom!;
  expect(Object.hasOwn(originWithoutId, 'sourceId')).toBe(false);
  expect(sameOverlayValue(originWithoutId, JSON.parse(JSON.stringify(originWithoutId)))).toBe(true);

  const withIds = new MutablePropertyView(null, 'model');
  withIds.setOnDemandExtractor(() => [{
    name: 'Common',
    properties: [{ expressId: 42, name: 'Width', type: PropertyValueType.Real, value: 35 }],
  }]);
  withIds.renameProperty([1], member('Common', 'Width'), member('Common', 'Size'));
  expect(withIds.getPropertyMutation(1, 'Common', 'Size')!.renamedFrom!.sourceId).toBe(42);
});

it('releases a skipped rename destination when it is later renamed away (#13362 review round 8 finding 4)', () => {
  const view1 = singleMember();
  view1.renameProperty([1], member('A', 'X'), member('B', 'Y'));
  view1.renameProperty([1], member('B', 'Y'), member('Z', 'W'));
  view1.setProperty(1, 'B', 'Y', 'fresh');
  view1.setProperty(1, 'Z', 'W', 'stale');

  const replay1 = new MutablePropertyView(null, 'model');
  const warn1 = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    replay1.importMutations(view1.exportMutations());
  } finally { warn1.mockRestore(); }
  expect(replay1.getPropertyValue(1, 'B', 'Y')).toBe('fresh');
  expect(replay1.getPropertyValue(1, 'Z', 'W')).toBeNull();

  const view2 = singleMember();
  view2.renameProperty([1], set('A'), set('B'));
  view2.renameProperty([1], set('B'), set('Z'));
  view2.createPropertySet(1, 'B', [{ name: 'Code', value: 'fresh' }]);
  view2.setProperty(1, 'Z', 'X', 'stale');

  const replay2 = new MutablePropertyView(null, 'model');
  const warn2 = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    replay2.importMutations(view2.exportMutations());
  } finally { warn2.mockRestore(); }
  expect(replay2.getPropertyValue(1, 'B', 'Code')).toBe('fresh');
  expect(replay2.propertyPathStatus(1, set('Z'))).toBe('missing-property-set');

  const view3 = new MutablePropertyView(null, 'model');
  view3.setOnDemandExtractor(() => [{
    name: 'A',
    properties: [
      { name: 'X', value: 'x', type: PropertyValueType.String },
      { name: 'K', value: 'k', type: PropertyValueType.String },
    ],
  }]);
  view3.renameProperty([1], set('A'), set('B'));
  view3.renameProperty([1], member('B', 'X'), member('Z', 'W'));
  view3.setProperty(1, 'B', 'K', 'stale');
  view3.setProperty(1, 'Z', 'W', 'stale');

  const replay3 = new MutablePropertyView(null, 'model');
  const warn3 = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    replay3.importMutations(view3.exportMutations());
  } finally { warn3.mockRestore(); }
  expect(replay3.getPropertyValue(1, 'B', 'K')).toBeNull();
  expect(replay3.getPropertyValue(1, 'Z', 'W')).toBeNull();
});

it('guards OrderedOverlayMap.place and delete against absent keys (#13362 review round 8 finding 6)', () => {
  interface OrderedMapLike {
    has(key: string): boolean;
    keys(): IterableIterator<string>;
    delete(key: string | undefined): boolean;
    place?(key: string, before: string | undefined): void;
  }
  const makeMap = (): OrderedMapLike => {
    const view = new MutablePropertyView(null, 'model');
    view.setProperty(1, 'A', 'One', '1');
    view.setProperty(1, 'A', 'Two', '2');
    view.setProperty(1, 'A', 'Three', '3');
    return cooperativeOverlay(view).capture().propertyMutations;
  };

  const map1 = makeMap();
  map1.place?.('absent', '1:A:Two');
  expect(Array.from(map1.keys())).toEqual(['1:A:One', '1:A:Two', '1:A:Three']);

  const map2 = makeMap();
  map2.place?.('1:A:Three', 'absent-anchor');
  map2.place?.('1:A:One', 'absent-anchor');
  expect(Array.from(map2.keys())).toEqual(['1:A:One', '1:A:Two', '1:A:Three']);

  map2.place?.('1:A:One', undefined);
  expect(Array.from(map2.keys())).toEqual(['1:A:Two', '1:A:Three', '1:A:One']);
  expect(map2.delete(undefined)).toBe(false);
  expect(map2.delete('absent')).toBe(false);
  expect(Array.from(map2.keys())).toEqual(['1:A:Two', '1:A:Three', '1:A:One']);
});

it('skips deleted keys and avoids revisits during OrderedOverlayMap.forEach (#13362 CodeRabbit PRRT_kwDOQ3UF-87DpItk)', () => {
  interface OrderedMapWithForEach {
    set(key: string, value: PropertyMutation): unknown;
    delete(key: string): boolean;
    place?(key: string, before: string | undefined): void;
    forEach(cb: (value: PropertyMutation, key: string) => void): void;
  }
  const makeOrdered = (entries: Array<[string, string]>, placements: Array<[string, string | undefined]>): OrderedMapWithForEach => {
    const view = new MutablePropertyView(null, 'model');
    for (const [k, v] of entries) {
      const [, pset, prop] = k.split(':');
      view.setProperty(1, pset, prop, v);
    }
    const map: OrderedMapWithForEach = cooperativeOverlay(view).capture().propertyMutations;
    for (const [k, before] of placements) map.place?.(k, before);
    return map;
  };
  const collect = (map: OrderedMapWithForEach, onVisit?: (key: string) => void) => {
    const seen: Array<[string, unknown]> = [];
    map.forEach((value, key) => {
      seen.push([key, value?.value]);
      onVisit?.(key);
    });
    return seen;
  };

  // Unedited traversal keeps [A, B, C] order.
  const plain = makeOrdered([['1:S:B', 'b'], ['1:S:C', 'c'], ['1:S:A', 'a']], [['1:S:A', '1:S:B']]);
  expect(collect(plain)).toEqual([['1:S:A', 'a'], ['1:S:B', 'b'], ['1:S:C', 'c']]);

  // Deleting an unvisited anchor key B during A skips B and does not revisit A.
  const delAnchor = makeOrdered([['1:S:B', 'b'], ['1:S:C', 'c'], ['1:S:A', 'a']], [['1:S:A', '1:S:B']]);
  expect(collect(delAnchor, key => {
    if (key === '1:S:A') delAnchor.delete('1:S:B');
  })).toEqual([['1:S:A', 'a'], ['1:S:C', 'c']]);

  // Deleting an unvisited displaced key B inside a run [A, B] before C skips B and visits C once.
  const delRunMember = makeOrdered([['1:S:C', 'c'], ['1:S:A', 'a'], ['1:S:B', 'b']], [['1:S:B', '1:S:C'], ['1:S:A', '1:S:B']]);
  expect(collect(delRunMember, key => {
    if (key === '1:S:A') delRunMember.delete('1:S:B');
  })).toEqual([['1:S:A', 'a'], ['1:S:C', 'c']]);

  // Deleting unvisited B and re-adding B during A visits B at the end, matching Map.forEach.
  const delAndReadd = makeOrdered([['1:S:B', 'b'], ['1:S:C', 'c'], ['1:S:A', 'a']], [['1:S:A', '1:S:B']]);
  expect(collect(delAndReadd, key => {
    if (key === '1:S:A') {
      delAndReadd.delete('1:S:B');
      delAndReadd.set('1:S:B', { operation: 'SET', value: 'b2' });
    }
  })).toEqual([['1:S:A', 'a'], ['1:S:C', 'c'], ['1:S:B', 'b2']]);
});

it.each(['original-first', 'survivor-first'] as const)(
  'reads, deletes, and renames a natively renamed member sharing a key with another member tombstone (%s, #13362 code review round 9 finding 1)',
  order => {
    const setupSharedKey = () => {
      let member11Name = 'Z';
      const view = new MutablePropertyView(null, 'model');
      view.setOnDemandExtractor(() => {
        const first = { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String };
        const second = { expressId: 11, name: member11Name, value: 'from11', type: PropertyValueType.String };
        return [{ name: 'P', properties: order === 'original-first' ? [first, second] : [second, first] }];
      });
      view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
      expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
      expect(view.deleteProperty(1, 'P', 'X')).toBeNull();
      member11Name = 'X';
      return view;
    };

    const forDelete = setupSharedKey();
    expect(forDelete.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([{ name: 'X', value: 'from11' }]);
    expect(forDelete.getPropertyValue(1, 'P', 'X')).toBe('from11');
    const deleted = forDelete.deleteProperty(1, 'P', 'X');
    expect(deleted).toMatchObject({ type: 'DELETE_PROPERTY', oldValue: 'from11' });
    expect(forDelete.getForEntity(1).find(s => s.name === 'P')).toBeUndefined();
    expect(forDelete.getPropertyValue(1, 'P', 'X')).toBeNull();
    expect(forDelete.getPropertyValue(1, 'Q', 'X')).toBe('from10');
    undo(forDelete);
    expect(forDelete.getPropertyValue(1, 'P', 'X')).toBe('from11');
    expect(forDelete.getPropertyValue(1, 'Q', 'X')).toBe('from10');

    const forRename = setupSharedKey();
    forRename.renameProperty([1], member('P', 'X'), member('P', 'Y'));
    expect(forRename.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([{ name: 'Y', value: 'from11' }]);
    expect(forRename.getForEntity(1).find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'X', value: 'from10' }]);
    expect(forRename.getPropertyValue(1, 'P', 'X')).toBeNull();
    expect(forRename.getPropertyValue(1, 'P', 'Y')).toBe('from11');
    expect(forRename.getPropertyValue(1, 'Q', 'X')).toBe('from10');
    const provenance = forRename.getPropertyMutation(1, 'P', 'Y')?.renamedFrom;
    expect(provenance?.sourceId).toBe(11);
    expect(provenance?.edited).toBeUndefined();
  },
);

it('releases a skipped set destination when moving the last member of an in-session renamed set empties it (#13362 code review round 9 finding 2)', () => {
  const view1 = singleMember();
  view1.renameProperty([1], set('A'), set('B'));
  view1.renameProperty([1], member('B', 'X'), member('Z', 'W'));
  expect(view1.getPropertyMutation(1, 'B', 'X')).toBeUndefined();
  view1.createPropertySet(1, 'B', [{ name: 'Code', value: 'fresh' }]);
  view1.setProperty(1, 'Z', 'W', 'stale');

  const replay1 = new MutablePropertyView(null, 'model');
  const warn1 = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    replay1.importMutations(view1.exportMutations());
  } finally { warn1.mockRestore(); }
  expect(replay1.getPropertyValue(1, 'B', 'Code')).toBe('fresh');
  expect(replay1.getPropertyValue(1, 'Z', 'W')).toBeNull();

  const view2 = new MutablePropertyView(null, 'model');
  view2.setOnDemandExtractor(() => [{
    name: 'A',
    properties: [
      { name: 'X', value: 'x', type: PropertyValueType.String },
      { name: 'K', value: 'k', type: PropertyValueType.String },
    ],
  }]);
  view2.renameProperty([1], set('A'), set('B'));
  view2.renameProperty([1], member('B', 'X'), member('Z', 'W'));
  view2.setProperty(1, 'B', 'K', 'stale-k');
  view2.renameProperty([1], member('B', 'K'), member('Z', 'U'));
  view2.createPropertySet(1, 'B', [{ name: 'Code', value: 'fresh' }]);
  view2.setProperty(1, 'Z', 'U', 'stale-u');

  const replay2 = new MutablePropertyView(null, 'model');
  const warn2 = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    replay2.importMutations(view2.exportMutations());
  } finally { warn2.mockRestore(); }
  expect(replay2.getPropertyValue(1, 'B', 'Code')).toBe('fresh');
  expect(replay2.getPropertyValue(1, 'B', 'K')).toBeNull();
  expect(replay2.getPropertyValue(1, 'Z', 'W')).toBeNull();
  expect(replay2.getPropertyValue(1, 'Z', 'U')).toBeNull();
});

it('reads set property mutations from the overlay index after restoring a journal-less snapshot (#13362 code review round 9 finding 4)', () => {
  const HASH = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    { name: 'A', properties: [{ expressId: 10, name: 'Mid', value: 'x', type: PropertyValueType.String }] },
    { name: 'A:B', properties: [{ expressId: 20, name: 'C', value: 'other', type: PropertyValueType.String }] },
  ]);
  view.renameProperty([1], member('A', 'Mid'), member('B', 'Size'));
  view.setProperty(1, 'A:B', 'C', 'edited');

  const dto = JSON.parse(snapshotOverlay(view, { sourceContentHash: HASH })) as { journal: unknown[] };
  dto.journal = [];

  const restored = new MutablePropertyView(null, 'model');
  restoreOverlay(restored, JSON.stringify(dto), { sourceContentHash: HASH });
  expect(restored.getMutations()).toEqual([]);
  expect(restored.getPropertyMutationsForSet(1, 'A')).toEqual([
    ['Mid', { operation: 'DELETE', renameRemoval: 'vacated', removedId: 10 }],
  ]);
  expect(restored.getPropertyMutationsForSet(1, 'A:B')).toEqual([
    ['C', { operation: 'SET', value: 'edited', valueType: PropertyValueType.String }],
  ]);
});

it.each(['original-first', 'survivor-first'] as const)(
  'preserves removed ids across setProperty on a passthrough member (%s, #13362 code review round 10 finding 1)',
  order => {
    let member11Name = 'Z';
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => {
      const first = { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String };
      const second = { expressId: 11, name: member11Name, value: 'from11', type: PropertyValueType.String };
      return [{ name: 'P', properties: order === 'original-first' ? [first, second] : [second, first] }];
    });
    view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
    member11Name = 'X';

    const beforeEdit = snapshot(view);
    const beforeRow = structuredClone(view.getPropertyMutation(1, 'P', 'X'));

    view.setProperty(1, 'P', 'X', 'v');
    expect(view.getForEntity(1).find(s => s.name === 'P')?.properties).toEqual([
      { name: 'X', type: PropertyValueType.String, value: 'v', dataType: undefined },
    ]);
    expect(view.getPropertyValue(1, 'P', 'X')).toBe('v');
    expect(view.getPropertyValue(1, 'Q', 'X')).toBe('from10');
    expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
      operation: 'SET',
      value: 'v',
      renameRemoval: 'member',
      removedId: 10,
    });

    view.setProperty(1, 'P', 'X', 'v2');
    expect(view.getForEntity(1).find(s => s.name === 'P')?.properties).toHaveLength(1);
    expect(view.getPropertyValue(1, 'P', 'X')).toBe('v2');

    undo(view);
    undo(view);
    expect(view.getPropertyMutation(1, 'P', 'X')).toEqual(beforeRow);
    expect(snapshot(view)).toEqual(beforeEdit);

    // Renaming the edited surviving member resolves to #11 rather than #10.
    view.setProperty(1, 'P', 'X', 'v');
    view.renameProperty([1], member('P', 'X'), member('P', 'Y'));
    expect(view.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([{ name: 'Y', value: 'v' }]);
    expect(view.getForEntity(1).find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'X', value: 'from10' }]);
    expect(view.getPropertyMutation(1, 'P', 'Y')?.renamedFrom?.sourceId).toBe(11);
  },
);

it('preserves removed id and vacated marker across setProperty when recreating a renamed-away member (#13362 code review round 10 finding 1)', () => {
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
  ]);
  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  const before = snapshot(view);

  view.setProperty(1, 'P', 'X', 'recreated');
  expect(view.getForEntity(1).find(s => s.name === 'P')?.properties).toEqual([
    { name: 'X', type: PropertyValueType.String, value: 'recreated', dataType: undefined },
  ]);
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'SET',
    value: 'recreated',
    renameRemoval: 'vacated',
    removedId: 10,
  });

  undo(view);
  expect(view.propertyPathStatus(1, set('P'))).toBe('missing-property-set');
  expect(snapshot(view)).toEqual(before);
});

it('preserves vacated renameRemoval and removedId on plain deleteProperty over a passthrough member and restores exact row on undo (#13362 code review round 10 finding 2)', () => {
  let exposeSecond = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      properties: exposeSecond
        ? [
            { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
            { expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String },
          ]
        : [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeSecond = true;

  const priorRow = structuredClone(view.getPropertyMutation(1, 'P', 'X'));
  const before = snapshot(view);

  const deletion = view.deleteProperty(1, 'P', 'X');
  expect(deletion).toMatchObject({ type: 'DELETE_PROPERTY', oldValue: 'from11' });
  expect(deletion?.renameRemoval).toBeUndefined();
  expect(view.propertyPathStatus(1, set('P'))).toBe('missing-property-set');
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view.getForEntity(1).find(s => s.name === 'P')).toBeUndefined();
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    renameRemoval: 'vacated',
    removedId: 10,
  });

  undo(view);
  expect(view.getPropertyMutation(1, 'P', 'X')).toEqual(priorRow);
  expect(Object.hasOwn(view.getPropertyMutation(1, 'P', 'X')!, 'deleteAll')).toBe(false);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('from11');
  expect(snapshot(view)).toEqual(before);
});

it('preserves member renameRemoval and removedId on plain deleteProperty and after recreating then deleting (#13362 code review round 10 finding 2)', () => {
  let member11Name = 'Z';
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      properties: [
        { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
        { expressId: 11, name: member11Name, value: 'from11', type: PropertyValueType.String },
      ],
    },
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  member11Name = 'X';
  const priorRow = structuredClone(view.getPropertyMutation(1, 'P', 'X'));
  const before = snapshot(view);

  const deletion = view.deleteProperty(1, 'P', 'X');
  expect(deletion).toMatchObject({ type: 'DELETE_PROPERTY', oldValue: 'from11' });
  expect(deletion?.renameRemoval).toBeUndefined();
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    renameRemoval: 'member',
    removedId: 10,
  });

  undo(view);
  expect(view.getPropertyMutation(1, 'P', 'X')).toEqual(priorRow);
  expect(Object.hasOwn(view.getPropertyMutation(1, 'P', 'X')!, 'deleteAll')).toBe(false);
  expect(snapshot(view)).toEqual(before);

  // Recreate a moved-away single member then plain-delete it: vacated tombstone and removedId stay intact.
  const recreated = new MutablePropertyView(null, 'model');
  recreated.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
  ]);
  recreated.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  recreated.setProperty(1, 'P', 'X', 'fresh');
  const priorSetRow = structuredClone(recreated.getPropertyMutation(1, 'P', 'X'));
  recreated.deleteProperty(1, 'P', 'X');
  expect(recreated.getForEntity(1).find(s => s.name === 'P')).toBeUndefined();
  expect(recreated.propertyPathStatus(1, set('P'))).toBe('missing-property-set');
  expect(recreated.getPropertyMutation(1, 'P', 'X')).toEqual({
    operation: 'DELETE',
    renameRemoval: 'vacated',
    removedId: 10,
  });
  undo(recreated);
  expect(recreated.getPropertyMutation(1, 'P', 'X')).toEqual(priorSetRow);
});

it('drops masked base sets in removePropertyOverlay instead of recording a tombstone for a deleted set (#13362 code review round 10 finding 4)', () => {
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    { name: 'A', properties: [{ expressId: 10, name: 'X', value: 'old', type: PropertyValueType.String }] },
  ]);
  view.deletePropertySet(1, 'A');
  view.createPropertySet(1, 'A', [{ name: 'X', value: 'new' }]);
  const before = snapshot(view);

  view.renameProperty([1], member('A', 'X'), member('B', 'X'));
  expect(view.getPropertyMutation(1, 'A', 'X')).toBeUndefined();
  expect(view.getPropertyMutationsForSet(1, 'A')).toEqual([]);
  expect(view.getPropertyValue(1, 'B', 'X')).toBe('new');
  expect(view.propertyPathStatus(1, set('A'))).toBe('missing-property-set');

  undo(view);
  expect(snapshot(view)).toEqual(before);

  const multi = new MutablePropertyView(null, 'model');
  multi.setOnDemandExtractor(() => [
    { name: 'A', properties: [{ expressId: 10, name: 'X', value: 'old', type: PropertyValueType.String }] },
  ]);
  multi.deletePropertySet(1, 'A');
  multi.createPropertySet(1, 'A', [{ name: 'X', value: 'new' }, { name: 'Y', value: 'keep' }]);
  multi.renameProperty([1], member('A', 'X'), member('B', 'X'));
  expect(multi.getPropertyMutation(1, 'A', 'X')).toBeUndefined();
  expect(multi.getForEntity(1).find(s => s.name === 'A')?.properties).toMatchObject([{ name: 'Y', value: 'keep' }]);
  expect(multi.getPropertyValue(1, 'B', 'X')).toBe('new');
});

it('exports removedMemberIds and deletePassesThroughMember from @ifc-lite/mutations (#13362 code review round 10 finding 6)', () => {
  expect(typeof mutationsApi.removedMemberIds).toBe('function');
  expect(typeof mutationsApi.deletePassesThroughMember).toBe('function');

  expect(mutationsApi.removedMemberIds(undefined)).toBeUndefined();
  expect(mutationsApi.removedMemberIds({ operation: 'DELETE' })).toBeUndefined();
  expect(mutationsApi.removedMemberIds({ operation: 'DELETE', removedId: 10 })).toEqual([10]);
  expect(mutationsApi.removedMemberIds({ operation: 'DELETE', removedIds: [10, 11] })).toEqual([10, 11]);
  expect(mutationsApi.removedMemberIds({ operation: 'SET', removedId: 10 })).toEqual([10]);
  expect(mutationsApi.removedMemberIds({ operation: 'SET', removedIds: [10, 11] })).toEqual([10, 11]);

  expect(mutationsApi.deletePassesThroughMember({ operation: 'DELETE', removedId: 10 }, 11)).toBe(true);
  expect(mutationsApi.deletePassesThroughMember({ operation: 'DELETE', removedId: 10 }, 10)).toBe(false);
  expect(mutationsApi.deletePassesThroughMember({ operation: 'DELETE', removedIds: [10, 11] }, 12)).toBe(true);
  expect(mutationsApi.deletePassesThroughMember({ operation: 'DELETE', removedIds: [10, 11] }, 11)).toBe(false);
  expect(mutationsApi.deletePassesThroughMember({ operation: 'DELETE', removedId: 10 }, undefined)).toBe(false);
  expect(mutationsApi.deletePassesThroughMember({ operation: 'DELETE', removedId: 10, deleteAll: true }, 11)).toBe(false);
  expect(mutationsApi.deletePassesThroughMember({ operation: 'DELETE' }, 11)).toBe(false);
  expect(mutationsApi.deletePassesThroughMember({ operation: 'SET', removedId: 10 }, 11)).toBe(false);
});

it('clears restored sourceId and renameRemoval when renaming a property back to its original key (#13362 code review round 11 finding 2)', () => {
  // Case A: round-trip rename within the same set restores position and edits in place.
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      properties: [
        { expressId: 10, name: 'X', value: 'x', type: PropertyValueType.String },
        { expressId: 12, name: 'W', value: 'w', type: PropertyValueType.String },
      ],
    },
  ]);
  view.renameProperty([1], member('P', 'X'), member('P', 'Y'));
  view.renameProperty([1], member('P', 'Y'), member('P', 'X'));

  expect(view.getForEntity(1).find(s => s.name === 'P')?.properties.map(p => p.name)).toEqual(['X', 'W']);
  const restored = view.getPropertyMutation(1, 'P', 'X');
  expect(restored?.renameRemoval).toBeUndefined();
  expect(restored?.removedId).toBeUndefined();
  expect(restored?.removedIds).toBeUndefined();
  expect(restored?.renamedFrom?.sourceId).toBe(10);

  view.setProperty(1, 'P', 'X', 'edited');
  expect(view.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([
    { name: 'X', value: 'edited' },
    { name: 'W', value: 'w' },
  ]);

  undo(view);
  expect(view.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([
    { name: 'X', value: 'x' },
    { name: 'W', value: 'w' },
  ]);
  undo(view);
  expect(view.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([
    { name: 'W', value: 'w' },
    { name: 'Y', value: 'x' },
  ]);
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    renameRemoval: 'member',
    removedId: 10,
  });

  // Case B: multiple removed ids at one key; restoring one drops only its id and keeps the remaining id.
  let secondName = 'Z';
  const multi = new MutablePropertyView(null, 'model');
  multi.setOnDemandExtractor(() => [
    {
      name: 'P',
      properties: [
        { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
        { expressId: 11, name: secondName, value: 'from11', type: PropertyValueType.String },
      ],
    },
  ]);
  multi.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  secondName = 'X';
  multi.renameProperty([1], member('P', 'X'), member('R', 'X'));
  expect(multi.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    renameRemoval: 'vacated',
    removedIds: [10, 11],
  });
  multi.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  const partialRestore = multi.getPropertyMutation(1, 'P', 'X');
  expect(partialRestore).toMatchObject({
    operation: 'SET',
    renameRemoval: 'vacated',
    removedId: 11,
  });
  expect(partialRestore?.removedIds).toBeUndefined();
  expect(multi.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([
    { name: 'X', value: 'from10' },
  ]);

  // Case C: createPropertySetOverlay branch without maskBase clears restored sourceId and empty renameRemoval.
  const replaced = new MutablePropertyView(null, 'model');
  replaced.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
    { name: 'Other', properties: [{ expressId: 20, name: 'Z', value: 'from20', type: PropertyValueType.String }] },
  ]);
  replaced.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  replaced.renameProperty([1], set('Other'), set('P'));
  replaced.renameProperty([1], member('P', 'Z'), member('R', 'Z'));
  replaced.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  const recreated = replaced.getPropertyMutation(1, 'P', 'X');
  expect(recreated?.renameRemoval).toBeUndefined();
  expect(recreated?.removedId).toBeUndefined();
  expect(recreated?.removedIds).toBeUndefined();

  // Case D: moving a different source set's member (sharing sourceId) into P.X keeps P.X's removedId.
  const sharedAtom = new MutablePropertyView(null, 'model');
  sharedAtom.setOnDemandExtractor(() => [
    {
      name: 'P',
      properties: [
        { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
        { expressId: 12, name: 'W', value: 'from12', type: PropertyValueType.String },
      ],
    },
    { name: 'Q', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
  ]);
  sharedAtom.renameProperty([1], member('P', 'X'), member('R', 'X'));
  sharedAtom.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  expect(sharedAtom.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'SET',
    renameRemoval: 'member',
    removedId: 10,
  });
});

it('routes SET, DELETE, and rename to the surviving member across same-named base set instances (#13362 code review round 11 finding 3)', () => {
  const makeTwoInstances = (withSiblings = false) => {
    let exposeSecond = false;
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      {
        name: 'P',
        globalId: 'type-p',
        properties: withSiblings
          ? [
              { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
              { expressId: 12, name: 'Keep', value: 'k', type: PropertyValueType.String },
            ]
          : [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
      },
      ...(exposeSecond
        ? [
            {
              name: 'P',
              globalId: 'occ-p',
              properties: withSiblings
                ? [
                    { expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String },
                    { expressId: 13, name: 'Other', value: 'o', type: PropertyValueType.String },
                  ]
                : [{ expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String }],
            },
          ]
        : []),
    ]);
    view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
    exposeSecond = true;
    return view;
  };

  // Subtest 1: setProperty on single-member instances routes to surviving #11 with one X.
  const view1 = makeTwoInstances(false);
  const edit = view1.setProperty(1, 'P', 'X', 'v');
  expect(edit.type).toBe('UPDATE_PROPERTY');
  expect(edit.oldValue).toBe('from11');
  const pSets1 = view1.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets1).toHaveLength(1);
  expect(pSets1[0].properties).toEqual([
    { name: 'X', type: PropertyValueType.String, value: 'v', dataType: undefined },
  ]);
  expect(view1.getPropertyValue(1, 'P', 'X')).toBe('v');
  expect(view1.getPropertyValue(1, 'Q', 'X')).toBe('from10');
  undo(view1);
  expect(view1.getForEntity(1).filter(s => s.name === 'P')).toMatchObject([
    { properties: [{ name: 'X', value: 'from11' }] },
  ]);
  expect(view1.getPropertyValue(1, 'P', 'X')).toBe('from11');

  // Subtest 2: setProperty with siblings on both instances edits #11 in occ-p and leaves type-p untouched.
  const view2 = makeTwoInstances(true);
  view2.setProperty(1, 'P', 'X', 'v');
  const pSets2 = view2.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets2).toHaveLength(2);
  expect(pSets2.find(s => s.globalId === 'type-p')?.properties).toMatchObject([{ name: 'Keep', value: 'k' }]);
  expect(pSets2.find(s => s.globalId === 'occ-p')?.properties).toMatchObject([
    { name: 'X', value: 'v' },
    { name: 'Other', value: 'o' },
  ]);
  expect(pSets2.flatMap(s => s.properties).filter(p => p.name === 'X')).toHaveLength(1);

  // Subtest 3: deleteProperty removes surviving #11 in sibling instance and restores on undo.
  const view3 = makeTwoInstances(false);
  const del = view3.deleteProperty(1, 'P', 'X');
  expect(del?.oldValue).toBe('from11');
  expect(view3.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(view3.getPropertyValue(1, 'P', 'X')).toBeNull();
  undo(view3);
  expect(view3.getPropertyValue(1, 'P', 'X')).toBe('from11');
  expect(view3.getForEntity(1).filter(s => s.name === 'P')).toMatchObject([
    { properties: [{ name: 'X', value: 'from11' }] },
  ]);

  // Subtest 4a: direct renameProperty on survivor resolves sourceId 11 and leaves no lingering X.
  const view4a = makeTwoInstances(false);
  view4a.renameProperty([1], member('P', 'X'), member('P', 'Y'));
  const pSets4a = view4a.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets4a).toHaveLength(1);
  expect(pSets4a[0].properties).toMatchObject([{ name: 'Y', value: 'from11' }]);
  expect(view4a.getPropertyMutation(1, 'P', 'Y')?.renamedFrom?.sourceId).toBe(11);
  expect(view4a.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view4a.getPropertyValue(1, 'P', 'Y')).toBe('from11');
  expect(view4a.getPropertyValue(1, 'Q', 'X')).toBe('from10');

  // Subtest 4b: edit then rename resolves sourceId 11 with edited: true, and recreating X emits one X.
  const view4b = makeTwoInstances(false);
  view4b.setProperty(1, 'P', 'X', 'v');
  view4b.renameProperty([1], member('P', 'X'), member('P', 'Y'));
  expect(view4b.getPropertyMutation(1, 'P', 'Y')?.renamedFrom).toMatchObject({
    psetName: 'P',
    sourceId: 11,
    edited: true,
  });
  const pSets4b = view4b.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets4b).toHaveLength(1);
  expect(pSets4b[0].properties).toMatchObject([{ name: 'Y', value: 'v' }]);

  view4b.setProperty(1, 'P', 'X', 'brand-new');
  const xMembers = view4b.getForEntity(1).filter(s => s.name === 'P').flatMap(s => s.properties).filter(p => p.name === 'X');
  expect(xMembers).toHaveLength(1);
  expect(xMembers[0].value).toBe('brand-new');
});

it('keeps id-less sibling members visible under concrete rename removals while hiding sole id-less claims (#13362 code review round 12 finding 1)', () => {
  // 1. Two base sets named P: inst1 has X(#10), inst2 has id-less X.
  let exposeSecond = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
    ...(exposeSecond
      ? [
          {
            name: 'P',
            globalId: 'inst2',
            properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
          },
        ]
      : []),
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeSecond = true;

  const pSets = view.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets).toHaveLength(1);
  expect(pSets[0]).toMatchObject({
    globalId: 'inst2',
    properties: [{ name: 'X', value: 'idless' }],
  });
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('idless');
  expect(view.getPropertyValue(1, 'Q', 'X')).toBe('from10');

  const del1 = view.deleteProperty(1, 'P', 'X');
  expect(del1).toMatchObject({ type: 'DELETE_PROPERTY', oldValue: 'idless' });
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  undo(view);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('idless');

  // 2. Reversed order: id-less inst1 comes before inst2 with X(#10).
  let exposeFirst = false;
  const reversed = new MutablePropertyView(null, 'model');
  reversed.setOnDemandExtractor(() => [
    ...(exposeFirst
      ? [
          {
            name: 'P',
            globalId: 'inst1',
            properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
          },
        ]
      : []),
    {
      name: 'P',
      globalId: 'inst2',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
  ]);

  reversed.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeFirst = true;

  const reversedPSets = reversed.getForEntity(1).filter(s => s.name === 'P');
  expect(reversedPSets).toHaveLength(1);
  expect(reversedPSets[0]).toMatchObject({
    globalId: 'inst1',
    properties: [{ name: 'X', value: 'idless' }],
  });
  expect(reversed.getPropertyValue(1, 'P', 'X')).toBe('idless');

  const del2 = reversed.deleteProperty(1, 'P', 'X');
  expect(del2).toMatchObject({ type: 'DELETE_PROPERTY', oldValue: 'idless' });
  expect(reversed.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(reversed.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);

  // 3. Single base set P with an id-less X on the sole claiming instance stays hidden.
  const fromTable = view.getForEntity(1, () => [
    { name: 'P', globalId: '', properties: [{ name: 'X', value: 'from-table', type: PropertyValueType.String }] },
  ]);
  expect(fromTable.filter(s => s.name === 'P')).toEqual([]);

  let soleIdless = false;
  const sole = new MutablePropertyView(null, 'model');
  sole.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: '',
      properties: [
        soleIdless
          ? { name: 'X', value: 'from-table', type: PropertyValueType.String }
          : { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
      ],
    },
  ]);
  sole.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  soleIdless = true;
  expect(sole.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(sole.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(sole.deleteProperty(1, 'P', 'X')).toBeNull();
});

it('hides every same-named base member when deleteAll is set (#13362 code review round 12 finding 2)', () => {
  // 1. Three base sets named P: #10 moved away, then deleteProperty sets deleteAll over #11 and #12.
  let exposeOthers = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
    ...(exposeOthers
      ? [
          {
            name: 'P',
            globalId: 'inst2',
            properties: [{ expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String }],
          },
          {
            name: 'P',
            globalId: 'inst3',
            properties: [{ expressId: 12, name: 'X', value: 'from12', type: PropertyValueType.String }],
          },
        ]
      : []),
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeOthers = true;

  const del = view.deleteProperty(1, 'P', 'X');
  expect(del?.oldValue).toBe('from11');
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    renameRemoval: 'vacated',
    removedId: 10,
    deleteAll: true,
  });
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);

  undo(view);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('from11');
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toMatchObject([
    { globalId: 'inst2', properties: [{ name: 'X', value: 'from11' }] },
    { globalId: 'inst3', properties: [{ name: 'X', value: 'from12' }] },
  ]);

  // 2. When inst3 carries an id-less X, deleteAll also hides it across instances.
  let exposeIdless = false;
  const withIdless = new MutablePropertyView(null, 'model');
  withIdless.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
    ...(exposeIdless
      ? [
          {
            name: 'P',
            globalId: 'inst2',
            properties: [{ expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String }],
          },
          {
            name: 'P',
            globalId: 'inst3',
            properties: [{ name: 'X', value: 'idless12', type: PropertyValueType.String }],
          },
        ]
      : []),
  ]);

  withIdless.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeIdless = true;
  withIdless.deleteProperty(1, 'P', 'X');
  expect(withIdless.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(withIdless.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
});

it('places a SET row on the hidden member instance when no survivor claims the name (#13362 code review round 12 finding 3)', () => {
  let exposeType = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    ...(exposeType
      ? [
          {
            name: 'P',
            globalId: 'type-p',
            properties: [{ expressId: 12, name: 'Keep', value: 'k', type: PropertyValueType.String }],
          },
        ]
      : []),
    {
      name: 'P',
      globalId: 'occ-p',
      properties: [{
        expressId: 10,
        name: 'X',
        value: 35,
        type: PropertyValueType.Real,
        unit: 'mm',
        dataType: 'IFCLENGTHMEASURE',
      }],
    },
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeType = true;
  view.setProperty(1, 'P', 'X', 'v');

  const pSets = view.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets).toHaveLength(2);
  expect(pSets.find(s => s.globalId === 'type-p')?.properties).toMatchObject([{ name: 'Keep', value: 'k' }]);
  expect(pSets.find(s => s.globalId === 'occ-p')?.properties).toEqual([
    { name: 'X', type: PropertyValueType.String, value: 'v', unit: undefined, dataType: undefined },
  ]);

  // A genuinely new property still lands on the first instance of the set name.
  view.setProperty(1, 'P', 'BrandNew', 'n');
  const pSetsWithNew = view.getForEntity(1).filter(s => s.name === 'P');
  expect(pSetsWithNew).toHaveLength(2);
  expect(pSetsWithNew.find(s => s.globalId === 'type-p')?.properties).toMatchObject([
    { name: 'Keep', value: 'k' },
    { name: 'BrandNew', value: 'n' },
  ]);
  expect(pSetsWithNew.find(s => s.globalId === 'occ-p')?.properties).toEqual([
    { name: 'X', type: PropertyValueType.String, value: 'v', unit: undefined, dataType: undefined },
  ]);

  // Undo both setProperty calls.
  undoProperty(view);
  undoProperty(view);
  const afterUndo = view.getForEntity(1).filter(s => s.name === 'P');
  expect(afterUndo).toHaveLength(1);
  expect(afterUndo[0]).toMatchObject({ globalId: 'type-p', properties: [{ name: 'Keep', value: 'k' }] });
});

it('drops renameRemoval on round-trip rename of an id-less member (#13362 code review round 12 finding 4)', () => {
  // 1. Round-trip rename of an id-less member clears renameRemoval and restores vacated DELETE on undo.
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    { name: 'A', properties: [{ name: 'x', value: 'v', type: PropertyValueType.String }] },
  ]);
  view.renameProperty([1], member('A', 'x'), member('B', 'x'));
  view.renameProperty([1], member('B', 'x'), member('A', 'x'));

  const restored = view.getPropertyMutation(1, 'A', 'x');
  expect(restored?.operation).toBe('SET');
  expect(restored?.renameRemoval).toBeUndefined();
  expect(restored?.removedId).toBeUndefined();
  expect(restored?.removedIds).toBeUndefined();

  undo(view);
  expect(view.getPropertyMutation(1, 'A', 'x')).toMatchObject({
    operation: 'DELETE',
    renameRemoval: 'vacated',
  });
  expect(view.getPropertyValue(1, 'B', 'x')).toBe('v');

  // 2. Negative case: moving a different property name in the same set keeps renameRemoval.
  const diffProp = new MutablePropertyView(null, 'model');
  diffProp.setOnDemandExtractor(() => [
    {
      name: 'A',
      properties: [
        { name: 'x', value: 'vx', type: PropertyValueType.String },
        { name: 'y', value: 'vy', type: PropertyValueType.String },
      ],
    },
  ]);
  diffProp.renameProperty([1], member('A', 'x'), member('B', 'x'));
  diffProp.renameProperty([1], member('A', 'y'), member('A', 'x'));
  expect(diffProp.getPropertyMutation(1, 'A', 'x')?.renameRemoval).toBe('member');

  // 3. Negative case: plain setProperty over a vacated id-less key keeps renameRemoval.
  const plainSet = new MutablePropertyView(null, 'model');
  plainSet.setOnDemandExtractor(() => [
    { name: 'A', properties: [{ name: 'x', value: 'v', type: PropertyValueType.String }] },
  ]);
  plainSet.renameProperty([1], member('A', 'x'), member('B', 'x'));
  plainSet.setProperty(1, 'A', 'x', 'fresh');
  expect(plainSet.getPropertyMutation(1, 'A', 'x')?.renameRemoval).toBe('vacated');

  // 4. createPropertySetOverlay path without maskBase clears renameRemoval on id-less round-trip.
  const recreated = new MutablePropertyView(null, 'model');
  recreated.setOnDemandExtractor(() => [
    { name: 'A', properties: [{ name: 'x', value: 'v', type: PropertyValueType.String }] },
    { name: 'Other', properties: [{ name: 'z', value: 'vz', type: PropertyValueType.String }] },
  ]);
  recreated.renameProperty([1], member('A', 'x'), member('B', 'x'));
  recreated.renameProperty([1], set('Other'), set('A'));
  recreated.renameProperty([1], member('A', 'z'), member('C', 'z'));
  recreated.renameProperty([1], member('B', 'x'), member('A', 'x'));
  expect(recreated.getPropertyMutation(1, 'A', 'x')?.renameRemoval).toBeUndefined();
});

it('refuses renameProperty on an id-less sibling visible only past a removed sibling id (#13362 code review round 13 finding 2)', () => {
  // 1. Cross-set rename after concrete #10 moved away refuses and leaves state unchanged.
  let exposeSecond = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
    ...(exposeSecond
      ? [
          {
            name: 'P',
            globalId: 'inst2',
            properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
          },
        ]
      : []),
  ]);
  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeSecond = true;

  const beforeSets = structuredClone(view.getForEntity(1));
  const beforeMut = structuredClone(view.getPropertyMutation(1, 'P', 'X'));
  const beforeCount = view.getMutations().length;

  expect(() => view.renameProperty([1], member('P', 'X'), member('R', 'X'))).toThrow(/P.*X/);
  expect(view.getPropertyValue(1, 'R', 'X')).toBeNull();
  expect(view.getForEntity(1)).toEqual(beforeSets);
  expect(view.getPropertyMutation(1, 'P', 'X')).toEqual(beforeMut);
  expect(view.getMutations()).toHaveLength(beforeCount);

  // 2. Reversed instance order and in-set rename also refuse without mutating state.
  let exposeFirst = false;
  const reversed = new MutablePropertyView(null, 'model');
  reversed.setOnDemandExtractor(() => [
    ...(exposeFirst
      ? [
          {
            name: 'P',
            globalId: 'inst1',
            properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
          },
        ]
      : []),
    {
      name: 'P',
      globalId: 'inst2',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
  ]);
  reversed.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeFirst = true;

  const reversedBefore = structuredClone(reversed.getForEntity(1));
  expect(() => reversed.renameProperty([1], member('P', 'X'), member('P', 'Y'))).toThrow(/P.*X/);
  expect(reversed.getPropertyValue(1, 'P', 'Y')).toBeNull();
  expect(reversed.getForEntity(1)).toEqual(reversedBefore);

  // 3. Editing the id-less sibling first still refuses rename (would drop to DELETE with removedId: 10).
  view.setProperty(1, 'P', 'X', 'edited');
  expect(() => view.renameProperty([1], member('P', 'X'), member('R', 'X'))).toThrow(/P.*X/);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('edited');
  expect(view.getPropertyValue(1, 'R', 'X')).toBeNull();

  // 4. Control: single instance with concrete #10 moved away allows recreating and renaming P.X.
  const control = new MutablePropertyView(null, 'model');
  control.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
  ]);
  control.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  control.setProperty(1, 'P', 'X', 'fresh');
  control.renameProperty([1], member('P', 'X'), member('R', 'X'));
  expect(control.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(control.getPropertyValue(1, 'R', 'X')).toBe('fresh');
  expect(control.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
});

it('carries deleteAll onto SET rows when renaming back or setting (#13362 code review round 13 finding 3)', () => {
  // 1. Rename back after deleteAll keeps deleted concrete siblings (#11, #12) hidden.
  let exposeOthers = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
    ...(exposeOthers
      ? [
          {
            name: 'P',
            globalId: 'inst2',
            properties: [{ expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String }],
          },
          {
            name: 'P',
            globalId: 'inst3',
            properties: [{ expressId: 12, name: 'X', value: 'from12', type: PropertyValueType.String }],
          },
        ]
      : []),
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeOthers = true;
  view.deleteProperty(1, 'P', 'X');
  view.renameProperty([1], member('Q', 'X'), member('P', 'X'));

  const pSets = view.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets).toHaveLength(1);
  expect(pSets).toMatchObject([{ globalId: 'inst1', properties: [{ name: 'X', value: 'from10' }] }]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('from10');
  expect(view.getPropertyValue(1, 'Q', 'X')).toBeNull();
  const afterRestore = view.getPropertyMutation(1, 'P', 'X');
  expect(afterRestore).toMatchObject({
    operation: 'SET',
    renameRemoval: 'vacated',
    deleteAll: true,
  });
  expect(afterRestore?.removedId).toBeUndefined();
  expect(afterRestore?.removedIds).toBeUndefined();

  // Subsequent delete hides #10 too; undo restores only #10, then restores deleteAll.
  view.deleteProperty(1, 'P', 'X');
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();

  undo(view);
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toMatchObject([
    { globalId: 'inst1', properties: [{ name: 'X', value: 'from10' }] },
  ]);
  undo(view);
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    deleteAll: true,
    removedId: 10,
  });
  expect(view.getPropertyValue(1, 'Q', 'X')).toBe('from10');

  // 2. Plain setProperty after deleteAll keeps #10, #11, and #12 hidden while exposing one fresh X.
  view.setProperty(1, 'P', 'X', 'fresh');
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'SET',
    renameRemoval: 'vacated',
    removedId: 10,
    deleteAll: true,
  });
  const afterSet = view.getForEntity(1).filter(s => s.name === 'P');
  expect(afterSet).toHaveLength(1);
  expect(afterSet.flatMap(s => s.properties)).toEqual([
    { name: 'X', type: PropertyValueType.String, value: 'fresh', unit: undefined, dataType: undefined },
  ]);
  view.deleteProperty(1, 'P', 'X');
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();

  // 3. Mixed concrete + id-less sibling hidden by deleteAll allows renaming back cleanly while hiding deleted siblings.
  let exposeMixed = false;
  const mixed = new MutablePropertyView(null, 'model');
  mixed.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
    ...(exposeMixed
      ? [
          {
            name: 'P',
            globalId: 'inst2',
            properties: [{ expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String }],
          },
          {
            name: 'P',
            globalId: 'inst3',
            properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
          },
        ]
      : []),
  ]);
  mixed.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeMixed = true;
  mixed.deleteProperty(1, 'P', 'X');

  mixed.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  expect(mixed.getForEntity(1).filter(s => s.name === 'P')).toMatchObject([
    { globalId: 'inst1', properties: [{ name: 'X', value: 'from10' }] },
  ]);
  expect(mixed.getPropertyValue(1, 'Q', 'X')).toBeNull();
  undo(mixed);
  expect(mixed.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    deleteAll: true,
    removedId: 10,
  });
  expect(mixed.getPropertyValue(1, 'Q', 'X')).toBe('from10');
});

it('emits a hidden-owner SET row at the hidden member original position (#13362 code review round 13 finding 4)', () => {
  // 1. Prompt repro: occ-p {X #10, Y #11}, rename P.X -> Q.X, type-p exposed, setProperty P.X = 'v' keeps [X, Y].
  let exposeType = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    ...(exposeType
      ? [
          {
            name: 'P',
            globalId: 'type-p',
            properties: [{ expressId: 12, name: 'Keep', value: 'k', type: PropertyValueType.String }],
          },
        ]
      : []),
    {
      name: 'P',
      globalId: 'occ-p',
      properties: [
        { expressId: 10, name: 'X', value: 35, type: PropertyValueType.Real },
        { expressId: 11, name: 'Y', value: 'y', type: PropertyValueType.String },
      ],
    },
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeType = true;
  view.setProperty(1, 'P', 'X', 'v');

  const pSets = view.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets).toHaveLength(2);
  expect(pSets.find(s => s.globalId === 'type-p')?.properties).toMatchObject([{ name: 'Keep', value: 'k' }]);
  const occProps = pSets.find(s => s.globalId === 'occ-p')?.properties ?? [];
  expect(occProps.map(p => p.name)).toEqual(['X', 'Y']);
  expect(occProps).toMatchObject([
    { name: 'X', value: 'v' },
    { name: 'Y', value: 'y' },
  ]);

  // 2. Middle position: [A, X, Y] -> [A, X, Y].
  const middle = new MutablePropertyView(null, 'model');
  middle.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'occ-p',
      properties: [
        { expressId: 9, name: 'A', value: 'a', type: PropertyValueType.String },
        { expressId: 10, name: 'X', value: 35, type: PropertyValueType.Real },
        { expressId: 11, name: 'Y', value: 'y', type: PropertyValueType.String },
      ],
    },
  ]);
  middle.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  middle.setProperty(1, 'P', 'X', 'v');
  expect(middle.getForEntity(1).find(s => s.name === 'P')?.properties.map(p => p.name)).toEqual(['A', 'X', 'Y']);

  // 3. Multiple hidden X entries in the same set emit only one X at the first hidden position.
  let exposeDup = false;
  const dup = new MutablePropertyView(null, 'model');
  dup.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'occ-p',
      properties: [
        { expressId: 10, name: 'X', value: 35, type: PropertyValueType.Real },
        { expressId: 11, name: 'Y', value: 'y', type: PropertyValueType.String },
        ...(exposeDup ? [{ expressId: 12, name: 'X', value: 'dup', type: PropertyValueType.String }] : []),
      ],
    },
  ]);
  dup.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeDup = true;
  dup.deleteProperty(1, 'P', 'X');
  dup.setProperty(1, 'P', 'X', 'v');
  const dupProps = dup.getForEntity(1).find(s => s.name === 'P')?.properties ?? [];
  expect(dupProps.map(p => p.name)).toEqual(['X', 'Y']);
  expect(dupProps).toMatchObject([{ name: 'X', value: 'v' }, { name: 'Y', value: 'y' }]);
});

it('carries deleteAll onto SET rows without throwing when an id-less sibling exists (#13362 code review round 14 finding 1)', () => {
  let exposeSecond = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
    ...(exposeSecond
      ? [
          {
            name: 'P',
            globalId: 'inst2',
            properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
          },
        ]
      : []),
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeSecond = true;
  view.deleteProperty(1, 'P', 'X');

  const before = snapshot(view);
  const priorRow = structuredClone(view.getPropertyMutation(1, 'P', 'X'));
  expect(priorRow).toEqual({
    operation: 'DELETE',
    renameRemoval: 'vacated',
    removedId: 10,
    deleteAll: true,
  });

  // 1. setProperty after deleteAll with an id-less sibling produces one P.X='new' and undoes cleanly.
  view.setProperty(1, 'P', 'X', 'new');
  const pSets = view.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets).toHaveLength(1);
  expect(pSets).toMatchObject([
    {
      globalId: 'inst1',
      properties: [{ name: 'X', type: PropertyValueType.String, value: 'new', unit: undefined, dataType: undefined }],
    },
  ]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('new');
  expect(view.getPropertyValue(1, 'Q', 'X')).toBe('from10');
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'SET',
    renameRemoval: 'vacated',
    removedId: 10,
    deleteAll: true,
    value: 'new',
  });

  // Subsequent delete keeps both #10 and id-less inst2 hidden; undo restores P.X='new'.
  view.deleteProperty(1, 'P', 'X');
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    renameRemoval: 'vacated',
    removedId: 10,
    deleteAll: true,
  });
  undo(view);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('new');

  // Subsequent rename moves 'new' to R.X while keeping both #10 and id-less inst2 hidden; undo restores P.X='new'.
  view.renameProperty([1], member('P', 'X'), member('R', 'X'));
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view.getPropertyValue(1, 'R', 'X')).toBe('new');
  undo(view);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('new');
  expect(view.getPropertyValue(1, 'R', 'X')).toBeNull();

  // Undo setProperty restores the exact prior DELETE deleteAll row.
  undo(view);
  expect(view.getPropertyMutation(1, 'P', 'X')).toEqual(priorRow);
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(snapshot(view)).toEqual(before);

  // 2. createPropertySet after deleteAll with an id-less sibling succeeds and restores exact prior row via setOverlay.before.
  const created = view.createPropertySet(1, 'P', [{ name: 'X', value: 'new' }]);
  const createdPSets = view.getForEntity(1).filter(s => s.name === 'P');
  expect(createdPSets).toHaveLength(1);
  expect(createdPSets).toMatchObject([{ properties: [{ name: 'X', value: 'new' }] }]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('new');

  view.restoreSetOverlay(created.setOverlay!.before);
  expect(view.getPropertyMutation(1, 'P', 'X')).toEqual(priorRow);
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
});

it('filters restored sourceId and keeps restored member at original position across deleteAll (#13362 code review round 15 finding 4)', () => {
  // 1. Sibling instance BEFORE restored instance: P.X(#10) -> Q.X, deleteAll at P.X, rename back Q.X -> P.X.
  let exposeSibling = false;
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    ...(exposeSibling
      ? [{
          name: 'P',
          globalId: 'inst2',
          properties: [{ expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String }],
        }]
      : []),
    {
      name: 'P',
      globalId: 'inst1',
      properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }],
    },
  ]);

  view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeSibling = true;
  view.deleteProperty(1, 'P', 'X');
  view.renameProperty([1], member('Q', 'X'), member('P', 'X'));

  const restoredMut = view.getPropertyMutation(1, 'P', 'X');
  expect(restoredMut).toMatchObject({
    operation: 'SET',
    deleteAll: true,
    renamedFrom: { psetName: 'P', sourceId: 10 },
  });
  expect(restoredMut?.removedId).toBeUndefined();
  expect(restoredMut?.removedIds).toBeUndefined();

  const pSets = view.getForEntity(1).filter(s => s.name === 'P');
  expect(pSets).toHaveLength(1);
  expect(pSets[0].globalId).toBe('inst1');
  expect(pSets[0].properties.map(p => ({ name: p.name, value: p.value }))).toEqual([
    { name: 'X', value: 'from10' },
  ]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('from10');
  expect(view.getPropertyValue(1, 'Q', 'X')).toBeNull();

  // Subsequent move away re-records removedId: 10 while keeping deleteAll: true and hiding #10 and #11.
  view.renameProperty([1], member('P', 'X'), member('R', 'X'));
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    removedId: 10,
    deleteAll: true,
  });
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(view.getPropertyValue(1, 'R', 'X')).toBe('from10');

  // 2. Single set with hidden sibling BEFORE #10 keeps #10 in original middle position.
  let exposeSameSetSibling = false;
  const single = new MutablePropertyView(null, 'model');
  single.setOnDemandExtractor(() => [{
    name: 'P',
    globalId: 'inst1',
    properties: [
      ...(exposeSameSetSibling ? [{ expressId: 11, name: 'X', value: 'from11', type: PropertyValueType.String }] : []),
      { expressId: 9, name: 'A', value: 'a', type: PropertyValueType.String },
      { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
      { expressId: 12, name: 'Z', value: 'z', type: PropertyValueType.String },
    ],
  }]);
  single.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeSameSetSibling = true;
  single.deleteProperty(1, 'P', 'X');
  single.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  expect(single.getForEntity(1).filter(s => s.name === 'P').flatMap(s => s.properties).map(p => p.name))
    .toEqual(['A', 'X', 'Z']);
  expect(single.getPropertyValue(1, 'P', 'X')).toBe('from10');

  // 3. Multiple removed ids [10, 11] + deleteAll: renaming #10 back drops 10 and keeps removedId: 11.
  let secondName = 'Y';
  let thirdName = 'Z';
  const multi = new MutablePropertyView(null, 'model');
  multi.setOnDemandExtractor(() => [{
    name: 'P',
    globalId: 'inst1',
    properties: [
      { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
      ...(secondName === 'X' ? [{ expressId: 11, name: secondName, value: 'from11', type: PropertyValueType.String }] : []),
      ...(thirdName === 'X' ? [{ expressId: 12, name: thirdName, value: 'from12', type: PropertyValueType.String }] : []),
    ],
  }]);
  multi.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  secondName = 'X';
  multi.renameProperty([1], member('P', 'X'), member('R', 'X'));
  thirdName = 'X';
  multi.deleteProperty(1, 'P', 'X');
  multi.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  const multiMut = multi.getPropertyMutation(1, 'P', 'X');
  expect(multiMut).toMatchObject({
    operation: 'SET',
    removedId: 11,
    deleteAll: true,
    renamedFrom: { psetName: 'P', sourceId: 10 },
  });
  expect(multiMut?.removedIds).toBeUndefined();
  expect(multi.getForEntity(1).filter(s => s.name === 'P')).toMatchObject([
    { globalId: 'inst1', properties: [{ name: 'X', value: 'from10' }] },
  ]);
});

it('agrees between getPropertyValue, deleteProperty, and getForEntity when a sibling is hidden only via setRemovedIds (#13362 code review round 16 finding 2)', () => {
  let exposeInst1 = false;
  let tenName = 'X';
  let elevenName = 'Y';
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [
    ...(exposeInst1
      ? [{
          name: 'P',
          globalId: 'inst1',
          properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
        }]
      : []),
    {
      name: 'P',
      globalId: 'inst2',
      properties: [
        { expressId: 10, name: tenName, value: 'from10', type: PropertyValueType.String },
        { expressId: 11, name: elevenName, value: 'from11', type: PropertyValueType.String },
      ],
    },
  ]);

  view.renameProperty([1], member('P', 'X'), member('S', 'X'));
  view.renameProperty([1], member('P', 'Y'), member('Q', 'Y'));
  tenName = 'OldX';
  elevenName = 'X';
  exposeInst1 = true;

  const pxMut = view.getPropertyMutation(1, 'P', 'X');
  expect(pxMut).toMatchObject({ operation: 'DELETE', removedId: 10 });
  expect(pxMut?.deleteAll).toBeUndefined();
  expect(view.getPropertyMutation(1, 'P', 'Y')).toMatchObject({ operation: 'DELETE', removedId: 11 });

  expect(view.getForEntity(1).filter(s => s.name === 'P')).toMatchObject([
    { globalId: 'inst1', properties: [{ name: 'X', value: 'idless' }] },
  ]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('idless');

  const deleted = view.deleteProperty(1, 'P', 'X');
  expect(deleted).not.toBeNull();
  expect(view.getPropertyMutation(1, 'P', 'X')).toMatchObject({
    operation: 'DELETE',
    removedId: 10,
    deleteAll: true,
  });
  expect(view.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
});

it('does not attach removed sourceId or refuse falsely when a renamed member is natively renamed into a fresh SET key (#13362 code review round 16 finding 1)', () => {
  // 1. origin() ignores #10 hidden by P.Y's rename removal after #10 is natively renamed to X.
  let tenName = 'Y';
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(() => [{
    name: 'P',
    globalId: 'inst1',
    properties: [{ expressId: 10, name: tenName, value: 35, type: PropertyValueType.Real, unit: 'mm' }],
  }]);

  view.renameProperty([1], member('P', 'Y'), member('Q', 'Y'));
  tenName = 'X';
  view.setProperty(1, 'P', 'X', 'v');
  view.renameProperty([1], member('P', 'X'), member('R', 'X'));

  const moved = view.getPropertyMutation(1, 'R', 'X');
  expect(moved?.renamedFrom).toBeUndefined();
  expect(view.getPropertyMutation(1, 'Q', 'Y')?.renamedFrom?.sourceId).toBe(10);
  expect(view.getPropertyValue(1, 'R', 'X')).toBe('v');
  expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();

  undo(view);
  expect(view.getPropertyValue(1, 'P', 'X')).toBe('v');
  expect(view.getPropertyValue(1, 'R', 'X')).toBeNull();

  // 2. Guard refuses renaming an id-less sibling when a same-name sibling is hidden only via setRemovedIds.
  let exposeInst1 = false;
  let guardTenName = 'X';
  let guardElevenName = 'Y';
  const guardView = new MutablePropertyView(null, 'model');
  guardView.setOnDemandExtractor(() => [
    ...(exposeInst1
      ? [{
          name: 'P',
          globalId: 'inst1',
          properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
        }]
      : []),
    {
      name: 'P',
      globalId: 'inst2',
      properties: [
        { expressId: 10, name: guardTenName, value: 'from10', type: PropertyValueType.String },
        { expressId: 11, name: guardElevenName, value: 'from11', type: PropertyValueType.String },
      ],
    },
  ]);

  guardView.renameProperty([1], member('P', 'X'), member('S', 'X'));
  guardView.renameProperty([1], member('P', 'Y'), member('Q', 'Y'));
  guardTenName = 'OldX';
  guardElevenName = 'X';
  exposeInst1 = true;

  expect(() => guardView.renameProperty([1], member('P', 'X'), member('R', 'X'))).toThrow(/no expressId/);

  // 3. No false refusal when P.X has no prior removedId while sibling #11 is hidden via setRemovedIds.
  let exposeCleanInst1 = false;
  let cleanElevenName = 'Y';
  const cleanView = new MutablePropertyView(null, 'model');
  cleanView.setOnDemandExtractor(() => [
    ...(exposeCleanInst1
      ? [{
          name: 'P',
          globalId: 'inst1',
          properties: [{ name: 'X', value: 'idless', type: PropertyValueType.String }],
        }]
      : []),
    {
      name: 'P',
      globalId: 'inst2',
      properties: [{ expressId: 11, name: cleanElevenName, value: 'from11', type: PropertyValueType.String }],
    },
  ]);

  cleanView.renameProperty([1], member('P', 'Y'), member('Q', 'Y'));
  cleanElevenName = 'X';
  exposeCleanInst1 = true;
  cleanView.renameProperty([1], member('P', 'X'), member('R', 'X'));
  expect(cleanView.getPropertyValue(1, 'R', 'X')).toBe('idless');
  expect(cleanView.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(cleanView.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
});

it('hides a live-claimed source record under any other native name in the set (#13362 review 4906533173)', () => {
  for (const withDeleteAll of [false, true]) {
    let tenName = 'X';
    let elevenName = 'Y';
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      {
        name: 'P',
        globalId: 'inst1',
        properties: [
          { expressId: 10, name: tenName, value: 'from10', type: PropertyValueType.String },
          ...(withDeleteAll ? [{ expressId: 11, name: elevenName, value: 'from11', type: PropertyValueType.String }] : []),
        ],
      },
    ]);

    view.renameProperty([1], member('P', 'X'), member('Q', 'X'));
    if (withDeleteAll) {
      elevenName = 'X';
      view.deleteProperty(1, 'P', 'X');
    }
    view.renameProperty([1], member('Q', 'X'), member('P', 'X'));
    tenName = 'Depth';

    const pProps = view.getForEntity(1).filter(s => s.name === 'P').flatMap(s => s.properties);
    expect(pProps.map(p => ({ name: p.name, value: p.value }))).toEqual([{ name: 'X', value: 'from10' }]);
    expect(view.getPropertyValue(1, 'P', 'Depth')).toBeNull();
    expect(view.propertyPathStatus(1, member('P', 'Depth'))).toBe('missing-property');

    // A fresh write + rename at P.Depth must not steal #10 from P.X.
    view.setProperty(1, 'P', 'Depth', 'fresh');
    view.renameProperty([1], member('P', 'Depth'), member('R', 'Depth'));
    expect(view.getPropertyMutation(1, 'R', 'Depth')?.renamedFrom).toBeUndefined();
    expect(view.getPropertyValue(1, 'R', 'Depth')).toBe('fresh');
    expect(view.getPropertyValue(1, 'P', 'Depth')).toBeNull();
    expect(view.getPropertyValue(1, 'P', 'X')).toBe('from10');

    // Moving P.X away keeps #10 hidden at P.Depth while transferring #10 to S.Moved.
    view.renameProperty([1], member('P', 'X'), member('S', 'Moved'));
    expect(view.getPropertyValue(1, 'P', 'Depth')).toBeNull();
    expect(view.getPropertyValue(1, 'S', 'Moved')).toBe('from10');
    expect(view.getPropertyMutation(1, 'S', 'Moved')?.renamedFrom?.sourceId).toBe(10);
  }

  // Deleting P.X after #10 was natively renamed to Depth hides #10 under both names, and undo restores P.X without resurrecting Depth.
  let delTenName = 'X';
  const delView = new MutablePropertyView(null, 'model');
  delView.setOnDemandExtractor(() => [{
    name: 'P',
    globalId: 'inst1',
    properties: [{ expressId: 10, name: delTenName, value: 'from10', type: PropertyValueType.String }],
  }]);
  delView.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  delView.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  delTenName = 'Depth';
  const beforeDelete = snapshot(delView);
  expect(delView.deleteProperty(1, 'P', 'X')).not.toBeNull();
  expect(delView.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(delView.getPropertyValue(1, 'P', 'X')).toBeNull();
  expect(delView.getPropertyValue(1, 'P', 'Depth')).toBeNull();
  undo(delView);
  expect(snapshot(delView)).toEqual(beforeDelete);
  expect(delView.getForEntity(1).filter(s => s.name === 'P').flatMap(s => s.properties))
    .toMatchObject([{ name: 'X', value: 'from10' }]);
  expect(delView.getPropertyValue(1, 'P', 'Depth')).toBeNull();

  // Sibling natively named X alongside claimed #10 renamed to Depth: deleteProperty hides both #10 and #11, and moving P.X records removedId: 10.
  let sibTenName = 'X';
  let sibElevenName = 'Y';
  const sibView = new MutablePropertyView(null, 'model');
  sibView.setOnDemandExtractor(() => [{
    name: 'P',
    globalId: 'inst1',
    properties: [
      { expressId: 10, name: sibTenName, value: 'from10', type: PropertyValueType.String },
      { expressId: 11, name: sibElevenName, value: 'from11', type: PropertyValueType.String },
    ],
  }]);
  sibView.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  sibView.renameProperty([1], member('Q', 'X'), member('P', 'X'));
  sibTenName = 'Depth';
  sibElevenName = 'X';
  const beforeSib = snapshot(sibView);
  sibView.deleteProperty(1, 'P', 'X');
  expect(sibView.getForEntity(1).filter(s => s.name === 'P')).toEqual([]);
  expect(sibView.getPropertyValue(1, 'P', 'Depth')).toBeNull();
  expect(sibView.getPropertyValue(1, 'P', 'X')).toBeNull();
  undo(sibView);
  expect(snapshot(sibView)).toEqual(beforeSib);
  sibView.renameProperty([1], member('P', 'X'), member('S', 'Moved'));
  expect(sibView.getPropertyValue(1, 'P', 'Depth')).toBeNull();
  expect(sibView.getPropertyValue(1, 'P', 'X')).toBe('from11');
  expect(sibView.getPropertyValue(1, 'S', 'Moved')).toBe('from10');

  // Direct shared-predicate check via mutationsApi.*
  const api = mutationsApi as Record<string, unknown>;
  expect(typeof api.renameHiddenIds).toBe('function');
  expect(typeof api.memberHiddenByRemoval).toBe('function');
  const renameHiddenIdsFn = api.renameHiddenIds as (rows: Array<[string, Record<string, unknown>]>, setName: string) => unknown;
  const memberHiddenFn = api.memberHiddenByRemoval as (mut: Record<string, unknown> | undefined, id: number | undefined, setName: string, hidden: unknown) => boolean;
  const claimingSetMut = { operation: 'SET', renamedFrom: { psetName: 'P', sourceId: 10 } };
  const hidden = renameHiddenIdsFn([['X', claimingSetMut]], 'P');
  expect(memberHiddenFn(undefined, 10, 'P', hidden)).toBe(true);
  expect(memberHiddenFn(claimingSetMut, 10, 'P', hidden)).toBe(false);
  expect(memberHiddenFn(undefined, 11, 'P', hidden)).toBe(false);
});

it('tracks id-less removedNames and claimedNames in renameHiddenIds and checks them via memberHiddenByRemoval (#13362 code review round 20 finding 2)', () => {
  const api = mutationsApi as Record<string, unknown>;
  const renameHiddenIdsFn = api.renameHiddenIds as (rows: Array<[string, Record<string, unknown>]>, setName: string) => unknown;
  const memberHiddenFn = api.memberHiddenByRemoval as (
    mut: Record<string, unknown> | undefined, id: number | undefined, setName: string, hidden: unknown, sourceName?: string,
  ) => boolean;

  const idlessRemoval = { operation: 'DELETE', renameRemoval: 'member' };
  const hiddenByRemoval = renameHiddenIdsFn([['Width', idlessRemoval]], 'A');
  expect(memberHiddenFn(undefined, 4, 'A', hiddenByRemoval, 'Width')).toBe(true);
  expect(memberHiddenFn(undefined, 4, 'A', hiddenByRemoval, 'Other')).toBe(false);

  const idlessClaim = { operation: 'SET', renamedFrom: { psetName: 'A', property: { name: 'Width' } } };
  const hiddenByClaim = renameHiddenIdsFn([['Size', idlessClaim]], 'A');
  expect(memberHiddenFn(undefined, 4, 'A', hiddenByClaim, 'Width')).toBe(true);
  expect(memberHiddenFn(idlessClaim, 4, 'A', hiddenByClaim, 'Width')).toBe(false);
});

it('refuses atomically before or without leaving a lone destination write when paired source removal cannot be recorded (#13362 code review round 20 finding 3)', () => {
  // 1. Extractor stops exposing P.A on owner 2 once P.B is written in the draft: post-write guard must throw and roll back both owners atomically.
  const atomicView = new MutablePropertyView(null, 'model');
  atomicView.setOnDemandExtractor((id, current) => {
    if (id === 2 && current?.getPropertyMutation(2, 'P', 'B')) return [];
    return [{ name: 'P', properties: [{ name: 'A', value: 'x', type: PropertyValueType.String }] }];
  });
  const beforeAtomic = snapshot(atomicView);
  expect(() => atomicView.renameProperty([1, 2], member('P', 'A'), member('P', 'B'))).toThrow(/removal/);
  expect(snapshot(atomicView)).toEqual(beforeAtomic);
  expect(atomicView.getMutations()).toEqual([]);

  // 2. Extractor disagrees between resolvePropertyPath (call 1) and pre-write readPropertyValue (call 3): must refuse before entering destination write.
  let armed = false;
  let owner2Calls = 0;
  let enteredDestinationWrite = false;
  const preWriteView = new MutablePropertyView(null, 'model');
  preWriteView.setOnDemandExtractor((id) => {
    if (id === 1) return [{ name: 'P', properties: [{ name: 'A', value: 'x', type: PropertyValueType.String }] }];
    if (id !== 2) return [];
    if (!armed) return [{ name: 'P', properties: [{ name: 'A', value: 'x', type: PropertyValueType.String }] }];
    owner2Calls += 1;
    if (owner2Calls <= 2) return [{ name: 'P', properties: [{ name: 'A', value: 'x', type: PropertyValueType.String }] }];
    if (owner2Calls >= 4) enteredDestinationWrite = true;
    return [];
  });
  const beforePreWrite = snapshot(preWriteView);
  armed = true;
  expect(() => preWriteView.renameProperty([1, 2], member('P', 'A'), member('P', 'B'))).toThrow(/cannot be removed/);
  armed = false;
  expect(enteredDestinationWrite).toBe(false);
  expect(snapshot(preWriteView)).toEqual(beforePreWrite);
});

it('keeps destination row removedIds in hiddenIdsForSet when renaming into a key holding a preserved tombstone (#13362 code review round 20 finding 4)', () => {
  // 1. Concrete #Z(10) removed at P.B and natively renamed to A before renaming concrete #X(11) at P.A -> P.B.
  let zName = 'B';
  const concrete = new MutablePropertyView(null, 'model');
  concrete.setOnDemandExtractor(() => [{
    name: 'P',
    globalId: 'inst1',
    properties: [
      { expressId: 10, name: zName, value: 'fromZ', type: PropertyValueType.String },
      { expressId: 11, name: 'A', value: 'fromX', type: PropertyValueType.String },
    ],
  }]);
  concrete.renameProperty([1], member('P', 'B'), member('Q', 'B'));
  zName = 'A';
  expect(concrete.getPropertyValue(1, 'P', 'A')).toBe('fromX');

  concrete.renameProperty([1], member('P', 'A'), member('P', 'B'));
  expect(concrete.getPropertyMutation(1, 'P', 'A')).toEqual({
    operation: 'DELETE',
    renameRemoval: 'member',
    removedId: 11,
  });
  const delRecord = concrete.getMutations().find(m => m.type === 'DELETE_PROPERTY' && m.psetName === 'P' && m.propName === 'A');
  expect(delRecord?.oldValue).toBe('fromX');
  expect(concrete.getPropertyValue(1, 'P', 'A')).toBeNull();
  expect(concrete.getPropertyValue(1, 'P', 'B')).toBe('fromX');

  // Moving P.B away and restoring Q.B -> P.B keeps #X(11) hidden at P.A.
  concrete.renameProperty([1], member('P', 'B'), member('R', 'B'));
  concrete.renameProperty([1], member('Q', 'B'), member('P', 'B'));
  expect(concrete.getPropertyValue(1, 'P', 'A')).toBeNull();
  expect(concrete.getPropertyValue(1, 'P', 'B')).toBe('fromZ');
  expect(concrete.getPropertyValue(1, 'R', 'B')).toBe('fromX');

  // 2. Concrete #Z(10) removed at P.B and natively renamed to A before renaming id-less #X at P.A -> P.B.
  let zIdlessName = 'B';
  const idless = new MutablePropertyView(null, 'model');
  idless.setOnDemandExtractor(() => [{
    name: 'P',
    globalId: 'inst1',
    properties: [
      { expressId: 10, name: zIdlessName, value: 'fromZ', type: PropertyValueType.String },
      { name: 'A', value: 'fromX', type: PropertyValueType.String },
    ],
  }]);
  idless.renameProperty([1], member('P', 'B'), member('Q', 'B'));
  zIdlessName = 'A';
  idless.renameProperty([1], member('P', 'A'), member('P', 'B'));
  expect(idless.getPropertyMutation(1, 'P', 'A')).toEqual({
    operation: 'DELETE',
    renameRemoval: 'member',
  });
  expect(idless.getPropertyValue(1, 'P', 'A')).toBeNull();
  expect(idless.getForEntity(1).find(s => s.name === 'P')?.properties).toMatchObject([
    { name: 'B', value: 'fromX' },
  ]);
});

it('uses 5-arg applyMutationsBatch without removeProperty callback and rejects standalone renameRemoval (#13362 code review round 20 finding 6, round 21 finding 3)', () => {
  const deleteProperty = vi.fn();
  const ensureQuantityDeletion = vi.fn();
  const target: MutationApplyTarget = {
    setProperty: vi.fn(),
    deleteProperty,
    deletePropertySet: vi.fn(),
    deleteQuantitySet: vi.fn(),
    deleteQuantity: vi.fn(() => null),
    setQuantity: vi.fn(),
    createQuantitySet: vi.fn(),
    setPositionalAttribute: vi.fn(),
    setEntityType: vi.fn(),
    setAttribute: vi.fn(),
    createPropertySet: vi.fn(),
    deleteEntity: vi.fn(),
  };
  const plainDelProp = {
    id: 'm1',
    type: 'DELETE_PROPERTY' as const,
    timestamp: 1,
    modelId: 'm',
    entityId: 1,
    psetName: 'P',
    propName: 'A',
  };
  const delQuant = {
    id: 'm2',
    type: 'DELETE_QUANTITY' as const,
    timestamp: 2,
    modelId: 'm',
    entityId: 1,
    psetName: 'Q',
    propName: 'Length',
  };
  applyMutationsBatch(target, [plainDelProp, delQuant], () => false, () => {}, ensureQuantityDeletion);
  expect(deleteProperty).toHaveBeenCalledTimes(1);
  expect(deleteProperty).toHaveBeenCalledWith(1, 'P', 'A');
  expect(ensureQuantityDeletion).toHaveBeenCalledTimes(1);
  expect(ensureQuantityDeletion).toHaveBeenCalledWith(delQuant, 'Q', 'Length', true);

  const renameDelProp = { ...plainDelProp, renameRemoval: 'member' as const };
  expect(() => applyMutationsBatch(target, [renameDelProp], () => false, () => {}, ensureQuantityDeletion))
    .toThrow(/Incomplete rename history for P\.A/);
  expect(deleteProperty).toHaveBeenCalledTimes(1);

  const view = new MutablePropertyView(null, 'm');
  expect(() => view.applyMutations([renameDelProp])).toThrow(/missing renamedPath/);
});

it('keeps id-less base member deleted after rename + set + delete and leaves same-named sibling alive (#13362 code review round 21 finding 4)', () => {
  // 1. Recreating then deleting an id-less key after renameRemoval must keep the base property deleted (no resurrection).
  const single = new MutablePropertyView(null, 'm');
  single.setOnDemandExtractor(() => [
    {
      name: 'A',
      properties: [
        { name: 'Width', value: 'orig', type: PropertyValueType.String },
        { name: 'Status', value: 'keep', type: PropertyValueType.String },
      ],
    },
  ]);
  single.renameProperty([1], member('A', 'Width'), member('B', 'Size'));
  single.setProperty(1, 'A', 'Width', 'temp');
  expect(single.deleteProperty(1, 'A', 'Width')).not.toBeNull();
  expect(single.getPropertyValue(1, 'A', 'Width')).toBeNull();
  expect(single.getForEntity(1).find(s => s.name === 'A')?.properties).toMatchObject([{ name: 'Status', value: 'keep' }]);
  expect(single.getPropertyValue(1, 'B', 'Size')).toBe('orig');

  // 2. An id-less renameRemoval on inst1 leaves a sibling inst2 member alive in getForEntity.
  let exposeSecond = false;
  const sibling = new MutablePropertyView(null, 'm');
  sibling.setOnDemandExtractor(() => [
    { name: 'P', globalId: 'inst1', properties: [{ name: 'X', value: 'first', type: PropertyValueType.String }] },
    ...(exposeSecond
      ? [{ name: 'P', globalId: 'inst2', properties: [{ expressId: 10, name: 'X', value: 'second', type: PropertyValueType.String }] }]
      : []),
  ]);
  sibling.renameProperty([1], member('P', 'X'), member('Q', 'X'));
  exposeSecond = true;
  expect(sibling.getForEntity(1).filter(s => s.name === 'P').flatMap(s => s.properties))
    .toMatchObject([{ name: 'X', value: 'second' }]);
});

it('rejects any rename history upfront without applying earlier rows when applyMutationsBatch target lacks renameProperty (#13362 code review round 22 finding 4)', () => {
  const makeTargetWithoutRename = () => {
    const target: MutationApplyTarget = {
      setProperty: vi.fn(),
      deleteProperty: vi.fn(),
      deletePropertySet: vi.fn(),
      deleteQuantitySet: vi.fn(),
      deleteQuantity: vi.fn(() => null),
      setQuantity: vi.fn(),
      createQuantitySet: vi.fn(),
      setPositionalAttribute: vi.fn(),
      setEntityType: vi.fn(),
      setAttribute: vi.fn(),
      createPropertySet: vi.fn(),
      deleteEntity: vi.fn(),
    };
    return target;
  };
  const expectNoTargetCalls = (target: MutationApplyTarget) => {
    for (const fn of Object.values(target)) {
      expect(fn).toHaveBeenCalledTimes(0);
    }
  };

  // 1. Whole-set rename P -> R preceded by an earlier plain setProperty: must throw upfront and apply nothing.
  const source = new MutablePropertyView(null, 'm');
  source.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ name: 'Width', value: 10, type: PropertyValueType.Real }] },
    { name: 'Other', properties: [{ name: 'Code', value: 'orig', type: PropertyValueType.String }] },
  ]);
  const plainSet = source.setProperty(1, 'Other', 'Code', 'before');
  source.renameProperty([1], set('P'), set('R'));
  const targetWholeSet = makeTargetWithoutRename();
  expect(() => applyMutationsBatch(targetWholeSet, source.getMutations(), () => false, () => {}, vi.fn()))
    .toThrow(/Incomplete rename history for P -> R: target cannot replay rename history/);
  expectNoTargetCalls(targetWholeSet);

  // 2. Standalone renameRemoval preceded by an earlier plain setProperty: must throw upfront without applying plainSet.
  const renameRemovalDelProp = {
    id: 'm_del',
    type: 'DELETE_PROPERTY' as const,
    timestamp: 1,
    modelId: 'm',
    entityId: 1,
    psetName: 'P',
    propName: 'A',
    renameRemoval: 'member' as const,
  };
  const targetRemoval = makeTargetWithoutRename();
  expect(() => applyMutationsBatch(targetRemoval, [plainSet, renameRemovalDelProp], () => false, () => {}, vi.fn()))
    .toThrow(/Incomplete rename history for P\.A: target cannot replay rename history/);
  expectNoTargetCalls(targetRemoval);

  // 3. UPDATE_PROPERTY with propertyRename: true and no renamedPath preceded by plainSet: must throw upfront and apply nothing.
  const propRenameSource = fixture();
  propRenameSource.renameProperty([1], member('Common', 'Width'), member('Common', 'Size'));
  const propRenameEdit = propRenameSource.setProperty(1, 'Common', 'Size', 42, PropertyValueType.Real);
  expect(propRenameEdit.type).toBe('UPDATE_PROPERTY');
  expect(propRenameEdit.propertyRename).toBe(true);
  expect(propRenameEdit.renamedPath).toBeUndefined();
  const targetPropRename = makeTargetWithoutRename();
  expect(() => applyMutationsBatch(targetPropRename, [plainSet, propRenameEdit], () => false, () => {}, vi.fn()))
    .toThrow(/Incomplete rename history for Common\.Size: target cannot replay rename history/);
  expectNoTargetCalls(targetPropRename);

  // 4. Control: propertyRename: false without rename history still applies normally.
  const targetControl = makeTargetWithoutRename();
  applyMutationsBatch(targetControl, [{ ...plainSet, propertyRename: false }], () => false, () => {}, vi.fn());
  expect(targetControl.setProperty).toHaveBeenCalledTimes(1);
});

it('skips orphaned CREATE_ENTITY rename rows when applyMutationsBatch target lacks renameProperty (#13362 code review round 23 nit 1)', () => {
  const makeTargetWithoutRename = () => {
    const target: MutationApplyTarget = {
      setProperty: vi.fn(),
      deleteProperty: vi.fn(),
      deletePropertySet: vi.fn(),
      deleteQuantitySet: vi.fn(),
      deleteQuantity: vi.fn(() => null),
      setQuantity: vi.fn(),
      createQuantitySet: vi.fn(),
      setPositionalAttribute: vi.fn(),
      setEntityType: vi.fn(),
      setAttribute: vi.fn(),
      createPropertySet: vi.fn(),
      deleteEntity: vi.fn(),
    };
    return target;
  };

  const create50 = {
    id: 'c50',
    type: 'CREATE_ENTITY' as const,
    timestamp: 1,
    modelId: 'm',
    entityId: 50,
  };
  const orphanRenameDel50 = {
    id: 'd50',
    type: 'DELETE_PROPERTY' as const,
    timestamp: 2,
    modelId: 'm',
    entityId: 50,
    psetName: 'P',
    propName: 'A',
    renameRemoval: 'member' as const,
  };
  const update1 = {
    id: 'u1',
    type: 'UPDATE_PROPERTY' as const,
    timestamp: 3,
    modelId: 'm',
    entityId: 1,
    psetName: 'Other',
    propName: 'Code',
    newValue: 'after',
    valueType: PropertyValueType.String,
  };

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    // 1. Exact case: CREATE_ENTITY #50 + orphaned DELETE_PROPERTY{entityId:50, renameRemoval:'member'} + UPDATE_PROPERTY #1 with hasNewEntity(50) === false.
    const targetWithoutRename = makeTargetWithoutRename();
    applyMutationsBatch(targetWithoutRename, [create50, orphanRenameDel50, update1], () => false, () => {}, vi.fn());
    expect(targetWithoutRename.setProperty).toHaveBeenCalledTimes(1);
    expect(targetWithoutRename.setProperty).toHaveBeenCalledWith(1, 'Other', 'Code', 'after', PropertyValueType.String);
    expect(targetWithoutRename.deleteProperty).toHaveBeenCalledTimes(0);

    // 2. Order independence: CREATE_ENTITY #50 appearing after the orphaned rename row still skips it.
    const targetReordered = makeTargetWithoutRename();
    applyMutationsBatch(targetReordered, [orphanRenameDel50, update1, create50], () => false, () => {}, vi.fn());
    expect(targetReordered.setProperty).toHaveBeenCalledTimes(1);
    expect(targetReordered.deleteProperty).toHaveBeenCalledTimes(0);

    // 3. Restored entity control: when hasNewEntity(50) is true, the row is NOT orphaned and throws upfront.
    const targetRestored = makeTargetWithoutRename();
    expect(() =>
      applyMutationsBatch(targetRestored, [create50, orphanRenameDel50, update1], id => id === 50, () => {}, vi.fn()),
    ).toThrow(/Incomplete rename history for P\.A: target cannot replay rename history/);
    expect(targetRestored.setProperty).toHaveBeenCalledTimes(0);
    expect(targetRestored.deleteProperty).toHaveBeenCalledTimes(0);
  } finally {
    warnSpy.mockRestore();
  }
});

it('formats rename path identically in replayOrder and applyMutationsBatch error messages (#13362 code review round 23 nit 4)', () => {
  const targetWithoutRename: MutationApplyTarget = {
    setProperty: vi.fn(),
    deleteProperty: vi.fn(),
    deletePropertySet: vi.fn(),
    deleteQuantitySet: vi.fn(),
    deleteQuantity: vi.fn(() => null),
    setQuantity: vi.fn(),
    createQuantitySet: vi.fn(),
    setPositionalAttribute: vi.fn(),
    setEntityType: vi.fn(),
    setAttribute: vi.fn(),
    createPropertySet: vi.fn(),
    deleteEntity: vi.fn(),
  };

  const cases = [
    {
      expected: 'P -> R',
      mutation: {
        id: 'r1',
        type: 'CREATE_PROPERTY_SET' as const,
        timestamp: 1,
        modelId: 'm',
        entityId: 1,
        psetName: 'R',
        newValue: [],
        renamedPath: { from: set('P'), to: set('R'), operation: '   ' },
      },
    },
    {
      expected: 'P.A -> Q.B',
      mutation: {
        id: 'r2',
        type: 'UPDATE_PROPERTY' as const,
        timestamp: 2,
        modelId: 'm',
        entityId: 1,
        psetName: 'Q',
        propName: 'B',
        newValue: 1,
        renamedPath: { from: member('P', 'A'), to: member('Q', 'B'), operation: '' },
      },
    },
    {
      expected: 'P.A',
      mutation: {
        id: 'r3',
        type: 'DELETE_PROPERTY' as const,
        timestamp: 3,
        modelId: 'm',
        entityId: 1,
        psetName: 'P',
        propName: 'A',
        renameRemoval: 'member' as const,
      },
    },
    {
      expected: 'P',
      mutation: {
        id: 'r4',
        type: 'DELETE_PROPERTY_SET' as const,
        timestamp: 4,
        modelId: 'm',
        entityId: 1,
        psetName: 'P',
        renameRemoval: 'vacated' as const,
      },
    },
    {
      expected: '?',
      mutation: {
        id: 'r5',
        type: 'DELETE_PROPERTY' as const,
        timestamp: 5,
        modelId: 'm',
        entityId: 1,
        renameRemoval: 'member' as const,
      },
    },
  ];

  const extractPrefix = (fn: () => void): string => {
    try {
      fn();
    } catch (err) {
      const match = /^(Incomplete rename history for [^:]+):/.exec((err as Error).message);
      expect(match?.[1]).toBeDefined();
      return match![1];
    }
    throw new Error('Expected Incomplete rename history error');
  };

  for (const { expected, mutation } of cases) {
    const view = new MutablePropertyView(null, 'm');
    const replayPrefix = extractPrefix(() => view.applyMutations([mutation]));
    const batchPrefix = extractPrefix(() =>
      applyMutationsBatch(targetWithoutRename, [mutation], () => false, () => {}, vi.fn()),
    );
    expect(replayPrefix).toBe(`Incomplete rename history for ${expected}`);
    expect(batchPrefix).toBe(replayPrefix);
  }
});

it('protects rename destinations without native provenance against colon-key collisions (#13362 CodeRabbit PRRT_kwDOQ3UF-87DpItq)', () => {
  const makeView = () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'A:B', properties: [{ expressId: 10, name: 'X', type: PropertyValueType.String, value: 'x' }] },
      { name: 'A', properties: [{ expressId: 11, name: 'Other', type: PropertyValueType.String, value: 'o' }] },
    ]);
    return view;
  };

  // 1. In-session member move into a base set A:B (destination has no native source record).
  const view = makeView();
  view.setProperty(1, 'Tmp', 'Y', 'added');
  view.renameProperty([1], member('Tmp', 'Y'), member('A:B', 'C'));
  expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('added');

  const afterMove = snapshot(view);
  expect(() => view.setProperty(1, 'A', 'B:C', 'clobber')).toThrow(/storage key/);
  expect(() => view.createPropertySet(1, 'A', [{ name: 'B:C', value: 'clobber' }])).toThrow(/storage key/);
  expect(() => view.renameProperty([1], member('A', 'Other'), member('A', 'B:C'))).toThrow(/storage key/);
  expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('added');
  expect(snapshot(view)).toEqual(afterMove);

  // Editing the destination itself still succeeds and keeps the key protected.
  view.setProperty(1, 'A:B', 'C', 'updated');
  expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('updated');
  expect(() => view.setProperty(1, 'A', 'B:C', 'clobber2')).toThrow(/storage key/);
  expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('updated');

  // Undoing that destination edit restores 'added' and keeps the key protected.
  undo(view);
  expect(view.getPropertyValue(1, 'A:B', 'C')).toBe('added');
  expect(() => view.setProperty(1, 'A', 'B:C', 'clobber3')).toThrow(/storage key/);

  // 2. Whole-set rename of an in-session set (and move into a deleted set) also protect destination keys.
  const wholeSet = makeView();
  wholeSet.setProperty(1, 'Tmp2', 'C', 'in-session');
  wholeSet.renameProperty([1], set('Tmp2'), set('A:B2'));
  expect(() => wholeSet.setProperty(1, 'A', 'B2:C', 'clobber')).toThrow(/storage key/);
  expect(wholeSet.getPropertyValue(1, 'A:B2', 'C')).toBe('in-session');

  const wholeSetDeleted = makeView();
  wholeSetDeleted.deletePropertySet(1, 'A');
  wholeSetDeleted.setProperty(1, 'Tmp2', 'B:C', 'in-session-deleted');
  wholeSetDeleted.renameProperty([1], set('Tmp2'), set('A'));
  expect(() => wholeSetDeleted.setProperty(1, 'A:B', 'C', 'clobber')).toThrow(/storage key/);
  expect(wholeSetDeleted.getPropertyValue(1, 'A', 'B:C')).toBe('in-session-deleted');

  const intoDeleted = makeView();
  intoDeleted.deletePropertySet(1, 'A:B');
  intoDeleted.setProperty(1, 'Tmp3', 'Y', 'moved-into-deleted');
  intoDeleted.renameProperty([1], member('Tmp3', 'Y'), member('A:B', 'C'));
  expect(() => intoDeleted.setProperty(1, 'A', 'B:C', 'clobber')).toThrow(/storage key/);
  expect(intoDeleted.getPropertyValue(1, 'A:B', 'C')).toBe('moved-into-deleted');
});

it('does not tombstone another native member when renaming a moved property (#13362 CodeRabbit PRRT_kwDOQ3UF-87DpItv)', () => {
  // (a) Cross-set move P.X -> Q.Y, native #11 in Q takes name Y, then Q.Y -> R.W.
  let q11Name = 'Z';
  const cross = new MutablePropertyView(null, 'model');
  cross.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
    { name: 'Q', properties: [{ expressId: 11, name: q11Name, value: 'from11', type: PropertyValueType.String }] },
  ]);
  cross.renameProperty([1], member('P', 'X'), member('Q', 'Y'));
  q11Name = 'Y';
  cross.renameProperty([1], member('Q', 'Y'), member('R', 'W'));
  expect(cross.getPropertyMutation(1, 'Q', 'Y')).toBeUndefined();
  expect(cross.getPropertyValue(1, 'Q', 'Y')).toBe('from11');
  expect(cross.getPropertyValue(1, 'R', 'W')).toBe('from10');
  expect(cross.getPropertyMutation(1, 'R', 'W')?.renamedFrom?.sourceId).toBe(10);

  // (b) Cross-set move P.X -> Q.Y, native #11 in Q takes name Y, then same-set Q.Y -> Q.W.
  let q11Same = 'Z';
  const sameAfterCross = new MutablePropertyView(null, 'model');
  sameAfterCross.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
    { name: 'Q', properties: [{ expressId: 11, name: q11Same, value: 'from11', type: PropertyValueType.String }] },
  ]);
  sameAfterCross.renameProperty([1], member('P', 'X'), member('Q', 'Y'));
  q11Same = 'Y';
  sameAfterCross.renameProperty([1], member('Q', 'Y'), member('Q', 'W'));
  expect(sameAfterCross.getPropertyMutation(1, 'Q', 'Y')).toBeUndefined();
  expect(sameAfterCross.getPropertyValue(1, 'Q', 'Y')).toBe('from11');
  expect(sameAfterCross.getPropertyValue(1, 'Q', 'W')).toBe('from10');

  // (c) Same-set move Q.X (#10) -> Q.Y, native #11 takes name Y, then Q.Y -> R.W.
  let q11InSame = 'Z';
  const sameSet = new MutablePropertyView(null, 'model');
  sameSet.setOnDemandExtractor(() => [
    {
      name: 'Q',
      properties: [
        { expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String },
        { expressId: 11, name: q11InSame, value: 'from11', type: PropertyValueType.String },
      ],
    },
  ]);
  sameSet.renameProperty([1], member('Q', 'X'), member('Q', 'Y'));
  q11InSame = 'Y';
  sameSet.renameProperty([1], member('Q', 'Y'), member('R', 'W'));
  expect(sameSet.getPropertyMutation(1, 'Q', 'X')).toMatchObject({ operation: 'DELETE', removedId: 10 });
  expect(sameSet.getPropertyMutation(1, 'Q', 'Y')).toBeUndefined();
  expect(sameSet.getPropertyValue(1, 'Q', 'Y')).toBe('from11');
  expect(sameSet.getPropertyValue(1, 'R', 'W')).toBe('from10');

  // (d) Prior removed #9 at Q.Y is preserved without adding #11 to removedIds.
  let q11Prior = 'Z';
  const withPrior = new MutablePropertyView(null, 'model');
  withPrior.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
    {
      name: 'Q',
      properties: [
        { expressId: 9, name: 'Y', value: 'from9', type: PropertyValueType.String },
        { expressId: 11, name: q11Prior, value: 'from11', type: PropertyValueType.String },
      ],
    },
  ]);
  withPrior.renameProperty([1], member('Q', 'Y'), member('S', 'Y'));
  withPrior.renameProperty([1], member('P', 'X'), member('Q', 'Y'));
  q11Prior = 'Y';
  withPrior.renameProperty([1], member('Q', 'Y'), member('R', 'W'));
  expect(withPrior.getPropertyMutation(1, 'Q', 'Y')).toEqual({
    operation: 'DELETE',
    renameRemoval: 'member',
    removedId: 9,
  });
  expect(withPrior.getPropertyValue(1, 'Q', 'Y')).toBe('from11');
  expect(withPrior.getPropertyValue(1, 'R', 'W')).toBe('from10');
});

it('rejects conflicting rename pairs and mismatched roles before replay while accepting valid row orders (#13362 CodeRabbit PRRT_kwDOQ3UF-87DpIuD)', () => {
  const makeTwoSetView = () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'Common', properties: [{ expressId: 10, name: 'Width', value: 35, type: PropertyValueType.Real }] },
      { name: 'Target', properties: [{ expressId: 11, name: 'Old', value: 'old', type: PropertyValueType.String }] },
    ]);
    return view;
  };

  const propSrc = fixture();
  propSrc.renameProperty([1], member('Common', 'Width'), member('B', 'Y'));
  const [propWrite, propRemoval] = propSrc.getMutations();

  const setSrc = fixture();
  setSrc.renameProperty([1], set('Common'), set('Dimensions'));
  const [setDelete, setWrite] = setSrc.getMutations();

  const intoDeletedSrc = makeTwoSetView();
  intoDeletedSrc.deletePropertySet(1, 'Target');
  intoDeletedSrc.renameProperty([1], member('Common', 'Width'), member('Target', 'Moved'));
  const [, intoDeletedWrite, intoDeletedRemoval] = intoDeletedSrc.getMutations();

  const multiSrc = fixture();
  multiSrc.renameProperty([1, 2], member('Common', 'Width'), member('B', 'Y'));
  const [w1, r1, w2, r2] = multiSrc.getMutations();

  const badBatches = [
    // Two records sharing operation whose `to` paths disagree.
    [propWrite, { ...propRemoval, renamedPath: { ...propRemoval.renamedPath!, to: member('Z', 'W') } }],
    // Two records sharing operation whose `from` paths disagree.
    [propWrite, { ...propRemoval, renamedPath: { ...propRemoval.renamedPath!, from: member('Other', 'Width') } }],
    // Two owners in the same operation whose `to` paths disagree.
    [w1, r1, { ...w2, renamedPath: { ...w2.renamedPath!, to: member('Z', 'W') } }, { ...r2, renamedPath: { ...r2.renamedPath!, to: member('Z', 'W') } }],
    // Wrong row kind for member rename (DELETE_PROPERTY_SET paired with CREATE_PROPERTY).
    [propWrite, { ...setDelete, renamedPath: propWrite.renamedPath }],
    // Wrong row kind for whole-set rename (DELETE_PROPERTY paired with CREATE_PROPERTY_SET).
    [{ ...propRemoval, renamedPath: setWrite.renamedPath }, setWrite],
    // Mismatched write coordinates.
    [{ ...propWrite, propName: 'Wrong' }, propRemoval],
    [{ ...propWrite, psetName: 'Wrong' }, propRemoval],
    // Mismatched removal coordinates.
    [propWrite, { ...propRemoval, propName: 'Wrong' }],
    [propWrite, { ...propRemoval, psetName: 'Wrong' }],
    // Mismatched CREATE_PROPERTY_SET member-move property name.
    [{ ...intoDeletedWrite, newValue: [{ name: 'Wrong', value: 35 }] as unknown as typeof intoDeletedWrite.newValue }, intoDeletedRemoval],
  ];

  for (const batch of badBatches) {
    const replayed = makeTwoSetView();
    const before = snapshot(replayed);
    expect(() => replayed.applyMutations(batch)).toThrow(/Incomplete rename history/);
    expect(snapshot(replayed)).toEqual(before);
  }

  // Both valid row orders still replay cleanly for property moves, whole-set renames, and member moves into deleted sets.
  for (const order of [[propWrite, propRemoval], [propRemoval, propWrite]]) {
    const replayed = fixture();
    replayed.applyMutations(order);
    expect(replayed.getPropertyValue(1, 'Common', 'Width')).toBeNull();
    expect(replayed.getPropertyValue(1, 'B', 'Y')).toBe(35);
  }
  for (const order of [[setDelete, setWrite], [setWrite, setDelete]]) {
    const replayed = fixture();
    replayed.applyMutations(order);
    expect(replayed.propertyPathStatus(1, set('Common'))).toBe('missing-property-set');
    expect(replayed.getPropertyValue(1, 'Dimensions', 'Width')).toBe(35);
  }
  for (const order of [[intoDeletedWrite, intoDeletedRemoval], [intoDeletedRemoval, intoDeletedWrite]]) {
    const replayed = makeTwoSetView();
    replayed.deletePropertySet(1, 'Target');
    replayed.applyMutations(order);
    expect(replayed.getPropertyValue(1, 'Common', 'Width')).toBeNull();
    expect(replayed.getPropertyValue(1, 'Target', 'Moved')).toBe(35);
  }
});

it('rejects a recorded draft that only reorders sparse collections without writing a journal entry (#13362 CodeRabbit PRRT_kwDOQ3UF-87DpIuI)', () => {
  const makeDeletedView = () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      { name: 'A', properties: [] },
      { name: 'B', properties: [] },
    ]);
    const delA = view.deletePropertySet(1, 'A');
    const delB = view.deletePropertySet(1, 'B');
    return { view, delA, delB };
  };

  // Unmasking and re-masking 1:A when deletedPsets starts ['1:A', '1:B'] reorders to ['1:B', '1:A'] and must throw.
  const { view, delA } = makeDeletedView();
  expect([...cooperativeOverlay(view).capture().deletedPsets]).toEqual(['1:A', '1:B']);
  expect(() => recordCompoundMutation(view, draft => {
    draft.restoreSetOverlay(delA.setOverlay!.before);
    draft.restoreSetOverlay(delA.setOverlay!.after);
  })).toThrow(/A compound edit must record its mutations/);
  expect([...cooperativeOverlay(view).capture().deletedPsets]).toEqual(['1:A', '1:B']);

  // Unmasking and re-masking the last key 1:B leaves key order identical (no-op) and succeeds.
  const { view: noopView, delB } = makeDeletedView();
  recordCompoundMutation(noopView, draft => {
    draft.restoreSetOverlay(delB.setOverlay!.before);
    draft.restoreSetOverlay(delB.setOverlay!.after);
  });
  expect([...cooperativeOverlay(noopView).capture().deletedPsets]).toEqual(['1:A', '1:B']);

  // Deleting and re-adding the first key in sparse propertyMutations across separate entities with skipHistory reorders keys and must throw.
  const mapView = new MutablePropertyView(null, 'model');
  mapView.setProperty(1, 'A', 'X', 'x');
  mapView.setProperty(2, 'B', 'Y', 'y');
  expect([...cooperativeOverlay(mapView).capture().propertyMutations.keys()]).toEqual(['1:A:X', '2:B:Y']);
  expect(() => recordCompoundMutation(mapView, draft => {
    draft.deleteProperty(1, 'A', 'X', true);
    draft.setProperty(1, 'A', 'X', 'x', PropertyValueType.String, undefined, true);
  })).toThrow(/A compound edit must record its mutations/);
  expect([...cooperativeOverlay(mapView).capture().propertyMutations.keys()]).toEqual(['1:A:X', '2:B:Y']);
});

it('keeps a plain-deleted base property hidden after moving another property into and out of its slot (#13362 code review r15 finding 1)', () => {
  // Variant A: cross-set move A.x -> B.y (over plain DELETE tombstone), then cross-set B.y -> C.w.
  const makeCross = (withIds: boolean) => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(() => [
      {
        name: 'A',
        properties: [{ ...(withIds ? { expressId: 10 } : {}), name: 'x', value: 'from10', type: PropertyValueType.String }],
      },
      {
        name: 'B',
        properties: [
          { ...(withIds ? { expressId: 20 } : {}), name: 'y', value: 'from20', type: PropertyValueType.String },
          { ...(withIds ? { expressId: 21 } : {}), name: 'z', value: 'from21', type: PropertyValueType.String },
        ],
      },
    ]);
    return view;
  };

  for (const withIds of [true, false]) {
    const cross = makeCross(withIds);
    cross.deleteProperty(1, 'B', 'y');
    cross.renameProperty([1], member('A', 'x'), member('B', 'y'));
    cross.renameProperty([1], member('B', 'y'), member('C', 'w'));
    expect(cross.getPropertyValue(1, 'B', 'y')).toBeNull();
    expect(cross.getPropertyValue(1, 'B', 'z')).toBe('from21');
    expect(cross.getPropertyValue(1, 'C', 'w')).toBe('from10');
    if (withIds) expect(cross.getPropertyMutation(1, 'C', 'w')?.renamedFrom?.sourceId).toBe(10);
    expect(cross.getForEntity(1).map(s => ({ name: s.name, props: s.properties.map(p => ({ name: p.name, value: p.value })) }))).toEqual([
      { name: 'B', props: [{ name: 'z', value: 'from21' }] },
      { name: 'C', props: [{ name: 'w', value: 'from10' }] },
    ]);
  }

  // Variant B: in-session property moved into deleted B.y (renameDestination only), then B.y -> C.w.
  const inSession = new MutablePropertyView(null, 'model');
  inSession.setOnDemandExtractor(() => [
    {
      name: 'B',
      properties: [
        { expressId: 20, name: 'y', value: 'from20', type: PropertyValueType.String },
        { expressId: 21, name: 'z', value: 'from21', type: PropertyValueType.String },
      ],
    },
  ]);
  inSession.setProperty(1, 'N', 'p', 'inSession');
  inSession.deleteProperty(1, 'B', 'y');
  inSession.renameProperty([1], member('N', 'p'), member('B', 'y'));
  inSession.renameProperty([1], member('B', 'y'), member('C', 'w'));
  expect(inSession.getPropertyValue(1, 'B', 'y')).toBeNull();
  expect(inSession.getPropertyValue(1, 'C', 'w')).toBe('inSession');
  expect(inSession.getForEntity(1).map(s => ({ name: s.name, props: s.properties.map(p => ({ name: p.name, value: p.value })) }))).toEqual([
    { name: 'B', props: [{ name: 'z', value: 'from21' }] },
    { name: 'C', props: [{ name: 'w', value: 'inSession' }] },
  ]);

  // Variant C: cross-set move A.x -> B.y (over plain DELETE tombstone), then same-set B.y -> B.w.
  const sameSet = makeCross(true);
  sameSet.deleteProperty(1, 'B', 'y');
  sameSet.renameProperty([1], member('A', 'x'), member('B', 'y'));
  sameSet.renameProperty([1], member('B', 'y'), member('B', 'w'));
  expect(sameSet.getPropertyValue(1, 'B', 'y')).toBeNull();
  expect(sameSet.getPropertyValue(1, 'B', 'w')).toBe('from10');
  expect(sameSet.getForEntity(1).map(s => ({ name: s.name, props: s.properties.map(p => ({ name: p.name, value: p.value })) }))).toEqual([
    { name: 'B', props: [{ name: 'z', value: 'from21' }, { name: 'w', value: 'from10' }] },
  ]);

  // Control (8c0aaf3530): unrelated native #11 takes name Y after P.X -> Q.Y; moving Q.Y -> R.W does not tombstone #11.
  let q11Name = 'Z';
  const control = new MutablePropertyView(null, 'model');
  control.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'from10', type: PropertyValueType.String }] },
    { name: 'Q', properties: [{ expressId: 11, name: q11Name, value: 'from11', type: PropertyValueType.String }] },
  ]);
  control.renameProperty([1], member('P', 'X'), member('Q', 'Y'));
  q11Name = 'Y';
  control.renameProperty([1], member('Q', 'Y'), member('R', 'W'));
  expect(control.getPropertyMutation(1, 'Q', 'Y')).toBeUndefined();
  expect(control.getPropertyValue(1, 'Q', 'Y')).toBe('from11');
  expect(control.getPropertyValue(1, 'R', 'W')).toBe('from10');
});

it('reports no effective change for round-trip property renames while preserving real same-value moves (#13362 code review r15 finding 3)', () => {
  // 1. Same-set round trip P.X -> P.Y -> P.X leaves no effective change.
  const sameSet = new MutablePropertyView(null, 'model');
  sameSet.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'x', type: PropertyValueType.String }] },
  ]);
  sameSet.renameProperty([1], member('P', 'X'), member('P', 'Y'));
  sameSet.renameProperty([1], member('P', 'Y'), member('P', 'X'));
  expect(sameSet.getEffectiveChanges()).toEqual([]);
  expect(sameSet.getModifiedEntityCount()).toBe(0);

  // 2. Cross-set round trip P.X -> Q.Y -> P.X leaves no effective change.
  const crossSet = new MutablePropertyView(null, 'model');
  crossSet.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'x', type: PropertyValueType.String }] },
  ]);
  crossSet.renameProperty([1], member('P', 'X'), member('Q', 'Y'));
  crossSet.renameProperty([1], member('Q', 'Y'), member('P', 'X'));
  expect(crossSet.getEffectiveChanges()).toEqual([]);
  expect(crossSet.getModifiedEntityCount()).toBe(0);

  // 3. Id-less round trip P.X -> P.Y -> P.X leaves no effective change.
  const idless = new MutablePropertyView(null, 'model');
  idless.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ name: 'X', value: 'x', type: PropertyValueType.String }] },
  ]);
  idless.renameProperty([1], member('P', 'X'), member('P', 'Y'));
  idless.renameProperty([1], member('P', 'Y'), member('P', 'X'));
  expect(idless.getEffectiveChanges()).toEqual([]);

  // 3b. A round trip that changed only the unit is still an effective change.
  const unitTrip = new MutablePropertyView(null, 'model');
  unitTrip.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'x', type: PropertyValueType.String }] },
  ]);
  unitTrip.renameProperty([1], member('P', 'X'), member('P', 'Y'));
  unitTrip.setProperty(1, 'P', 'Y', 'x', PropertyValueType.String, 'MILLIMETRE');
  unitTrip.renameProperty([1], member('P', 'Y'), member('P', 'X'));
  expect(unitTrip.getEffectiveChanges()).toMatchObject([{ kind: 'property', setName: 'P', name: 'X' }]);

  // 3c. Re-setting the base unit still counts: the exporter regenerates any member whose renamedFrom.unitChanged is set.
  const sameUnitTrip = new MutablePropertyView(null, 'model');
  sameUnitTrip.setOnDemandExtractor(() => [
    { name: 'P', properties: [{ expressId: 10, name: 'X', value: 'x', type: PropertyValueType.String, unit: 'MILLIMETRE' }] },
  ]);
  sameUnitTrip.renameProperty([1], member('P', 'X'), member('P', 'Y'));
  sameUnitTrip.setProperty(1, 'P', 'Y', 'x', PropertyValueType.String, 'MILLIMETRE');
  sameUnitTrip.renameProperty([1], member('P', 'Y'), member('P', 'X'));
  expect(sameUnitTrip.getEffectiveChanges()).toMatchObject([{ kind: 'property', setName: 'P', name: 'X' }]);

  // 4. Control: cross-set move into a deleted same-value slot still reports the move.
  const sameValMove = new MutablePropertyView(null, 'model');
  sameValMove.setOnDemandExtractor(() => [
    { name: 'A', properties: [{ expressId: 10, name: 'Width', value: 'x', type: PropertyValueType.String }] },
    { name: 'B', properties: [{ expressId: 20, name: 'Size', value: 'x', type: PropertyValueType.String }] },
  ]);
  sameValMove.deleteProperty(1, 'B', 'Size');
  sameValMove.renameProperty([1], member('A', 'Width'), member('B', 'Size'));
  expect(sameValMove.getEffectiveChanges()).toContainEqual({
    entityId: 1,
    kind: 'property',
    setName: 'B',
    name: 'Size',
    previousValue: 'x',
    newValue: 'x',
  });

  // 5. Control: in-session property (renameDestination without renamedFrom) moved into a deleted same-value slot still reports the move.
  const inSessionMove = new MutablePropertyView(null, 'model');
  inSessionMove.setOnDemandExtractor(() => [
    { name: 'B', properties: [{ expressId: 20, name: 'Size', value: 'x', type: PropertyValueType.String }] },
  ]);
  inSessionMove.setProperty(1, 'N', 'Temp', 'x');
  inSessionMove.deleteProperty(1, 'B', 'Size');
  inSessionMove.renameProperty([1], member('N', 'Temp'), member('B', 'Size'));
  expect(inSessionMove.getEffectiveChanges()).toContainEqual({
    entityId: 1,
    kind: 'property',
    setName: 'B',
    name: 'Size',
    previousValue: 'x',
    newValue: 'x',
  });
});
