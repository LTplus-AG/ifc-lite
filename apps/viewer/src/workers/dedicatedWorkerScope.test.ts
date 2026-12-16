/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { dedicatedWorkerScope } from './dedicatedWorkerScope.js';
import type { ManifestRegexWorkerResponse } from './manifestRegex.worker.js';

function stubGlobal(t: TestContext, name: 'self' | 'window', value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

test('#13379 dedicatedWorkerScope attaches handlers to self and forwards postMessage with receiver and transfer', (t) => {
  const postMessage = t.mock.fn<(message: unknown, transfer?: Transferable[]) => void>();
  const worker: {
    postMessage: typeof postMessage;
    onmessage?: unknown;
    onmessageerror?: unknown;
  } = { postMessage };
  stubGlobal(t, 'window', undefined);
  stubGlobal(t, 'self', worker);

  const scope = dedicatedWorkerScope<{ kind: string }>();
  const onMessage = (_event: MessageEvent<{ kind: string }>) => {};
  const onMessageError = (_event: MessageEvent) => {};
  scope.onmessage = onMessage;
  scope.onmessageerror = onMessageError;

  assert.equal(scope.onmessage, onMessage);
  assert.equal(worker.onmessage, onMessage);
  assert.equal(scope.onmessageerror, onMessageError);
  assert.equal(worker.onmessageerror, onMessageError);

  const bytes = new ArrayBuffer(16);
  const transfer = [bytes];
  scope.postMessage({ ok: true });
  scope.postMessage({ ok: true, bytes }, transfer);

  assert.deepEqual(postMessage.mock.calls.map((call) => call.arguments), [[{ ok: true }], [{ ok: true, bytes }, transfer]]);
  assert.ok(postMessage.mock.calls.every((call) => call.this === worker));
  assert.equal(postMessage.mock.calls[1].arguments[1], transfer);

  scope.onmessage = null;
  scope.onmessageerror = null;
  assert.equal(worker.onmessage, null);
  assert.equal(worker.onmessageerror, null);
});

test('#13379 dedicatedWorkerScope refuses to clobber window handlers on main thread and refuses missing postMessage', (t) => {
  const existingMessage = () => {};
  const existingError = () => {};
  const page = {
    postMessage: t.mock.fn(),
    onmessage: existingMessage,
    onmessageerror: existingError,
  };
  stubGlobal(t, 'self', page);
  stubGlobal(t, 'window', page);

  const scope = dedicatedWorkerScope();
  scope.onmessage = () => {};
  scope.onmessageerror = () => {};
  assert.equal(scope.onmessage, null);
  assert.equal(scope.onmessageerror, null);
  assert.equal(page.onmessage, existingMessage);
  assert.equal(page.onmessageerror, existingError);

  stubGlobal(t, 'window', undefined);
  stubGlobal(t, 'self', {});
  assert.throws(() => scope.postMessage('ping'), /no postMessage function/);
});

test('#13379 manifestRegex worker posts match and syntax-error responses through postWorkerMessage', async (t) => {
  const posted: ManifestRegexWorkerResponse[] = [];
  const worker: {
    postMessage: (msg: ManifestRegexWorkerResponse) => void;
    onmessage?: (event: MessageEvent) => void;
  } = {
    postMessage: (msg) => { posted.push(msg); },
  };
  stubGlobal(t, 'window', undefined);
  stubGlobal(t, 'self', worker);

  await import(`./manifestRegex.worker.js?t=${Date.now()}${Math.random()}`);
  assert.equal(typeof worker.onmessage, 'function');

  worker.onmessage!(new MessageEvent('message', { data: { id: 1, pattern: '^IfcWall$', text: 'IfcWall' } }));
  worker.onmessage!(new MessageEvent('message', { data: { id: 2, pattern: '[unclosed', text: 'IfcWall' } }));

  assert.deepEqual(posted[0], { id: 1, matched: true });
  assert.equal(posted[1].id, 2);
  assert.equal('invalidPattern' in posted[1] && posted[1].invalidPattern, true);
});
