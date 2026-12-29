/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The mark "this model's heights are ellipsoidal" belongs to one model (#14679) and goes with it: ids can
 * be used again, and the next model under the same one would get a geoid correction of tens of metres.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from './index.js';
import type { FederatedModel } from './types.js';

const model = (id: string, idOffset: number) =>
  ({ id, name: id, visible: true, idOffset, maxExpressId: 100 }) as unknown as FederatedModel;
const marks = () => {
  const { cesiumEllipsoidalModelIds, cesiumHeightsAreEllipsoidal } = useViewerStore.getState();
  return { marked: [...cesiumEllipsoidalModelIds], shown: cesiumHeightsAreEllipsoidal };
};

beforeEach(() => {
  useViewerStore.setState({
    models: new Map([['a', model('a', 0)], ['b', model('b', 1000)]]), activeModelId: 'a',
    cesiumSourceModelId: null, cesiumHeightsAreEllipsoidal: false, cesiumEllipsoidalModelIds: new Set(),
  });
  for (const id of ['b', 'a']) {
    useViewerStore.getState().setCesiumSourceModelId(id);
    useViewerStore.getState().setCesiumHeightsAreEllipsoidal(true);
  }
});

describe('the ellipsoidal mark and its model', () => {
  it('goes when the model shown is removed, and a new model under its id starts without it', () => {
    useViewerStore.setState({ cesiumTerrainSaveHeight: 545.5 });
    useViewerStore.getState().removeModel('a');
    assert.deepEqual(marks(), { marked: ['b'], shown: false });
    assert.equal(useViewerStore.getState().cesiumTerrainSaveHeight, null, 'a height with the geoid step in it goes too');
    useViewerStore.getState().setCesiumSourceModelId('b');
    assert.deepEqual(marks(), { marked: ['b'], shown: true }, 'the other model keeps its own');
    useViewerStore.getState().addModel(model('a', 2000));
    useViewerStore.getState().setCesiumSourceModelId('a');
    assert.deepEqual(marks(), { marked: ['b'], shown: false });
  });

  it('leaves the model shown alone when another one is removed', () => {
    useViewerStore.getState().removeModel('b');
    assert.deepEqual(marks(), { marked: ['a'], shown: true });
  });

  it('goes from every model when all are cleared', () => {
    useViewerStore.getState().clearAllModels();
    assert.deepEqual(marks(), { marked: [], shown: false });
  });
});
