/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The metadata panel names a model by the format it was loaded from. Every
 * load registers its model with schema IFC4 and the header labelled anything
 * that was not LandXML "IFC Model", so a GLB or a .3dm read "IFC Model · IFC4"
 * (found with #12207). The GLB and .3dm come from the real mounted loader; the
 * IFC, legacy and point-cloud records are written the way the loader writes them.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readRhino3dm } from '@ifc-lite/rhino3dm';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore, type FederatedModel } from '@/store';
import { render, cleanup } from '@/test/render.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { installFakeRhinoImportWorker, type FakeRhinoImportWorkerHandle } from '@/test/rhino-import-worker-fake.js';
import { craftRhino3dm } from '@/test/rhino-3dm-fixture.js';
import { useIfcLoader } from '@/hooks/useIfcLoader.js';
import { ModelMetadataPanel } from './ModelMetadataPanel';
import { listExportModels } from '../export-model-selection';
import { buildLoadReport } from '@/lib/loadReport';
import { detectActions } from '@/hooks/useActionLogger';

let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let rhino: FakeRhinoImportWorkerHandle | null = null;

function Probe() { loader = useIfcLoader(); return null; }

beforeEach(async () => {
  rhino = installFakeRhinoImportWorker({ read: (input, options) => readRhino3dm(input, options) });
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Probe />); });
});

afterEach(async () => {
  cleanup();
  rhino?.restore();
  rhino = null;
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  host?.remove();
  host = null;
  useViewerStore.getState().clearAllModels();
});

async function loaded(file: File): Promise<FederatedModel> {
  await act(async () => loader!.loadFile(file, { kind: 'primary', modelId: 'm' }));
  const model = useViewerStore.getState().models.get('m');
  assert.equal(model?.loadState, 'complete', `${file.name} loaded (${model?.loadError ?? ''})`);
  return model!;
}

/** The panel's labelled rows and headings, as text. */
function panelText(model: FederatedModel): string {
  return render(<ModelMetadataPanel model={model} />).textContent ?? '';
}

/** The header's kind line: "<kind> · <detail>". */
function kindLine(model: FederatedModel): string {
  const panel = render(<ModelMetadataPanel model={model} />);
  const line = panel.querySelector('h3')?.nextElementSibling;
  return (line?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

it('a GLB is labelled by its format, not as an IFC4 model', async () => {
  const model = await loaded(new File([buildTriangleGlb(7)], 'mesh.glb'));
  assert.equal(kindLine(model), 'Source Model·GLB');
});

it('a .3dm is labelled by its format, not as an IFC4 model', async () => {
  const model = await loaded(new File([(await craftRhino3dm()).slice()], 'crafted.3dm'));
  assert.equal(kindLine(model), 'Source Model·3DM');
});

it('an IFC model keeps its schema label', async () => {
  const step = 'ISO-10303-21;\nHEADER;\nFILE_SCHEMA((\'IFC2X3\'));\nENDSEC;\nDATA;\n#1=IFCPROJECT(\'0Project0000000000000a\',$,\'P\',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;';
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
  const model = { id: 'ifc', name: 'a.ifc', ifcDataStore: store, geometryResult: null, schemaVersion: 'IFC2X3', loadFormat: 'ifc',
    visible: true, collapsed: false, loadedAt: 0, fileSize: step.length, idOffset: 0, maxExpressId: 1 } as FederatedModel;
  assert.equal(kindLine(model), 'IFC Model·IFC2X3');
});

// A point cloud cannot load here (no point-cloud renderer backend in node), so its record is written as the loader writes it.
it('a point cloud is labelled by its format', () => {
  const model = { id: 'pc', name: 'scan.laz', ifcDataStore: null, geometryResult: null, schemaVersion: 'IFC4', loadFormat: 'laz', loadPath: 'point-cloud',
    visible: true, collapsed: false, loadedAt: 0, fileSize: 1, idOffset: 0, maxExpressId: 0 } as FederatedModel;
  assert.equal(kindLine(model), 'Source Model·LAZ');
});

// A record saved before `loadFormat` existed is an IFC model.
it('a record without loadFormat keeps the IFC label', () => {
  const model = { id: 'old', name: 'old.ifc', ifcDataStore: null, geometryResult: null, schemaVersion: 'IFC4X3',
    visible: true, collapsed: false, loadedAt: 0, fileSize: 1, idOffset: 0, maxExpressId: 0 } as FederatedModel;
  assert.equal(kindLine(model), 'IFC Model·IFC4X3');
});

it('while a model loads, the header claims neither IFC nor a schema', async () => {
  let pending: FederatedModel | undefined;
  const unsubscribe = useViewerStore.subscribe((state) => {
    const row = state.models.get('m');
    if (!pending && row && row.loadState !== 'complete') pending = row;
  });
  try {
    await loaded(new File([buildTriangleGlb(7)], 'mesh.glb'));
  } finally {
    unsubscribe();
  }
  assert.ok(pending, 'the loader registered a pending row first');
  assert.equal(pending.schemaVersion, 'IFC4', 'with the placeholder schema');
  assert.equal(kindLine(pending), 'Loading model');
});

it('a GLB shows no IFC statistics: entities, storeys, elements, express ids or classification systems', async () => {
  const text = panelText(await loaded(new File([buildTriangleGlb(7)], 'mesh.glb')));
  assert.match(text, /Source Statistics/);
  // Its spatial tree is synthetic, so "Elements with Geometry" read 0 next to a rendered mesh.
  for (const ifcRow of ['Total Entities', 'Building Storeys', 'Elements with Geometry', 'Max Express ID', 'Classification Systems']) {
    assert.doesNotMatch(text, new RegExp(ifcRow, 'i'), ifcRow);
  }
});

it('a failed load with no recorded format claims neither IFC nor a schema', () => {
  const failed = { id: 'f', name: 'scan.laz', ifcDataStore: null, geometryResult: null, schemaVersion: 'IFC4', loadState: 'error', loadError: 'renderer-missing',
    visible: true, collapsed: false, loadedAt: 0, fileSize: 1, idOffset: 0, maxExpressId: 0 } as FederatedModel;
  assert.equal(kindLine(failed), 'Model');
  assert.equal(buildLoadReport(failed).schemaVersion, null);
});

it('the action log names a primary GLB once it has loaded, not its pending row', async () => {
  // Every store change, as useActionLogger's subscriber sees them.
  const events: ReturnType<typeof detectActions> = [];
  const unsubscribe = useViewerStore.subscribe((state, prev) => { events.push(...detectActions(prev, state)); });
  try {
    await loaded(new File([buildTriangleGlb(7)], 'mesh.glb'));
  } finally {
    unsubscribe();
  }
  const loads = events.filter((event) => event.intent === 'model.load');
  assert.deepEqual(loads.map((event) => event.intent === 'model.load' ? event.params.schema : null), ['GLB']);
});

it('the export dialog and load report name a GLB by its format', async () => {
  await act(async () => loader!.loadFile(new File([buildTriangleGlb(7)], 'mesh.glb'), { kind: 'federated', modelId: 'm' }));
  const state = useViewerStore.getState();
  const model = state.models.get('m')!;
  assert.equal(model.loadFormat, 'glb');
  assert.deepEqual(listExportModels(state.models, new Set(), null).map((m) => m.sourceTag), ['GLB'], 'export model list: "mesh.glb (GLB)"');
  const report = buildLoadReport(model);
  assert.equal(report.schemaVersion, null, 'the load report shows "glb · wasm", not "IFC4 · glb"');
});
