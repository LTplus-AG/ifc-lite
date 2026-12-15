/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { EMPTY_HISTORY } from '@/lib/lca/override-history';
import { LCA_OVERLAY_LAYER_ID, lcaOverlayLayer } from '@/lib/lca/impact-colours';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';

const steel = { materialName: 'Stahl', code: '06.002' };
const glass = { materialName: 'Glas', code: '04.001', quantityFactor: 2 };
const state = () => useViewerStore.getState();
const present = () => state().lcaOverrides.present;

describe('lcaSlice (#13356)', () => {
  beforeEach(() => useViewerStore.setState({ lcaOverrides: EMPTY_HISTORY, lcaColoursShown: false }));

  it('removes, clears, undoes and redoes, one step each', () => {
    state().setLcaOverride(steel);
    state().setLcaOverride(glass);
    state().removeLcaOverride(' Stahl ');
    assert.deepEqual(present(), [glass]);
    state().clearLcaOverrides();
    assert.deepEqual(present(), []);
    assert.equal(state().lcaOverrides.past.length, 4);
    state().undoLcaOverride();
    assert.deepEqual(present(), [glass]);
    state().undoLcaOverride();
    assert.deepEqual(present(), [steel, glass]);
    state().redoLcaOverride();
    state().redoLcaOverride();
    assert.deepEqual(present(), []);
    // Nothing left to redo, remove or clear: no step, no new history object.
    const before = state().lcaOverrides;
    state().redoLcaOverride();
    state().removeLcaOverride('Holz');
    state().clearLcaOverrides();
    assert.equal(state().lcaOverrides, before);
  });

  it('rejects an override the calculation could not take, and normalises the factor (Neon r1 on PR4)', () => {
    for (const bad of [
      { materialName: '  ', code: '06.002' },
      { materialName: 'Stahl', code: '' },
      { materialName: 'Stahl', code: '06.002', quantityFactor: -1 },
      { materialName: 'Stahl', code: '06.002', quantityFactor: Number.NaN },
      { materialName: 'Stahl', code: '06.002', quantityFactor: Number.POSITIVE_INFINITY },
    ]) state().setLcaOverride(bad);
    assert.equal(state().lcaOverrides, EMPTY_HISTORY);
    state().setLcaOverride({ ...steel, quantityFactor: 1 });
    assert.deepEqual(present(), [steel]);
    // A factor of 1 is the same what-if as none: no second step.
    state().setLcaOverride(steel);
    assert.equal(state().lcaOverrides.past.length, 1);
    state().setLcaOverride({ ...steel, quantityFactor: -0 });
    assert.ok(Object.is(present()[0].quantityFactor, 0));
  });

  it('keeps overrides when one of two models goes and resets them with the last (Neon r1 on PR4)', () => {
    useViewerStore.setState({ ...fixtureModels(fixtureModel('a', { idOffset: 0 }), fixtureModel('b', { idOffset: 1000 })) });
    state().setLcaOverride(steel);
    state().setLcaColoursShown(true);
    state().removeModel('a');
    assert.deepEqual(present(), [steel]);
    assert.equal(state().lcaColoursShown, true);
    state().removeModel('b');
    assert.equal(state().lcaOverrides, EMPTY_HISTORY);
    assert.equal(state().lcaColoursShown, false);
  });

  it('drops the impact colours with the last model and on a session reset, and keeps other layers (Astra on e3e087c148)', () => {
    const layer = (id: string) => ({ ...lcaOverlayLayer(new Map([[1, [1, 0, 0, 1]]])), id });
    for (const end of [() => state().removeModel('a'), () => state().resetViewerState()]) {
      useViewerStore.setState({ ...fixtureModels(fixtureModel('a', { idOffset: 0 })) });
      state().setLcaColoursShown(true);
      state().registerOverlayLayer(layer(LCA_OVERLAY_LAYER_ID));
      state().registerOverlayLayer(layer('other'));
      end();
      assert.equal(state().lcaColoursShown, false);
      assert.deepEqual([...state().overlayLayers.keys()], ['other']);
      state().removeOverlayLayer('other');
    }
  });

  it('keeps overrides when a non-active model goes while no model is active (/code-review on PR4)', () => {
    useViewerStore.setState({ ...fixtureModels(fixtureModel('a', { idOffset: 0 }), fixtureModel('b', { idOffset: 1000 })), activeModelId: null });
    state().setLcaOverride(steel);
    state().removeModel('b');
    assert.deepEqual(present(), [steel]);
    assert.equal(state().lcaColoursShown, false);
  });
});
