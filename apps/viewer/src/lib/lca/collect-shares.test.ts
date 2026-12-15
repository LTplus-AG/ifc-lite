/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';
import { collectShares, lcaModelInputs, type LcaModelInput } from './collect-shares';
import type { ReadElementVolumes } from './volumes-reader';

function input(model: ReturnType<typeof fixtureModel>, view: MutablePropertyView | null = null): LcaModelInput {
  assert.ok(model.ifcDataStore);
  return { modelId: model.id, store: model.ifcDataStore, idOffset: model.idOffset, view };
}

function liveView(model: ReturnType<typeof fixtureModel>, id: string): MutablePropertyView {
  assert.ok(model.ifcDataStore);
  const view = new MutablePropertyView(model.ifcDataStore.properties ?? null, id);
  configureMutationView(view, model.ifcDataStore);
  return view;
}

const beton: ReadElementVolumes = (_store, entityId) => ({
  entityId, elementVolume: 1, complete: true, associations: [{ unresolved: false, shares: [{ materialName: 'Beton', volume: 1 }] }],
});

const entities = [
  { expressId: 10, type: 'IfcWall' },
  { expressId: 11, type: 'IfcSlab' },
  { expressId: 12, type: 'IfcSpace' },
  { expressId: 13, type: 'IfcOpeningElement' },
];

describe('collectShares (#13356)', () => {
  it('reads every physical element of every model under its federated id, at 1 and N models', () => {
    const a = fixtureModel('a', { idOffset: 0, entities });
    const b = fixtureModel('b', { idOffset: 1000, entities });
    const read: ReadElementVolumes = (_store, entityId) => ({
      entityId, elementVolume: 2, complete: true,
      associations: [{ unresolved: false, shares: [{ materialName: 'Beton', volume: 1.5 }, { materialName: 'Daemmung', volume: 0.5 }] }],
    });
    // Offsets come from the models, not the renderer's registry: ids still streaming in are not published there yet.
    const forModels = (...models: (typeof a)[]) => collectShares(models.map((m) => input(m)), 0, read);

    const one = forModels(a);
    // Spaces and openings are not physical elements.
    assert.deepEqual(one.map((s) => [s.elementId, s.ifcType, s.materialName, s.quantities.m3]), [
      [10, 'IfcWall', 'Beton', 1.5], [10, 'IfcWall', 'Daemmung', 0.5],
      [11, 'IfcSlab', 'Beton', 1.5], [11, 'IfcSlab', 'Daemmung', 0.5],
    ]);
    const both = forModels(a, b);
    assert.deepEqual([...new Set(both.map((s) => s.elementId))], [10, 11, 1010, 1011]);
  });

  it('lists an element as unquantified when its volumes are not available', () => {
    const a = fixtureModel('a', { entities });
    const shares = collectShares([input(a)], 0);
    assert.deepEqual(shares.map((s) => [s.elementId, s.materialName, s.unquantified]), [[10, null, 'incomplete'], [11, null, 'incomplete']]);
  });

  it('reads through a live view: a deleted element drops out (Neon r1 on PR4)', () => {
    const a = fixtureModel('a', { entities });
    const view = liveView(a, 'a');
    assert.deepEqual(collectShares([input(a, view)], 0, beton).map((s) => s.elementId), [10, 11]);
    view.deleteEntity(10);
    assert.deepEqual(collectShares([input(a, view)], 1, beton).map((s) => [s.elementId, s.ifcType]), [[11, 'IfcSlab']]);
  });

  it('reads a live retype through the view (Neon r2 on PR4)', () => {
    const a = fixtureModel('a', { entities });
    assert.ok(a.ifcDataStore);
    // The retype pass reads the source record's class by id, which the fixture does not index.
    Object.assign(a.ifcDataStore.entityIndex, { byId: new Map(entities.map((e) => [e.expressId, { type: e.type.toUpperCase() }])) });
    const view = liveView(a, 'a');
    view.setEntityType(10, 'IfcColumn', null, 'IfcWall', true);
    assert.deepEqual(collectShares([input(a, view)], 1, beton).map((s) => [s.elementId, s.ifcType]), [[10, 'IfcColumn'], [11, 'IfcSlab']]);
  });

  it('pairs a legacy single-model load with the view the mutation slice keeps for it (Neon r1 on PR4)', () => {
    const a = fixtureModel('a', { entities });
    assert.ok(a.ifcDataStore);
    const view = liveView(a, '__legacy__');
    const [legacy] = lcaModelInputs({ models: new Map(), ifcDataStore: a.ifcDataStore, mutationViews: new Map([['__legacy__', view]]) });
    assert.equal(legacy.modelId, 'default');
    assert.equal(legacy.view, view);
    view.deleteEntity(10);
    assert.deepEqual(collectShares([legacy], 1, beton).map((s) => s.elementId), [11]);
  });

  it('lists every federated model with its offset and its own view', () => {
    const a = fixtureModel('a', { idOffset: 0, entities });
    const b = fixtureModel('b', { idOffset: 1000, entities });
    const viewB = liveView(b, 'b');
    const inputs = lcaModelInputs({ ...fixtureModels(a, b), ifcDataStore: null, mutationViews: new Map([['b', viewB]]) });
    assert.deepEqual(inputs.map((m) => [m.modelId, m.idOffset, m.view]), [['a', 0, null], ['b', 1000, viewB]]);
  });
});
