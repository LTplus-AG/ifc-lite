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
import { toGlobalIdForRef } from '@/store/globalId';
import { ensureWasm } from '@/test/scan-slab-fixture';
import { seedZoneExport } from '@/test/zone-export-fixture';
import { runExtensionCommand } from './host-commands.js';
import { createBimSandboxFactory } from './sandbox-factory.js';

// The reporter's original command from #12416.
const repro = `// Repro 3. Expected: with model.read, a method returns a box, mesh or placement of an element.
// Today: no bim method has such a name. This is a search over method names only;
// it does not check what each method returns.
async function run(ctx) {
  const found = [];
  let total = 0;
  for (const n of Object.keys(ctx.bim)) {
    for (const m of Object.keys(ctx.bim[n] || {})) {
      total++;
      if (/geom|mesh|box|bound|placement|position|raycast|vert/i.test(n + '.' + m)) found.push(n + '.' + m);
    }
  }
  throw new Error('RESULT 3: geometry methods by name = ' + (found.join(', ') || 'none') + ' (of ' + total + ' methods, names only)');
}`;
const extensionId = 'local.example.repro-geometry';
const commandId = 'local.example.gaps.geometry';
const path = 'src/geometry.js';

test('#12416 viewer extension bounds use the owning model and IFC world metres', async (t) => {
  if (!ensureWasm(t)) return;
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial, true));
  const { wall, geometry } = await seedZoneExport();

  const sdk = createBimContext({ backend: new LocalBackend(useViewerStore) });
  const runtime = new ExtensionRuntime({ sdk, factory: createBimSandboxFactory({ sdk }) });
  t.after(() => runtime.disposeAll());
  const record: InstalledExtensionRecord = {
    id: extensionId, version: '0.0.1', installedAt: '2026-12-02T00:00:00.000Z',
    source: 'local', bundleHash: 'fixture', enabled: true, grantedCapabilities: [],
  };
  const bundle: Bundle = {
    manifest: {
      manifestVersion: 1, id: extensionId, name: 'Repro 3 geometry', description: 'Minimal reproduction',
      version: '0.0.1', license: 'MPL-2.0', engines: { ifcLiteSdk: '>=0.0.0' },
      capabilities: ['model.read'], activation: [`onCommand:${commandId}`],
      contributes: {
        commands: [{ id: commandId, title: 'Repro 3 geometry', icon: 'globe' }],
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

  await assert.rejects(invoke(repro), /geometry methods by name = none/);
  await runtime.deactivate(extensionId);
  record.grantedCapabilities = ['model.read'];
  await assert.rejects(invoke(repro), /geometry methods by name = .*model\.bounds/);

  const handler = `async function run(ctx) {
    const box = await ctx.bim.model.bounds(ctx.args.ref);
    const round = (point) => point.map((v) => Math.round(v * 10000) / 10000);
    return box && { min: round(box.min), max: round(box.max) };
  }`;
  const first = { modelId: 'bonsai', expressId: wall.expressId };
  // The unmodified Bonsai wall profile and extrusion in hello-wall.ifc.
  const wallBox = { min: [0, 0, 0], max: [10, 0.1, 3] };
  assert.deepEqual((await invoke(handler, { ref: first }))?.value, { type: 'fulfilled', value: wallBox });

  const snapshot = useViewerStore.getState();
  const model = snapshot.models.get(first.modelId);
  assert.ok(model);
  const second = { modelId: 'second', expressId: wall.expressId };
  const models = new Map(snapshot.models).set(second.modelId, { ...model, id: second.modelId, idOffset: 1_000_000 });
  const secondGeometry = {
    ...geometry,
    meshes: geometry.meshes.map((mesh) => ({
      ...mesh,
      expressId: toGlobalIdForRef(models, { modelId: second.modelId, expressId: mesh.expressId }),
    })),
    coordinateInfo: {
      ...geometry.coordinateInfo,
      wasmRtcOffset: { x: 400_000, y: 500_000, z: 60 },
    },
  };
  models.set(second.modelId, { ...models.get(second.modelId)!, geometryResult: secondGeometry });
  useViewerStore.setState({ models });
  const placement = useViewerStore.getState();
  placement.openReposition([second.modelId]);
  placement.previewModelTranslation([20, -7, 4]);
  placement.applyModelTranslation();

  assert.deepEqual((await invoke(handler, { ref: first }))?.value, { type: 'fulfilled', value: wallBox });
  assert.deepEqual((await invoke(handler, { ref: second }))?.value, { type: 'fulfilled', value: {
    min: [400020, 499993, 64], max: [400030, 499993.1, 67],
  } });
  const foreignId = toGlobalIdForRef(models, second);
  assert.deepEqual((await invoke(handler, { ref: { ...first, expressId: foreignId } }))?.value, {
    type: 'fulfilled', value: null,
  });

  useViewerStore.setState({ models: new Map(), activeModelId: null });
  assert.deepEqual((await invoke(handler, { ref: { ...first, modelId: 'default' } }))?.value, {
    type: 'fulfilled', value: wallBox,
  });
});
