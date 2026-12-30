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
import { toGlobalIdFromModels } from '@/store/globalId.js';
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
  const other = fixtureModel('Other', { idOffset: federationRegistry.registerModel('Other', 50), entities: [{ expressId: 10, type: 'IfcWall', name: 'Other wall' }] });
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
  return { container, rows, press, showClassifications };
}

it('#14504 isolates one reference and its classification from the Groups tab', async () => {
  const { container, rows, press, showClassifications } = await openGroupsTab();
  const global = (id: number) => toGlobalIdFromModels(useViewerStore.getState().models, 'Classified', id);
  await showClassifications();
  assert.ok(!rows().some(row => row.includes('Plain group')), 'the chip leaves IfcGroup rows out');

  await press('Expand eBKP-H');
  assert.equal(container.querySelector('button[aria-label="Filter C2.1"]'), null, 'no group filter for a classification');
  await press('Isolate C2.1');
  assert.deepEqual(useViewerStore.getState().isolatedEntities, new Set([global(10), global(11)]));
  await press('Isolate eBKP-H');
  assert.deepEqual(useViewerStore.getState().isolatedEntities, new Set([global(10), global(11), global(12), global(13),
    toGlobalIdFromModels(useViewerStore.getState().models, 'Other', 10)]));
});

it('#14504 opens the reference of an element selected outside the tree, and leaves the IfcGroup rows as they are', async () => {
  const { container, rows, showClassifications } = await openGroupsTab();
  const select = async (expressId: number) => {
    act(() => useViewerStore.getState().setSelectedEntityId(toGlobalIdFromModels(useViewerStore.getState().models, 'Classified', expressId)));
    await settle();
  };
  await select(13); // in the IfcGroup and now also Unclassified (#15849)
  assert.ok(container.querySelector('button[aria-label="Expand Plain group"]'), 'the IfcGroup stays closed');
  assert.ok(rows().some(row => row.includes('Wall D')), 'reveals an uncoded occurrence');

  await showClassifications();
  assert.ok(!rows().some(row => row.includes('Wall C')), 'closed at first');
  await select(12);
  assert.ok(rows().some(row => row.includes('Wall C')), rows().join(' | '));
  assert.ok(!rows().some(row => row.includes('Wall A')), 'the other reference stays closed');
});

