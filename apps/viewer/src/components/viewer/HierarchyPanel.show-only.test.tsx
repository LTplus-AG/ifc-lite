/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The funnel on a storey row shows that storey, or only its walls, in the 3D view at once. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { registerLocale, setLocale } from '@/i18n';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { computeVisibilityIsolation } from '@/lib/visibility/effective-empty.js';
import { useViewerStore } from '@/store';
import { cleanup, click, press, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { guid } from './anonymized-export/anonymized-export-fixture.test-support.js';
import { HierarchyPanel } from './HierarchyPanel.js';

for (const [key, value] of [['offsetHeight', 600], ['offsetWidth', 400], ['clientHeight', 600], ['clientWidth', 400]] as const) {
  Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value });
}

const original = useViewerStore.getState();
const reset = () => { federationRegistry.clear(); useViewerStore.setState(original, true); };
beforeEach(() => { setLocale('en'); reset(); });
afterEach(() => { cleanup(); setLocale('en'); reset(); });

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('${guid(2)}',$,'House',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('${guid(3)}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCBUILDINGSTOREY('${guid(4)}',$,'Upper',$,$,$,$,$,.ELEMENT.,3.);
#10=IFCWALL('${guid(10)}',$,'Wall A',$,$,$,$,$,$);
#11=IFCWALLSTANDARDCASE('${guid(11)}',$,'Wall B',$,$,$,$,$,$);
#12=IFCDOOR('${guid(12)}',$,'Door',$,$,$,$,$,$,$,$,$,$);
#13=IFCWALL('${guid(13)}',$,'Wall C',$,$,$,$,$,$);
#20=IFCRELAGGREGATES('${guid(20)}',$,$,$,#1,(#2));
#21=IFCRELAGGREGATES('${guid(21)}',$,$,$,#2,(#3,#4));
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(22)}',$,$,$,(#10,#11,#12),#3);
#23=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(23)}',$,$,$,(#13),#4);
ENDSEC;
END-ISO-10303-21;`;

async function openTree(file = IFC) {
  const idOffset = federationRegistry.registerModel('House', 23);
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer as ArrayBuffer);
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('House', { idOffset }), maxExpressId: 23, ifcDataStore }), hierarchyMode: 'spatial' });
  await settle();
  const ui = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
  for (const name of ['Project', 'House']) {
    const expand = ui.querySelector(`button[aria-expanded="false"][aria-label*="${name}"]`);
    if (expand) { click(expand); await settle(); }
  }
  return ui;
}

/** Opens the storey's funnel by keyboard, as a user without a mouse would. */
async function openFunnel(ui: HTMLElement, label: string): Promise<HTMLElement[]> {
  const funnel = ui.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
  assert.ok(funnel, label);
  press(funnel, 'Enter');
  await settle();
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

const ids = (...local: number[]) => new Set(local.map((id) => federationRegistry.toGlobalId('House', id)));
const visible = () => computeVisibilityIsolation(useViewerStore.getState());

it('shows only the walls of a storey in one choice, whatever wall class they have', async () => {
  const ui = await openTree();
  useViewerStore.getState().setIsolatedEntities(ids(12));
  const items = await openFunnel(ui, 'Show only parts of Ground');
  assert.deepEqual(items.map((item) => item.textContent), ['Whole storey', 'Walls2', 'Doors1']);
  click(items[1]);
  await settle();
  assert.deepEqual(visible(), ids(10, 11));
  assert.equal(useViewerStore.getState().classFilter?.label, 'Walls');

  useViewerStore.getState().clearStoreySelection();
  assert.deepEqual(visible(), ids(10, 11, 13), 'without the storey, all walls of the model');
});

it('shows rooms, which are switched off at first, and finds a class without a plain name on every storey', async () => {
  const ui = await openTree(IFC
    .replace('#20=', `#14=IFCSPACE('${guid(14)}',$,'Room',$,$,$,$,$,$,$,$);\n#15=IFCPIPESEGMENT('${guid(15)}',$,'Pipe A',$,$,$,$,$,$);\n#16=IFCPIPESEGMENT('${guid(16)}',$,'Pipe B',$,$,$,$,$,$);\n#20=`)
    .replace('(#10,#11,#12)', '(#10,#11,#12,#14,#15)').replace('(#13),#4', '(#13,#16),#4'));
  assert.equal(useViewerStore.getState().typeVisibility.spaces, false);
  click((await openFunnel(ui, 'Show only parts of Ground')).find((item) => item.textContent?.startsWith('Spaces'))!);
  await settle();
  assert.deepEqual(visible(), ids(14));
  assert.equal(useViewerStore.getState().typeVisibility.spaces, true);

  click((await openFunnel(ui, 'Show only parts of Ground')).find((item) => item.textContent?.startsWith('IfcPipeSegment'))!);
  await settle();
  assert.deepEqual(visible(), ids(15));
  useViewerStore.getState().clearStoreySelection();
  assert.deepEqual(visible(), ids(15, 16), 'without the storey, all pipes of the model');
});

it('goes back to the whole storey, and choosing the same class twice keeps it', async () => {
  const ui = await openTree();
  for (let i = 0; i < 2; i += 1) { click((await openFunnel(ui, 'Show only parts of Ground'))[1]); await settle(); }
  assert.deepEqual(visible(), ids(10, 11));
  click((await openFunnel(ui, 'Show only parts of Ground'))[0]);
  await settle();
  assert.deepEqual(visible(), ids(10, 11, 12));
});

it('says it in German', async () => {
  registerLocale('de', (await import('@/i18n/locales/de')).default);
  setLocale('de');
  const ui = await openTree();
  const items = await openFunnel(ui, 'Nur Teile von Ground anzeigen');
  assert.deepEqual(items.map((item) => item.textContent), ['Ganzes Geschoss', 'Wände2', 'Türen1']);
});

it('with one storey in Solo, a click on another storey shows that one; otherwise a click only selects', async () => {
  const ui = await openTree();
  const row = (name: string) => [...ui.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.textContent?.includes(name))!;
  click(row('Upper'));
  await settle();
  assert.equal(useViewerStore.getState().selectedStoreys.size, 0, 'without Solo nothing is filtered');

  click((await openFunnel(ui, 'Show only parts of Ground'))[0]);
  await settle();
  click(row('Upper'));
  await settle();
  assert.deepEqual(useViewerStore.getState().selectedStoreys, ids(4));
  assert.equal(useViewerStore.getState().levelDisplayMode, 'solo');

  useViewerStore.setState({ selectedStoreys: ids(3, 4) });
  click(row('Ground'));
  await settle();
  assert.deepEqual(useViewerStore.getState().selectedStoreys, ids(3, 4), 'a set of storeys stays');
});
