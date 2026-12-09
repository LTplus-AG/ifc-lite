/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12372: `bim.store.removeEntity` on a wall loaded from a STEP file must take the product removal (its shape,
 * placement and voiding opening go too), and the viewer's own undo and redo must replay it. Drives the real viewer
 * store and the real `createStoreAdapter`.
 */

import '@/test/setup-dom.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { createCollabSession } from '@ifc-lite/collab';
import { registerStoreSlot } from '@/lib/collab/entity-paths';
import { StepExporter } from '@ifc-lite/export';
import { useViewerStore } from '@/store/index.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { createStoreAdapter } from './store-adapter.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#2,$);
#10=IFCLOCALPLACEMENT($,#2);
#20=IFCWALL('0000000000000000000020',$,'W20',$,$,#10,#30,$,$);
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#31=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#32));
#32=IFCEXTRUDEDAREASOLID($,#2,$,3.);
#40=IFCOPENINGELEMENT('0000000000000000000040',$,'O',$,$,$,$,$,$);
#50=IFCRELVOIDSELEMENT('0000000000000000000050',$,$,$,#20,#40);
ENDSEC;
END-ISO-10303-21;`;

test('removing a parsed wall retires what only it used, and viewer undo and redo replay it', async (t) => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);
  const model = { ...fixtureModel('m'), ifcDataStore };
  useViewerStore.setState({
    ...fixtureModels(model), changeSets: new Map(), activeChangeSetId: null, editEnabled: true, collabRoomId: null,
    mutationViews: new Map(), undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(),
  });
  const sdk = createStoreAdapter(useViewerStore);
  const exported = () => {
    const view = useViewerStore.getState().getMutationView('m');
    return new TextDecoder().decode(new StepExporter(ifcDataStore, view ?? undefined).export({ schema: 'IFC4', applyMutations: true, timeStamp: '2026-12-03T00:00:00' }).content);
  };
  const live = (id: number) => new RegExp(`^#${id}=`, 'm').test(exported());
  assert.ok([20, 30, 31, 10, 40, 50].every(live));

  assert.equal(sdk.removeEntity({ modelId: 'm', expressId: 20 }), true);
  for (const id of [20, 30, 31, 32, 10, 40, 50]) assert.equal(live(id), false, `#${id} removed with the wall`);
  const removedExport = exported();

  useViewerStore.getState().undo('m');
  assert.ok([20, 30, 31, 32, 10, 40, 50].every(live), 'undo restores the wall and everything retired with it');

  useViewerStore.getState().redo('m');
  assert.equal(exported(), removedExport, 'redo removes the wall and the same records again');
});

for (const mirror of [false, true]) test(`removeEntity publishes the retired records to a live room only when mirror is not false (mirror: ${mirror})`, async (t) => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);
  const session = await createCollabSession({ roomId: 'remove-product', user: { id: 'test', name: 'Test' }, provider: 'memory' });
  t.after(() => session.dispose());
  const slot = { slotId: 'm0', pathPrefix: '/m0' };
  registerStoreSlot(ifcDataStore, slot);
  const published: number[] = [];
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore }), changeSets: new Map(), activeChangeSetId: null, editEnabled: true,
    canCollabEdit: () => true, collabRoomId: session.roomId, collabSession: session, collabRoomModels: new Map([['m', slot]]),
    mutationViews: new Map(), storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(),
    mirrorEntityRemove: (_model: string, id: number) => { published.push(id); },
  });
  assert.equal(useViewerStore.getState().removeEntity('m', 20, { mirror }), true);
  if (mirror) assert.ok(published.includes(20) && published.includes(30), 'the wall and its shape are published');
  else assert.deepEqual(published, []);
});
