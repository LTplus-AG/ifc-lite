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
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { useViewerStore } from '@/store/index.js';
import type { FederatedModel } from '@/store/types.js';
import { ExtensionHostService } from '@/services/extensions/host.js';
import { ExtensionHostContext } from '@/sdk/ExtensionHostProvider.js';
import { StatusBar } from './StatusBar.js';
import { StatusBarWorkspaceChip } from './StatusBarWorkspaceChip.js';
import { StoreyDisplayControls } from './hierarchy/StoreyDisplayControls.js';

const stubHost = new ExtensionHostService({
  sdk: createBimContext({
    transport: {
      send: () => Promise.reject(new Error('SDK transport is not exercised by this test')),
      subscribe: () => () => {},
      close: () => {},
    },
  }),
});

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

async function createTwoStoreyModel(): Promise<FederatedModel> {
  const bytes = new TextEncoder().encode(TWO_STOREY_IFC);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return {
    id: 'm1',
    name: 'two-storeys.ifc',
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
    idOffset: 0,
    maxExpressId: 12,
  };
}

describe('viewer chrome declutter (StatusBar + StoreyDisplayControls)', () => {
  let hostEl: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    useViewerStore.setState({
      workspaceMode: 'view',
      levelDisplayMode: 'stacked',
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

  it('StatusBar omits duplicate Present/Model buttons, default Flavor chip, and external ifclite.dev link', async () => {
    await act(async () => {
      root?.render(
        <ExtensionHostContext.Provider value={stubHost}>
          <StatusBar />
        </ExtensionHostContext.Provider>,
      );
    });
    assert.ok(hostEl);
    assert.equal(hostEl.querySelectorAll('a[href*="ifclite.dev"]').length, 0);
    const buttonTexts = [...hostEl.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
    assert.equal(buttonTexts.includes('Present'), false);
    assert.equal(buttonTexts.includes('Model'), false);
    assert.equal(buttonTexts.includes('Default'), false);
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
});
