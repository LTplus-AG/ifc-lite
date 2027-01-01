/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for HierarchyPanel's extracted empty/split/group
 * layouts and row visibility actions (#13380).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { setLocale } from '@/i18n';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { computeVisibilityIsolation } from '@/lib/visibility/effective-empty.js';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { guid } from './anonymized-export/anonymized-export-fixture.test-support.js';
import { HierarchyPanel } from './HierarchyPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 600 });
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 400 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 });

const originalState = useViewerStore.getState();

beforeEach(() => {
  setLocale('en');
  useViewerStore.setState(originalState, true);
});

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

// The site has a direct member and two occupied branches.
const campus = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('campus.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('${guid(2)}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('${guid(3)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid(4)}',$,'Level',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBRIDGE('${guid(5)}',$,'Bridge',$,$,$,$,$,$,$);
#6=IFCBRIDGEPART('${guid(6)}',$,'Pier',$,$,$,$,$,$,$,$);
#7=IFCBUILDING('${guid(7)}',$,'Vacant',$,$,$,$,$,.ELEMENT.,$,$,$);
#10=IFCWALL('${guid(10)}',$,'Fence',$,$,$,$,$,$);
#11=IFCWALL('${guid(11)}',$,'Facade',$,$,$,$,$,$);
#12=IFCWALL('${guid(12)}',$,'Support',$,$,$,$,$,$);
#20=IFCRELAGGREGATES('${guid(20)}',$,$,$,#1,(#2));
#21=IFCRELAGGREGATES('${guid(21)}',$,$,$,#2,(#3,#5,#7));
#22=IFCRELAGGREGATES('${guid(22)}',$,$,$,#3,(#4));
#23=IFCRELAGGREGATES('${guid(23)}',$,$,$,#5,(#6));
#24=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(24)}',$,$,$,(#10),#2);
#25=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(25)}',$,$,$,(#11),#4);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(26)}',$,$,$,(#12),#6);
ENDSEC;
END-ISO-10303-21;`;

for (const federated of [false, true]) {
  it(`#14240 spatial eyes target only their subtree (${federated ? 'federated' : 'single model'})`, async (t) => {
    federationRegistry.clear();
    t.after(() => federationRegistry.clear());
    const other = federated ? [fixtureModel('Other', {
      idOffset: federationRegistry.registerModel('Other', 12),
      entities: [10, 11, 12].map(expressId => ({ expressId, type: 'IfcWall' })),
    })] : [];
    const idOffset = federationRegistry.registerModel('Campus', 26);
    const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(campus).buffer);
    const model = { ...fixtureModel('Campus', { idOffset }), maxExpressId: 26, ifcDataStore };
    useViewerStore.setState({ ...fixtureModels(model, ...other), hierarchyMode: 'spatial' });
    await settle();
    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
    const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const press = async (label: string) => {
      const target = button(label);
      assert.ok(target, label);
      click(target);
      await settle();
    };
    const header = container.querySelector<HTMLElement>('[data-node-id="model-Campus"]');
    if (header?.getAttribute('aria-expanded') === 'false') {
      click(header);
      await settle();
    }
    for (const name of ['Project', 'Site', 'Bridge']) {
      if (button(`Expand ${name}`)) await press(`Expand ${name}`);
    }
    for (const name of ['Project', 'Vacant']) {
      assert.ok([...container.querySelectorAll('[role="treeitem"]')].some(row => row.textContent?.includes(name)), name);
      assert.ok(button(`Hide ${name}`) === null, `${name} has no Hide eye`);
      assert.ok(button(`Show ${name}`) === null, `${name} has no Show eye`);
    }
    for (const [name, ids] of [['Site', [10, 11, 12]], ['Building', [11]], ['Bridge', [12]], ['Pier', [12]]] as const) {
      await press(`Hide ${name}`);
      const expected = new Set(ids.map(id => federationRegistry.toGlobalId('Campus', id)));
      assert.deepEqual(useViewerStore.getState().hiddenEntities, expected, name);
      await press(`Show ${name}`);
      assert.equal(useViewerStore.getState().hiddenEntities.size, 0, name);
    }
  });
}

