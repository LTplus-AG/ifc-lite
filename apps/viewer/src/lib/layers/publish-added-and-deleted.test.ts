/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A property that a session added and deleted again was never in the file. A
 * published deletion of it would delete the value that somebody else gave it
 * meanwhile (#14827).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { computeLayerId, type IfcxFile } from '@ifc-lite/ifcx';
import { extractStackState } from '@ifc-lite/merge';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { BrowserLayerStore } from './browser-store.js';
import { publishViewerDraft } from './publish.js';

const V5A = 'bsi::ifc::v5a::', WALL = 'wall-guid-1', ID = 7;
const FIRE = `${V5A}Pset_WallCommon::FireRating`, LENGTH = `${V5A}Qto_WallBaseQuantities::Length`;
const CLASS = 'bsi::ifc::class', PREDEFINED = 'bsi::ifc::prop::PredefinedType';
const text = (value: string) => ({ type: 'IfcLabel', value });
let models = 0;

function layer(attributes: Record<string, unknown>, author = 'colleague'): IfcxFile {
  const file: IfcxFile = {
    header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author, timestamp: '2026-07-11T00:00:00Z' },
    imports: [], schemas: {}, data: [{ path: WALL, attributes }],
  };
  return { ...file, header: { ...file.header, id: computeLayerId(file) } };
}

/** A session on a wall with `inFile`, whose edits `undo` takes back as the undo stack does. */
async function session(inFile: Record<string, unknown> = {}, saved?: string) {
  const base = layer({ 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, ...inFile });
  const view = new MutablePropertyView(null, `model-${models += 1}`);
  const setsOf = (prefix: string) => {
    const sets = new Map<string, Array<{ name: string; value: unknown }>>();
    for (const [key, value] of Object.entries(inFile)) {
      const [set, name] = key.slice(V5A.length).split('::');
      if (set.startsWith(prefix)) sets.set(set, [...(sets.get(set) ?? []), { name, value: typeof value === 'object' ? (value as { value: unknown }).value : value }]);
    }
    return [...sets];
  };
  view.setOnDemandExtractor(id => (id !== ID ? [] : setsOf('Pset_').map(([name, rows]) => (
    { name, globalId: name, properties: rows.map(row => ({ name: row.name, type: PropertyValueType.String, value: row.value as string })) }))));
  view.setQuantityExtractor(id => (id !== ID ? [] : setsOf('Qto_').map(([name, rows]) => (
    { name, quantities: rows.map(row => ({ name: row.name, type: QuantityType.Length, value: row.value as number })) }))));
  if (saved) view.importMutations(saved);
  const store = await BrowserLayerStore.open(), pending: Mutation[] = [];
  store.storeLayer(base);
  const publish = () => publishViewerDraft({
    store, stackFiles: [base], mutations: pending, pathOf: id => (id === ID ? WALL : undefined),
    intent: 'edit', authorPrincipal: 'viewer-user', refName: 'local', created: '2026-07-11T12:00:00Z',
  });
  return {
    view, pending, publish,
    edit(...records: Array<Mutation | null>) { for (const record of records) { if (!record) assert.fail('the edit is not recorded'); pending.push(record); } },
    undo() { pending.pop(); },
    write(value: string) { this.edit(view.setProperty(ID, 'Pset_WallCommon', 'FireRating', value, PropertyValueType.String)); },
    remove() { this.edit(view.deleteProperty(ID, 'Pset_WallCommon', 'FireRating')); },
    mark() { this.edit(view.setProperty(ID, 'Pset_Other', 'Mark', 'A', PropertyValueType.String)); },
    /** What everybody has of `key` once this session's layers lie on top of `others`. */
    shared(key: string, others: Record<string, unknown> = {}) {
      const mine = (store.getRef('local')?.layers ?? []).map(id => store.loadLayer(id));
      const all = extractStackState([base, layer(others), ...mine]).get(WALL)?.components.values() ?? [];
      return Object.assign({}, ...all)[key] as unknown;
    },
  };
}