// #15849: both files use the same local ids. Only B declares Other system.
// In B the same code and label also occur under a different parent.
async function classifiedModel(id: 'A' | 'B') {
  const data = IFC.replace("#31=IFCCLASSIFICATIONREFERENCE($,'C2.1','Outer walls',#30",
    "#31=IFCCLASSIFICATIONREFERENCE($,'C2.1','Outer walls',#35")
    .replace("'CRB','2012',$,'eBKP-H'", id === 'A' ? "'CRB','2012',$,'eBKP-H'" : "'CRB2','2020',$,' ebkp-h '")
    .replace('ENDSEC;\nEND-ISO', `
#35=IFCCLASSIFICATIONREFERENCE($,'C','Construction',#30,$,$);
#36=IFCRELASSOCIATESCLASSIFICATION('${guid(36)}',$,$,$,(#10),#31);
#37=IFCRELASSOCIATESCLASSIFICATION('${guid(37)}',$,$,$,(#10),#35);
${id === 'A' ? `
#14=IFCWALL('${guid(14)}',$,'Broken link',$,$,$,$,$,$);
#38=IFCCLASSIFICATIONREFERENCE($,'X','Unknown',#999,$,$);
#39=IFCRELASSOCIATESCLASSIFICATION('${guid(39)}',$,$,$,(#14),#38);` : `
#40=IFCCLASSIFICATION('Source',$,$,'Other system',$,$,$);
#41=IFCCLASSIFICATIONREFERENCE($,'D','Doors',#40,$,$);
#42=IFCRELASSOCIATESCLASSIFICATION('${guid(42)}',$,$,$,(#13),#41);
#43=IFCCLASSIFICATIONREFERENCE($,'P','Partitions',#30,$,$);
#44=IFCCLASSIFICATIONREFERENCE($,'C2.1','Outer walls',#43,$,$);
#45=IFCRELASSOCIATESCLASSIFICATION('${guid(45)}',$,$,$,(#12),#44);`}
ENDSEC;
END-ISO`);
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(data).buffer, { disableWorkerScan: true });
  const idOffset = federationRegistry.registerModel(id, 100);
  return { ...fixtureModel(id, { idOffset }), maxExpressId: 100, ifcDataStore };
}

async function openClassificationMode(federated: boolean) {
  const a = await classifiedModel('A');
  const seed = federated ? fixtureModels(a, await classifiedModel('B')) : fixtureModels(a);
  useViewerStore.setState({ ...seed, hierarchyMode: 'groups' });
  const ui = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
  await settle();
  const trigger = ui.querySelector('button[aria-label="Tree grouping mode: Groups"]');
  assert.ok(trigger);
  act(() => { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
  await settle();
  const item = [...document.querySelectorAll('[role="menuitemradio"]')].find(el => el.textContent?.trim() === 'Classifications');
  assert.ok(item, 'Classifications is a direct choice in the dropdown');
  click(item);
  await settle();
  assert.ok(ui.querySelector('button[aria-label="Tree grouping mode: Classifications"]'));
  assert.ok(!ui.textContent?.includes('Plain group'));

  const button = (label: string, index = 0) => {
    const target = ui.querySelectorAll(`button[aria-label="${label}"]`).item(index);
    assert.ok(target, `${label} [${index}] in ${ui.textContent}`);
    return target;
  };
  const press = async (label: string) => { click(button(label)); await settle(); };
  const ids = (model: string, ...local: number[]) => local.map(id => toGlobalIdFromModels(seed.models, model, id));
  const check = async (name: string, expected: number[], index = 0) => {
    const row = button(`Isolate ${name}`, index).closest('[role="treeitem"]');
    assert.ok(row);
    assert.equal(row.querySelector('[data-hierarchy-count-badge]')?.textContent, String(expected.length), name);
    click(row);
    await settle();
    assert.deepEqual(useViewerStore.getState().selectedEntityIds, new Set(expected), `select ${name}`);
    click(button(`Isolate ${name}`, index));
    await settle();
    assert.deepEqual(useViewerStore.getState().isolatedEntities, new Set(expected), `isolate ${name}`);
    act(() => useViewerStore.getState().clearIsolation());
    click(button(`Hide ${name}`, index));
    await settle();
    assert.deepEqual(useViewerStore.getState().hiddenEntities, new Set(expected), `hide ${name}`);
    await press(`Show ${name}`);
    assert.equal(useViewerStore.getState().hiddenEntities.size, 0);
  };
  return { ui, press, ids, check };
}

it('#15849 counts each directly coded descendant once and separates missing and broken assignments', async () => {
  const { press, check, ids } = await openClassificationMode(false);
  await check('eBKP-H', ids('A', 10, 11, 12, 13));
  await check('Classification unavailable', ids('A', 14));
  await press('Expand eBKP-H');
  await check('Unclassified', ids('A', 13));
  await check('C', ids('A', 10, 11));
  await press('Expand C');
  await check('C2.1', ids('A', 10, 11));
});

it('#15849 merges only equal paths, includes other files in Unclassified and recomputes after unload', async () => {
  const { ui, press, ids, check } = await openClassificationMode(true);
  const root = 'eBKP-H (2 editions)';
  const a = ids('A', 10, 11, 12, 13);
  const b = ids('B', 10, 11, 12, 13);
  assert.equal(ui.querySelectorAll('button[aria-label="Expand eBKP-H (2 editions)"]').length, 1);
  assert.match(ui.textContent ?? '', /CRB · 2012; CRB2 · 2020/);
  await check(root, [...a, ...b]);
  await press(`Expand ${root}`);
  await check('Unclassified', [...ids('A', 13), ...ids('B', 13)]);
  const common = [...ids('A', 10, 11), ...ids('B', 10, 11)];
  await check('C', common);
  await press('Expand C');
  await press('Expand P');
  await check('C2.1', common);
  await check('C2.1', ids('B', 12), 1);
  await press(`Collapse ${root}`);
  await press('Expand Other system');
  await check('Unclassified', [...a, ...ids('B', 10, 11, 12)]);
  await check('D', ids('B', 13));

  act(() => useViewerStore.getState().removeModel('B'));
  await settle();
  assert.doesNotMatch(ui.textContent ?? '', /Other system|2020/);
  await check('eBKP-H', a);
  await press('Expand eBKP-H');
  await check('Unclassified', ids('A', 13));
  await check('C', ids('A', 10, 11));
});
