/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * No edits while the properties of a file are loading, or after they failed to load (#14735).
 *
 * The loader publishes the spatial-ready store first: it has the elements, but no property and
 * quantity sets yet. A set edited then counted as new and replaced the one of the file, also in
 * the exported file. Each way to edit must refuse, say why, and work once the sets are there.
 */

import '@/test/setup-dom.js';

import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { createBimContext } from '@ifc-lite/sdk';
import { parseModelChangeBatch } from '@ifc-lite/ai/artifacts';
import { advance, cleanup, click, render, settle, type } from '@/test/render.js';
import { addPropertyThroughDialog, exportAndReparse, fileRows, panelRows, parseStep, seedModel } from '@/test/properties-panel-harness.js';
import { commitModelChanges } from '@/lib/actions/model-change-commit';
import { previewModelChanges } from '@/lib/actions/model-change-preview';
import { collectChangedModels, totalChangeCount } from '@/lib/export/model-changes';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { LocalBackend } from '@/sdk/local-backend';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore } from '@/store';
import { dataMutationPermission, mutationPermission } from '@/store/mutation-permission';
import { BulkPropertyEditor } from './BulkPropertyEditor.js';
import { HierarchyPanel } from './HierarchyPanel.js';
import { PropertiesPanel } from './PropertiesPanel.js';

// The tree draws the rows that fit its height, and happy-dom has no layout.
for (const [name, value] of [['offsetHeight', 600], ['offsetWidth', 400], ['clientHeight', 600], ['clientWidth', 400]] as const) {
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
}

const MODEL_ID = 'm1', WALL = 72;

const guid = (mnemonic: string): string => (mnemonic + '0'.repeat(22)).slice(0, 22);