describe('publishing a member that the session added and deleted again (#14827)', () => {
  it('leaves the value that somebody else gave the property', async () => {
    const mine = await session();
    mine.write('F90'); mine.remove(); mine.mark();
    mine.publish();
    assert.deepEqual(mine.shared(FIRE, { [FIRE]: text('F60') }), text('F60'));
    assert.deepEqual(mine.shared(`${V5A}Pset_Other::Mark`), text('A'));
  });

  it('leaves the value that somebody else gave the quantity', async () => {
    const mine = await session();
    mine.edit(mine.view.setQuantity(ID, 'Qto_WallBaseQuantities', 'Length', 5, QuantityType.Length));
    mine.edit(mine.view.setQuantity(ID, 'Qto_WallBaseQuantities', 'Length', 6, QuantityType.Length));
    mine.edit(mine.view.deleteQuantity(ID, 'Qto_WallBaseQuantities', 'Length')); mine.mark();
    mine.publish();
    assert.equal(mine.shared(LENGTH, { [LENGTH]: 4 }), 4);
  });

  it('does so for a new property in a set of the file, and in a set that the session created', async () => {
    const inFile = await session({ [`${V5A}Pset_WallCommon::Reference`]: text('W1') });
    inFile.write('F90'); inFile.remove(); inFile.mark(); inFile.publish();
    assert.deepEqual(inFile.shared(FIRE, { [FIRE]: text('F60') }), text('F60'));
    assert.deepEqual(inFile.shared(`${V5A}Pset_WallCommon::Reference`), text('W1'));

    const created = await session();
    created.edit(created.view.createPropertySet(ID, 'Pset_WallCommon', [{ name: 'FireRating', value: 'F90', type: PropertyValueType.String }]));
    created.remove(); created.mark(); created.publish();
    assert.deepEqual(created.shared(FIRE, { [FIRE]: text('F60') }), text('F60'));
  });

  it('does so for a set that was created and deleted as a whole', async () => {
    const mine = await session();
    mine.edit(mine.view.createPropertySet(ID, 'Pset_WallCommon', [{ name: 'FireRating', value: 'F90', type: PropertyValueType.String }]));
    mine.edit(mine.view.deletePropertySet(ID, 'Pset_WallCommon')); mine.mark(); mine.publish();
    assert.deepEqual(mine.shared(FIRE, { [FIRE]: text('F60') }), text('F60'));
  });

  it('writes no layer when nothing else was edited', async () => {
    const mine = await session();
    mine.write('F90'); mine.remove();
    assert.throws(() => mine.publish(), /No publishable changes/);
  });

  it('publishes what each undo and redo leaves', async () => {
    const mine = await session(), other = { [FIRE]: text('F60') };
    mine.write('F90'); mine.write('F120'); mine.remove();
    const [first, second, deletion] = [...mine.pending];
    const sharedWith = async (records: Mutation[]) => {
      const again = await session();
      again.edit(...records); again.mark(); again.publish();
      return again.shared(FIRE, other);
    };
    assert.deepEqual(await sharedWith([first, second, deletion]), text('F60'), 'all in effect');
    assert.deepEqual(await sharedWith([first, second]), text('F120'), 'the deletion undone');
    assert.deepEqual(await sharedWith([first]), text('F90'), 'the second value undone');
    assert.deepEqual(await sharedWith([]), text('F60'), 'all undone');
    assert.deepEqual(await sharedWith([first, second, deletion]), text('F60'), 'all redone');
  });

  it('publishes the value when the property is written once more', async () => {
    const mine = await session();
    mine.write('F90'); mine.remove(); mine.write('F30'); mine.publish();
    assert.deepEqual(mine.shared(FIRE, { [FIRE]: text('F60') }), text('F30'));
  });
});

