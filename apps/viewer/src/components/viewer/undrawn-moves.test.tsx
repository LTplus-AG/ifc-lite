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
import { MutablePropertyView } from '@ifc-lite/mutations';
import { getToasts } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { forgetNotices } from '@/lib/remesh/remesh-notices';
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
    const { model } = await load(t), view = new MutablePropertyView(null, 'hidden');
    view.setExpressIdWatermark(49);
    assert.equal(view.createEntity('IfcWall', []).expressId, 50, 'setup');
    const made = triangle(150); // above the ids of the hidden model, which end at 109
    const hidden = { ...model, id: 'hidden', idOffset: 100, visible: false, geometryResult: { ...model.geometryResult!, meshes: [made] } };
    const failed = failedFederatedProcessedModel({ id: 'failed', name: 'failed', processedModel: { bytes: 1 } as never, message: '' });
    assert.deepEqual([failed.idOffset, failed.maxExpressId], [0, 0], 'setup: it has no ids');
    await addTo(model, [], [failed, hidden]);
    if (known) useViewerStore.setState({ mutationViews: new Map([['hidden', view]]) });
    assert.deepEqual(useViewerStore.getState().resolveGlobalIdFromModels(150), known ? { modelId: 'hidden', expressId: 50 } : null, 'setup');
    await move([[150, [0, 7, 0]]]);
    assert.deepEqual(at(made), [0, 7, 0]);
    await turn(150);
    assert.deepEqual([at(made), at(model.geometryResult!.meshes.find(({ expressId }) => expressId === FLAT)!)], [[5, 7, 5], [0, 0, 0]]);
  });
}

it('warns about the merged part of an unowned element while moving its dedicated shape (#14992)', async (t) => {
  const { model } = await load(t);
  const dedicated = triangle(150);
  const shared = { ...triangle(101), entityIds: Uint32Array.of(101, 150, 150) };
  const hidden = { ...model, id: 'streaming', idOffset: 100, visible: false,
    geometryResult: { ...model.geometryResult!, meshes: [dedicated, shared] } };
  await addTo(model, [], [hidden]);
  assert.equal(useViewerStore.getState().resolveGlobalIdFromModels(150), null, 'the new id is outside both model ranges');
  forgetNotices(hidden.id);
  t.after(() => forgetNotices(hidden.id));
  const lastNotice = Math.max(-1, ...getToasts().map(({ seq }) => seq));
  await move([[150, [0, 7, 0]]]);
  assert.deepEqual(at(dedicated), [0, 7, 0]);
  assert.deepEqual(at(shared), [0, 0, 0]);
  assert.ok(getToasts().some(({ seq, message }) => seq > lastNotice && message === resolve('remesh.refused.colourMerged')));
});

it('after a release, the steps of a drag look for its shapes once, until the list or the ids change', async (t) => {
  const loaded = await load(t), { model } = loaded;
  await loaded.release();
  const part = triangle(5);
  await addTo(model, [part]);
  let walks = 0;
  const watch = () => {
    const { meshes } = useViewerStore.getState().models.get(model.id)!.geometryResult!, walk = meshes[Symbol.iterator].bind(meshes);
    Object.defineProperty(meshes, Symbol.iterator, { configurable: true, value: () => { walks++; return walk(); } });
  };
  const drag = async (id: number, steps: number) => { walks = 0; for (let step = 0; step < steps; step++) await move([[id, [0, 1, 0]]]); return walks; };
  watch();
  const first = await drag(5, 1);
  assert.ok(first > 0, 'setup: the list is watched');
  assert.equal(await drag(5, 5), 0, 'both the merged-id and shape indexes stay warm across the drag (#14992)');
  assert.deepEqual(at(part), [0, 6, 0]);

  const added = triangle(5);
  await addTo(useViewerStore.getState().models.get(model.id)!, [added]); // another list
  await drag(5, 2);
  assert.deepEqual([at(part), at(added)], [[0, 8, 0], [0, 2, 0]]);

  await act(async () => { // the ids move with the offset of the model, in the same list
    const now = useViewerStore.getState().models.get(model.id)!;
    for (const mesh of now.geometryResult!.meshes) mesh.expressId += 100;
    useViewerStore.setState({ models: new Map([[model.id, { ...now, idOffset: 100 }]]) });
  });
  await drag(105, 2);
  await drag(5, 1); // nobody's now
  assert.deepEqual([at(part), at(added)], [[0, 10, 0], [0, 4, 0]]);
});
