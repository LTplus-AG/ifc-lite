/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { parseIfcx } from '@ifc-lite/ifcx';
import { buildReviewGroups } from '@/components/viewer/ExportChangesReviewDialog';
import { useViewerStore } from '@/store';
import { model, OTHER, parseStep, seed } from '@/test/agent-tools-fixture';
import { buildChangedArtifacts, withGeorefNotes } from './changed-artifacts.js';
import { defaultBuildArtifactsDeps } from './changed-model-export.js';
import { collectChangedModels } from './model-changes.js';

const initial = useViewerStore.getState();
afterEach(() => { useViewerStore.setState(initial); });

const projected = "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);";
const active = `${projected}
#36=IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,1.,0.,0.001);`;
const twoConversions = `${active}
#37=IFCMAPCONVERSION(#20,#35,5.,6.,7.,1.,0.,0.001);`;

async function open(records: string) {
  const source = OTHER.replace('IFC4', 'IFC5').replace('#40=', `${records}\n#40=`);
  const store = await parseStep(new TextEncoder().encode(source));
  seed([model('A', store, { schemaVersion: 'IFC5' })]);
  const view = useViewerStore.getState().mutationViews.get('A');
  assert.ok(view);
  return view;
}

function review() {
  const state = useViewerStore.getState();
  const changed = withGeorefNotes(collectChangedModels(state), state);
  const groups = buildReviewGroups(state.mutationViews, changed);
  assert.equal(groups.length, 1);
  return groups[0];
}

const write = () => buildChangedArtifacts(useViewerStore.getState(), defaultBuildArtifactsDeps);

for (const edit of ['wall', 'panel'] as const) {
  it(`#14804 a raw edit on the unused conversion leaves the active one in IFCX beside a ${edit} edit`, async () => {
    const view = await open(twoConversions);
    view.setPositionalAttribute(37, 2, 9);
    if (edit === 'wall') view.setAttribute(50, 'Name', 'Edited wall');
    else assert.equal(useViewerStore.getState().setGeorefField('A', 'mapConversion', 'eastings', 2600005, 2600000), null);

    const group = review();
    assert.equal(group.exportableCount, 1);
    assert.equal(group.unitemizedCount, edit === 'panel' ? 1 : 0);
    assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.unusedRecords');

    const { files, skipped } = await write();
    assert.deepEqual(skipped, []);
    assert.deepEqual(files.map(file => file.changeCount), [1]);
    assert.equal(files[0].georefLeftOut, group.georefLeftOut);
    const { content } = files[0];
    assert.ok(typeof content === 'string');
    const { georeferencing } = await parseIfcx(new TextEncoder().encode(content).buffer);
    assert.equal(georeferencing?.IfcProjectedCRS.Name, 'EPSG:2056');
    assert.equal(georeferencing?.IfcMapConversion.Eastings, edit === 'panel' ? 2600005 : 2600000);
  });
}

for (const { name, records, id, slot, value } of [
  { name: 'IfcRigidOperation.Height', records: `${projected}
#36=IFCRIGIDOPERATION(#20,#35,IFCLENGTHMEASURE(2600000.),IFCLENGTHMEASURE(1200000.),400.);`,
    id: 36, slot: 4, value: 450 },
  { name: 'IfcGeographicCRS.Name', records: `#35=IFCGEOGRAPHICCRS('EPSG:4326',$,$,$,$,$);
#36=IFCRIGIDOPERATION(#20,#35,IFCPLANEANGLEMEASURE(8.5),IFCPLANEANGLEMEASURE(47.3),400.);`,
    id: 35, slot: 0, value: 'EPSG:4258' },
  { name: 'IfcWellKnownText', records: `${active}
#37=IFCWELLKNOWNTEXT('PROJCRS[LV95]',#35);`, id: 37, slot: 0, value: 'PROJCRS[LV03]' },
]) {
  it(`#14804 a raw ${name} edit cannot supply a writable IFCX change`, async () => {
    const view = await open(records);
    view.setPositionalAttribute(id, slot, value);
    const group = review();
    assert.equal(group.exportableCount, 0);
    assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');
    const { files, skipped } = await write();
    assert.equal(files.length, 0);
    assert.deepEqual(skipped.map(skip => skip.deliberate), [true]);
  });
}

it('#14804 an unused conversion does not hide a refusal for the active conversion', async () => {
  const view = await open(twoConversions);
  view.setPositionalAttribute(36, 2, 2600010);
  view.setPositionalAttribute(37, 2, 9);
  view.setAttribute(50, 'Name', 'Edited wall');
  const group = review();
  assert.equal(group.exportableCount, 1);
  assert.equal(group.unitemizedCount, 0);
  assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');
  const { files } = await write();
  assert.deepEqual(files.map(file => file.changeCount), [1]);
  const { content } = files[0];
  assert.ok(typeof content === 'string');
  const { georeferencing } = await parseIfcx(new TextEncoder().encode(content).buffer);
  assert.equal(georeferencing, undefined);
});

it('#14804 the panel refusal still explains why the file cannot carry the new CRS', async () => {
  const view = await open(twoConversions);
  view.setPositionalAttribute(37, 2, 9);
  assert.equal(useViewerStore.getState().setGeorefField('A', 'projectedCRS', 'name', 'LV95'), null);
  const group = review();
  assert.equal(group.exportableCount, 0);
  assert.equal(group.unitemizedCount, 0);
  assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.epsgCode');
});