// Wall #72 carries Custom_A (A1, A2) and the quantity set Custom_Q (Q1, Q2) in the file.
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('${guid('STOR')}',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#42= IFCBUILDING('${guid('BLDG')}',$,'B',$,$,#40,$,$,.ELEMENT.,$,$,$);
#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#42));
#44= IFCRELAGGREGATES('${guid('AGG2')}',$,$,$,#42,(#41));
#45= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('RELC')}',$,$,$,(#72),#41);
#72= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#40,$,'tagA',$);
#81= IFCPROPERTYSINGLEVALUE('A1',$,IFCLABEL('a1'),$);
#82= IFCPROPERTYSINGLEVALUE('A2',$,IFCLABEL('a2'),$);
#80= IFCPROPERTYSET('${guid('PSA')}',$,'Custom_A',$,(#81,#82));
#83= IFCRELDEFINESBYPROPERTIES('${guid('RDA')}',$,$,$,(#72),#80);
#85= IFCQUANTITYCOUNT('Q1',$,$,1.,$);
#86= IFCQUANTITYCOUNT('Q2',$,$,2.,$);
#87= IFCELEMENTQUANTITY('${guid('QTO')}',$,'Custom_Q',$,$,(#85,#86));
#88= IFCRELDEFINESBYPROPERTIES('${guid('RDQ')}',$,$,$,(#72),#87);
ENDSEC;
END-ISO-10303-21;
`;

const FILE_PROPERTIES = ['Custom_A.A1=a1', 'Custom_A.A2=a2'], FILE_QUANTITIES = ['Custom_Q.Q1=1', 'Custom_Q.Q2=2'];
const WITH_A3 = [...FILE_PROPERTIES, 'Custom_A.A3=a3'];

/** The loader's two store publications, in its order. */
async function parseLikeTheLoader(): Promise<{ partial: IfcDataStore; full: IfcDataStore }> {
  let partial: IfcDataStore | null = null;
  const full = await parseStep(MODEL, (store) => { partial = store; });
  assert.ok(partial, 'the parser must publish a spatial-ready partial store');
  return { partial, full };
}

const viewer = () => useViewerStore.getState();
const changes = () => totalChangeCount(collectChangedModels(viewer()));
const quantityRows = (sets: ReturnType<typeof extractQuantitiesOnDemand>) => fileRows(sets.map(({ name, quantities: properties }) => ({ name, properties })));

/** What the user sees now. */
function shown(): { properties: string[]; quantities: string[] } {
  const view = viewer().getMutationView(MODEL_ID);
  assert.ok(view, 'a mutation view is registered for the model');
  return { properties: fileRows(view.getForEntity(WALL)), quantities: quantityRows(view.getQuantitiesForEntity(WALL)) };
}

/** The model as the loader leaves it before the sets are there, with the wall selected. */
function seed(partial: IfcDataStore, state: State): void {
  seedModel(MODEL_ID, 0, partial, WALL); // The first model keeps the ids of its file.
  viewer().updateModel(MODEL_ID, { schemaVersion: 'IFC4', ...(state === 'failed' && { loadState: 'error' as const, loadError: 'the data could not be read' }) });
  assert.ok(getOrCreateMutationView(useViewerStore, MODEL_ID), 'no edit may fail just because there is nothing to write to');
}

/** The loader's `onFullDataStore`, or the file opened again after a failed load. */
async function finishLoading(full: IfcDataStore): Promise<void> {
  viewer().setIfcDataStore(MODEL_ID, full);
  viewer().updateModel(MODEL_ID, { loadState: 'complete', loadError: null });
  await settle();
}

type State = 'loading' | 'failed';
const MESSAGE = {
  loading: /The model's properties are still loading/,
  failed: /The model's properties could not be loaded, so it cannot be edited/,
} satisfies Record<State, RegExp>;

let initialState: ReturnType<typeof useViewerStore.getState>;

describe('edits before the properties of a file are there (#14735)', () => {
  before(() => { initialState = useViewerStore.getState(); });
  afterEach(() => {
    cleanup();
    useViewerStore.setState(initialState, true);
  });

  it('can be tried: the tree selects an element while the file loads', async () => {
    const { partial } = await parseLikeTheLoader();
    assert.equal(partial.relationshipsPending, true);
    seed(partial, 'loading');
    // As the loader leaves it: geometry still streams, so a click in the 3D view picks nothing.
    useViewerStore.setState({ selectedEntity: null, selectedEntityId: null, loading: true, geometryStreamingActive: true, hierarchyMode: 'spatial' });
    const tree = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
    await settle();
    const row = () => [...tree.querySelectorAll('[role="treeitem"]')].find((item) => item.textContent?.includes('Wall A'));
    for (let round = 0; round < 8 && !row(); round++) {
      const closed = tree.querySelector('[role="treeitem"][aria-expanded="false"]');
      if (!closed) break;
      click(closed.querySelector('button[aria-label^="Expand"]') ?? closed);
      await settle();
    }
    const wall = row();
    assert.ok(wall, `the tree must list the wall while loading, it has: ${[...tree.querySelectorAll('[role="treeitem"]')].map((item) => item.textContent).join(' | ')}`);
    click(wall);
    await settle();
    assert.equal(viewer().selectedEntityId, WALL);
  });

  for (const state of ['loading', 'failed'] as const) {
    it(`panel, ${state}: says why it cannot edit, and edits once the sets are there`, async () => {
      const { partial, full } = await parseLikeTheLoader();
      seed(partial, state);
      const panel = render(<PropertiesPanel />);
      await settle();
      assert.deepEqual(panelRows(panel), [], 'no set of the file shows yet');
      assert.match(panel.textContent ?? '', MESSAGE[state]);
      assert.equal(panel.querySelector('button[aria-label="Add property"]') === null, true, 'the panel offers no edit');

      await finishLoading(full);
      assert.doesNotMatch(panel.textContent ?? '', MESSAGE[state]);
      await addPropertyThroughDialog(panel, 'Custom_A', 'A3', 'a3');
      await settle();
      assert.deepEqual(shown(), { properties: WITH_A3, quantities: FILE_QUANTITIES });
      const saved = await exportAndReparse(MODEL_ID, full);
      assert.deepEqual(fileRows(extractPropertiesOnDemand(saved, WALL)), WITH_A3);
      assert.deepEqual(quantityRows(extractQuantitiesOnDemand(saved, WALL)), FILE_QUANTITIES);
      viewer().undo(MODEL_ID);
      await settle();
      assert.deepEqual(shown(), { properties: FILE_PROPERTIES, quantities: FILE_QUANTITIES });
    });

    it(`scripts, ${state}: bim.mutate and bim.store throw the reason and change nothing`, async () => {
      const { partial, full } = await parseLikeTheLoader();
      seed(partial, state);
      const bim = createBimContext({ backend: new LocalBackend(useViewerStore) }), wall = { modelId: MODEL_ID, expressId: WALL };
      const write = () => bim.mutate.setProperty(wall, 'Custom_A', 'A3', 'a3');
      assert.throws(write, MESSAGE[state]);
      assert.throws(() => bim.mutate.setAttribute(wall, 'Name', 'Renamed'), MESSAGE[state]);
      assert.throws(() => bim.mutate.deleteProperty(wall, 'Custom_A', 'A1'), MESSAGE[state]);
      assert.throws(() => bim.store.removeEntity(wall), MESSAGE[state]);
      assert.equal(changes(), 0);

      await finishLoading(full);
      write();
      assert.deepEqual(shown().properties, WITH_A3);
    });

    it(`assistant, ${state}: a proposed change is denied with the reason, and approving it writes nothing`, async () => {
      const { partial, full } = await parseLikeTheLoader();
      seed(partial, state);
      const batch = parseModelChangeBatch(JSON.stringify({ version: 1, kind: 'model.changes', title: 'Add a value', changes: [
        { op: 'property.set', target: { globalId: guid('WALA') }, pset: 'Custom_A', name: 'A3', expected: null, value: 'a3' },
      ] }));
      const commit = () => {
        const preview = previewModelChanges(viewer(), batch);
        return { row: preview.rows[0], outcome: commitModelChanges(useViewerStore, preview, new Set([0]), 'test') };
      };
      const { row, outcome } = commit();
      assert.equal(row.status, 'denied');
      assert.match(row.denial ?? '', MESSAGE[state]);
      assert.equal(outcome.ok, false);
      assert.equal(changes(), 0);

      await finishLoading(full);
      assert.equal(commit().outcome.ok, true);
      assert.deepEqual(shown().properties, WITH_A3);
    });

    it(`bulk edits, ${state}: the dialog says why and its button stays off`, async () => {
      const { partial, full } = await parseLikeTheLoader();
      seed(partial, state);
      const container = render(<BulkPropertyEditor trigger={<button>Open</button>} />);
      click([...container.querySelectorAll('button')].find((button) => button.textContent === 'Open')!);
      await advance(0);
      for (const [placeholder, value] of [['e.g., Pset_WallCommon', 'Custom_A'], ['e.g., FireRating', 'A3'], ['Value', 'a3']]) {
        const input = [...document.body.querySelectorAll('input')].find((field) => field.placeholder === placeholder);
        assert.ok(input, `input "${placeholder}" must render`);
        type(input, value);
      }
      await advance(250);
      const apply = () => {
        const button = [...document.body.querySelectorAll('button')].find((item) => item.textContent?.includes('Apply to'));
        assert.ok(button, 'the button that applies the edit must render');
        return button;
      };
      assert.match(document.body.querySelector('output')?.textContent ?? '', MESSAGE[state]);
      assert.equal(apply().disabled, true);
      click(apply());
      await advance(0);
      assert.equal(changes(), 0);

      await finishLoading(full);
      await advance(250);
      assert.equal(document.body.querySelector('output')?.textContent ?? null, null);
      assert.equal(apply().disabled, false);
    });

    it(`shared rooms, ${state}: an editor's change is neither kept nor sent`, async () => {
      const { partial, full } = await parseLikeTheLoader();
      seed(partial, state);
      const sent: string[] = [];
      useViewerStore.setState({
        collabRole: 'editor',
        mirrorPropertyEdit: (_model, _entity, set, name) => { sent.push(`${set}.${name}`); },
        mirrorPropertyDelete: (_model, _entity, set, name) => { sent.push(`${set}.${name}`); },
        mirrorPropertySet: (_model, _entity, set) => { sent.push(set); },
        mirrorAttributeEdit: (_model, _entity, name) => { sent.push(name); },
      });
      const { setProperty, deleteProperty, createPropertySet, deletePropertySet, setQuantity, createQuantitySet, setAttribute } = viewer();
      assert.deepEqual([
        setProperty(MODEL_ID, WALL, 'Custom_A', 'A3', 'a3'),
        deleteProperty(MODEL_ID, WALL, 'Custom_A', 'A1'),
        createPropertySet(MODEL_ID, WALL, 'Custom_A', [{ name: 'A3', value: 'a3' }]),
        deletePropertySet(MODEL_ID, WALL, 'Custom_A'),
        setQuantity(MODEL_ID, WALL, 'Custom_Q', 'Q3', 3, QuantityType.Count),
        createQuantitySet(MODEL_ID, WALL, 'Custom_Q', [{ name: 'Q3', value: 3, quantityType: QuantityType.Count }]),
        setAttribute(MODEL_ID, WALL, 'Name', 'Renamed'),
      ], Array.from({ length: 7 }, () => null));
      assert.deepEqual(sent, []);
      assert.equal(changes(), 0);

      await finishLoading(full);
      assert.ok(setProperty(MODEL_ID, WALL, 'Custom_A', 'A3', 'a3'));
      assert.deepEqual(sent, ['Custom_A.A3']);
      assert.deepEqual(shown().properties, WITH_A3);
    });
  }

  it('gives one reason for data and geometry edits, and none for a model that has its sets', async () => {
    const { partial, full } = await parseLikeTheLoader();
    for (const [state, reason] of [['loading', 'properties-loading'], ['failed', 'properties-failed']] as const) {
      seed(partial, state);
      for (const check of [dataMutationPermission, mutationPermission]) assert.deepEqual(check(viewer(), MODEL_ID), { allowed: false, reason });
    }
    // The 3D part failed, the properties arrived: the sets are complete, so edits are safe.
    viewer().setIfcDataStore(MODEL_ID, full);
    assert.deepEqual(dataMutationPermission(viewer(), MODEL_ID), { allowed: true });
  });
});
