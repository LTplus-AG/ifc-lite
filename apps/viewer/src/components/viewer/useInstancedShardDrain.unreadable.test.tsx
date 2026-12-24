/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A shard that cannot be read used to be dropped with the console line of a
 * failed upload ("device lost?"), so nobody learned that part of the model was
 * missing. The user is told now, once per load, and equally when the upload of a
 * part fails (#14581): its elements are in no flat mesh, so nothing draws them.
 */
import '@/test/setup-dom.js';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { buildShardBytes } from '@/test/instanced-shard-fixture.js';
import { cleanup, render } from '@/test/render.js';
import { getToasts, dismiss } from '@/components/ui/toast-store';
import { completeInstancedShardSupply, discardInstancedShards, enqueueInstancedShards, instancedShardDrops, instancedShardSupplyToken, subscribeInstancedShardSupply } from '@/store/instancedShardQueue';
import { useInstancedShardDrain, type InstancedShardDrainParams } from './useInstancedShardDrain.js';

const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };

function View({ renderer }: { renderer: Renderer }) {
  const params: InstancedShardDrainParams = {
    rendererRef: useRef<Renderer | null>(renderer), isInitialized: true, gpuRecoveryEpoch: 0, geometryKernel: 'exact', geometry: null,
    cameraFittedRef: useRef(true), cameraSnapshotRef: useRef(null), geometryBoundsRef: useRef(box),
    finalBoundsRefittedRef: useRef(true), lastFitPolicyKindRef: useRef(null), lastGeometryRef: useRef(null),
  };
  useInstancedShardDrain(params);
  return null;
}
function mount() {
  const native = appearanceInstanceScene([]);
  render(<View renderer={{ getScene: () => native.scene, getGPUDevice: () => native.device, requestRender() {} } as unknown as Renderer} />);
  return native.scene;
}
async function load(shards: ArrayBuffer[], token = instancedShardSupplyToken('m')) {
  await act(async () => {
    enqueueInstancedShards('m', shards, token);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const messages = () => getToasts().map((toast) => toast.message);

afterEach(() => { cleanup(); mock.restoreAll(); discardInstancedShards(); for (const toast of getToasts()) dismiss(toast.id); });

it('tells the user once per load that a part is missing, and draws the rest', async () => {
  const error = mock.method(console, 'error', () => {});
  const scene = mount();
  const before = instancedShardDrops();
  await load([new ArrayBuffer(12), buildShardBytes(31), new ArrayBuffer(12)]);
  await load([new ArrayBuffer(12)]);
  assert.equal(scene.getInstancedEntityBounds(31)?.max.x, 1, 'the readable shard is drawn');
  assert.equal(messages().length, 1);
  assert.match(messages()[0], /Part of “m” could not be read/);
  assert.equal(error.mock.callCount(), 3);
  assert.deepEqual({ ...instancedShardDrops() }, { ...before, unreadable: 3 });

  for (const again of [() => discardInstancedShards(), () => discardInstancedShards('m')]) { // a new session, or the model removed
    again();
    for (const toast of getToasts()) dismiss(toast.id);
    await load([new ArrayBuffer(12)]);
    assert.equal(messages().length, 1, 'the same model id is a new load');
  }
});

it('still takes the later parts of a load after one that could not be read, but never calls it whole', async () => {
  mock.method(console, 'error', () => {});
  const scene = mount();
  const before = instancedShardDrops();
  const token = instancedShardSupplyToken('m'); // captured when the load begins, as every streaming producer does
  await load([new ArrayBuffer(12)], token);
  await load([buildShardBytes(32)], token);
  assert.equal(scene.getInstancedEntityBounds(32)?.max.x, 1, 'the later part is drawn');
  assert.equal(instancedShardDrops().superseded, before.superseded);
  let whole = 0;
  const stop = subscribeInstancedShardSupply(() => { whole++; });
  completeInstancedShardSupply('m', 2, token);
  stop();
  assert.equal(whole, 0);

  discardInstancedShards('m');
  await load([buildShardBytes(33)], token);
  assert.equal(scene.getInstancedEntityBounds(33), null, 'a load whose model was removed is still refused');
  assert.equal(instancedShardDrops().superseded, before.superseded + 1);
});

it('#14581 tells the user when the upload of a part failed, once per load, and draws the rest', async () => {
  const warn = mock.method(console, 'warn', () => {});
  const scene = mount();
  const upload = mock.method(scene, 'addInstancedShard', () => { throw new Error('the device is gone'); });
  await load([buildShardBytes(31), buildShardBytes(32)]);
  upload.mock.restore();
  await load([buildShardBytes(33)]);
  assert.equal(scene.getInstancedEntityBounds(33)?.max.x, 1, 'the next part is drawn');
  assert.deepEqual(messages(), ['Part of “m” could not be read and is missing from the 3D view. Try opening the file again.']);
  assert.ok(warn.mock.calls.some((call) => String(call.arguments[0]).includes('upload failed')));
});
