/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, it } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, EMPTY_SOURCE_BYTES } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { ModelMetadataPanel } from './ModelMetadataPanel';

afterEach(cleanup);

async function show(records: string | Uint8Array, schema = 'IFC4', edit?: (view: MutablePropertyView) => void, missing = false) {
  const bytes = typeof records === 'string' ? new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
${records}
ENDSEC;
END-ISO-10303-21;`) : new Uint8Array(records);
  const parsed = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const store = missing ? { ...parsed, source: EMPTY_SOURCE_BYTES } : parsed;
  const model = { ...fixtureModel('classified.ifc'), ifcDataStore: store, loadedAt: 0, fileSize: bytes.length };
  const view = new MutablePropertyView(store.properties, model.id);
  view.setExpressIdWatermark(100);
  edit?.(view);
  useViewerStore.setState({
    ...fixtureModels(model), ifcDataStore: store, storeEditors: new Map(),
    mutationViews: edit ? new Map([[model.id, view]]) : new Map(), mutationVersion: view.getMutationRevision(),
  });
  const root = render(<ModelMetadataPanel model={model} />);
  await settle();
  return root;
}

it('#15946 exposes the SketchUp sample classification directly in Project Information', async () => {
  const bytes = await readFile(new URL('../../../../public/samples/building-architecture.ifc', import.meta.url));
  const root = await show(bytes);
  const summary = [...root.querySelectorAll('summary')].find(row => row.textContent === 'CCI Construction');
  assert.ok(summary);
  click(summary);
  const details = summary.closest('details');
  assert.ok(details?.open);
  assert.match(details.textContent ?? '', /SourceMolio/);
  assert.match(details.textContent ?? '', /Edition1\.0/);
  assert.match(details.textContent ?? '', /EditionDate2023-01-23/);
  assert.match(details.textContent ?? '', /Locationhttps:\/\/identifier\.buildingsmart\.org\/uri\/molio\/cciconstruction\/1\.0/);
});

const records = `#10=IFCCLASSIFICATION('CSI','2022','2022-01-31','DONIG','First edition','https://example.org/terms',('A','B'));
#11=IFCCLASSIFICATION('DIN','2024',$,'DONIG',$,$,$);
#12=IFCCLASSIFICATION($,$,$,'Material',$,$,$);`;

it('#15946 project information discloses each edition independently, with no empty controls', async () => {
  const root = await show(records);
  const rows = [...root.querySelectorAll('details')].filter(row => row.querySelector('summary')?.textContent === 'DONIG');
  assert.equal(rows.length, 2);
  assert.ok(!rows[0].open && !rows[1].open);
  click(rows[0].querySelector('summary')!);
  assert.ok(rows[0].open && !rows[1].open);
  for (const pair of ['SourceCSI', 'Edition2022', 'EditionDate2022-01-31', 'DescriptionFirst edition', 'Locationhttps://example.org/terms', 'ReferenceTokensA, B']) {
    assert.ok(rows[0].textContent?.includes(pair), pair);
  }
  assert.ok(!rows[1].textContent?.includes('EditionDate'));
  assert.ok(rows[1].textContent?.includes('SourceDIN'));
  assert.ok(root.textContent?.includes('Material'));
  assert.ok(![...root.querySelectorAll('summary')].some(s => s.textContent === 'Material'));
  click(rows[0].querySelector('summary')!);
  assert.ok(!rows[0].open);
});

it('#15946 displays the effective records and the IFC4X3 Specification name', async () => {
  const root = await show(records, 'IFC4X3_ADD2', view => {
    view.setAttribute(10, 'Source', 'Updated');
    view.deleteEntity(11);
    view.createEntity('IfcClassification', ['Local', null, null, 'New system']);
  });
  const rows = [...root.querySelectorAll('details')].map(row => row.textContent).join(' ');
  assert.match(rows, /SourceUpdated/);
  assert.match(rows, /Specificationhttps:/);
  assert.match(rows, /New systemSourceLocal/);
  assert.doesNotMatch(rows, /SourceDIN|SourceCSI/);
});

it('#15946 reads the IFC2X3 calendar date referenced by EditionDate', async () => {
  const root = await show("#10=IFCCLASSIFICATION('DIN','2018',#11,'DIN 276');\n#11=IFCCALENDARDATE(3,8,2018);", 'IFC2X3');
  assert.match(root.textContent ?? '', /EditionDate2018-08-03/);
});

it('#15946 follows edited IFC2X3 calendar references and named date components', async () => {
  const root = await show(`#10=IFCCLASSIFICATION('DIN','2018',#11,'DIN 276');
#11=IFCCALENDARDATE(3,8,2018);
#12=IFCCALENDARDATE(1,9,2020);
#13=IFCCLASSIFICATION('CSI','2020',#12,'CSI');`, 'IFC2X3', view => {
    view.setAttribute(10, 'EditionDate', '#12');
    view.setAttribute(12, 'YearComponent', '2024');
  });
  for (const name of ['DIN 276', 'CSI']) {
    const summary = [...root.querySelectorAll('summary')].find(row => row.textContent === name);
    assert.ok(summary);
    assert.match(summary.closest('details')?.textContent ?? '', /EditionDate2024-09-01/);
  }
});

it('#15946 authored attributes remain readable alongside unavailable source bytes', async () => {
  const root = await show(records, 'IFC4', view => {
    view.createEntity('IfcClassification', ['Local', null, null, 'New system']);
  }, true);
  assert.match(root.textContent ?? '', /Classification systems present, but unavailable/);
  assert.match(root.textContent ?? '', /New systemSourceLocal/);
  assert.doesNotMatch(root.textContent ?? '', /SourceCSI|SourceDIN/);
});