// Same names and local ids, different relative datums. The upper levels
// share one half-metre bucket but must still be individually addressable.
for (const federated of [false, true]) {
  it(`#15511 isolates the chosen floors in ${federated ? 'Models' : 'a single spatial tree'}`, async (t) => {
    federationRegistry.clear();
    t.after(() => federationRegistry.clear());
    const model = async (id: string, lower: string, upper: string) => {
      const file = campus
        .replace("'Level',$,$,$,$,$,.ELEMENT.,0.", `'EG00',$,$,$,$,$,.ELEMENT.,${lower}`)
        .replace('#3,(#4)', '#3,(#4,#8)')
        .replace('#20=IFCRELAGGREGATES', `#8=IFCBUILDINGSTOREY('${guid(8)}',$,'OG01',$,$,$,$,$,.ELEMENT.,${upper});
#13=IFCWALL('${guid(13)}',$,'Upper wall',$,$,$,$,$,$);
#27=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(27)}',$,$,$,(#13),#8);
#20=IFCRELAGGREGATES`);
      const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer);
      const idOffset = federationRegistry.registerModel(id, 27);
      return { ...fixtureModel(id, { idOffset }), maxExpressId: 27, ifcDataStore };
    };
    const a = await model('A', '0.', '4.');
    const others = federated ? [await model('B', '1.', '4.1')] : [];
    const third = federated ? await model('C', '2.', '4.2') : null;
    useViewerStore.setState({ ...fixtureModels(a, ...others), hierarchyMode: 'spatial' });
    await settle();
    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
    const state = useViewerStore.getState;
    const row = (id: string) => {
      const item = container.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
      assert.ok(item, id);
      return item;
    };
    const press = async (id: string, title: string) => {
      const action = row(id).querySelector<HTMLButtonElement>(`button[title="${title}"]`);
      assert.ok(action, `${title} on ${id}`);
      click(action);
      await settle();
    };
    const open = async (root: string) => {
      if (federated && row(root).getAttribute('aria-expanded') === 'false') {
        click(row(root));
        await settle();
      }
      for (const part of ['-1', '-1-2', '-1-2-3']) {
        const branch = row(root + part);
        const expand = branch.querySelector('button[aria-expanded="false"]');
        if (expand) { click(expand); await settle(); }
      }
      return root + '-1-2-3-4';
    };
    const lowerA = await open(federated ? 'model-A' : 'root');
    const wall = (modelId: string, local = 11) => federationRegistry.toGlobalId(modelId, local);
    const visible = () => computeVisibilityIsolation(state());
    if (!federated) {
      assert.ok(row(lowerA).hasAttribute('aria-expanded'));
      await press(lowerA, 'Solo storey');
      assert.deepEqual(visible(), new Set([wall('A')]));
      return;
    }

    const lowerB = await open('model-B');
    assert.match(row(lowerA).textContent ?? '', /EG00/);
    assert.match(row(lowerB).textContent ?? '', /EG00/);
    assert.equal(row(lowerA).hasAttribute('aria-expanded'), false);
    assert.match(row('unified-0.00').textContent ?? '', /EG00/);
    assert.match(row('unified-1.00').textContent ?? '', /EG00/);
    click(row(lowerA));
    click(row(lowerB), { ctrlKey: true });
    await settle();
    assert.equal(visible(), null, 'selecting alone must not isolate');
    await press(lowerB, 'Solo selected storeys');
    assert.deepEqual(visible(), new Set([wall('A'), wall('B')]));
    await press(lowerB, 'Remove from Solo');
    assert.deepEqual(visible(), new Set([wall('A')]));
    await press('model-B-1-2-3-8', 'Add to Solo');
    assert.deepEqual(visible(), new Set([wall('A'), wall('B', 13)]));
    click(row('unified-4.00'));
    await settle();
    assert.deepEqual(visible(), new Set([wall('A'), wall('B', 13)]), 'floors put together by hand stay when another row is clicked');
    await press('unified-4.00', 'Solo storey');
    assert.deepEqual(visible(), new Set([wall('A', 13), wall('B', 13)]));
    click(row('unified-0.00'));
    await settle();
    assert.deepEqual(visible(), new Set([wall('A')]), 'one floor of two models follows the click');
    await press('model-A-1-2-3-8', 'Solo storey');
    assert.deepEqual(visible(), new Set([wall('A', 13)]));
    await press('model-A-1-2-3-8', 'Remove from Solo');
    assert.equal(visible(), null);
    assert.equal(state().levelDisplayMode, 'stacked');

    act(() => useViewerStore.setState({ ...fixtureModels(a, ...others, third!), hierarchyMode: 'spatial' }));
    await settle();
    await press('model-A-1-2-3-8', 'Solo storey');
    await press('model-B-1-2-3-8', 'Add to Solo');
    click(row('unified-0.00'));
    await settle();
    assert.deepEqual(visible(), new Set([wall('A', 13), wall('B', 13)]), 'two of the three models of one floor were put together by hand');
  });
}

