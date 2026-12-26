/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `bim.mutate.setProperty()` followed by `bim.properties()` / `bim.property()`
 * in the viewer must return the edit, not the parsed value — the CLI fixed
 * this in `query-overlay.ts`; the viewer adapter read `EntityNode` directly
 * until #5167's flow graph tabulated nulls for what it had just written.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { EntityNode } from '@ifc-lite/query';
import { createExportAdapter } from './export-adapter.js';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { createBimContext } from '@ifc-lite/sdk';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';
import { createMutateAdapter } from './mutate-adapter.js';
import { createQueryAdapter } from './query-adapter.js';

const MODEL_ID = 'read-back-model';

const FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('rb.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#21);
#50=IFCWALL('1wall00000000000000000',$,'W1',$,$,#41,$,$,.SOLIDWALL.);
#60=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_WallCommon',$,(#60));
#62=IFCRELDEFINESBYPROPERTIES('0rdbp00000000000000000',$,$,$,(#50),#61);
#70=IFCRELAGGREGATES('0kTvXnbbzCWw8lcMd1dR4o',$,$,$,#1,(#40));
#71=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cont00000000000000000',$,$,$,(#50),#40);
ENDSEC;
END-ISO-10303-21;
`;

async function seed(): Promise<void> {
  const bytes = new TextEncoder().encode(FIXTURE);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const model = { ...fixtureModel(MODEL_ID), ifcDataStore: dataStore } as unknown as FederatedModel;
  // Wired like the real viewer does it: the overlay needs the on-demand base
  // extractors to answer for unmutated entities.
  const view = new MutablePropertyView(dataStore.properties || null, MODEL_ID);
  configureMutationView(view, dataStore);
  useViewerStore.setState({
    ...fixtureModels(model),
    editEnabled: true,
    mutationViews: new Map([[MODEL_ID, view]]),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    mutationVersion: 0,
  });
}

const ref = { modelId: MODEL_ID, expressId: 50 };

describe('viewer bim.properties() reads back pending mutations', () => {
  beforeEach(seed);

  it('a set property, a changed property and a deleted property are all visible to the next read', () => {
    const bim = createBimContext({ backend: { mutate: createMutateAdapter(useViewerStore), query: createQueryAdapter(useViewerStore) } as never });
    assert.equal(bim.property(ref, 'Pset_WallCommon', 'IsExternal'), true, 'parsed value before any edit');
    assert.equal(bim.property(ref, 'Pset_WallCommon', 'FireRating'), null);

    bim.mutate.setProperty(ref, 'Pset_WallCommon', 'FireRating', 'REI60');
    assert.equal(bim.property(ref, 'Pset_WallCommon', 'FireRating'), 'REI60', 'the write is readable in the same session');
    assert.equal(bim.property(ref, 'Pset_WallCommon', 'IsExternal'), true, 'untouched siblings survive the merge');

    bim.mutate.setProperty(ref, 'Pset_WallCommon', 'IsExternal', false);
    assert.equal(bim.property(ref, 'Pset_WallCommon', 'IsExternal'), false);

    bim.mutate.deleteProperty(ref, 'Pset_WallCommon', 'FireRating');
    assert.equal(bim.property(ref, 'Pset_WallCommon', 'FireRating'), null);
    assert.deepEqual(bim.properties(ref).map((p) => p.name), ['Pset_WallCommon']);
  });
});


describe('typed SDK viewer writes (#6643)', () => {
  beforeEach(seed);
  it('exports and reparses an explicit whole-number IFC measure and undoes it through the canonical adapter', async () => {
    const mutate = createMutateAdapter(useViewerStore);
    mutate.setProperty(ref, 'Pset_WallCommon', 'ThermalTransmittance', 1, 'IfcThermalTransmittanceMeasure');
    const exported = createExportAdapter(useViewerStore).ifc([ref], { includeMutations: true });
    const bytes = typeof exported === 'string' ? new TextEncoder().encode(exported) : new Uint8Array(exported);
    const reopened = await new IfcParser().parseColumnar(bytes.slice().buffer, { disableWorkerScan: true });
    const id = reopened.entities.getExpressIdByGlobalId('1wall00000000000000000');
    const property = new EntityNode(reopened, id).properties().find(pset => pset.name === 'Pset_WallCommon')?.properties.find(prop => prop.name === 'ThermalTransmittance');
    assert.equal(property?.value, 1); assert.equal(property?.dataType, 'IFCTHERMALTRANSMITTANCEMEASURE');
    assert.equal(mutate.undo(MODEL_ID), true);
    assert.ok(!createQueryAdapter(useViewerStore).properties(ref).some(pset => pset.name === 'Pset_WallCommon' && pset.properties.some(property => property.name === 'ThermalTransmittance')));
  });
});


it('#9352 viewer query reads current raw sets on an occurrence and its type', async () => {
  await seed();
  const state = useViewerStore.getState(), store = state.models.get(MODEL_ID)!.ifcDataStore!;
  const view = state.mutationViews.get(MODEL_ID)!, editor = new StoreEditor(store, view);
  const type = editor.addEntity('IfcWallType', ['0000000000000000000001', null, '', null, null, [], null, null, null, '.STANDARD.']);
  editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, ['#50'], `#${type.expressId}`]);
  const property = editor.addEntity('IfcPropertySingleValue', ['FireRating', null, { typed: { type: 'IfcLabel', value: 'EI60' } }, null]);
  const set = editor.addEntity('IfcPropertySet', ['0000000000000000000003', null, 'Pset_RawAuthoring', null, [`#${property.expressId}`]]);
  editor.setPositionalAttribute(type.expressId, 5, [`#${set.expressId}`]);
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000004', null, null, null, ['#50'], `#${set.expressId}`]);
  const query = createQueryAdapter(useViewerStore);
  const rating = () => query.properties(ref).find(s => s.name === 'Pset_RawAuthoring')?.properties[0].value;
  assert.equal(rating(), 'EI60');
  editor.setPositionalAttribute(property.expressId, 2, { typed: { type: 'IfcLabel', value: 'EI90' } });
  assert.equal(rating(), 'EI90');
  const inherited = query.typeProperties(ref);
  assert.equal(inherited?.typeName, '');
  assert.equal(inherited?.properties[0].properties[0].value, 'EI90');
});

