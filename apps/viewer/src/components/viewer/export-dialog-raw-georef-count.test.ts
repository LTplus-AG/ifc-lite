/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { OTHER, parseStep } from '@/test/agent-tools-fixture';
import { countExportModifications, type CountExportModificationsParams } from './export-dialog-runner.js';

async function fixture(schema: string, conversion = 'IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,1.,0.,0.001)') {
  const source = OTHER.replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`).replace('#40=', `#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);
#36=${conversion};
#40=`);
  const store = await parseStep(new TextEncoder().encode(source));
  const view = new MutablePropertyView(store.properties, 'A');
  const params: CountExportModificationsParams = {
    selectedModelId: 'A', selectedDataStore: store, getMutationView: () => view,
    schema: 'IFC5', exportScope: 'single', changesOnly: false, models: new Map(),
    scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null,
    georefMutations: new Map(), mutationVersion: 0,
  };
  const counts = () => [false, true].map(changesOnly => countExportModifications({ ...params, changesOnly }));
  return { params, view, counts };
}

// #14804: IFCX has a georeferencing node, not a copy of the STEP conversion record.
for (const schema of ['IFC4', 'IFC5', 'IFC5_DEV']) {
  it(`excludes raw Eastings from full and changes-only IFCX counts for ${schema} STEP (#14804)`, async () => {
    const { view, counts } = await fixture(schema);
    view.setAttribute(36, 'Eastings', '2600500');
    assert.equal(view.getModifiedEntityCount(), 1, 'the edit is still pending in the session');
    assert.deepEqual(counts(), [0, 0]);
  });

  it(`counts dedicated georeferencing edits for ${schema} STEP in both IFCX modes (#14804)`, async () => {
    const { params, counts } = await fixture(schema);
    params.georefMutations.set('A', { mapConversion: { eastings: 2600500 } });
    assert.deepEqual(counts(), [1, 1]);
  });
}

it('excludes raw IfcMapConversionScaled Eastings from both IFCX counts (#14804)', async () => {
  const { params, view, counts } = await fixture('IFC4X3_ADD2',
    'IFCMAPCONVERSIONSCALED(#20,#35,2600000.,1200000.,400.,1.,0.,0.001,1.,1.,1.)');
  view.setAttribute(36, 'Eastings', '2600500');
  assert.equal(countExportModifications({ ...params, schema: 'IFC4X3' }), 1);
  assert.deepEqual(counts(), [0, 0]);
});

it('counts the wall once beside a raw conversion edit and keeps both for STEP (#14804)', async () => {
  const { params, view, counts } = await fixture('IFC4');
  view.setPositionalAttribute(36, 2, 2600500);
  view.setAttribute(50, 'Name', 'Updated wall');
  view.setAttribute(50, 'Description', 'Two edits on one wall');
  assert.equal(countExportModifications({ ...params, schema: 'IFC4' }), 2);
  assert.deepEqual(counts(), [1, 1]);
});
