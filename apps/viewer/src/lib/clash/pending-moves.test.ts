/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14803: an ordinary mesh and a GPU instance of one storey get the same move. While it is still pending, a clash
 * run must read both where they will stand, which is where the real scene puts them once it applies the move.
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
import { gatherClashElements } from './gather-elements';

const LIFT = 7;

afterEach(() => {
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map(), pendingMeshTranslations: null });
});

type Heights = Record<number, number[]>;
const add = (heights: Heights, ref: number, y: number) => { (heights[ref] ??= []).push(Math.round(y * 1000) / 1000 + 0); };

const READERS: Record<string, () => Promise<Heights>> = {
  async 'the worker engine'() {
    const { count, refs, aabbs } = await buildClashCatalog();
    const heights: Heights = {};
    for (let i = 0; i < count; i++) add(heights, refs[i], aabbs[i * 6 + 1]);
    return heights;
  },
  async 'the main-thread engine'() {
    const heights: Heights = {};
    for (const { ref, positions } of (await gatherClashElements()).elements) {
      add(heights, ref, Math.min(...positions.filter((_, i) => i % 3 === 1)));
    }
    return heights;
  },
};

for (const [engine, read] of Object.entries(READERS)) {
  for (const snapshot of engine === 'the worker engine' ? [true, false] : [true]) {
    it(`${engine} reads an ordinary and an instanced wall at one height while their move is pending${snapshot ? '' : ', without a scene snapshot'}`, async () => {
      await seedCoincidentWalls(1);
      const model = useViewerStore.getState().models.get('A')!;
      const [flat, other] = model.geometryResult!.meshes;
      // Wall 2 is drawn as a GPU instance only.
      useViewerStore.setState({ models: new Map([['A', { ...model, geometryResult: { ...model.geometryResult!, meshes: [flat] } }]]) });
      const { scene } = appearanceInstanceScene([{ ...other, modelIndex: 0 } as MeshData], other);
      scene.addMeshData(flat);
      if (!snapshot) Object.defineProperty(scene, 'getInstancedClashSnapshot', { value: undefined });
      setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
      assert.deepEqual(await read(), { 1: [0], 2: [0] }, 'setup: both walls stand on the ground');

      const pending = new Map<number, [number, number, number]>([[1, [0, LIFT, 0]], [2, [0, LIFT, 0]]]);
      useViewerStore.setState({ pendingMeshTranslations: pending });
      const whilePending = await read();
      scene.translateMeshesForEntities(pending);
      useViewerStore.setState({ pendingMeshTranslations: null });
      assert.deepEqual(await read(), { 1: [LIFT], 2: [LIFT] }, 'setup: the scene moves both');
      assert.deepEqual(whilePending, { 1: [LIFT], 2: [LIFT] });
    });
  }
}
