/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { parseIfcx } from '@ifc-lite/ifcx';
import { ifcxViewerPayload } from '@/hooks/ingest/viewerModelIngest';
import { buildKmzForModel } from '@/lib/geo/kmz-export';
import { produceNativeGlb } from '@/lib/export/native-glb';
import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import { exportModelIfcx } from '@/lib/export/model-ifcx-export';
import { produceNativeEnergy } from '@/lib/export/native-energy';
import { useViewerStore } from '@/store';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, render } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { EXPORT_COMMANDS, type ExportCommandId } from './toolbar/export-commands';
import { produceAnonymizedExport } from './anonymized-export/anonymized-export-run';
import { resolveStepExportSource } from './step-export-source';
import { useExportCommands } from './toolbar/useExportCommands';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  mock.restoreAll();
  clearDownloads();
  useViewerStore.setState(initial);
});

const wall = '0000000000000000000020';
async function setup(created: boolean, enabled = false, otherModel?: ReturnType<typeof fixtureModel>) {
  const encode = (data: object[]) => new TextEncoder().encode(JSON.stringify({
    header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data,
  })).buffer;
  const base = encode([{ path: 'disabled', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } }]);
  const parsed = await parseIfcx(enabled ? base : encode([]));
  const layered = { ...parsed, layerStack: { getEnabledLayers: () => enabled ? [{ buffer: base, name: 'base.ifcx' }] : [] } };
  const { dataStore: store, geometryResult, schemaVersion } = ifcxViewerPayload(layered, base, { allowEmptyGeometry: true });
  const model = { ...fixtureModel('model'), name: 'model.ifcx', schemaVersion, ifcDataStore: store, geometryResult };
  const view = new MutablePropertyView(store.properties, model.id);
  if (created) new StoreEditor(store, view).addEntity('IfcWall', [wall, null, 'Created wall', null, null, null, null, 'W']);
  const models = otherModel ? fixtureModels(model, otherModel) : fixtureModels(model);
  useViewerStore.setState({ ...models, ifcDataStore: store, mutationViews: new Map([[model.id, view]]) });
  const errors: string[] = [];
  const blobs: Blob[] = [];
  mock.method(toast, 'error', (message: string) => errors.push(message));
  mock.method(URL, 'createObjectURL', (blob: Blob) => { blobs.push(blob); return 'blob:export'; });
  let commands: ReturnType<typeof useExportCommands> | undefined;
  function Harness() {
    commands = useExportCommands('ribbon');
    return null;
  }
  render(<Harness />);
  assert.ok(commands);
  return { commands, errors, blobs, model, store, view };
}

// #15115. The registry must say which commands consume the view, effective rows or source bytes.
const expected = {
  ifc: 'rows', 'modified-ifc': 'changes', json: 'rows',
  csv: 'step', energy: 'step', anonymized: 'step', glb: 'refuse', kmz: 'refuse',
  ion: 'ion', usd: 'step', '3dm': 'step', cityjson: 'step', 'landxml-terrain': 'step',
  screenshot: 'view', pdf: 'view', 'render-still': 'view', 'render-video': 'view',
} satisfies Record<ExportCommandId, string>;

it('#15115 enabling an IFCX layer does not supply STEP records for anonymized or table exports', async () => {
  const { commands, store } = await setup(false, true);
  for (const { command, disabled, disabledReasonKey } of commands.commands) {
    if (command.id === 'ion') {
      assert.equal(disabled, true);
      assert.equal(disabledReasonKey, 'ionUpload.noModel');
      continue;
    }
    if (expected[command.id] !== 'step') continue;
    assert.equal(disabled, true, command.id);
    assert.equal(disabledReasonKey, 'notices.export.noStepSource', command.id);
  }
  await assert.rejects(produceAnonymizedExport({ store, fileStem: 'model', includedIds: new Set([1]) }),
    { message: resolve('notices.export.noStepSource') });
});

