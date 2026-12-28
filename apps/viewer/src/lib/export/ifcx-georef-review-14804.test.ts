/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { parseIfcx } from '@ifc-lite/ifcx';
import { createElement } from 'react';
import { buildReviewGroups, ExportChangesReviewDialog } from '@/components/viewer/ExportChangesReviewDialog';
import { resolve } from '@/i18n/registry.js';
import { cleanup, render } from '@/test/render';
import { useViewerStore } from '@/store';
import { model, OTHER, parseStep, seed } from '@/test/agent-tools-fixture';
import { buildChangedArtifacts, withGeorefNotes } from './changed-artifacts.js';
import { defaultBuildArtifactsDeps, leftOutNote } from './changed-model-export.js';
import { collectChangedModels } from './model-changes.js';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial); });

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

it('#14804 a changed project unit still scales the wall quantity when IFCX omits georeferencing', async () => {
  const view = await open(`${active}
#60=IFCQUANTITYLENGTH('Length',$,$,2700.1,$);
#61=IFCELEMENTQUANTITY('0Qto000000000000000061',$,'Qto_WallBaseQuantities',$,$,(#60));
#62=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000062',$,$,$,(#50),#61);`);
  view.setPositionalAttribute(31, 2, '.CENTI.');
  const group = review();
  assert.equal(group.exportableCount, 1);
  assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');
  const { files, skipped } = await write();
  assert.deepEqual(skipped, []);
  assert.deepEqual(files.map(file => file.changeCount), [1]);
  assert.equal(files[0].georefLeftOut, group.georefLeftOut);
  const { content } = files[0];
  assert.ok(typeof content === 'string');
  assert.equal((await parseIfcx(new TextEncoder().encode(content).buffer)).georeferencing, undefined);
  const { data }: { data: { attributes?: Record<string, unknown> }[] } = JSON.parse(content);
  const key = 'bsi::ifc::v5a::Qto_WallBaseQuantities::Length';
  assert.deepEqual(data.flatMap(node => node.attributes?.[key] ?? []), [
    { type: 'IfcQuantityLength', value: 27.001, unit: 'm' },
  ]);

  view.setAttribute(50, 'Name', 'Kept wall');
  assert.equal(review().exportableCount, 2);
  assert.deepEqual((await write()).files.map(file => file.changeCount), [2]);
});

for (const edit of ['deleted conversion', 'new conversion'] as const) {
  it(`#14804 the writer refuses a raw ${edit} even without a panel change`, async () => {
    const view = await open(active);
    if (edit === 'deleted conversion') view.deleteEntity(36);
    else view.createEntity('IFCMAPCONVERSION', ['#20', '#35', 1, 2, 3, null, null, null]);

    const group = review();
    assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');
    assert.equal(group.exportableCount, 0);
    const alone = await write();
    assert.equal(alone.files.length, 0);
    assert.deepEqual(alone.skipped.map(item => item.deliberate), [true]);

    view.setAttribute(50, 'Name', 'Kept wall');
    const { files } = await write();
    assert.deepEqual(files.map(file => file.changeCount), [1]);
    const { content } = files[0];
    assert.ok(typeof content === 'string');
    assert.ok(content.includes('Kept wall'));
    assert.equal((await parseIfcx(new TextEncoder().encode(content).buffer)).georeferencing, undefined);
  });
}

it('#14804 a replacement conversion leaves the edited length unit and wall writable', async () => {
  const view = await open(active);
  view.deleteEntity(36);
  view.createEntity('IFCMAPCONVERSION', ['#20', '#35', 1, 2, 3, null, null, null]);
  view.setPositionalAttribute(31, 2, '.CENTI.');
  view.setAttribute(50, 'Name', 'Kept wall');
  assert.equal(review().exportableCount, 2);
  const { files } = await write();
  assert.deepEqual(files.map(file => file.changeCount), [2]);
});

