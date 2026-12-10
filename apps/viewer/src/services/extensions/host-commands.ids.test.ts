/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ExtensionRuntime, type Bundle, type InstalledExtensionRecord } from '@ifc-lite/extensions';
import { createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { ARCH, seedArtifactModels, WALL } from '@/test/artifact-models-fixture';
import { runExtensionCommand } from './host-commands.js';
import { createBimSandboxFactory } from './sandbox-factory.js';

// The reporter's walls.ids from #12413.
const wallsIds = `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd">
  <info><title>Repro walls</title></info>
  <specifications>
    <specification name="Walls have IsExternal" ifcVersion="IFC2X3 IFC4 IFC4X3_ADD2">
      <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
      <requirements>
        <property cardinality="required" dataType="IFCBOOLEAN"><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>IsExternal</simpleValue></baseName></property>
      </requirements>
    </specification>
  </specifications>
</ids>`;
const extensionId = 'local.example.repro-ids';
const commandId = 'local.example.gaps.ids';
const path = 'src/ids.js';

test('#12413 a command can validate its own IDS XML only with its installed model.read grant', async (t) => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial, true));
  await seedArtifactModels({ federated: true });
  const sdk = createBimContext({ backend: new LocalBackend(useViewerStore) });
  const runtime = new ExtensionRuntime({ sdk, factory: createBimSandboxFactory({ sdk }) });
  t.after(() => runtime.disposeAll());

  const record: InstalledExtensionRecord = {
    id: extensionId, version: '0.0.1', installedAt: '2026-12-02T00:00:00.000Z',
    source: 'local', bundleHash: 'fixture', enabled: true, grantedCapabilities: [],
  };
  const bundle: Bundle = {
    manifest: {
      manifestVersion: 1, id: extensionId, name: 'Repro 1 IDS', description: 'Minimal reproduction',
      version: '0.0.1', license: 'MPL-2.0', engines: { ifcLiteSdk: '>=0.0.0' },
      capabilities: ['model.read'], activation: [`onCommand:${commandId}`],
      contributes: {
        commands: [{ id: commandId, title: 'Repro 1 IDS', icon: 'globe' }],
        toolbar: [{ command: commandId, slot: 'toolbar.right' }],
      },
      entry: { commands: { [commandId]: path } },
    },
    files: new Map(),
  };
  const invoke = (source: string, args?: Record<string, unknown>) => {
    bundle.files.set(path, { path, bytes: new TextEncoder().encode(source), text: source });
    return runExtensionCommand({
      sdk, runtime, storage: { listExtensions: async () => [record] },
      loader: { getBundle: () => bundle }, dispatcher: { fire: async () => [] },
    }, commandId, extensionId, args);
  };

  const probe = `async function run(ctx) {
    throw new Error('RESULT 1: bim.ids = ' + typeof ctx.bim.ids + ' | bim = ' + Object.keys(ctx.bim).sort().join(', '));
  }`;
  await assert.rejects(invoke(probe), /RESULT 1: bim.ids = undefined/);
  await runtime.deactivate(extensionId);
  record.grantedCapabilities = ['model.read'];
  await assert.rejects(invoke(probe), /RESULT 1: bim.ids = object/);

  const handler = `async function run(ctx) {
    const report = await ctx.bim.ids.validate(ctx.args.xml);
    const spec = report.specificationResults[0];
    return {
      model: report.modelInfo[0].modelId,
      timestamp: new Date(report.timestamp).toISOString() === report.timestamp,
      passed: spec.passedCount,
      failed: spec.failedCount,
      failures: spec.entityResults.length,
      field: spec.entityResults[0]?.requirementResults[0]?.failure?.field ?? null,
    };
  }`;
  const before = useViewerStore.getState();
  useViewerStore.setState({ activeModelId: ARCH });
  // The active model may change while the IDS adapter is loading.
  const startedOnArch = sdk.ids.validateModel(wallsIds);
  useViewerStore.setState({ activeModelId: WALL });
  assert.equal((await startedOnArch).modelInfo[0]?.modelId, ARCH);
  useViewerStore.setState({ activeModelId: ARCH });
  const result = await invoke(handler, { xml: wallsIds });
  assert.deepEqual(result?.value, { type: 'fulfilled', value: {
    model: ARCH, timestamp: true, passed: 4, failed: 0, failures: 0, field: null,
  } });

  const missingPropertyIds = wallsIds.replace(
    '<simpleValue>IsExternal</simpleValue>', '<simpleValue>MissingFromModel</simpleValue>',
  );
  const failed = await invoke(handler, { xml: missingPropertyIds });
  assert.deepEqual(failed?.value, { type: 'fulfilled', value: {
    model: ARCH, timestamp: true, passed: 0, failed: 4, failures: 4, field: 'MissingFromModel',
  } });

  useViewerStore.setState({ activeModelId: WALL });
  const federated = await invoke(handler, { xml: wallsIds });
  assert.deepEqual(federated?.value, { type: 'fulfilled', value: {
    model: WALL, timestamp: true, passed: 1, failed: 0, failures: 0, field: null,
  } });
  const activeWall = before.models.get(WALL);
  assert.ok(activeWall);
  useViewerStore.setState({
    models: new Map(before.models).set(WALL, { ...activeWall, ifcDataStore: null }),
  });
  await assert.rejects(invoke(handler, { xml: wallsIds }), /idsPanel\.error\.modelNoData|no parsed IFC data/i);
  assert.equal(useViewerStore.getState().idsValidationReport, before.idsValidationReport);
  assert.equal(useViewerStore.getState().mutationVersion, before.mutationVersion);
});
