/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The palette's export dialog stays mounted, closed, after its export, and its render keeps the geometry it
 * exported (#12073: heap snapshot after a GLB export and a reopen). Once none of the models it was opened
 * over is loaded, the runner drops it; a model added beside them keeps it.
 */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, type ReactNode } from 'react';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { cleanup, render } from '@/test/render';
import { useViewerStore, type ViewerState } from '@/store';
import { selectModelIds, useExportRunner } from './useExportRunner';

afterEach(() => {
  cleanup();
  useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: null, geometryResult: null });
});

it('drops the requested export dialog once the models it was opened over are gone, not when one is added', () => {
  let runner: ReturnType<typeof useExportRunner> | undefined;
  function Host(): ReactNode {
    runner = useExportRunner('palette');
    return null; // the dialog element is only inspected, never mounted
  }
  useViewerStore.setState(fixtureModels(fixtureModel('first')));
  render(<Host />);
  act(() => runner!.runExport({ id: 'glb' }));
  assert.ok(runner!.dialog, 'the GLB dialog is requested');
  act(() => useViewerStore.setState(fixtureModels(fixtureModel('first'), fixtureModel('beside'))));
  assert.ok(runner!.dialog, 'a federated addition keeps it');
  act(() => useViewerStore.setState(fixtureModels(fixtureModel('beside'))));
  assert.equal(runner!.dialog, null, 'once the model it was opened over is gone, it goes with the render that held it');
  act(() => runner!.runExport({ id: 'glb' }));
  assert.ok(runner!.dialog, 'requested again over the model now loaded');
  act(() => useViewerStore.setState(fixtureModels(fixtureModel('reopened'))));
  assert.equal(runner!.dialog, null, 'a reopen drops it');
  act(() => useViewerStore.setState(fixtureModels(fixtureModel('beside'))));
  assert.equal(runner!.dialog, null, 'a model reloaded under the old id does not bring the dropped dialog back');
});

it('keys each legacy single-model load by its own geometry, so a legacy reopen is another model', () => {
  const load = (): ViewerState['geometryResult'] => ({ meshes: [], totalTriangles: 0, totalVertices: 0 }) as unknown as ViewerState['geometryResult'];
  const state = (geometryResult: ViewerState['geometryResult']) => ({ ...useViewerStore.getState(), models: new Map(), geometryResult }) as ViewerState;
  const first = load();
  assert.equal(selectModelIds(state(first)), selectModelIds(state(first)), 'the same load keeps one id');
  assert.notEqual(selectModelIds(state(first)), selectModelIds(state(load())), 'a reopen (new geometryResult) is a different id, so the runner drops a dialog opened over the previous load');
  assert.equal(selectModelIds(state(null)), '', 'no model: no id');
  assert.equal(selectModelIds({ ...useViewerStore.getState(), ...fixtureModels(fixtureModel('a'), fixtureModel('b')) } as ViewerState), 'a\nb', 'federated models keep their own ids');
});
