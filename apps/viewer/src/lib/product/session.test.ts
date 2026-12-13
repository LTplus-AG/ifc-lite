// SPDX-License-Identifier: MPL-2.0
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PreviewClient, sameStack } from './session.js';

it('#13347 a late reply cannot detach the replacement preview from cancellation', async () => {
  const workers: Worker[] = [];
  let stopped = 0;
  const client = new PreviewClient(() => {
    const worker = Object.assign(Object.create(null), {
      postMessage() {
        /* messages delivered explicitly below */
      },
      terminate() {
        stopped++;
      },
    });
    workers.push(worker);
    return worker;
  });
  const first = client.request(['base'], 'A', 5);
  const second = client.request(['base'], 'B', 2);
  await assert.rejects(first, /Superseded/);
  assert.equal(stopped, 1);
  workers[0].onmessage?.call(
    workers[0],
    new MessageEvent('message', { data: { id: 1, error: 'late error' } }),
  );
  // A stale reply must leave B pending so the next selection cancels it.
  const third = client.request(['base'], 'A', 6);
  workers[1].onmessage?.call(
    workers[1],
    new MessageEvent('message', { data: { id: 3, error: 'check gapOpen failed' } }),
  );
  client.stop();
  await assert.rejects(third, /Superseded/);
  await assert.rejects(second, /Superseded/);
  assert.equal(stopped, 3);
});
it('guards every layer in order and rejects a changed base or trailing layer', () => {
  const stack = ['base', 'one', 'two'];
  assert.ok(sameStack([...stack], stack));
  for (const changed of [undefined, ['other', 'one', 'two'], ['base', 'two', 'one'], [...stack, 'three']]) {
    assert.ok(!sameStack(changed, stack));
  }
});

it('drops a worker that cannot receive an edit and cools down instead of retrying every keystroke', async () => {
  let stopped = 0;
  const client = new PreviewClient(() =>
    Object.assign(Object.create(null), {
      postMessage() {
        throw new Error('Transfer failed');
      },
      terminate() {
        stopped++;
      },
    }),
  );
  await assert.rejects(client.request(['base'], 'A'), /Transfer failed/);
  await assert.rejects(client.request(['base'], 'B'), /cooling down/);
  assert.equal(stopped, 1);
});

it('#13347 a blocked worker constructor cools down before another attempt', async () => {
  let attempts = 0;
  const client = new PreviewClient(() => {
    attempts++;
    throw new Error('Worker blocked');
  });
  await assert.rejects(client.request(['base'], 'A'), /Worker blocked/);
  await assert.rejects(client.request(['base'], 'B'), /cooling down/);
  assert.equal(attempts, 1);
});
