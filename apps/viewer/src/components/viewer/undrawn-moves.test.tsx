/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14952: every shape in memory that the scene does not hold moves and turns with its element, once. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { failedFederatedProcessedModel } from '@/hooks/ingest/processedModel';
import { useViewerStore, type FederatedModel } from '@/store';
import { FLAT, INSTANCED, at, cleanUp, load, move, triangle } from '@/test/moved-shapes-fixture';

afterEach(async () => { await cleanUp(); useViewerStore.setState({ mutationViews: new Map() }); });

const turn = (id: number) => act(async () => { useViewerStore.getState().setPendingMeshRotations(new Map([[id, { angle: Math.PI / 2, pivot: [5, 0, 0] }]])); });
const addTo = (model: FederatedModel, meshes: MeshData[], also: FederatedModel[] = []) => act(async () => useViewerStore.setState({ models: new Map([
  { ...model, geometryResult: { ...model.geometryResult!, meshes: [...model.geometryResult!.meshes, ...meshes] } }, ...also].map((m) => [m.id, m] as const)) }));

it('after a release, the parts of a repeated element that are in memory move and turn once each', async (t) => {
  const loaded = await load(t), { scene, model } = loaded;
  await loaded.release();
  const drawn = triangle(INSTANCED), sharing = { ...drawn }, alone = triangle(INSTANCED), sharingAlone = { ...alone };
  await addTo(model, [alone, drawn, sharing, sharingAlone]);
  const instance = () => scene.getInstancedEntityBounds(INSTANCED)!.min.y, before = instance();
  scene.addMeshData(drawn); // the scene holds this part, and the repeated shape
  assert.ok(scene.isInstancedEntity(INSTANCED), 'setup');
  const parts = () => [drawn, sharing, alone, sharingAlone].map(at);
  await move([[INSTANCED, [0, 7, 0]]]);
  assert.deepEqual([parts(), instance() - before], [Array(4).fill([0, 7, 0]), 7]);
  await turn(INSTANCED);
  assert.deepEqual(parts(), Array(4).fill([5, 7, 5]));
});

for (const known of [false, true]) {
  it(`an element made in a hidden model moves and turns next to a model that could not be opened${known ? ', as an edit of its model' : ''}`, async (t) => {
    const { model } = await load(t), made = triangle(150); // above the ids of the hidden model, which end at 109
    const hidden = { ...model, id: 'hidden', idOffset: 100, visible: false, geometryResult: { ...model.geometryResult!, meshes: [made] } };
    const failed = failedFederatedProcessedModel({ id: 'failed', name: 'failed', processedModel: { bytes: 1 } as never, message: '' });
    assert.deepEqual([failed.idOffset, failed.maxExpressId], [0, 0], 'setup: it has no ids');
    if (known) useViewerStore.setState({ mutationViews: new Map([['hidden', { getNewEntity: (id: number) => (id === 50 ? {} : null) }]]) } as never);
    await addTo(model, [], [failed, hidden]);
    assert.deepEqual(useViewerStore.getState().resolveGlobalIdFromModels(150), known ? { modelId: 'hidden', expressId: 50 } : null, 'setup');
    await move([[150, [0, 7, 0]]]);
    assert.deepEqual(at(made), [0, 7, 0]);
    await turn(150);
    assert.deepEqual([at(made), at(model.geometryResult!.meshes.find(({ expressId }) => expressId === FLAT)!)], [[5, 7, 5], [0, 0, 0]]);
  });
}
