/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Exporting and replaying a renamed property edit that took its unit from the file (#14989). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import type { Mutation } from './types.js';

const PSET = 'Pset_A', WALL = 1, { Real } = PropertyValueType;

function open(unit = 'MILLIMETRE', unitSiScale?: number): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => id !== WALL ? [] : [{
    name: PSET,
    globalId: 'p',
    properties: [{
      expressId: 101,
      name: 'Gap',
      type: Real,
      value: 20,
      unit,
      ...(unitSiScale !== undefined && { unitSiScale }),
      dataType: 'IFCLENGTHMEASURE',
    }],
  }]);
  return view;
}

const find = (view: MutablePropertyView, psetName: string, propName: string) =>
  view.getForEntity(WALL).find(set => set.name === psetName)?.properties.find(p => p.name === propName);

const replay = (view: MutablePropertyView, mode: 'exported' | 'records', target = open()) => {
  if (mode === 'exported') target.importMutations(view.exportMutations());
  else target.applyMutations(view.getMutations());
  return target;
};

describe('renamed property edit keeping the file unit (#14989)', () => {
  it('keeps the file unit when a deletion is redone before an edit of a renamed property', () => {
    const view = open();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const deletion = view.deleteProperty(WALL, PSET, 'Moved')!;
    replayPropertyMutation(view, deletion, 'undo', true);
    const edit = view.setProperty(WALL, PSET, 'Moved', 5, Real);
    expect(edit).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true, dataType: 'IFCLENGTHMEASURE' });
    expect(view.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({ unit: undefined, renamedFrom: { unitChanged: false } });

    replayPropertyMutation(view, deletion, 'redo', true);
    replayPropertyMutation(view, edit, 'redo', true);

    expect(find(view, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    for (const mode of ['exported', 'records'] as const) {
      expect(find(replay(view, mode), PSET, 'Moved'), mode).toMatchObject({
        value: 5,
        unit: 'MILLIMETRE',
        dataType: 'IFCLENGTHMEASURE',
      });
    }
  });

  it('keeps the file unit after a whole-set rename, deletion redo, and edit redo', () => {
    const view = open();
    view.renameProperty([WALL], { psetName: PSET }, { psetName: 'Pset_B' });
    const deletion = view.deleteProperty(WALL, 'Pset_B', 'Gap')!;
    replayPropertyMutation(view, deletion, 'undo', true);
    const edit = view.setProperty(WALL, 'Pset_B', 'Gap', 5, Real);

    replayPropertyMutation(view, deletion, 'redo', true);
    replayPropertyMutation(view, edit, 'redo', true);

    expect(find(view, 'Pset_B', 'Gap')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    for (const mode of ['exported', 'records'] as const) {
      expect(find(replay(view, mode), 'Pset_B', 'Gap'), mode).toMatchObject({
        value: 5,
        unit: 'MILLIMETRE',
        dataType: 'IFCLENGTHMEASURE',
      });
    }
  });

  it('keeps the file unit when a unit-removing edit is redone after a deletion', () => {
    const view = open();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const deletion = view.deleteProperty(WALL, PSET, 'Moved')!;
    replayPropertyMutation(view, deletion, 'undo', true);
    view.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    const restored = view.setProperty(WALL, PSET, 'Moved', 5, Real, null);
    expect(restored).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true, unitRemoved: true });

    replayPropertyMutation(view, deletion, 'redo', true);
    replayPropertyMutation(view, restored, 'redo', true);

    expect(find(view, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    for (const mode of ['exported', 'records'] as const) {
      expect(find(replay(view, mode), PSET, 'Moved'), mode).toMatchObject({
        value: 5,
        unit: 'MILLIMETRE',
        dataType: 'IFCLENGTHMEASURE',
      });
    }
  });

  it('keeps the file unit when an earlier explicit-unit edit is redone before a file-unit edit', () => {
    const view = open('MILLIMETRE', 0.001);
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const metres = view.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    replayPropertyMutation(view, metres, 'undo', true);
    const fromFile = view.setProperty(WALL, PSET, 'Moved', 5, Real);

    replayPropertyMutation(view, metres, 'redo', true);
    replayPropertyMutation(view, fromFile, 'redo', true);

    expect(find(view, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', unitSiScale: 0.001 });
    for (const mode of ['exported', 'records'] as const) {
      const replayed = replay(view, mode, open('MILLIMETRE', 0.001));
      expect(find(replayed, PSET, 'Moved'), mode).toMatchObject({
        value: 5,
        unit: 'MILLIMETRE',
        unitSiScale: 0.001,
        dataType: 'IFCLENGTHMEASURE',
      });
      expect(replayed.getPropertyMutation(WALL, PSET, 'Moved'), mode).toMatchObject({
        unit: undefined,
        renamedFrom: { unitChanged: false },
      });
    }
  });

  it('preserves source unit provenance on normal replay without marking unitChanged', () => {
    const view = open('MILLIMETRE', 0.001);
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    view.setProperty(WALL, PSET, 'Moved', 5, Real);

    const replayed = replay(view, 'exported', open('MILLIMETRE', 0.001));
    expect(find(replayed, PSET, 'Moved')).toMatchObject({
      value: 5,
      unit: 'MILLIMETRE',
      unitSiScale: 0.001,
      dataType: 'IFCLENGTHMEASURE',
    });
    expect(replayed.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({
      unit: undefined,
      renamedFrom: { unitChanged: false },
    });

    // Dropping an edited unit back to the file unit in normal order also keeps unitChanged false.
    const dropView = open('MILLIMETRE', 0.001);
    dropView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    dropView.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    dropView.setProperty(WALL, PSET, 'Moved', 5, Real, null);
    const dropReplayed = replay(dropView, 'exported', open('MILLIMETRE', 0.001));
    expect(find(dropReplayed, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', unitSiScale: 0.001 });
    expect(dropReplayed.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({
      unit: undefined,
      renamedFrom: { unitChanged: false },
    });
  });

  it('writes the recorded file unit when replayed onto another file with a different unit', () => {
    const view = open('MILLIMETRE', 0.001);
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    view.setProperty(WALL, PSET, 'Moved', 5, Real);

    const otherFile = replay(view, 'exported', open('INCH', 0.0254));
    expect(find(otherFile, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
  });

  it('still imports old journals without unitFromFile as before', () => {
    const renamedPath = { from: { psetName: PSET, propName: 'Gap' }, to: { psetName: PSET, propName: 'Moved' }, operation: 'op1' };
    const common = { timestamp: 1, modelId: 'm', entityId: WALL, psetName: PSET };
    const oldJournal: Mutation[] = [
      { ...common, id: 'r1', type: 'CREATE_PROPERTY', propName: 'Moved', propertyRename: true, oldValue: null, newValue: 20, valueType: Real, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE', renamedPath },
      { ...common, id: 'r2', type: 'DELETE_PROPERTY', propName: 'Gap', renameRemoval: 'member', oldValue: 20, newValue: null, valueType: Real, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE', renamedPath },
      { ...common, id: 'e1', type: 'UPDATE_PROPERTY', propName: 'Moved', propertyRename: true, oldValue: 20, newValue: 5, valueType: Real, dataType: 'IFCLENGTHMEASURE' },
    ];
    const replayed = open('MILLIMETRE', 0.001);
    replayed.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: oldJournal }));
    expect(find(replayed, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(replayed.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({ unit: undefined, renamedFrom: { unitChanged: false } });

    const withRemoval: Mutation[] = [
      ...oldJournal.slice(0, 2),
      { ...common, id: 'e1', type: 'UPDATE_PROPERTY', propName: 'Moved', propertyRename: true, oldValue: 20, newValue: 1, valueType: Real, unit: 'METRE', dataType: 'IFCLENGTHMEASURE' },
      { ...common, id: 'e2', type: 'UPDATE_PROPERTY', propName: 'Moved', propertyRename: true, oldValue: 1, newValue: 5, valueType: Real, unitRemoved: true, dataType: 'IFCLENGTHMEASURE' },
    ];
    const replayedRemoval = open('MILLIMETRE', 0.001);
    replayedRemoval.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: withRemoval }));
    expect(find(replayedRemoval, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', unitSiScale: 0.001 });
    expect(replayedRemoval.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({ unit: undefined, renamedFrom: { unitChanged: false } });
  });

  it('replays a stripped record via replayPropertyMutation after deletion and on a live source', () => {
    const source = open('MILLIMETRE', 0.001);
    source.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const { rows: _, ...stripped } = source.setProperty(WALL, PSET, 'Moved', 5, Real);

    const afterDelete = open('MILLIMETRE', 0.001);
    afterDelete.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    afterDelete.deleteProperty(WALL, PSET, 'Moved');
    replayPropertyMutation(afterDelete, stripped, 'redo', true);
    expect(find(afterDelete, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });

    const onLive = open('MILLIMETRE', 0.001);
    onLive.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    replayPropertyMutation(onLive, stripped, 'redo', true);
    expect(find(onLive, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', unitSiScale: 0.001 });
    expect(onLive.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({ unit: undefined, renamedFrom: { unitChanged: false } });

    const calls: unknown[][] = [];
    replayPropertyMutation(
      { setProperty: (...args) => calls.push(args), deleteProperty: () => {} },
      stripped,
      'redo',
      true,
    );
    expect(calls).toEqual([[WALL, PSET, 'Moved', 5, Real, 'MILLIMETRE', true, 'IFCLENGTHMEASURE']]);
  });

  it('round-trips unitFromFile on a property edit through overlay snapshots', () => {
    const options = { sourceContentHash: 'c'.repeat(64) }, view = open();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    view.setProperty(WALL, PSET, 'Moved', 5, Real);
    const saved = snapshotOverlay(view, options), restored = open();
    restoreOverlay(restored, saved, options);
    expect(restored.getMutations().at(-1)).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true });
  });

  it('marks an earlier file-unit edit live again when a later edit is undone', () => {
    const view = open('MILLIMETRE', 0.001);
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const first = view.setProperty(WALL, PSET, 'Moved', 5, Real);
    const second = view.setProperty(WALL, PSET, 'Moved', 9, Real);
    replayPropertyMutation(view, first, 'undo', true);
    replayPropertyMutation(view, second, 'redo', true);
    replayPropertyMutation(view, second, 'undo', true);

    expect(find(view, PSET, 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', unitSiScale: 0.001 });
    for (const mode of ['exported', 'records'] as const) {
      const replayed = replay(view, mode, open('MILLIMETRE', 0.001));
      expect(find(replayed, PSET, 'Moved'), mode).toMatchObject({ value: 5, unit: 'MILLIMETRE', unitSiScale: 0.001 });
    }
  });
});
