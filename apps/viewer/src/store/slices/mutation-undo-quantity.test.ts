/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo of a quantity that was deleted and written again deletes it again (#14666). */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store/index.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const WALL = 101, { Length } = QuantityType;
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('undo.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCUNITASSIGNMENT((#2));
#${WALL}=IFCWALL('0Wall00000000000000101',$,'Wall',$,$,$,$,'T1',$);
#110=IFCQUANTITYLENGTH('Width',$,$,0.3,$);
#111=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#120=IFCELEMENTQUANTITY('0Qset00000000000000120',$,'Qto_A',$,$,(#110,#111));
#121=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000121',$,$,$,(#${WALL}),#120);
ENDSEC;
END-ISO-10303-21;
`;

const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial));

async function session() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), editEnabled: true, collabRoomId: null,
  });
  /** The quantities of the saved file, and the ones the properties panel shows. */
  const state = () => {
    const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const saved = (typeof content === 'string' ? content : new TextDecoder().decode(content)).split('\n')
      .flatMap(line => /^#\d+=\s*(IFCQUANTITY.*)$/.exec(line)?.[1] ?? []).sort();
    return { saved, shown: view.getQuantitiesForEntity(WALL).map(set => [set.name, set.quantities.map(q => [q.name, q.value])]) };
  };
  const edit = (change: () => Mutation | null) => {
    const mutation = change();
    assert.ok(mutation);
    useViewerStore.getState().recordMutationBatch('m', [mutation]);
  };
  return { view, state, edit };
}

describe('Undo of a deleted quantity that was written again (#14666)', () => {
  for (const [name, set] of [['a quantity of the file', 'Qto_A'], ['a quantity added in the session', 'Qto_New']]) {
    it(`deletes it again: ${name}`, async () => {
      const { view, state, edit } = await session();
      if (set === 'Qto_New') edit(() => view.createQuantitySet(WALL, set, ['Width', 'Height'].map(q => ({ name: q, value: 0.3, quantityType: Length }))));
      const start = state();
      edit(() => view.deleteQuantity(WALL, set, 'Width'));
      const deleted = state();
      edit(() => view.setQuantity(WALL, set, 'Width', 0.5, Length));
      const written = state();
      assert.ok(written.saved.some(line => line.startsWith("IFCQUANTITYLENGTH('Width',$,$,0.5")));
      assert.notDeepEqual(deleted, start);

      const { undo, redo } = useViewerStore.getState();
      undo('m');
      assert.deepEqual(state(), deleted);
      redo('m');
      assert.deepEqual(state(), written);
      undo('m'); undo('m');
      assert.deepEqual(state(), start);
    });
  }

  it('removes a quantity that was added to a set of the file', async () => {
    const { view, state, edit } = await session(), start = state();
    edit(() => view.setQuantity(WALL, 'Qto_A', 'Depth', 1, Length));
    useViewerStore.getState().undo('m');
    assert.deepEqual(state(), start);
  });
});