describe('HierarchyPanel extracted layouts and actions (#13380)', () => {
  it('renders the empty view with the hierarchy tour anchor when no model is loaded', () => {
    useViewerStore.setState({ ...originalState, models: new Map(), ifcDataStore: null }, true);

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    assert.ok(container.querySelector('[data-tour="hierarchy-panel"]'), 'empty view keeps hierarchy tour anchor');
    assert.equal(container.querySelector('[role="tree"]'), null, 'no tree renders without models');
  });

  it('renders the multi-model split layout and toggles model visibility via useHierarchyActions', async () => {
    useViewerStore.setState({
      ...originalState,
      ...fixtureModels(
        fixtureModel('Alpha'),
        fixtureModel('Beta', { idOffset: 100_000 }),
      ),
      hierarchyMode: 'spatial',
    }, true);
    await settle();

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    assert.ok(container.querySelector('[data-tour="hierarchy-panel"]'), 'split layout keeps hierarchy tour anchor');
    assert.ok(container.querySelector('[role="tree"][aria-label="Building Storeys"]'), 'storeys tree renders');
    assert.ok(container.querySelector('[role="tree"][aria-label="Models"]'), 'models tree renders');
    assert.ok(
      container.querySelector('[role="separator"][aria-orientation="horizontal"]'),
      'resizable split separator renders',
    );

    const hideButton = container.querySelector<HTMLButtonElement>('button[aria-label="Hide model Alpha"]');
    assert.ok(hideButton, 'model visibility toggle renders for Alpha');
    click(hideButton);
    await settle();

    assert.equal(useViewerStore.getState().models.get('Alpha')?.visible, false);
    const showButton = container.querySelector<HTMLButtonElement>('button[aria-label="Show model Alpha"]');
    assert.ok(showButton, 'toggle updates aria-label to Show model Alpha');

    click(showButton);
    await settle();
    assert.equal(useViewerStore.getState().models.get('Alpha')?.visible, true);
  });

  it('renders and toggles group sub-filter chips in groups mode', async () => {
    useViewerStore.setState({
      ...originalState,
      ...fixtureModels(fixtureModel('Alpha')),
      hierarchyMode: 'groups',
    }, true);
    await settle();

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    const chip = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
        (btn) => btn.textContent?.trim() === label,
      );

    const allChip = chip('All');
    const systemsChip = chip('Systems');
    assert.ok(allChip && systemsChip, 'group filter chips render');
    assert.equal(allChip.getAttribute('aria-pressed'), 'true');
    assert.equal(systemsChip.getAttribute('aria-pressed'), 'false');

    click(systemsChip);
    assert.equal(systemsChip.getAttribute('aria-pressed'), 'true');
    assert.equal(allChip.getAttribute('aria-pressed'), 'false');
  });

  it('retains focus on the search input across split-to-flat mode switches and multi-to-single model changes', async () => {
    useViewerStore.setState({
      ...originalState,
      ...fixtureModels(
        fixtureModel('Alpha'),
        fixtureModel('Beta', { idOffset: 100_000 }),
      ),
      hierarchyMode: 'spatial',
    }, true);
    await settle();

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="Search hierarchy"]');
    assert.ok(searchInput, 'search input renders in multi-model spatial split layout');
    searchInput.focus();
    assert.equal(document.activeElement, searchInput, 'search input is focused initially');

    // Switching Spatial -> Class switches from split content to flat tree; search input must stay mounted and focused.
    useViewerStore.setState({ hierarchyMode: 'type' });
    await settle();
    assert.equal(document.activeElement, searchInput, 'search input keeps focus when switching from split spatial to flat type');

    // Switching back Class -> Spatial must also preserve focus.
    useViewerStore.setState({ hierarchyMode: 'spatial' });
    await settle();
    assert.equal(document.activeElement, searchInput, 'search input keeps focus when returning to split spatial');

    // Dropping from two models to one transitions split -> single layout; focus must stay on the search input.
    useViewerStore.setState({ ...fixtureModels(fixtureModel('Alpha')) });
    await settle();
    assert.equal(document.activeElement, searchInput, 'search input keeps focus when dropping from two models to one');
  });
});
