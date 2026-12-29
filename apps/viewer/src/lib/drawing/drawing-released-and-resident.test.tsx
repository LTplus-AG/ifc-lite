/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15013: one drawing of a model whose shapes were freed from memory and a second one that was loaded after that and is
 * still in memory. Both have ordinary and repeated shapes. The scene, the stored copy and the release are the real ones.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { sceneGeometryReleased } from '@/lib/geometry-backing/scene-released';
import { useViewerStore } from '@/store';
import { FLAT, INSTANCED, SECOND, addMesh, addSecond, at, cleanUp, load, move, queueExploded, triangle } from '@/test/moved-shapes-fixture';
import { liveDrawingGeometry } from './drawing-geometry-context';

afterEach(cleanUp);

/** A stored model whose elements have a class: the drawing asks for it. */
async function loadTyped(...args: Parameters<typeof load>) {
  const loaded = await load(...args);
  Object.assign(loaded.model.ifcDataStore!, { entities: { getTypeName: () => 'IfcColumn' } });
  return loaded;
}

/** Every shape one pass of the drawing cuts, as `id: place`, in the order of the ids. */
async function drawn(): Promise<[number, number[]][]> {
  const { models } = useViewerStore.getState();
  const geometry = await liveDrawingGeometry([...models.values()].flatMap(({ geometryResult }) => geometryResult!.meshes), () => true);
  assert.equal(geometry.isEmpty(({ expressId }) => expressId === SECOND + INSTANCED, { instanced: true }), false, 'it knows the shapes in memory');
  assert.equal(geometry.isEmpty(({ expressId }) => expressId === INSTANCED, { instanced: true }), false, 'and the freed ones');
  const shapes: [number, number[]][] = [];
  for await (const batch of geometry.source(() => true, { instanced: true }).pass('geometry')) {
    for (const mesh of batch) {
      assert.ok(mesh.positions.length > 0, `shape ${mesh.expressId} is not empty`);
      shapes.push([mesh.expressId, at(mesh)]);
    }
  }
  return shapes.sort(([a], [b]) => a - b);
}

const PLACES: [number, number[]][] = [[FLAT, [0, 0, 0]], [INSTANCED, [0, 0, 0]], [SECOND + FLAT, [0, 0, 0]], [SECOND + INSTANCED, [3, 0, 0]]];

for (const freed of [false, true]) {
  it(`#15013 a drawing has each shape of two models once, ${freed ? 'the first one freed before the second one joined' : 'both in memory'}`, async (t) => {
    const loaded = await loadTyped(t);
    if (freed) await loaded.release();
    await addSecond(loaded);
    if (!freed) loaded.scene.addMeshData(loaded.mesh);
    assert.equal(loaded.mesh.positions.length, freed ? 0 : 9, 'setup');
    assert.equal(sceneGeometryReleased(loaded.renderer), false, 'setup: the scene as a whole is in memory');
    assert.deepEqual(await drawn(), PLACES);
  });
}

it('#15013 after a switch of Exploded the drawing has the freed shapes at their new height', async (t) => {
  const loaded = await loadTyped(t);
  await loaded.release();
  await addSecond(loaded);
  await act(async () => queueExploded(7, loaded));
  assert.deepEqual(await drawn(), PLACES.map(([id, [x, y, z]]) => [id, [x, id < SECOND ? y + 7 : y, z]]));
});

it('#15013 a shape in memory that joined a freed model is drawn where it was moved to', async (t) => {
  // Released by the app: nothing here completes a stored copy, as nothing in the app does.
  const loaded = await loadTyped(t, 0, undefined, true), made = triangle(5);
  await loaded.release();
  await addSecond(loaded);
  await addMesh(loaded, made);
  const withMade = (place: number[]) => [...PLACES, [5, place] as const].sort(([a], [b]) => a - b);
  assert.deepEqual(await drawn(), withMade([0, 0, 0]), 'setup: stored with its model');
  await move([[5, [1, 7, -2]]]);
  assert.deepEqual(at(made), [1, 7, -2], 'setup: the scene moved it');
  assert.deepEqual(await drawn(), withMade([1, 7, -2]));
});
