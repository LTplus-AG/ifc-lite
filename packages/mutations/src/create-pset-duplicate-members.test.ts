/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import {
  MutablePropertyView,
  restoreOverlay,
  snapshotOverlay,
  type Mutation,
  type OverlaySnapshotV1,
} from './index.js';

const HASH = 'sha256:' + 'c'.repeat(64);
const OPTIONS = { sourceContentHash: HASH };

function legacyDuplicateSnapshot(editedFirst = false): OverlaySnapshotV1 {
  const seed = new MutablePropertyView(null, 'model');
  seed.createPropertySet(1, 'P', [{ name: 'X', value: editedFirst ? 3 : 2, type: PropertyValueType.Real, unit: editedFirst ? 'cm' : 'm' }]);
  const dto = JSON.parse(snapshotOverlay(seed, OPTIONS)) as OverlaySnapshotV1;
  const legacyMembers: Property[] = editedFirst
    ? [
      { name: 'X', type: PropertyValueType.Real, value: 3, unit: 'cm' },
      { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
    ]
    : [
      { name: 'X', type: PropertyValueType.Real, value: 1, unit: 'mm' },
      { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
    ];
  dto.state.createdSets.property[0][1].properties = structuredClone(legacyMembers);
  const creation = dto.journal[0];
  Object.assign(creation, {
    newValue: [
      { name: 'X', value: 1, type: PropertyValueType.Real, unit: 'mm' },
      { name: 'X', value: 2, type: PropertyValueType.Real, unit: 'm' },
    ],
  });
  const after = creation.setOverlay?.after;
  if (after?.kind !== 'property' || !after.created) throw new Error('Expected property setOverlay.after');
  after.created.properties = [
    { name: 'X', type: PropertyValueType.Real, value: 1, unit: 'mm' },
    { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
  ];
  if (editedFirst) {
    after.entries = [['1:P:X', { operation: 'SET', value: 2, valueType: PropertyValueType.Real, unit: 'm' }]];
  }
  return dto;
}

describe('createPropertySet duplicate member names (#15349)', () => {
  it('rejects duplicate member names in createPropertySet before modifying state', () => {
    const view = new MutablePropertyView(null, 'model');
    view.setProperty(1, 'P', 'Keep', 42, PropertyValueType.Real, 'm');
    const historyBefore = structuredClone(view.getMutations());

    expect(() => view.createPropertySet(1, 'P', [
      { name: 'X', value: 1, type: PropertyValueType.Real, unit: 'mm' },
      { name: 'X', value: 2, type: PropertyValueType.Real, unit: 'm' },
    ])).toThrow(/Duplicate property names in "P" on #1/);

    expect(view.getPropertyValue(1, 'P', 'Keep')).toBe(42);
    expect(view.getPropertyValue(1, 'P', 'X')).toBeNull();
    expect(view.getPropertyMutation(1, 'P', 'X')).toBeUndefined();
    expect(view.getMutations()).toEqual(historyBefore);

    expect(() => view.createPropertySet(2, 'Fresh', [
      { name: 'A', value: 'one' },
      { name: 'B', value: 'two' },
      { name: 'A', value: 'three' },
    ])).toThrow(/Duplicate property names in "Fresh" on #2/);
    expect(view.hasChanges(2)).toBe(false);
    expect(view.getMutations()).toEqual(historyBefore);
  });

  it('restores a previously saved snapshot with duplicate member names and heals on follow-up edit', () => {
    const dto = legacyDuplicateSnapshot(false);
    const restored = new MutablePropertyView(null, 'model');
    restoreOverlay(restored, JSON.stringify(dto), OPTIONS);

    expect(restored.getPropertyValue(1, 'P', 'X')).toBe(2);
    expect(restored.getPropertyMutation(1, 'P', 'X')?.unit).toBe('m');

    const creation = restored.getMutations()[0];
    expect(creation.setOverlay).toBeDefined();
    restored.restoreSetOverlay(creation.setOverlay!.before);
    expect(restored.getPropertyValue(1, 'P', 'X')).toBeNull();
    restored.restoreSetOverlay(creation.setOverlay!.after);
    expect(restored.getPropertyValue(1, 'P', 'X')).toBe(2);
    expect(restored.getPropertyMutation(1, 'P', 'X')?.unit).toBe('m');

    restored.setProperty(1, 'P', 'X', 3, PropertyValueType.Real, 'cm');
    expect(restored.getForEntity(1)).toMatchObject([{
      name: 'P',
      properties: [{ name: 'X', value: 3, unit: 'cm' }],
    }]);

    const resaved = snapshotOverlay(restored, OPTIONS);
    const reopened = new MutablePropertyView(null, 'model');
    restoreOverlay(reopened, resaved, OPTIONS);
    expect(reopened.getPropertyValue(1, 'P', 'X')).toBe(3);
    expect(reopened.getPropertyMutation(1, 'P', 'X')?.unit).toBe('cm');
  });

  it('restores a previously saved snapshot edited before the fix and forgotten created entities with duplicate members', () => {
    const editedDto = legacyDuplicateSnapshot(true);
    const editedView = new MutablePropertyView(null, 'model');
    restoreOverlay(editedView, JSON.stringify(editedDto), OPTIONS);
    expect(editedView.getPropertyValue(1, 'P', 'X')).toBe(3);
    expect(editedView.getPropertyMutation(1, 'P', 'X')?.unit).toBe('cm');

    const seed = new MutablePropertyView(null, 'model');
    const created = seed.createEntity('IFCWALL', []);
    seed.createPropertySet(created.expressId, 'P', [{ name: 'X', value: 2, type: PropertyValueType.Real, unit: 'm' }]);
    seed.deleteEntity(created.expressId);
    const forgottenDto = JSON.parse(snapshotOverlay(seed, OPTIONS)) as OverlaySnapshotV1;
    const rows = forgottenDto.state.forgotten[0]?.rows;
    if (!rows) throw new Error('Expected forgotten entity overlay rows');
    rows.createdSets.property[0].properties.unshift({ name: 'X', type: PropertyValueType.Real, value: 1, unit: 'mm' });
    const createRec = rows.journal.find(m => m.type === 'CREATE_PROPERTY_SET');
    if (createRec?.setOverlay?.after.kind === 'property' && createRec.setOverlay.after.created) {
      createRec.setOverlay.after.created.properties.unshift({ name: 'X', type: PropertyValueType.Real, value: 1, unit: 'mm' });
    }

    const restoredForgotten = new MutablePropertyView(null, 'model');
    restoreOverlay(restoredForgotten, JSON.stringify(forgottenDto), OPTIONS);
    expect(restoredForgotten.getEffectiveChanges()).toHaveLength(0);
    const saved = JSON.parse(snapshotOverlay(restoredForgotten, OPTIONS)) as OverlaySnapshotV1;
    expect(saved.state.forgotten).toMatchObject([{
      expressId: created.expressId,
      rows: {
        createdSets: { property: [{ name: 'P', properties: [
          { name: 'X', type: PropertyValueType.Real, value: 1, unit: 'mm' },
          { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
        ] }] },
        properties: [[created.expressId, 'P', 'X', { operation: 'SET', value: 2, valueType: PropertyValueType.Real, unit: 'm' }]],
      },
    }]);
  });

  it('replays legacy CREATE_PROPERTY_SET journals with duplicate member names with or without setOverlay', () => {
    const dto = legacyDuplicateSnapshot(false);
    const journalWithOverlay = JSON.stringify({ mutations: dto.journal });
    const withOverlay = new MutablePropertyView(null, 'model');
    withOverlay.importMutations(journalWithOverlay);
    expect(withOverlay.getPropertyValue(1, 'P', 'X')).toBe(2);
    expect(withOverlay.getPropertyMutation(1, 'P', 'X')?.unit).toBe('m');

    const legacyWithoutOverlay: Mutation = structuredClone(dto.journal[0]);
    delete legacyWithoutOverlay.setOverlay;
    const withoutOverlay = new MutablePropertyView(null, 'model');
    withoutOverlay.importMutations(JSON.stringify({ mutations: [legacyWithoutOverlay] }));
    expect(withoutOverlay.getForEntity(1)).toMatchObject([{
      name: 'P',
      properties: [{ name: 'X', value: 2, unit: 'm' }],
    }]);
    expect(withoutOverlay.getPropertyMutation(1, 'P', 'X')?.unit).toBe('m');
  });

  it('still rejects conflicting winning units, forged SI metadata or member ids on shadowed duplicates, and duplicate renamed sets', () => {
    const mismatchUnit = legacyDuplicateSnapshot(false);
    mismatchUnit.state.properties[0][3].unit = 'km';
    expect(() => restoreOverlay(new MutablePropertyView(null, 'model'), JSON.stringify(mismatchUnit), OPTIONS)).toThrow(TypeError);

    const forgedScale = legacyDuplicateSnapshot(false);
    forgedScale.state.createdSets.property[0][1].properties[0].unitSiScale = 0.001;
    expect(() => restoreOverlay(new MutablePropertyView(null, 'model'), JSON.stringify(forgedScale), OPTIONS)).toThrow(TypeError);

    const forgedOverlayScale = legacyDuplicateSnapshot(false);
    const after = forgedOverlayScale.journal[0].setOverlay?.after;
    if (after?.kind !== 'property' || !after.created) throw new Error('Expected property setOverlay.after');
    after.created.properties[0].unitSiScale = 0.001;
    expect(() => new MutablePropertyView(null, 'model').restoreSetOverlay(after)).toThrow(TypeError);

    const forgedMemberId = legacyDuplicateSnapshot(false);
    const propWithId: Property & { expressId?: number } = {
      ...forgedMemberId.state.createdSets.property[0][1].properties[0],
      expressId: 77,
    };
    forgedMemberId.state.createdSets.property[0][1].properties[0] = propWithId;
    expect(() => restoreOverlay(new MutablePropertyView(null, 'model'), JSON.stringify(forgedMemberId), OPTIONS)).toThrow(TypeError);

    const crossPaired = legacyDuplicateSnapshot(false);
    crossPaired.state.properties[0][3].unit = 'mm';
    expect(() => restoreOverlay(new MutablePropertyView(null, 'model'), JSON.stringify(crossPaired), OPTIONS)).toThrow(TypeError);
    const crossPairedOverlay = legacyDuplicateSnapshot(false);
    const crossAfter = crossPairedOverlay.journal[0].setOverlay?.after;
    if (crossAfter?.kind !== 'property' || !crossAfter.created) throw new Error('Expected property setOverlay.after');
    crossAfter.entries[0][1].unit = 'mm';
    expect(() => new MutablePropertyView(null, 'model').restoreSetOverlay(crossAfter)).toThrow(TypeError);

    const renamedDuplicate = legacyDuplicateSnapshot(false);
    const renamedSet: PropertySet & { renamedFrom?: string } = {
      ...renamedDuplicate.state.createdSets.property[0][1],
      renamedFrom: 'Old',
      properties: [
        { name: 'X', type: PropertyValueType.Real, value: 1, unit: 'm' },
        { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
      ],
    };
    renamedDuplicate.state.createdSets.property[0][1] = renamedSet;
    expect(() => restoreOverlay(new MutablePropertyView(null, 'model'), JSON.stringify(renamedDuplicate), OPTIONS)).toThrow(TypeError);

    const renamedSetOverlay = legacyDuplicateSnapshot(false);
    const renamedAfter = renamedSetOverlay.journal[0].setOverlay?.after;
    if (renamedAfter?.kind !== 'property' || !renamedAfter.created) throw new Error('Expected property setOverlay.after');
    const renamedOverlayCreated: PropertySet & { renamedFrom?: string } = {
      ...renamedAfter.created,
      renamedFrom: 'Old',
      properties: [
        { name: 'X', type: PropertyValueType.Real, value: 1, unit: 'm' },
        { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
      ],
    };
    renamedAfter.created = renamedOverlayCreated;
    expect(() => new MutablePropertyView(null, 'model').restoreSetOverlay(renamedAfter)).toThrow(TypeError);

    const renamedRowDuplicate = legacyDuplicateSnapshot(false);
    renamedRowDuplicate.state.createdSets.property[0][1].properties[0].unit = 'm';
    renamedRowDuplicate.state.properties[0][3].renamedFrom = {
      psetName: 'Old',
      property: { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
    };
    expect(() => restoreOverlay(new MutablePropertyView(null, 'model'), JSON.stringify(renamedRowDuplicate), OPTIONS)).toThrow(TypeError);

    const renamedRowOverlay = legacyDuplicateSnapshot(false);
    const rowAfter = renamedRowOverlay.journal[0].setOverlay?.after;
    if (rowAfter?.kind !== 'property' || !rowAfter.created) throw new Error('Expected property setOverlay.after');
    rowAfter.created.properties[0].unit = 'm';
    rowAfter.entries[0][1].renamedFrom = {
      psetName: 'Old',
      property: { name: 'X', type: PropertyValueType.Real, value: 2, unit: 'm' },
    };
    expect(() => new MutablePropertyView(null, 'model').restoreSetOverlay(rowAfter)).toThrow(TypeError);
  });
});
