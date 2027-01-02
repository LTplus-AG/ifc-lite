/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The free text of a class choice shows as the ObjectType, but undo does not make an edit of it (#15380). */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import * as collab from '@ifc-lite/collab';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { StepExporter } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { createModelMutationView } from '@/utils/model-mutation-view';

const guid = '0Wall00000000000000050';
const file = (objectType: string) => stepFile([
  "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);",
  `#50=IFCWALL('${guid}',$,'Wall',$,${objectType},$,$,$,.SHEAR.);`,
]);
const saved = (store: IfcDataStore, view: MutablePropertyView) =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content)
    .split('\n').find(row => row.startsWith('#50='));
const state = useViewerStore.getState;
const initial = state();
afterEach(() => useViewerStore.setState(initial));

for (const own of ['$', "'Own'"]) {
  it(`undoing an ObjectType edit and the class change leaves ${own} in the file`, async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file(own)).buffer, { disableWorkerScan: true });
    const view = createModelMutationView(store, 'm');
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
      undoStacks: new Map(), redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true,
    });
    const roof = (label: string) => `#50=IFCROOF('${guid}',$,'Wall',$,'${label}',$,$,$,.USERDEFINED.);`;
    const wall = `#50=IFCWALL('${guid}',$,'Wall',$,${own},$,$,$,.SHEAR.);`;
    const edits = () => view.getAttributeMutationsForEntity(50).map(({ name, value }) => [name, value]);

    assert.ok(state().setEntityType('m', 50, 'IfcRoof', 'Mansard'));
    assert.equal(saved(store, view), roof('Mansard'));
    // The editor passes the value it shows.
    assert.ok(state().setAttribute('m', 50, 'ObjectType', 'Hip', 'Mansard'));
    assert.equal(saved(store, view), roof('Hip'));
    assert.ok(state().setAttribute('m', 50, 'ObjectType', 'Gable', 'Hip'));
    state().undo('m');
    assert.equal(saved(store, view), roof('Hip'), 'an edit over an edit goes back to it');
    state().undo('m');
    assert.equal(saved(store, view), roof('Mansard'), 'the class choice shows again');
    assert.deepEqual(edits(), []);
    state().undo('m');
    assert.equal(saved(store, view), wall);
    assert.deepEqual(edits(), []);
    state().redo('m');
    assert.equal(saved(store, view), roof('Mansard'));
    state().redo('m');
    assert.equal(saved(store, view), roof('Hip'));
  });
}

it('a room gets back the ObjectType of the element, not the free text it never had', async () => {
  const { doc, modelId } = await joinRoom(file("'Own'"), { owner: true });
  try {
    const inRoom = () => collab.getAttribute(doc, roomPath(guid), 'bsi::ifc::prop::ObjectType');
    assert.ok(state().setEntityType(modelId, 50, 'IfcRoof', 'Mansard'));
    assert.ok(state().setAttribute(modelId, 50, 'ObjectType', 'Hip', 'Mansard'));
    assert.equal(inRoom(), 'Hip');
    state().undo(modelId);
    assert.equal(inRoom(), 'Own');
  } finally {
    leaveRoom();
  }
});
