/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14504: the mounted Groups tab lists classification references and isolates one of them. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { setLocale } from '@/i18n';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { guid } from './anonymized-export/anonymized-export-fixture.test-support.js';
import { HierarchyPanel } from './HierarchyPanel.js';

for (const [key, value] of [['offsetHeight', 600], ['offsetWidth', 400], ['clientHeight', 600], ['clientWidth', 400]] as const) {
  Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value });
}

const originalState = useViewerStore.getState();
beforeEach(() => {
  setLocale('en');
  federationRegistry.clear();
  useViewerStore.setState(originalState, true);
});
afterEach(() => {
  cleanup();
  federationRegistry.clear();
  useViewerStore.setState(originalState, true);
});

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('${guid(10)}',$,'Wall A',$,$,$,$,$,$);
#11=IFCWALL('${guid(11)}',$,'Wall B',$,$,$,$,$,$);
#12=IFCWALL('${guid(12)}',$,'Wall C',$,$,$,$,$,$);
#13=IFCWALL('${guid(13)}',$,'Wall D',$,$,$,$,$,$);
#20=IFCGROUP('${guid(20)}',$,'Plain group',$,$);
#21=IFCRELASSIGNSTOGROUP('${guid(21)}',$,$,$,(#10,#13),$,#20);
#30=IFCCLASSIFICATION('CRB','2012',$,'eBKP-H',$,$,$);
#31=IFCCLASSIFICATIONREFERENCE($,'C2.1','Outer walls',#30,$,$);
#32=IFCCLASSIFICATIONREFERENCE($,'C2.2','Inner walls',#30,$,$);
#33=IFCRELASSOCIATESCLASSIFICATION('${guid(33)}',$,$,$,(#10,#11),#31);
#34=IFCRELASSOCIATESCLASSIFICATION('${guid(34)}',$,$,$,(#12),#32);
ENDSEC;
END-ISO-10303-21;`;

async function openGroupsTab() {
  // A second model gives the classified one a non-zero id offset.
  const other = fixtureModel('Other', { idOffset: federationRegistry.registerModel('Other', 50), entities: [{ expressId: 10, type: 'IfcWall' }] });
  const idOffset = federationRegistry.registerModel('Classified', 40);
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
  const model = { ...fixtureModel('Classified', { idOffset }), maxExpressId: 40, ifcDataStore };
  useViewerStore.setState({ ...fixtureModels(other, model), hierarchyMode: 'groups' });
  await settle();
  const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
  await settle();
  const rows = () => [...container.querySelectorAll('[role="treeitem"]')].map(row => row.textContent ?? '');
  const press = async (label: string) => {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    assert.ok(button, `${label} in ${rows().join(' | ')}`);
    click(button);
    await settle();
  };
  const showClassifications = async () => {
    const chip = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Classifications');
    assert.ok(chip, 'the Classifications chip');
    click(chip);
    await settle();
  };
  assert.ok(rows().some(row => row.includes('Plain group')));
  return { container, idOffset, rows, press, showClassifications };
}

it('#14504 isolates one reference and its classification from the Groups tab', async () => {
  const { container, idOffset, rows, press, showClassifications } = await openGroupsTab();
  await showClassifications();
  assert.ok(!rows().some(row => row.includes('Plain group')), 'the chip leaves IfcGroup rows out');

  await press('Expand eBKP-H');
  assert.equal(container.querySelector('button[aria-label="Filter C2.1"]'), null, 'no group filter for a classification');
  await press('Isolate C2.1');
  assert.deepEqual(useViewerStore.getState().isolatedEntities, new Set([idOffset + 10, idOffset + 11]));
  await press('Isolate eBKP-H');
  assert.deepEqual(useViewerStore.getState().isolatedEntities, new Set([idOffset + 10, idOffset + 11, idOffset + 12]));
});

it('#14504 opens the reference of an element selected outside the tree, and leaves the IfcGroup rows as they are', async () => {
  const { idOffset, rows, showClassifications } = await openGroupsTab();
  const select = async (expressId: number) => {
    act(() => useViewerStore.getState().setSelectedEntityId(idOffset + expressId));
    await settle();
  };
  const before = rows();
  await select(13); // only in the IfcGroup
  assert.deepEqual(rows(), before, 'the IfcGroup stays closed');

  await showClassifications();
  assert.ok(!rows().some(row => row.includes('C2.2') || row.includes('Wall C')), 'closed at first');
  await select(12);
  assert.ok(rows().some(row => row.includes('Wall C')), rows().join(' | '));
  assert.ok(!rows().some(row => row.includes('Wall A')), 'the other reference stays closed');
});
