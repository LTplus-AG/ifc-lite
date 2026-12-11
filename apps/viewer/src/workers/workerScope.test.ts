/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { isDedicatedWorkerScope, postWorkerMessage } from './workerScope.js';

function stubGlobal(t: TestContext, name: 'self' | 'window', value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

// W1-16c: worker modules can be loaded outside a dedicated worker.
test('rejects missing worker globals and non-callable postMessage', (t) => {
  stubGlobal(t, 'window', undefined);
  stubGlobal(t, 'self', undefined);
  assert.equal(isDedicatedWorkerScope(), false);
  assert.throws(() => postWorkerMessage('reply'), /no postMessage function/);
  Object.defineProperty(globalThis, 'self', { value: { postMessage: null } });
  assert.equal(isDedicatedWorkerScope(), false);
});

test('rejects the window even though it has postMessage', (t) => {
  const page = { postMessage: t.mock.fn() };
  stubGlobal(t, 'self', page);
  stubGlobal(t, 'window', page);
  assert.equal(isDedicatedWorkerScope(), false);
});

test('posts with the worker as receiver and forwards the transfer list', (t) => {
  const postMessage = t.mock.fn<(message: unknown, transfer?: Transferable[]) => void>();
  const worker = { postMessage };
  const bytes = new ArrayBuffer(8);
  const transfer = [bytes];
  stubGlobal(t, 'window', undefined);
  stubGlobal(t, 'self', worker);
  assert.equal(isDedicatedWorkerScope(), true);
  postWorkerMessage('ready');
  postWorkerMessage(bytes, transfer);
  assert.deepEqual(postMessage.mock.calls.map((call) => call.arguments), [['ready'], [bytes, transfer]]);
  assert.ok(postMessage.mock.calls.every((call) => call.this === worker));
  assert.equal(postMessage.mock.calls[1].arguments[1], transfer);
});
