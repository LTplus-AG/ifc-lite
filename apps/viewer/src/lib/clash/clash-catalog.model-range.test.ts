/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14803: a model's id range decides which instances in the scene are its own. If the range grows while the worker
 * engine collects the elements, instances already skipped are missing, so that collection must not be used.
 */

import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { useViewerStore } from '@/store';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { seedCoincidentWalls } from '@/test/clash-run-fixture';
import { buildClashCatalog } from './clash-catalog';

afterEach(() => {
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map() });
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
