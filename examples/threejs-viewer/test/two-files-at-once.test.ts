/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A second file while the first one is loading: only the second model may be in the scene (#16103). */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as THREE from 'three';
import { makeHall } from '../../../packages/create-ifc-lite/test/support/hall.js';
import { installNodeWorkers } from '../../../packages/create-ifc-lite/test/support/node-worker.js';
import { latestOnly, loadModel, type LoadedModel } from '../src/load-model.js';
import { createGeometryProcessor } from '../src/model-meshes.js';

const workers = installNodeWorkers();
const geometry = createGeometryProcessor();
before(() => geometry.init());
after(async () => { geometry.dispose(); await workers.stop(); });

const first = makeHall();
const second = makeHall({ posts: 40, beams: 5, at: { x: -80, y: 60 } });
const triangles = (root: THREE.Object3D): number => {
  let sum = 0;
  root.traverse((object) => { if (object instanceof THREE.Mesh) sum += object.geometry.getIndex()!.count / 3; });
  return sum;
};

for (const moment of ['right away', 'after the first batch'] as const) {
  test(`a second file ${moment}: only its own parts are in the scene`, async () => {
    const scene = new THREE.Scene();
    const shown: LoadedModel[] = [];
    let later: Promise<void> | undefined;
    const open = latestOnly(async (bytes: Uint8Array, signal) => {
      const model = await loadModel(scene, geometry, bytes, signal, () => {
        if (bytes === first.bytes && moment === 'after the first batch') later ??= open(second.bytes);
      });
      if (model) shown.push(model);
    });

    const started = open(first.bytes);
    if (moment === 'right away') later = open(second.bytes);
    await started;
    assert.ok(later, 'the first file has to deliver a batch');
    await later;

    assert.equal(shown.length, 1, 'the first load ends without a model');
    assert.deepEqual([...shown[0].partsByElement.keys()].sort(), [...second.places.keys()].sort());
    assert.deepEqual(scene.children.map((child) => child.uuid), [shown[0].root.uuid]);
    assert.equal(triangles(scene), second.places.size * 12);
  });
}

test('a load that fails does not block the next one', async () => {
  const done: string[] = [];
  const open = latestOnly(async (name: string) => {
    if (name === 'broken') throw new Error('not an IFC file');
    done.push(name);
  });
  await assert.rejects(open('broken'), /not an IFC file/);
  await open('good');
  assert.deepEqual(done, ['good']);
});

test('an element keeps all of its parts, so that a click can highlight all of them', async () => {
  const mesh = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const [frame, pane, wall] = [
    { ...mesh, expressId: 7, color: [0.5, 0.4, 0.3, 1] },
    { ...mesh, expressId: 7, color: [0.6, 0.7, 0.8, 0.3] },
    { ...mesh, expressId: 8, color: [1, 1, 1, 1] },
  ];
  const fake = { async *processAdaptive() { yield { type: 'batch', meshes: [frame, wall] }; yield { type: 'batch', meshes: [pane] }; } };
  const model = await loadModel(new THREE.Scene(), fake as never, new Uint8Array(), new AbortController().signal);
  assert.deepEqual(model?.partsByElement.get(7), [frame, pane]);
  assert.deepEqual(model?.partsByElement.get(8), [wall]);
});
