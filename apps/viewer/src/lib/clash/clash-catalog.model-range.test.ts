/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14803: a model's id range decides which instances in the scene are its own. If the range grows while the worker
 * engine collects the elements, instances already skipped are missing, so that collection must not be used.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { Renderer } from '@ifc-lite/renderer';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { useViewerStore } from '@/store';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { seedCoincidentWalls } from '@/test/clash-run-fixture';
import { buildClashCatalog } from './clash-catalog';
import { gatherClashElements } from './gather-elements';

afterEach(() => {
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map(), mutationViews: new Map() });
  federationRegistry.clear();
});

it('a range that grows after an instance was skipped ends the collection', async () => {
  await seedCoincidentWalls(1);
  const model = useViewerStore.getState().models.get('A')!;
  const [flat, other] = model.geometryResult!.meshes;
  // Wall 2 is drawn as a GPU instance only, and the range still ends at wall 1.
  useViewerStore.setState({ models: new Map([['A', { ...model, maxExpressId: 1, geometryResult: { ...model.geometryResult!, meshes: [flat] } }]]) });
  const { scene } = appearanceInstanceScene([{ ...other, modelIndex: 0 } as MeshData], other);
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
  assert.deepEqual([...(await buildClashCatalog()).refs], [1], 'setup: wall 2 is outside the range');

  const takeSnapshot = scene.getInstancedClashSnapshot.bind(scene);
  let grown = 0;
  scene.getInstancedClashSnapshot = () => {
    const snapshot = takeSnapshot();
    const entries = snapshot.entityMap.entries.bind(snapshot.entityMap);
    const entityMap = new Map(snapshot.entityMap);
    Object.defineProperty(entityMap, Symbol.iterator, { value: function* () {
      yield* entries();
      if (!grown++) useViewerStore.getState().updateModel('A', { maxExpressId: 2 });
    } });
    return { ...snapshot, entityMap };
  };
  await assert.rejects(buildClashCatalog(), /models changed during the run/);
  assert.equal(grown, 1, 'setup: the range grew after the instances were looked at');
  assert.deepEqual([...(await buildClashCatalog()).refs].sort(), [1, 2], 'the next run finds both walls');
});

// #14813: an appearance preview hides a repeated shape in the scene while it draws a replacement. A run over several
// models reads the scene model by model, so a preview that starts in between must not take the shape out of it.
const PREVIEW_OPEN = /“B\.ifc” could not be read.* apply or cancel it first/;
const READERS = {
  'the worker engine': async () => [...(await buildClashCatalog()).refs].sort((a, b) => a - b),
  'the engine without workers': async () => (await gatherClashElements()).elements.map(({ ref }) => ref).sort((a, b) => a - b),
};

/** Walls 1 and 2 are meshes of model A. `ofB`: the two walls of model B, the last one drawn as a repeated shape only. */
async function twoModels() {
  await seedCoincidentWalls(2, 4);
  const { models, registerModelOffset } = useViewerStore.getState(), b = models.get('B')!;
  // Registered as a load does it: the ids of a run come from the registry, which knows no model by itself.
  registerModelOffset('A', models.get('A')!.maxExpressId);
  const idOffset = registerModelOffset('B', b.maxExpressId);
  const [flat, repeated] = b.geometryResult!.meshes.map((mesh, i) => ({ ...mesh, expressId: idOffset + i + 1 }));
  useViewerStore.setState({ models: new Map(models).set('B', { ...b, idOffset, geometryResult: { ...b.geometryResult!, meshes: [flat] } }) });
  const owner = modelIndices(useViewerStore.getState().models).get('B')!;
  const { scene } = appearanceInstanceScene([{ ...repeated, modelIndex: owner } as MeshData], repeated);
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
  return { repeated, preview: scene.retainInstancedOccurrence(repeated.expressId, owner), ofB: [flat.expressId, repeated.expressId] };
}

/** Call `during` once, when an element of A is looked at. */
function whileReadingA(t: TestContext, during: () => void): () => number {
  const { entities } = useViewerStore.getState().models.get('A')!.ifcDataStore!, getGlobalId = entities.getGlobalId.bind(entities);
  let calls = 0;
  t.mock.method(entities, 'getGlobalId', (id: number) => { if (!calls++) during(); return getGlobalId(id); });
  return () => calls;
}

it('a preview that starts while the first model is read takes no shape of the second out of a worker run', async (t) => {
  const { preview, ofB } = await twoModels();
  const read = READERS['the worker engine'];
  assert.deepEqual(await read(), [1, 2, ...ofB], 'setup: every wall is in the run');
  const calls = whileReadingA(t, () => preview.setSuppressed(true));
  assert.deepEqual(await read(), [1, 2, ...ofB]);
  assert.ok(calls() > 0, 'setup: the preview started');
});

it('without workers, such a run refuses and says what to do', async (t) => {
  const { preview, ofB } = await twoModels();
  const read = READERS['the engine without workers'];
  assert.deepEqual(await read(), [1, 2, ...ofB], 'setup: every wall is in the run');
  const calls = whileReadingA(t, () => preview.setSuppressed(true));
  await assert.rejects(read(), PREVIEW_OPEN);
  assert.ok(calls() > 0, 'setup: the preview started');
});

for (const [what, read] of Object.entries(READERS)) {
  it(`${what} refuses while a preview is open, and only then`, async () => {
    const { preview, repeated, ofB } = await twoModels();
    preview.setSuppressed(true);
    await assert.rejects(read(), PREVIEW_OPEN);

    const b = useViewerStore.getState().models.get('B')!, { geometryResult } = b;
    const meshes = (list: MeshData[]) => useViewerStore.setState(({ models }) => ({ models: new Map(models).set('B', { ...b, geometryResult: { ...geometryResult!, meshes: list } }) }));
    meshes([...geometryResult!.meshes, repeated]);
    assert.deepEqual(await read(), [1, 2, ...ofB], 'applied: the replacement is a mesh of the model');

    meshes(geometryResult!.meshes);
    const edits = new MutablePropertyView(b.ifcDataStore?.properties ?? null, 'B');
    useViewerStore.setState({ mutationViews: new Map([['B', edits]]) });
    assert.ok(edits.deleteEntity(2));
    assert.deepEqual(await read(), [1, 2, ofB[0]], 'deleted: it is meant to be gone');

    useViewerStore.setState({ mutationViews: new Map() });
    preview.setSuppressed(false);
    assert.deepEqual(await read(), [1, 2, ...ofB], 'cancelled');
  });
}