it('#15115 a second model keeps the anonymized dialog available while CSV targets the active IFCX model', async () => {
  const other = fixtureModel('other', { idOffset: 1_000_000, entities: [{ expressId: 1, type: 'IfcWall' }] });
  const { commands } = await setup(false, true, other);
  for (const id of ['anonymized', 'landxml-terrain', 'ion']) {
    assert.equal(commands.commands.find(row => row.command.id === id)?.disabled, false, id);
  }
  assert.equal(commands.commands.find(row => row.command.id === 'csv')?.disabledReasonKey, 'notices.export.noStepSource');
});

for (const created of [false, true]) {
  const scenario = created ? 'with a created wall' : 'without edits';
  it(`#15115 checks every export command with all layers off ${scenario}`, async () => {
    const { commands } = await setup(created);
    assert.deepEqual(commands.commands.map(row => row.command.id), EXPORT_COMMANDS.map(row => row.id));
    for (const { command, disabled, disabledReasonKey } of commands.commands) {
      const mode = expected[command.id];
      assert.equal(disabled, mode === 'step' || mode === 'refuse' || mode === 'ion' || (mode === 'changes' && !created), command.id);
      if (mode === 'ion') assert.equal(disabledReasonKey, 'ionUpload.noModel');
      if (mode === 'step') assert.equal(disabledReasonKey, 'notices.export.noStepSource', command.id);
      if (mode === 'refuse') assert.equal(disabledReasonKey, 'notices.export.allLayersDisabled', command.id);
    }
  });

  it(`#15115 CSV and STEP consumers refuse the disabled base ${scenario}`, async () => {
    const { commands, errors, blobs, model, store, view } = await setup(created);
    const noStep = { message: resolve('notices.export.noStepSource') };
    for (const mode of ['entities', 'properties', 'quantities', 'spatial'] as const) {
      await act(async () => { await commands.handleExportCSV(mode); });
      assert.deepEqual(downloadedNames(), [], mode);
      assert.equal(blobs.length, 0, mode);
      assert.deepEqual(errors.splice(0), [noStep.message], mode);
    }
    assert.throws(() => editedModelBytes(store, view), noStep);
    await assert.rejects(resolveStepExportSource({ ...model, sourceFile: new File([], 'stored.ifc') }, () => view), noStep);
    await assert.rejects(produceAnonymizedExport({ store, fileStem: 'model', includedIds: new Set([1]) }), noStep);
    await assert.rejects(produceNativeGlb(model.id, model, {
      visibleOnly: false, includeMetadata: true, colorSource: 'rendering', lit: true,
    }), /All layers/);
    await assert.rejects(buildKmzForModel({
      name: model.name, dataStore: store, geometryResult: model.geometryResult, instancedModelRange: null,
    }), /All layers/);
    for (const format of ['hbjson', 'dfjson'] as const) {
      await assert.rejects(produceNativeEnergy(model, format), noStep);
    }
  });

  it(`#15115 JSON and IFCX write only effective rows ${scenario}`, async () => {
    const { commands, errors, blobs, model, store, view } = await setup(created);
    await act(async () => { await commands.handleExportJSON(); });
    if (created) {
      assert.equal(blobs.length, 1);
      const { entities } = JSON.parse(await blobs[0].text());
      assert.equal(entities.length, 1);
      assert.equal(entities[0].globalId, wall);
      assert.equal(entities[0].name, 'Created wall');
      assert.deepEqual(errors, []);
    } else {
      assert.equal(blobs.length, 0);
      assert.deepEqual(errors, [resolve('notices.export.allLayersDisabled')]);
    }
    for (const changesOnly of [false, true]) {
      const result = exportModelIfcx({ modelId: model.id, dataStore: store, mutationView: view, geometryResult: null,
        models: useViewerStore.getState().models, idOffset: 0, options: { includeGeometry: false, changesOnly } });
      if (!created) await assert.rejects(result, { name: 'AllLayersDisabledError' });
      else {
        const { data } = JSON.parse((await result).content);
        assert.ok(data.some((node: { path: string }) => node.path === wall));
        assert.ok(!data.some((node: { path: string }) => node.path === 'disabled'));
      }
    }
  });
}
