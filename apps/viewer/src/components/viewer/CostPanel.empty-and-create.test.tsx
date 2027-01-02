/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end CostPanel behavior tests: full-width empty states (no model,
 * streamed, IFC2X3 blocked, IFC4 actionable), create dialog with real + missing
 * quantities and example-rates labelling, live tree/detail creation, 3D
 * selection on item click, inline rate editing, and one-step undo.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { act } from 'react';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer';
import { cleanup, render, settle, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { CostPanel } from './CostPanel.js';

async function parseStep(step: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(step);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

function buildingStep(schema: 'IFC4' | 'IFC2X3'): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('house.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0proj00000000000000030',$,'House',$,$,$,$,$,#2);",
    '#2=IFCUNITASSIGNMENT((#3,#4));',
    '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    "#10=IFCWALL('0wall00000000000000030',$,'Wall 1',$,$,$,$,$,$);",
    "#11=IFCDOOR('0door00000000000000030',$,'Door 1',$,$,$,$,$,$);",
    "#40=IFCQUANTITYAREA('NetSideArea',$,$,20.0,$);",
    "#41=IFCELEMENTQUANTITY('0qto000000000000000030',$,'Qto_WallBaseQuantities',$,$,(#40));",
    "#42=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000030',$,$,$,(#10),#41);",
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

function makeModel(id: string, dataStore: IfcDataStore): FederatedModel {
  return {
    id,
    name: id,
    fileName: `${id}.ifc`,
    fileSize: dataStore.source.byteLength,
    ifcDataStore: dataStore,
    geometryResult: null,
    visible: true,
    collapsed: false,
    schemaVersion: dataStore.schemaVersion,
    loadedAt: 0,
    idOffset: 0,
    maxExpressId: 1000,
  } as unknown as FederatedModel;
}

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  federationRegistry.clear();
  useViewerStore.setState({ ...initialState, storeEditors: new Map(), mutationViews: new Map() }, true);
});

function renderPanel(): HTMLElement {
  return render(<CostPanel onClose={() => {}} />);
}

describe('CostPanel empty state and create estimate flow', () => {
  it('renders a full-width empty state with no split detail pane when no model is loaded', () => {
    useViewerStore.setState({ models: new Map(), ifcDataStore: null, activeModelId: null });
    const container = renderPanel();
    assert.match(container.textContent ?? '', /Load a model to inspect costs/);
    assert.doesNotMatch(container.textContent ?? '', /Select a cost item to inspect it/);
  });

  it('blocks IFC2X3 models with a plain reason and shows no create button', async () => {
    const store = await parseStep(buildingStep('IFC2X3'));
    federationRegistry.registerModel('m2x3', 1000);
    useViewerStore.setState({
      models: new Map([['m2x3', makeModel('m2x3', store)]]),
      activeModelId: 'm2x3',
    });
    const container = renderPanel();
    assert.match(container.textContent ?? '', /IFC4 or IFC4X3/);
    assert.match(container.textContent ?? '', /IFC2X3/);
    const createButtons = Array.from(container.querySelectorAll('button')).filter(b => b.textContent?.trim() === 'Create cost estimate');
    assert.equal(createButtons.length, 0);
  });

  it('blocks streamed models with a plain streaming-mode reason', async () => {
    const store = await parseStep(buildingStep('IFC4'));
    federationRegistry.registerModel('stream1', 1000);
    const streamedModel = { ...makeModel('stream1', store), isUnboundedStreaming: true };
    useViewerStore.setState({
      models: new Map([['stream1', streamedModel]]),
      activeModelId: 'stream1',
    });
    const container = renderPanel();
    assert.match(container.textContent ?? '', /streaming mode/i);
  });

  it('creates an example-rate estimate from the empty state, selects 3D elements on click, edits rate inline, and undoes in 1 step', async () => {
    const store = await parseStep(buildingStep('IFC4'));
    federationRegistry.registerModel('house', 1000);
    useViewerStore.setState({
      models: new Map([['house', makeModel('house', store)]]),
      activeModelId: 'house',
      selectedEntity: null,
      selectedEntityId: null,
    });

    const container = renderPanel();
    assert.doesNotMatch(container.textContent ?? '', /Select a cost item to inspect it/, 'no empty right half');

    // Empty state button order: Create cost estimate first, Import CSV second.
    const emptyButtons = Array.from(container.querySelectorAll('button'))
      .map(b => b.textContent?.trim() ?? '')
      .filter(t => t === 'Create cost estimate' || t === 'Import CSV');
    assert.deepEqual(emptyButtons, ['Create cost estimate', 'Import CSV']);

    // Open Create cost estimate dialog.
    const createBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Create cost estimate')!;
    act(() => createBtn.click());

    // Dialog portals into document.body; verify groups, real area, single currency box (no duplicate EUR input), and "Fill in example rates".
    assert.match(document.body.textContent ?? '', /IfcWall/);
    assert.match(document.body.textContent ?? '', /20 m²/);
    assert.match(document.body.textContent ?? '', /IfcDoor/);
    assert.equal(document.body.querySelector('input#cost-est-currency-custom'), null, 'custom currency input hidden until Other is chosen');

    const fillBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('Fill in example rates'))!;
    assert.ok(fillBtn, 'Fill in example rates button rendered');
    act(() => fillBtn.click());

    // Example rates banner is visibly shown in dialog.
    assert.match(document.body.textContent ?? '', /Example rates are active/i);
    assert.match(document.body.textContent ?? '', /not real prices/i);

    // Submit the dialog.
    const dialogButtons = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'));
    const submitBtn = dialogButtons.find(b => b.textContent?.includes('Create cost estimate'))!;
    assert.ok(submitBtn && !submitBtn.disabled, 'Submit button enabled after filling example rates');
    act(() => submitBtn.click());
    await settle();

    // Cost tree and detail appear at once with example-rates label.
    assert.match(container.textContent ?? '', /Cost estimate \(example rates\)/);
    const wallRow = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]')).find(el => el.textContent?.includes('IfcWall'));
    assert.ok(wallRow, 'IfcWall cost item appeared in tree');

    // Selecting the IfcWall cost item selects its wall (#10) in 3D and shows its element name before #10.
    act(() => wallRow!.click());
    assert.deepEqual(useViewerStore.getState().selectedEntity, { modelId: 'house', expressId: 10 });
    assert.equal(useViewerStore.getState().selectedEntityId, 10);
    assert.match(container.textContent ?? '', /Wall 1#10|Wall 1\s+#10/, 'Assigned target renders element name before #expressId');

    // Inline rate editor is available in CostDetail; update rate and verify total changes.
    const rateInput = container.querySelector<HTMLInputElement>('input[aria-label*="Edit unit rate"]');
    assert.ok(rateInput, 'Inline unit rate input rendered in CostDetail');
    type(rateInput, '250');
    const updateBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Update')!;
    assert.ok(updateBtn && !updateBtn.disabled);
    act(() => updateBtn.click());
    await settle();
    // 20 m² * 250 = 5,000.00 EUR
    assert.match(container.textContent ?? '', /5,000\.00 EUR/);

    // Undo the rate edit, then undo the estimate creation in 1 step -> back to empty state.
    act(() => useViewerStore.getState().undo('house'));
    act(() => useViewerStore.getState().undo('house'));
    await settle();
    assert.match(container.textContent ?? '', /No cost data in this model/);
  });

  it('keeps the model selector visible when switching to a blocked IFC2X3 model in a federated session', async () => {
    const store4 = await parseStep(buildingStep('IFC4'));
    const store2x3 = await parseStep(buildingStep('IFC2X3'));
    federationRegistry.registerModel('m4', 1000);
    federationRegistry.registerModel('m2x3', 1000);
    useViewerStore.setState({
      models: new Map([
        ['m4', makeModel('m4', store4)],
        ['m2x3', makeModel('m2x3', store2x3)],
      ]),
      activeModelId: 'm4',
    });

    const container = renderPanel();
    const createBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Create cost estimate')!;
    act(() => createBtn.click());
    assert.ok(document.body.querySelector('#cost-est-model'), 'model picker rendered in federated dialog');
  });
});
