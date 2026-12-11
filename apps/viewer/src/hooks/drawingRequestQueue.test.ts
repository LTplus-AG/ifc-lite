/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import * as drawingQueue from './drawingRequestQueue.js';

const { createDrawingRequestQueue } = drawingQueue;

it('runs a replacement drawing even when the extras dependency never settles (#12992)', { timeout: 1_000 }, async () => {
  const queue = createDrawingRequestQueue();
  const stalledExtras = new Promise<boolean>(() => { /* A stalled shared module load. */ });
  const requests: string[] = [];
  const projection = queue.request(async (isCurrent, signal) => {
    assert.ok(signal, 'the queue must let supersession interrupt a dependency wait');
    requests.push('projection waiting');
    await drawingQueue.waitForDrawingDependency(stalledExtras, signal);
    if (isCurrent()) requests.push('projection published');
  });
  assert.deepEqual(requests, ['projection waiting']);
  const cut = queue.request(async () => { requests.push('cut published'); });
  await Promise.all([projection, cut]);
  assert.deepEqual(requests, ['projection waiting', 'cut published']);
});

it('preserves newer drawing work when the in-flight request fails (#3921)', async () => {
  const queue = createDrawingRequestQueue();
  const events: string[] = [];
  let fail!: (error: Error) => void;
  const blocked = new Promise<void>((_resolve, reject) => { fail = reject; });
  const first = queue.request(async () => { events.push('old-start'); await blocked; });
  const skipped = queue.request(async () => { events.push('superseded'); });
  const newest = queue.request(async isCurrent => {
    assert.equal(isCurrent(), true);
    events.push('newest-complete');
  });
  fail(new Error('old source is no longer readable'));
  await Promise.all([first, skipped, newest]);
  assert.deepEqual(events, ['old-start', 'newest-complete']);
});

it('rejects a failed latest request and accepts a later retry (#3921)', async () => {
  const queue = createDrawingRequestQueue();
  const failure = new Error('current source is unreadable');
  await assert.rejects(queue.request(async () => { throw failure; }), failure);
  let retried = false;
  await queue.request(async isCurrent => { assert.equal(isCurrent(), true); retried = true; });
  assert.equal(retried, true);
});

it('cancels queued work and invalidates the running publication (#3921)', async () => {
  const queue = createDrawingRequestQueue();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const events: string[] = [];
  const running = queue.request(async isCurrent => {
    await blocked;
    if (isCurrent()) events.push('published');
  });
  const pending = queue.request(async () => { events.push('queued'); });
  queue.cancel();
  release();
  await Promise.all([running, pending]);
  assert.deepEqual(events, []);
});

it('invalidates an in-flight run when cancel() is called with nothing queued after it', async () => {
  const queue = createDrawingRequestQueue();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let currentAtPublish: boolean | undefined;
  const running = queue.request(async isCurrent => {
    await blocked;
    currentAtPublish = isCurrent();
  });
  queue.cancel();
  release();
  await running;
  assert.equal(currentAtPublish, false);
});

it('is busy from the request until the cut has finished (#9026 item 19)', async () => {
  const queue = createDrawingRequestQueue();
  assert.equal(queue.busy(), false);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const running = queue.request(async () => { await blocked; });
  assert.equal(queue.busy(), true);
  release();
  await running;
  assert.equal(queue.busy(), false);
});

it('ends each chain of requests exactly once, through its newest request (D1/D4, #9488)', async () => {
  const queue = createDrawingRequestQueue();
  const ended: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const running = queue.request(async () => { await blocked; }, cancelled => ended.push(`a:${cancelled}`));
  const queued = queue.request(async () => {}, cancelled => ended.push(`b:${cancelled}`));
  assert.deepEqual([...ended], [], 'superseding hands the ending on; it is not an ending');
  queue.cancel();
  queue.cancel();
  assert.deepEqual([...ended], ['b:true'], 'the newest request owns the cancel, once');
  release();
  await Promise.all([running, queued]);
  assert.deepEqual([...ended], ['b:true'], 'the abandoned run finishing is not a second ending');
  await queue.request(async () => {}, cancelled => ended.push(`c:${cancelled}`));
  queue.cancel();
  assert.deepEqual([...ended], ['b:true', 'c:false'], 'a current run ends its own chain; a later cancel has nothing to end');
});

it('ends a request dropped behind an already-cancelled run (#9488 review)', async () => {
  const queue = createDrawingRequestQueue();
  const ended: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const abandoned = queue.request(async () => { await blocked; }, cancelled => ended.push(`a:${cancelled}`));
  queue.cancel();
  let droppedRan = false;
  const dropped = queue.request(async () => { droppedRan = true; }, cancelled => ended.push(`b:${cancelled}`));
  queue.cancel();
  release();
  await Promise.all([abandoned, dropped]);
  assert.equal(droppedRan, false, 'the dropped request never ran');
  assert.deepEqual([...ended], ['a:true', 'b:true'], 'every chain ended exactly once, including the dropped one');
});

it('ends a failing current run as finished, and still rejects its callers (#9488)', async () => {
  const queue = createDrawingRequestQueue();
  const ended: boolean[] = [];
  const failure = new Error('cut failed');
  await assert.rejects(queue.request(async () => { throw failure; }, cancelled => ended.push(cancelled)), failure);
  assert.deepEqual([...ended], [false]);
});
