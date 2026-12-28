/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's own Undo and Redo against the exported journal (#14640): the
 * session, a fresh view that replays the journal, and the files saved from both
 * show the same after every step.
 */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store/index.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const WALL = 101;
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('undo.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#${WALL}=IFCWALL('0Wall00000000000000101',$,'Wall',$,$,$,$,'T1',$);
#110=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('good'),$);
#111=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#112=IFCPROPERTYSET('0Pset00000000000000112',$,'Pset_A',$,(#110,#111));
#113=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000113',$,$,$,(#${WALL}),#112);
#120=IFCQUANTITYCOUNT('Pieces',$,$,1.,$);
#121=IFCELEMENTQUANTITY('0Qto000000000000000121',$,'Qto_A',$,$,(#120));
#122=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000122',$,$,$,(#${WALL}),#121);
ENDSEC;
END-ISO-10303-21;
`;

async function parse(bytes: Uint8Array): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(new Uint8Array(bytes).buffer);
}
function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  return view;
}
const save = (store: IfcDataStore, view: MutablePropertyView) => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
/** Its sets and quantities, in a fixed order: a save writes new sets where it likes. */
const sets = (view: MutablePropertyView) => [
  ...view.getForEntity(WALL).map(set => [set.name, ...set.properties.map(p => `${p.name}=${p.value}`).sort()]),
  ...view.getQuantitiesForEntity(WALL).map(set => [set.name, ...set.quantities.map(q => `${q.name}=${q.value}`).sort()]),
].map(set => set.join(' ')).sort();
/** The saved line of the element, and its sets as a new session reads them. */
async function saved(store: IfcDataStore, view: MutablePropertyView) {
  const content = save(store, view), bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const element = new TextDecoder().decode(bytes).split('\n').find(line => line.startsWith(`#${WALL}=`));
  return { element, sets: element ? sets(viewOf(await parse(bytes))) : [] };
}

const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial));

type Actions = ReturnType<typeof useViewerStore.getState>;
const { Label } = PropertyValueType, { Count } = QuantityType;
const EDITS: Record<string, Array<(state: Actions) => unknown>> = {
  'property values': [s => s.setProperty('m', WALL, 'Pset_A', 'Note', 'new', Label), s => s.setProperty('m', WALL, 'Pset_A', 'Note', 'newer', Label)],
  'added and deleted properties': [s => s.setProperty('m', WALL, 'Pset_A', 'More', 'm', Label), s => s.deleteProperty('m', WALL, 'Pset_A', 'Keep')],
  'property sets': [s => s.createPropertySet('m', WALL, 'Pset_New', [{ name: 'A', value: 'a', type: Label }]), s => s.deletePropertySet('m', WALL, 'Pset_A')],
  'quantities': [s => s.setQuantity('m', WALL, 'Qto_A', 'Pieces', 2, Count), s => s.setQuantity('m', WALL, 'Qto_A', 'Parts', 3, Count)],
  'quantity sets': [s => s.createQuantitySet('m', WALL, 'Qto_New', [{ name: 'A', value: 4, quantityType: Count }]), s => s.setQuantity('m', WALL, 'Qto_New', 'A', 5, Count)],
  'attributes': [s => s.setAttribute('m', WALL, 'Name', 'New', 'Wall'), s => s.setAttribute('m', WALL, 'Name', 'Newer', 'New')],
  'positional attributes': [s => s.setPositionalAttribute('m', WALL, 7, 'T2'), s => s.setPositionalAttribute('m', WALL, 7, 'T3')],
  'class': [s => s.setEntityType('m', WALL, 'IfcColumn'), s => s.setEntityType('m', WALL, 'IfcSlab')],
  'a deleted element': [s => s.setProperty('m', WALL, 'Pset_A', 'Note', 'new', Label), s => s.removeEntity('m', WALL)],
};

describe('exported journal after Undo and Redo in the viewer (#14640)', () => {
  for (const [name, edits] of Object.entries(EDITS)) {
    it(`agrees with the session and the saved file: ${name}`, async () => {
      const store = await parse(new TextEncoder().encode(IFC)), view = viewOf(store);
      useViewerStore.setState({
        ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
        undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(),
        removedNewEntities: new Map(), removedMeshes: new Map(), storeEditors: new Map(), editEnabled: true, collabRoomId: null,
      });
      const state = useViewerStore.getState;
      const check = async (step: string) => {
        const fresh = viewOf(store);
        fresh.importMutations(view.exportMutations());
        assert.equal(fresh.isDeleted(WALL), view.isDeleted(WALL), step);
        assert.deepEqual(sets(fresh), sets(view), step);
        const inFile = await saved(store, view);
        assert.deepEqual(await saved(store, fresh), inFile, step);
        return inFile;
      };
      const listed = () => (JSON.parse(view.exportMutations()) as { mutations: unknown[] }).mutations;
      const states = [await check('start')];
      for (const edit of edits) { assert.ok(edit(state())); states.push(await check('edit')); }
      const all = listed();
      assert.equal(all.length, edits.length);
      assert.notDeepEqual(states[1], states[0]);
      assert.notDeepEqual(states[2], states[1]);
      state().undo('m');
      assert.deepEqual(await check('undo'), states[1]);
      state().undo('m');
      assert.deepEqual(await check('second undo'), states[0]);
      assert.deepEqual(listed(), []);
      state().redo('m');
      assert.deepEqual(await check('redo'), states[1]);
      state().redo('m');
      assert.deepEqual(await check('second redo'), states[2]);
      assert.equal(listed().length, all.length);
    });
  }
});
