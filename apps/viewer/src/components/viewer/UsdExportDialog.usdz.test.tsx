/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The USDZ branch of the USD dialog. Only the WASM meshing is replaced; the packager is the real one. */

import '@/test/setup-dom.js';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRgbaToPng, exportMeshesToUsdz, readUsdzArchive, type UsdzExportOptions } from '@ifc-lite/export';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store';
import { modelAppearanceAssets } from '@/lib/appearance/model-assets';
import { produceNativeUsdz, usdzEngine } from '@/lib/export/native-scenes';
import { advance, cleanup, click, render, waitFor } from '@/test/render';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { UsdExportDialog } from './UsdExportDialog';

const initial = useViewerStore.getInitialState();
const text = () => document.body.textContent ?? '';

const wall = (expressId: number, extra: Partial<MeshData> = {}): MeshData => ({
  expressId,
  ifcType: 'IfcWall',
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 0, 3, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  color: [0.8, 0.8, 0.8, 1],
  ...extra,
});

/** Store-less, so the export reads the source file, as it does for a model restored without its data. */
const model = (id: string): FederatedModel => ({
  ...fixtureModel(id), name: `${id}.ifc`, schemaVersion: 'IFC4', ifcDataStore: null,
  sourceFile: new File(['ISO-10303-21;'], `${id}.ifc`),
});

const stubMeshing = (meshes: MeshData[]) => mock.method(usdzEngine, 'exportFromIfc',
  async (_bytes: Uint8Array, options: UsdzExportOptions = {}) => exportMeshesToUsdz(meshes, options));

function button(label: string): HTMLButtonElement {
  const node = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  assert.ok(node, `button ${label}`);
  return node;
}

async function openUsdz(...models: FederatedModel[]): Promise<void> {
  useViewerStore.setState(fixtureModels(...models));
  const root = render(<UsdExportDialog surface="ribbon" />);
  const trigger = root.querySelector('button');
  assert.ok(trigger, 'the dialog trigger renders');
  click(trigger);
  await advance(1);
  const radio = document.querySelector('input[type="radio"][value="usdz"]');
  assert.ok(radio, 'USDZ is offered');
  click(radio);
  await advance(1);
}

afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  modelAppearanceAssets.clear();
  useViewerStore.setState(initial, true);
});

it('downloads the package and lists an element left out of it', async () => {
  stubMeshing([wall(20), wall(21, { positions: new Float32Array([0, 0, 0, Number.NaN, 0, 0, 0, 3, 0]) })]);
  await openUsdz(model('m'));
  click(button('Export'));
  await waitFor(() => text().includes('Exported USD'), 'success');
  assert.deepEqual(downloadedNames(), ['m.usdz']);
  const listed = [...document.querySelectorAll('details li')].map((li) => li.textContent ?? '');
  assert.equal(listed.length, 1);
  assert.match(listed[0], /element #21 has invalid coordinates and is missing from the file/);
});

it('names a missing texture and says how to include it', async () => {
  stubMeshing([wall(20, {
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    textureRef: { textureId: 5, url: 'brick.png', repeatS: true, repeatT: true },
  })]);
  await openUsdz(model('m'));
  click(button('Export'));
  await waitFor(() => text().includes('A texture image is missing or cannot be used (brick.png).'), 'translated refusal');
  assert.ok(text().includes('.ifczip'), 'gives the way out');
  assert.equal(downloadedNames().length, 0);
});

it('explains a model without geometry instead of forwarding the exporter text', async () => {
  stubMeshing([]);
  await openUsdz(model('m'));
  click(button('Export'));
  await waitFor(() => text().includes('USD export failed: The model has no shapes to export.'), 'translated refusal');
  assert.ok(!text().includes('0 valid meshes'));
});

it('locks the format and the model while the export runs', async () => {
  let fail: ((error: Error) => void) | undefined;
  mock.method(console, 'error', () => {});
  mock.method(usdzEngine, 'exportFromIfc', () => new Promise((_resolve, reject) => { fail = reject; }));
  await openUsdz(model('a'), model('b'));
  const locked = () => [
    document.querySelector<HTMLFieldSetElement>('fieldset[role="radiogroup"]')?.disabled,
    document.querySelector<HTMLButtonElement>('button[role="combobox"]')?.disabled,
  ];
  assert.deepEqual(locked(), [false, false]);
  click(button('Export'));
  await waitFor(() => fail !== undefined, 'the exporter is running');
  assert.deepEqual(locked(), [true, true]);
  fail?.(new Error('stopped'));
  await waitFor(() => !locked().some(Boolean), 'both controls enabled again');
});

it('normalizes retained nested archive texture paths so nested always beats root in both orders (r5057495184)', async () => {
  const nestedPng = encodeRgbaToPng(new Uint8Array([255, 0, 0, 255]), 1, 1);
  const rootPng = encodeRgbaToPng(new Uint8Array([0, 0, 255, 255]), 1, 1);
  const m = {
    ...fixtureModel('nested-model'),
    name: 'model.ifczip',
    schemaVersion: 'IFC4' as const,
    ifcDataStore: null,
    sourceFile: new File(['ISO-10303-21;'], 'model.ifczip'),
  };
  useViewerStore.setState(fixtureModels(m));
  stubMeshing([wall(20, {
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    textureRef: { textureId: 7, url: 'Textures/Wood.PNG', repeatS: true, repeatT: true },
  })]);

  const orders: Array<Array<[string, Uint8Array]>> = [
    [['nested/Textures/Wood.PNG', nestedPng], ['Textures/Wood.PNG', rootPng]],
    [['Textures/Wood.PNG', rootPng], ['nested/Textures/Wood.PNG', nestedPng]],
  ];
  for (const entries of orders) {
    mock.restoreAll();
    stubMeshing([wall(20, {
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      textureRef: { textureId: 7, url: 'Textures/Wood.PNG', repeatS: true, repeatT: true },
    })]);
    mock.method(modelAppearanceAssets, 'exportResources', () => ({
      modelPath: 'nested/model.ifc',
      resources: new Map<string, Uint8Array>(entries),
    }));
    const { blob } = await produceNativeUsdz(m);
    const { entries: archiveEntries, report } = readUsdzArchive(new Uint8Array(await blob.arrayBuffer()));
    assert.equal(report.valid, true);
    assert.equal(report.referencedAssets.length, 1);
    assert.deepEqual(report.missingAssets, []);
    const tex = archiveEntries.find((e) => e.name.endsWith('.png'));
    assert.ok(tex, 'embedded PNG present');
    assert.deepEqual(Array.from(tex.data), Array.from(nestedPng), 'model-relative nested texture must win over root');
  }
});
