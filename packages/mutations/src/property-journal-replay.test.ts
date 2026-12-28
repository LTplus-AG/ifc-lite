// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { OverlaySnapshotV1 } from './overlay-snapshot-types.js';
import type { Mutation } from './types.js';

const setName = 'Pset_WallCommon';
const owner = 10;
const setFireRating = (view: MutablePropertyView, value = 'EI60') =>
  view.setProperty(owner, setName, 'FireRating', value);
const deleteSet = (view: MutablePropertyView) => view.deletePropertySet(owner, setName);

function makeView() {
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(id => id === owner ? [{
    name: setName, properties: [
      { name: 'FireRating', type: 0, value: 'EI30' },
      { name: 'Reference', type: 0, value: 'A' },
    ],
  }] : []);
  return view;
}

const visible = (view: MutablePropertyView) => view.getForEntity(owner).map(set =>
  [set.name, set.properties.map(({ name, value }) => [name, value])]);

describe('ordered property journal replay (#15105)', () => {
  const edits = [
    { name: 'create member', first: (view: MutablePropertyView) => view.setProperty(owner, setName, 'Finish', 'B'), second: deleteSet },
    { name: 'update member', first: (view: MutablePropertyView) => setFireRating(view), second: deleteSet },
    { name: 'delete member', first: (view: MutablePropertyView) => view.deleteProperty(owner, setName, 'FireRating'), second: (view: MutablePropertyView) => setFireRating(view) },
    { name: 'create set', first: (view: MutablePropertyView) => view.createPropertySet(owner, setName, [{ name: 'Finish', value: 'B' }]), second: deleteSet },
  ];
  it.each(edits.flatMap(edit => [false, true].map(reverse => ({ ...edit, reverse }))))(
    'repeats the $name journal live and reopened (opposite order: $reverse)',
    ({ first, second, reverse }) => {
      const source = makeView();
      if (reverse) { second(source); first(source); } else { first(source); second(source); }
      expect(source.getMutations()).toHaveLength(2);
      const journal = source.exportMutations();
      const expected = visible(source);

      const received = makeView();
      received.importMutations(journal);
      expect(visible(received)).toEqual(expected);
      received.importMutations(journal);
      expect(visible(received)).toEqual(expected);

      const reopened = makeView();
      reopened.importMutations(received.exportMutations());
      expect(visible(reopened)).toEqual(expected);
      reopened.importMutations(journal);
      expect(visible(reopened)).toEqual(expected);
    },
  );

  it('replays a complete journal after its earlier write-only version', () => {
    const source = makeView();
    setFireRating(source);
    const write = source.exportMutations();
    const deletion = deleteSet(source);
    const complete = source.exportMutations();

    const received = makeView();
    received.importMutations(complete);
    expect(visible(received)).toEqual([]);
    received.importMutations(write);
    expect(received.getPropertyValue(owner, setName, 'FireRating')).toBe('EI60');
    received.importMutations(complete);
    expect(visible(received)).toEqual([]);

    const partial = makeView();
    partial.applyMutations([deletion]);
    expect(visible(partial)).toEqual([]);
    partial.importMutations(complete);
    expect(visible(partial)).toEqual([]);
  });

  it('replays a deletion again after an undo', () => {
    const source = makeView();
    deleteSet(source);
    const journal = source.exportMutations();
    const received = makeView();
    received.importMutations(journal);
    expect(visible(received)).toEqual([]);
    const deletion = received.getMutations().find(row => row.type === 'DELETE_PROPERTY_SET')!;
    received.restoreSetOverlay(deletion.setOverlay!.before);
    expect(received.getPropertyValue(owner, setName, 'FireRating')).toBe('EI30');
    received.importMutations(journal);
    expect(visible(received)).toEqual([]);
  });
});

function copiedRename(temperatureName = 'Temperature') {
  const source = new MutablePropertyView(null, 'model');
  const properties = [
    { name: 'Gap', type: PropertyValueType.Real, value: 20, unit: 'mm', unitSiScale: 0.001 },
    { name: 'Temperature', type: PropertyValueType.Real, value: 0, unit: '°C', unitSiScale: 1, unitSiOffset: 273.15 },
  ];
  source.setOnDemandExtractor(() => [{ name: setName, globalId: 'a', properties }]);
  if (temperatureName !== 'Temperature') {
    source.renameProperty([owner], { psetName: setName, propName: 'Temperature' }, { psetName: setName, propName: temperatureName });
  }
  source.renameProperty([owner], { psetName: setName }, { psetName: 'Moved' });
  const moved = source.getMutations().find(row => row.type === 'CREATE_PROPERTY_SET')?.setOverlay?.after;
  if (moved?.kind !== 'property' || !moved.created) throw new Error('Expected a renamed property set');

  // Copy just the completed set. A paired rename would replay via renameProperty instead.
  const copy = new MutablePropertyView(null, 'model');
  const overlay = copy.createPropertySet(owner, 'Moved', moved.created.properties).setOverlay!;
  overlay.after = structuredClone(moved);
  copy.restoreSetOverlay(overlay.after);
  return { source, properties: [properties[0], { ...properties[1], name: temperatureName }], journal: copy.exportMutations() };
}