describe('publishing a deletion that others need (#14827)', () => {
  it('deletes a member of the file, also after it was edited, or deleted and written again', async () => {
    for (const edit of [
      (mine: Awaited<ReturnType<typeof session>>) => mine.remove(),
      (mine: Awaited<ReturnType<typeof session>>) => { mine.write('F90'); mine.remove(); },
      (mine: Awaited<ReturnType<typeof session>>) => { mine.remove(); mine.write('F90'); mine.remove(); },
    ]) {
      const mine = await session({ [FIRE]: text('F30') });
      edit(mine); mine.publish();
      assert.equal(mine.shared(FIRE), undefined);
    }
    const quantity = await session({ [LENGTH]: 4 });
    quantity.edit(quantity.view.deleteQuantity(ID, 'Qto_WallBaseQuantities', 'Length'));
    quantity.edit(quantity.view.setQuantity(ID, 'Qto_WallBaseQuantities', 'Length', 5, QuantityType.Length));
    quantity.edit(quantity.view.deleteQuantity(ID, 'Qto_WallBaseQuantities', 'Length')); quantity.publish();
    assert.equal(quantity.shared(LENGTH), undefined);
  });

  it('deletes a value that the session published before', async () => {
    const mine = await session();
    mine.write('F90'); mine.publish();
    assert.deepEqual(mine.shared(FIRE), text('F90'));
    mine.remove(); mine.publish();
    assert.equal(mine.shared(FIRE), undefined);
  });

  it('restores the base label or masks a published class label after an enum replaces it (#15380)', async () => {
    const objectType = 'bsi::ifc::prop::ObjectType';
    for (const base of ['Old', undefined]) {
      const mine = await session(base ? { [objectType]: base } : {});
      mine.edit(mine.view.setEntityType(ID, 'IfcSlab', 'MyRoof'));
      mine.publish();
      assert.equal(mine.shared(objectType), 'MyRoof');
      mine.edit(mine.view.setAttribute(ID, 'PredefinedType', 'FLOOR'));
      mine.publish();
      assert.equal(mine.shared(PREDEFINED), 'FLOOR');
      assert.equal(mine.shared(objectType), base);
    }
    const explicit = await session({ [objectType]: 'Old' });
    explicit.edit(explicit.view.setEntityType(ID, 'IfcSlab', 'MyRoof'));
    explicit.publish();
    explicit.edit(explicit.view.setAttribute(ID, 'ObjectType', 'Mine'), explicit.view.setAttribute(ID, 'PredefinedType', 'FLOOR'));
    explicit.publish();
    assert.equal(explicit.shared(objectType), 'Mine');
  });

  it('a rejected last edit supersedes even a valid earlier publish (#15380)', async () => {
    for (const base of ['NOTDEFINED', undefined]) {
      const mine = await session(base ? { [PREDEFINED]: base } : {});
      mine.edit(mine.view.setEntityType(ID, 'IfcSlab', 'ROOF'));
      mine.publish();
      assert.equal(mine.shared(PREDEFINED), 'ROOF');
      mine.edit(mine.view.setAttribute(ID, 'PredefinedType', 'COLUMN'));
      assert.equal(mine.publish().skippedCount, 1);
      assert.equal(mine.shared(PREDEFINED), base);
    }
  });

  it('restores a valid base after a published clear and a rejected PredefinedType edit (#15380)', async () => {
    const mine = await session({ [PREDEFINED]: 'NOTDEFINED' });
    mine.edit(mine.view.setEntityType(ID, 'IfcSlab', '   '));
    assert.equal(mine.publish().skippedCount, 0);
    assert.equal(mine.shared(PREDEFINED), undefined);

    mine.edit(mine.view.setAttribute(ID, 'PredefinedType', 'COLUMN'));
    assert.equal(mine.publish().skippedCount, 1);
    assert.equal(mine.shared(PREDEFINED), 'NOTDEFINED');
  });

  it('leaves another layer’s value alone when this session never published a PredefinedType (#15380)', async () => {
    const mine = await session({ [PREDEFINED]: 'NOTDEFINED' });
    mine.edit(mine.view.setEntityType(ID, 'IfcSlab'));
    mine.publish();
    mine.edit(mine.view.setAttribute(ID, 'PredefinedType', 'COLUMN'));
    assert.equal(mine.publish().skippedCount, 1);
    assert.equal(mine.shared(PREDEFINED, { [PREDEFINED]: 'ROOF' }), 'ROOF');
  });

  it('clears an incompatible PredefinedType published before a later class change (#15380)', async () => {
    const mine = await session();
    mine.edit(mine.view.setAttribute(ID, 'PredefinedType', 'SOLIDWALL'));
    assert.equal(mine.publish().skippedCount, 0);
    assert.equal(mine.shared(PREDEFINED), 'SOLIDWALL');
    mine.edit(mine.view.setEntityType(ID, 'IfcSlab'));
    assert.equal(mine.publish().skippedCount, 1);
    assert.deepEqual(mine.shared(CLASS), { code: 'IfcSlab' });
    assert.equal(mine.shared(PREDEFINED), undefined);

    const undone = await session();
    undone.edit(undone.view.setAttribute(ID, 'PredefinedType', 'SOLIDWALL'));
    undone.publish();
    undone.undo();
    undone.view.removeAttributeMutation(ID, 'PredefinedType');
    undone.edit(undone.view.setEntityType(ID, 'IfcSlab'));
    assert.equal(undone.publish().skippedCount, 0);
    assert.deepEqual(undone.shared(CLASS), { code: 'IfcSlab' });
    assert.equal(undone.shared(PREDEFINED), undefined);
  });

  it('preserves a valid base PredefinedType when an earlier publish wrote one invalid for the new class (#15380)', async () => {
    const mine = await session({ [PREDEFINED]: 'NOTDEFINED' });
    mine.edit(mine.view.setAttribute(ID, 'PredefinedType', 'SOLIDWALL'));
    mine.publish();
    assert.equal(mine.shared(PREDEFINED), 'SOLIDWALL');
    mine.edit(mine.view.setEntityType(ID, 'IfcSlab'));
    assert.equal(mine.publish().skippedCount, 1);
    assert.deepEqual(mine.shared(CLASS), { code: 'IfcSlab' });
    assert.equal(mine.shared(PREDEFINED), 'NOTDEFINED');
  });

  it('validates PredefinedType against a class published in an earlier layer before falling back to base (#15380)', async () => {
    const accepted = await session();
    accepted.edit(accepted.view.setEntityType(ID, 'IfcSlab'));
    assert.equal(accepted.publish().skippedCount, 0);
    accepted.pending.length = 0;
    accepted.edit(accepted.view.setAttribute(ID, 'PredefinedType', 'ROOF'));
    assert.equal(accepted.publish().skippedCount, 0);
    assert.equal(accepted.shared(PREDEFINED), 'ROOF');

    const rejected = await session();
    rejected.edit(rejected.view.setEntityType(ID, 'IfcSlab'));
    assert.equal(rejected.publish().skippedCount, 0);
    rejected.pending.length = 0;
    rejected.edit(rejected.view.setAttribute(ID, 'PredefinedType', 'SOLIDWALL'));
    rejected.mark();
    assert.equal(rejected.publish().skippedCount, 1);
    assert.equal(rejected.shared(PREDEFINED), undefined);
  });

  it('deletes it when the published value was undone and another one written', async () => {
    const mine = await session();
    mine.write('F90'); mine.publish(); mine.undo();
    mine.view.deleteProperty(ID, 'Pset_WallCommon', 'FireRating', true);
    mine.write('F120'); mine.remove(); mine.publish();
    assert.equal(mine.shared(FIRE), undefined);
  });

  it('deletes a published quantity', async () => {
    const mine = await session();
    mine.edit(mine.view.setQuantity(ID, 'Qto_WallBaseQuantities', 'Length', 5, QuantityType.Length)); mine.publish();
    mine.edit(mine.view.deleteQuantity(ID, 'Qto_WallBaseQuantities', 'Length')); mine.publish();
    assert.equal(mine.shared(LENGTH), undefined);
  });

  it('deletes the members of a published set that is deleted as a whole', async () => {
    const mine = await session();
    mine.edit(mine.view.createPropertySet(ID, 'Pset_WallCommon', [{ name: 'FireRating', value: 'F90', type: PropertyValueType.String }])); mine.publish();
    mine.edit(mine.view.deletePropertySet(ID, 'Pset_WallCommon')); mine.publish();
    assert.equal(mine.shared(FIRE), undefined);
  });

  it('deletes a value that somebody else wrote in a shared room, also over one of this session', async () => {
    const theirs = await session();
    theirs.view.setProperty(ID, 'Pset_WallCommon', 'FireRating', 'F60', PropertyValueType.String, undefined, true);
    theirs.remove(); theirs.publish();
    assert.equal(theirs.shared(FIRE, { [FIRE]: text('F60') }), undefined);

    const over = await session();
    over.write('F90');
    over.view.setProperty(ID, 'Pset_WallCommon', 'FireRating', 'F60', PropertyValueType.String, undefined, true);
    over.remove(); over.publish();
    assert.equal(over.shared(FIRE, { [FIRE]: text('F60') }), undefined);
  });

  it('deletes a value from a shared room whose name every object has', async () => {
    const mine = await session();
    mine.view.setProperty(ID, 'Pset_WallCommon', 'constructor', 'F60', PropertyValueType.String, undefined, true);
    mine.edit(mine.view.deletePropertySet(ID, 'Pset_WallCommon')); mine.write('F90'); mine.publish();
    const key = `${V5A}Pset_WallCommon::constructor`;
    assert.equal(mine.shared(key, { [key]: text('F60') }), undefined);
    assert.deepEqual(mine.shared(FIRE), text('F90'));
  });

  it('deletes a value of a saved session that was opened again, whose edits are not pending', async () => {
    const before = await session();
    before.write('F90');
    const again = await session({}, before.view.exportMutations());
    again.remove(); again.publish();
    assert.equal(again.shared(FIRE, { [FIRE]: text('F90') }), undefined);
  });
});