it('#14568 query and CSV/JSON export adapters read positional { literal } text (#12, $, "\'#12\'") on a file element verbatim', async () => {
  await seed();
  const state = useViewerStore.getState();
  const view = state.mutationViews.get(MODEL_ID)!;
  const query = createQueryAdapter(useViewerStore);
  const exporter = createExportAdapter(useViewerStore);

  for (const text of ['#12', '$', "'#12'"]) {
    view.setPositionalAttribute(50, 2, { literal: text });
    view.setPositionalAttribute(50, 3, { literal: text });
    view.setPositionalAttribute(50, 4, { literal: text });

    const entity = query.entityData(ref);
    assert.equal(entity?.name, text, `query.entityData Name (${text})`);
    assert.equal(entity?.description, text, `query.entityData Description (${text})`);
    assert.equal(entity?.objectType, text, `query.entityData ObjectType (${text})`);

    const [found] = query.entities({ types: ['IfcWall'] });
    assert.equal(found?.name, text, `query.entities Name (${text})`);
    assert.equal(found?.description, text, `query.entities Description (${text})`);
    assert.equal(found?.objectType, text, `query.entities ObjectType (${text})`);

    const jsonRows = exporter.json([ref], ['Name', 'Description', 'ObjectType']) as Record<string, unknown>[];
    assert.equal(jsonRows[0]?.Name, text, `export.json Name (${text})`);
    assert.equal(jsonRows[0]?.Description, text, `export.json Description (${text})`);
    assert.equal(jsonRows[0]?.ObjectType, text, `export.json ObjectType (${text})`);

    const csv = exporter.csv([ref], { columns: ['Name', 'Description', 'ObjectType'] });
    assert.equal(csv.split('\n')[1], `${text},${text},${text}`, `export.csv row (${text})`);
  }
});
