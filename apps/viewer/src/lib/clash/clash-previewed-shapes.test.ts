/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14813: an appearance preview hides a repeated shape in the scene while it draws a replacement. A clash run over
 * several models reads the scene model by model, so a preview that starts in between must not take the shape out of it.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { Renderer } from '@ifc-lite/renderer';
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
});

const PREVIEW_OPEN = /“B\.ifc” could not be read.* apply or cancel it first/;
const READERS = {
  'the worker engine': async () => [...(await buildClashCatalog()).refs].sort((a, b) => a - b),
  'the engine without workers': async () => (await gatherClashElements()).elements.map(({ ref }) => ref).sort((a, b) => a - b),
};

/** Walls 1 and 2 are meshes of model A; walls 101 and 102 of model B, the last one drawn as a repeated shape only. */
async function twoModels() {
  await seedCoincidentWalls(2, 4);
  const { models } = useViewerStore.getState(), b = models.get('B')!;
  const [flat, repeated] = b.geometryResult!.meshes;
  useViewerStore.setState({ models: new Map(models).set('B', { ...b, geometryResult: { ...b.geometryResult!, meshes: [flat] } }) });
  const owner = modelIndices(useViewerStore.getState().models).get('B')!;
  const { scene } = appearanceInstanceScene([{ ...repeated, modelIndex: owner } as MeshData], repeated);
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
  return { repeated, preview: scene.retainInstancedOccurrence(102, owner) };
}

/** Call `during` once, when an element of A is looked at. */
function whileReadingA(t: TestContext, during: () => void): () => number {
  const { entities } = useViewerStore.getState().models.get('A')!.ifcDataStore!, getGlobalId = entities.getGlobalId.bind(entities);
  let calls = 0;
  t.mock.method(entities, 'getGlobalId', (id: number) => { if (!calls++) during(); return getGlobalId(id); });
  return () => calls;
}

it('a preview that starts while the first model is read takes no shape of the second out of a worker run', async (t) => {
  const { preview } = await twoModels();
  const read = READERS['the worker engine'];
  assert.deepEqual(await read(), [1, 2, 101, 102], 'setup: every wall is in the run');
  const calls = whileReadingA(t, () => preview.setSuppressed(true));
  assert.deepEqual(await read(), [1, 2, 101, 102]);
  assert.ok(calls() > 0, 'setup: the preview started');
});

it('without workers, such a run refuses and says what to do', async (t) => {
  const { preview } = await twoModels();
  const read = READERS['the engine without workers'];
  assert.deepEqual(await read(), [1, 2, 101, 102], 'setup: every wall is in the run');
  const calls = whileReadingA(t, () => preview.setSuppressed(true));
  await assert.rejects(read(), PREVIEW_OPEN);
  assert.ok(calls() > 0, 'setup: the preview started');
});

for (const [what, read] of Object.entries(READERS)) {
  it(`${what} refuses while a preview is open, and only then`, async () => {
    const { preview, repeated } = await twoModels();
    preview.setSuppressed(true);
    await assert.rejects(read(), PREVIEW_OPEN);

    const b = useViewerStore.getState().models.get('B')!, { geometryResult } = b;
    const meshes = (list: MeshData[]) => useViewerStore.setState(({ models }) => ({ models: new Map(models).set('B', { ...b, geometryResult: { ...geometryResult!, meshes: list } }) }));
    meshes([...geometryResult!.meshes, repeated]);
    assert.deepEqual(await read(), [1, 2, 101, 102], 'applied: the replacement is a mesh of the model');

    meshes(geometryResult!.meshes);
    const edits = new MutablePropertyView(b.ifcDataStore?.properties ?? null, 'B');
    useViewerStore.setState({ mutationViews: new Map([['B', edits]]) });
    assert.ok(edits.deleteEntity(2));
    assert.deepEqual(await read(), [1, 2, 101], 'deleted: it is meant to be gone');

    useViewerStore.setState({ mutationViews: new Map() });
    preview.setSuppressed(false);
    assert.deepEqual(await read(), [1, 2, 101, 102], 'cancelled');
  });
}
