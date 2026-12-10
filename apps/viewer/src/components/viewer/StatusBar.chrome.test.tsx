/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
Object.assign(globalThis, { __APP_VERSION__: '0.0.0-test' });
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import type { Flavor } from '@ifc-lite/extensions';
import { click, settle } from '@/test/render.js';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { useViewerStore } from '@/store/index.js';
import type { FederatedModel } from '@/store/types.js';
import { ExtensionHostService } from '@/services/extensions/host.js';
import { ExtensionHostContext } from '@/sdk/ExtensionHostProvider.js';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider.js';
import { StatusBar } from './StatusBar.js';
import { StatusBarWorkspaceChip } from './StatusBarWorkspaceChip.js';
import { StoreyDisplayControls } from './hierarchy/StoreyDisplayControls.js';
import { HierarchyPanel } from './HierarchyPanel.js';

// Virtualized hierarchy lists read container dimensions; happy-dom reports 0.
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 600 });
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 400 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 });

function createStubHost(): ExtensionHostService {
  return new ExtensionHostService({
    sdk: createBimContext({
      transport: {
        send: () => Promise.reject(new Error('SDK transport is not exercised by this test')),
        subscribe: () => () => {},
        close: () => {},
      },
    }),
  });
}

const TWO_STOREY_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('two-storeys.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('0000000000000000000003',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBUILDINGSTOREY('0000000000000000000005',$,'Level 1',$,$,$,$,$,.ELEMENT.,3.);
#10=IFCRELAGGREGATES('0000000000000000000010',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#2,(#3));
#12=IFCRELAGGREGATES('0000000000000000000012',$,$,$,#3,(#4,#5));
ENDSEC;
END-ISO-10303-21;
`;

async function createTwoStoreyModel(id = 'm1', idOffset = 0): Promise<FederatedModel> {
  const bytes = new TextEncoder().encode(TWO_STOREY_IFC);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return {
    id,
    name: `${id}.ifc`,
    ifcDataStore: dataStore,
    geometryResult: {
      meshes: [],
      totalTriangles: 0,
      totalVertices: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        hasLargeCoordinates: false,
      },
    },
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    loadedAt: Date.now(),
    fileSize: bytes.byteLength,
    idOffset,
    maxExpressId: 12,
  };
}

function openGroupingMenu(container: HTMLElement): HTMLElement {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Tree grouping mode:"]');
  assert.equal(trigger !== null, true, 'expected labeled Tree grouping mode trigger');
  act(() => {
    trigger!.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
  });
  click(trigger!);
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
  assert.equal(menu !== null, true, 'expected grouping dropdown menu to open');
  return menu!;
}

describe('viewer chrome declutter (StatusBar + Hierarchy header)', () => {
  let hostEl: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    useViewerStore.setState({
      workspaceMode: 'view',
      levelDisplayMode: 'stacked',
      hierarchyMode: 'spatial',
      models: new Map(),
      activeModelId: null,
      ifcDataStore: null,
    });
    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = null;
    hostEl?.remove();
    hostEl = null;
  });

  it('StatusBar omits duplicate Present/Model buttons, default Flavor chip, and external ifclite.dev link when no flavor is active', async () => {
    const stubHost = createStubHost();
    await stubHost.flavors.activate(undefined);
    await act(async () => {
      root?.render(
        <ExtensionHostContext.Provider value={stubHost}>
          <StatusBar />
        </ExtensionHostContext.Provider>,
      );
    });
    await settle();
    assert.ok(hostEl);
    assert.equal(hostEl.querySelectorAll('a[href*="ifclite.dev"]').length, 0);
    const buttonTexts = [...hostEl.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
    assert.equal(buttonTexts.includes('Present'), false);
    assert.equal(buttonTexts.includes('Model'), false);
    assert.equal(buttonTexts.includes('Default'), false);
  });

  it('StatusBar hides the active default flavor after resetToDefaults() and shows a custom flavor', async () => {
    const stubHost = createStubHost();
    await stubHost.flavors.resetToDefaults();
    await act(async () => {
      root?.render(
        <ExtensionHostContext.Provider value={stubHost}>
          <StatusBar />
        </ExtensionHostContext.Provider>,
      );
    });
    await settle();
    assert.ok(hostEl);
    const defaultButtons = [...hostEl.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
    assert.equal(defaultButtons.includes('Default'), false, 'active DEFAULT_FLAVOR_ID must stay hidden in StatusBar');

    const now = new Date().toISOString();
    const customFlavor: Flavor = {
      schemaVersion: 1,
      id: 'flv.custom-qa',
      name: 'QA Profile',
      description: 'Custom QA profile',
      createdAt: now,
      updatedAt: now,
      extensions: [],
      lenses: [],
      savedQueries: [],
      keybindings: [],
      layout: { state: {} },
      settings: {},
    };
    await act(async () => {
      await stubHost.flavors.put(customFlavor);
      await stubHost.flavors.activate(customFlavor.id);
    });
    await settle();
    const customButtons = [...hostEl.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
    assert.equal(customButtons.includes('QA Profile'), true, 'non-default custom flavor must remain visible');
  });

  it('StatusBarWorkspaceChip hides in viewing mode and renders a passive badge while modeling', async () => {
    const model = await createTwoStoreyModel();
    useViewerStore.setState({
      models: new Map([[model.id, model]]),
      activeModelId: model.id,
      ifcDataStore: model.ifcDataStore,
    });
    await act(async () => {
      root?.render(<StatusBarWorkspaceChip />);
    });
    assert.ok(hostEl);
    assert.equal(hostEl.textContent?.trim(), '');

    await act(async () => {
      useViewerStore.setState({ workspaceMode: 'model' });
    });
    assert.equal(hostEl.querySelectorAll('button').length, 0);
    assert.match(hostEl.textContent ?? '', /Model/i);
  });

  it('StoreyDisplayControls renders Stacked, Solo, and Exploded in one unified 3-segment container', async () => {
    const model = await createTwoStoreyModel();
    useViewerStore.setState({
      models: new Map([[model.id, model]]),
      activeModelId: model.id,
      ifcDataStore: model.ifcDataStore,
    });
    await act(async () => {
      root?.render(
        <TooltipProvider>
          <StoreyDisplayControls />
        </TooltipProvider>,
      );
    });
    assert.ok(hostEl);
    const buttons = [...hostEl.querySelectorAll('button')];
    assert.deepEqual(
      buttons.map((b) => b.textContent?.trim()),
      ['Stacked', 'Solo', 'Exploded'],
    );
    // All three mode buttons live inside the same parent segment strip (not split into a second row).
    assert.equal(buttons[0].parentElement === buttons[1].parentElement, true);
    assert.equal(buttons[1].parentElement === buttons[2].parentElement, true);
    await act(async () => {
      buttons[2].click();
    });
    assert.equal(useViewerStore.getState().levelDisplayMode, 'exploded');
  });

  it('HierarchyPanel grouping dropdown switches store mode and visible label in single-model and multi-model layouts', async () => {
    const m1 = await createTwoStoreyModel('m1', 0);
    useViewerStore.setState({
      models: new Map([[m1.id, m1]]),
      activeModelId: m1.id,
      ifcDataStore: m1.ifcDataStore,
      hierarchyMode: 'spatial',
    });
    await act(async () => {
      root?.render(
        <SourceHostProvider>
          <TooltipProvider>
            <HierarchyPanel />
          </TooltipProvider>
        </SourceHostProvider>,
      );
    });
    await settle();
    assert.ok(hostEl);

    // Single-model layout: Spatial -> Class ('type')
    const singleTrigger = hostEl.querySelector<HTMLButtonElement>('button[aria-label^="Tree grouping mode:"]');
    assert.equal(singleTrigger?.textContent?.trim(), 'Spatial');
    const singleMenu = openGroupingMenu(hostEl);
    const classItem = [...singleMenu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((el) => el.textContent?.trim() === 'Class');
    assert.equal(classItem !== undefined, true, 'expected Class radio item');
    click(classItem!);
    await settle();
    assert.equal(useViewerStore.getState().hierarchyMode, 'type');
    assert.equal(
      hostEl.querySelector<HTMLButtonElement>('button[aria-label^="Tree grouping mode:"]')?.textContent?.trim(),
      'Class',
    );

    // Multi-model layout: Spatial -> Type ('ifc-type')
    const m2 = await createTwoStoreyModel('m2', 1_000_000);
    await act(async () => {
      useViewerStore.setState({
        models: new Map([[m1.id, m1], [m2.id, m2]]),
        activeModelId: m1.id,
        ifcDataStore: m1.ifcDataStore,
        hierarchyMode: 'spatial',
      });
    });
    await settle();
    const multiMenu = openGroupingMenu(hostEl);
    const typeItem = [...multiMenu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((el) => el.textContent?.trim() === 'Type');
    assert.equal(typeItem !== undefined, true, 'expected Type radio item');
    click(typeItem!);
    await settle();
    assert.equal(useViewerStore.getState().hierarchyMode, 'ifc-type');
    assert.equal(
      hostEl.querySelector<HTMLButtonElement>('button[aria-label^="Tree grouping mode:"]')?.textContent?.trim(),
      'Type',
    );
  });
});
