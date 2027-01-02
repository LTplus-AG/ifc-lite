/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A second file while the first one is loading: only the second model may be in the scene (#16103). */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NullEngine } from '@babylonjs/core';
import { makeHall } from '../../../packages/create-ifc-lite/test/support/hall.js';
import { installNodeWorkers } from '../../../packages/create-ifc-lite/test/support/node-worker.js';
import { createIfcScene } from '../src/ifc-to-babylon.js';
import { latestOnly, loadModel, type LoadedModel } from '../src/load-model.js';
import { createGeometryProcessor } from '../src/model-meshes.js';

const workers = installNodeWorkers();
const geometry = createGeometryProcessor();
const engine = new NullEngine();
before(() => geometry.init());
after(async () => { engine.dispose(); geometry.dispose(); await workers.stop(); });

const first = makeHall();
const second = makeHall({ posts: 40, beams: 5, at: { x: -80, y: 60 } });

for (const moment of ['right away', 'after the first batch', 'while the page paints the first batch'] as const) {
  test(`a second file ${moment}: only its own parts are in the scene`, async () => {
    const scene = createIfcScene(engine);
    const shown: LoadedModel[] = [];
    let later: Promise<void> | undefined;
    const open = latestOnly(async (bytes: Uint8Array, signal) => {
      const model = await loadModel(scene, geometry, bytes, signal, async () => {
        if (bytes !== first.bytes || moment === 'right away') return;
        if (moment === 'while the page paints the first batch') await new Promise((painted) => setTimeout(painted, 20));
        later ??= open(second.bytes);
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
    assert.deepEqual(scene.rootNodes.map((node) => node.uniqueId), [shown[0].root.uniqueId]);
    assert.equal(scene.meshes.reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0), second.places.size * 12);
    scene.dispose();
  });
}
