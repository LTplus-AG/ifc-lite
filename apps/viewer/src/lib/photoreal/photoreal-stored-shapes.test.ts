/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { storedSceneDrawn } from '@/lib/geometry-backing/stored-scene-read';
import { drawnModelsRead } from './photoreal-stored-shapes.js';

const drawn = (id: string) => storedSceneDrawn({ id, name: id });
/** Start to wait; `over` tells whether the wait has ended by now. */
function wait(signal = new AbortController().signal) {
  const state = { over: false };
  const done = drawnModelsRead(signal)?.then(() => { state.over = true; });
  assert.ok(done, 'a model waits');
  return { done, over: async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); return state.over; } };
}

it('#14932 nobody waits when every drawn model was read', () => {
  assert.equal(drawnModelsRead(new AbortController().signal), undefined);
});

it('#14932 the wait goes on for the other models when the drawing of one is withdrawn', async () => {
  const first = drawn('first'), second = drawn('second'), waiting = wait();
  first(false);
  assert.equal(await waiting.over(), false, 'the second model is still being read');
  second(true);
  await waiting.done;
});

it('#14932 the wait goes on for a model that is drawn while another one is read', async () => {
  const first = drawn('first'), waiting = wait(), second = drawn('second');
  first(true);
  assert.equal(await waiting.over(), false, 'the second model is still being read');
  second(false);
  await waiting.done;
});

it('#14932 a cancelled caller stops waiting, with its reason; the others go on', async () => {
  const read = drawn('model'), caller = new AbortController(), cancelled = wait(caller.signal), waiting = wait();
  caller.abort(new Error('cancelled'));
  await assert.rejects(cancelled.done, /cancelled/);
  assert.equal(await waiting.over(), false);
  read(true);
  await waiting.done;
});
