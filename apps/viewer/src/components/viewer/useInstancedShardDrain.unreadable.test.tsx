/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A shard that cannot be read used to be dropped with the console line of a
 * failed upload ("device lost?"), so nobody learned that part of the model was
 * missing. The user is told now, once per load, and the producer hears of it.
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
import { discardInstancedShards, enqueueInstancedShards, instancedShardGeneration, instancedShardDrops } from '@/store/instancedShardQueue';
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
async function load(shards: ArrayBuffer[], onUnreadable?: () => void) {
  await act(async () => {
    enqueueInstancedShards('m', shards, instancedShardGeneration(), onUnreadable);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const messages = () => getToasts().map((toast) => toast.message);

afterEach(() => { cleanup(); mock.restoreAll(); discardInstancedShards(); for (const toast of getToasts()) dismiss(toast.id); });

it('tells the user once per load that a part is missing, and draws the rest', async () => {
  const error = mock.method(console, 'error', () => {});
  const scene = mount();
  const before = instancedShardDrops();
  let told = 0;
  await load([new ArrayBuffer(12), buildShardBytes(31), new ArrayBuffer(12)], () => { told++; });
  await load([new ArrayBuffer(12)]);
  assert.equal(scene.getInstancedEntityBounds(31)?.max.x, 1, 'the readable shard is drawn');
  assert.equal(messages().length, 1);
  assert.match(messages()[0], /Part of “m” could not be read/);
  assert.equal(told, 2, 'the producer hears of each unreadable shard');
  assert.equal(error.mock.callCount(), 3);
  assert.deepEqual({ ...instancedShardDrops() }, { ...before, unreadable: 3 });

  discardInstancedShards(); // a new session: the same model id is a new load
  await load([new ArrayBuffer(12)]);
  assert.equal(error.mock.callCount(), 4);
  assert.equal(instancedShardDrops().unreadable, 4);
});

it('keeps a failed upload apart: no message about the data, and the producer keeps its entry', async () => {
  const warn = mock.method(console, 'warn', () => {});
  const scene = mount();
  mock.method(scene, 'addInstancedShard', () => { throw new Error('the device is gone'); });
  let told = 0;
  await load([buildShardBytes(31)], () => { told++; });
  assert.deepEqual(messages(), []);
  assert.equal(told, 0);
  assert.ok(warn.mock.calls.some((call) => String(call.arguments[0]).includes('upload failed')));
});
