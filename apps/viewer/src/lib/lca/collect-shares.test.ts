/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureModel } from '@/test/store-fixture';
import { toGlobalIdFromModels } from '@/store/globalId';
import { collectShares, type LcaModelInput } from './collect-shares';
import type { ReadElementVolumes } from './volumes-reader';

function input(model: ReturnType<typeof fixtureModel>): LcaModelInput {
  assert.ok(model.ifcDataStore);
  return { modelId: model.id, store: model.ifcDataStore, view: null };
}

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
    const forModels = (...models: (typeof a)[]) => {
      const map = new Map(models.map((m) => [m.id, m]));
      const inputs = models.map(input);
      return collectShares(inputs, (modelId, expressId) => toGlobalIdFromModels(map, modelId, expressId), 0, read);
    };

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
    const shares = collectShares([input(a)], (_m, id) => id, 0);
    assert.deepEqual(shares.map((s) => [s.elementId, s.materialName, s.unquantified]), [[10, null, 'incomplete'], [11, null, 'incomplete']]);
  });
});