it('#14804 editing the unit assignment alone still produces a file', async () => {
  const view = await open(`${active}
#38=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);`);
  view.setPositionalAttribute(30, 0, ['#38']);
  const group = review();
  assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');
  assert.equal(group.exportableCount, 1);
  assert.deepEqual((await write()).files.map(file => file.changeCount), [1]);
});

it('#14804 a change to UnitsInContext still counts once with or without a project rename', async () => {
  const view = await open(`${active}
#38=IFCUNITASSIGNMENT((#39));
#39=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`);
  view.setPositionalAttribute(1, 8, '#38');
  const group = review();
  assert.equal(group.georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');
  assert.equal(group.exportableCount, 1);
  assert.deepEqual((await write()).files.map(file => file.changeCount), [1]);
  view.setAttribute(1, 'Name', 'Renamed project');
  assert.equal(review().exportableCount, 1);
  const { files } = await write();
  assert.deepEqual(files.map(file => file.changeCount), [1]);
  const { content } = files[0];
  assert.ok(typeof content === 'string');
  assert.ok(content.includes('Renamed project'));
});

it('#14804 an unrelated unit does not invalidate the active georeference', async () => {
  const view = await open(`${active}
#38=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`);
  view.setPositionalAttribute(38, 2, '.CENTI.');
  view.setAttribute(50, 'Name', 'Kept wall');
  assert.equal(review().georefLeftOut, null);
  const { files } = await write();
  const { content } = files[0];
  assert.ok(typeof content === 'string');
  const { georeferencing } = await parseIfcx(new TextEncoder().encode(content).buffer);
  assert.equal(georeferencing?.IfcMapConversion.Eastings, 2600000);
});

it('#14804 omitted CRS metadata and an unused conversion both appear in review and the result', async () => {
  const view = await open(twoConversions);
  view.setPositionalAttribute(37, 2, 9);
  const state = useViewerStore.getState();
  assert.equal(state.setGeorefField('A', 'projectedCRS', 'description', 'Survey CRS'), null);
  assert.equal(state.setGeorefField('A', 'mapConversion', 'eastings', 2600005, 2600000), null);
  const group = review();
  assert.equal(group.exportableCount, 1);
  assert.equal(group.unitemizedCount, 1);
  render(createElement(ExportChangesReviewDialog, {
    open: true, onOpenChange: () => undefined, groups: [group], totalCount: 1, isExporting: false, onConfirm: () => undefined,
  }));
  const text = document.querySelector('[data-export-dialog-shell]')?.textContent;
  assert.ok(text);
  const { files, skipped } = await write();
  const result = leftOutNote(files, skipped);
  for (const key of ['exportDialog.ifcxGeoref.notCarried', 'exportDialog.ifcxGeoref.unusedRecords'] as const) {
    const note = resolve(key);
    assert.equal(text.split(note).length, 2, `review must show ${key} once`);
    assert.equal(result.split(note).length, 2, `result must show ${key} once`);
  }
  const { content } = files[0];
  assert.ok(typeof content === 'string');
  const { georeferencing } = await parseIfcx(new TextEncoder().encode(content).buffer);
  assert.equal(georeferencing?.IfcMapConversion.Eastings, 2600005);
});

it('#14804 a property cannot make an omitted IfcRigidOperation writable', async () => {
  const view = await open(`${projected}
#36=IFCRIGIDOPERATION(#20,#35,IFCLENGTHMEASURE(2600000.),IFCLENGTHMEASURE(1200000.),400.);`);
  view.setPositionalAttribute(36, 4, 450);
  view.setProperty(36, 'Survey', 'Status', 'Survey checked');
  assert.equal(review().exportableCount, 0);
  view.setAttribute(50, 'Name', 'Kept wall');
  const { files } = await write();
  assert.deepEqual(files.map(file => file.changeCount), [1]);
  const { content } = files[0];
  assert.ok(typeof content === 'string');
  assert.ok(content.includes('Kept wall'));
  assert.ok(!content.includes('Survey checked'));
});
