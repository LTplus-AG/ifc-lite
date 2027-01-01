/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { operationWalls } from '@/test/native-operation-fixture';
import { cleanup, render, settle } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useBulkTargets } from './useBulkTargets';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

it('the parts found by a search are the ones a bulk edit will change, also after a rename while it is open', async () => {
  const models = fixtureModels({ ...fixtureModel('a', {}), ifcDataStore: await operationWalls(2), maxExpressId: 11 });
  const view = new MutablePropertyView(null, 'a');
  useViewerStore.setState({ ...models, mutationViews: new Map([['a', view]]), mutationVersion: 0, searchQuery: 'gable', searchModalTab: 'search' });
  const Targets = () => <output>{JSON.stringify([...useBulkTargets(true, 'search', useViewerStore((s) => s.models))])}</output>;
  const shown = render(<Targets />);
  assert.equal(shown.textContent, '[]');
  const edit = (change: () => void) => { change(); useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 })); return settle(); };
  await edit(() => view.setAttribute(10, 'Name', 'Gable end'));
  assert.equal(shown.textContent, '[["a",[10]]]');
  await edit(() => view.removeAttributeMutation(10, 'Name'));
  assert.equal(shown.textContent, '[]', 'undone');
});