it('#15349 replays a created set carrying renamed members with SI scales and offsets', () => {
  const { properties, journal } = copiedRename();
  const restored = new MutablePropertyView(null, 'model');
  restored.importMutations(journal);
  expect(restored.getForEntity(owner)).toMatchObject([{ name: 'Moved', properties }]);
});

it('#15349 renumbers a copied set without borrowing the source rows’ SI metadata', () => {
  const { journal } = copiedRename();
  const copy: { mutations: Mutation[] } = JSON.parse(journal);
  const target = 70;
  for (const mutation of copy.mutations) mutation.entityId = target;
  const restored = new MutablePropertyView(null, 'model');
  restored.importMutations(JSON.stringify(copy));
  const reopened = new MutablePropertyView(null, 'model');
  reopened.importMutations(restored.exportMutations());
  for (const view of [restored, reopened]) {
    expect(view.hasChanges(owner)).toBe(false);
    expect(view.getForEntity(target).map(set => set.properties)).toEqual([[
      { name: 'Gap', type: PropertyValueType.Real, value: 20, unit: 'mm' },
      { name: 'Temperature', type: PropertyValueType.Real, value: 0, unit: '°C' },
    ]]);
    for (const name of ['Gap', 'Temperature']) {
      const row = view.getPropertyMutation(target, 'Moved', name);
      expect(row?.operation).toBe('SET');
      expect(row?.renamedFrom).toBeUndefined();
    }
  }
});

it.each(['Temperature', 'LocalTemp'])('#15349 restores copied V1 units from origin rows (local name %s)', temperatureName => {
  const { properties, journal } = copiedRename(temperatureName);
  const options = { sourceContentHash: 'c'.repeat(64) };
  const open = () => new MutablePropertyView(null, 'model');
  const imported = open();
  imported.importMutations(journal);
  // Reproduce the c5e1a5c580df set reader's loss on import, before the V1 save.
  const dto = JSON.parse(snapshotOverlay(imported, options)) as OverlaySnapshotV1;
  Reflect.deleteProperty(dto.state, 'propertyRows');
  const after = dto.journal[0].setOverlay!.after;
  if (after.kind !== 'property' || !after.created) throw new Error('Expected the copied set');
  expect(imported.getPropertyMutation(owner, 'Moved', temperatureName)?.renamedFrom?.property).toMatchObject({
    name: 'Temperature', unit: '°C', unitSiScale: 1, unitSiOffset: 273.15,
  });
  const live = dto.state.createdSets.property[0][1];
  for (const set of [live, after.created]) {
    for (const prop of set.properties) {
      delete prop.unitSiScale;
      delete prop.unitSiOffset;
    }
  }
  const bytes = JSON.stringify(dto);
  const restored = open(), reopened = open(), replayed = open();
  restoreOverlay(restored, bytes, options);
  restoreOverlay(reopened, snapshotOverlay(restored, options), options);
  replayed.importMutations(restored.exportMutations());
  for (const view of [restored, reopened, replayed]) {
    expect(view.getForEntity(owner)).toMatchObject([{ name: 'Moved', properties }]);
  }
  live.properties[0].unitSiScale = 1;
  expect(() => restoreOverlay(open(), JSON.stringify(dto), options)).toThrow(/units conflict/);
});

it('#15349 still requires the original member name to recover a missing V1 SET row', () => {
  const { source } = copiedRename('LocalTemp');
  const options = { sourceContentHash: 'c'.repeat(64) };
  const dto = JSON.parse(snapshotOverlay(source, options)) as OverlaySnapshotV1;
  Reflect.deleteProperty(dto.state, 'propertyRows');
  dto.state.properties = dto.state.properties.filter(([id, set, name]) => id !== owner || set !== 'Moved' || name !== 'LocalTemp');
  expect(() => restoreOverlay(new MutablePropertyView(null, 'model'), JSON.stringify(dto), options)).toThrow(/matching SET/);
});
