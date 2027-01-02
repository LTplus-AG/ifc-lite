/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import {
  discardGpuParametricBlobs,
  enqueueGpuParametricBlobs,
  gpuParametricGeneration,
  gpuParametricModelGeneration,
  hasPendingGpuParametricBlobs,
  markGpuParametricInFlight,
  replayRetainedGpuParametricBlobs,
  requeueGpuParametricBlobs,
  takePendingGpuParametricBlobs,
} from './gpuParametricQueue.js';

afterEach(() => discardGpuParametricBlobs());

it('answers per-model queries without rescanning queued descriptors (#15259)', () => {
  let reads = 0;
  const ids = Array.from({ length: 64 }, (_, i) => `model-${i}`);
  const blobs = ids.map((id) => ({
    get modelId() {
      reads++;
      return id;
    },
    bytes: new ArrayBuffer(1),
    modelGeneration: gpuParametricModelGeneration(id),
  }));
  requeueGpuParametricBlobs(blobs);
  reads = 0;
  const hits = ids.map((id) => hasPendingGpuParametricBlobs(id));
  const misses = ids.map((id) => hasPendingGpuParametricBlobs(`absent-${id}`));
  const queryReads = reads;
  assert.deepEqual(hits, ids.map(() => true));
  assert.deepEqual(misses, ids.map(() => false));
  const taken = takePendingGpuParametricBlobs();
  assert.equal(taken.length, blobs.length);
  taken.forEach((blob, i) => assert.equal(blob, blobs[i]));
  assert.equal(hasPendingGpuParametricBlobs(), false);
  assert.ok(ids.every((id) => !hasPendingGpuParametricBlobs(id)));
  assert.equal(queryReads, 0);
});

it('preserves order, duplicates and independent replay and in-flight membership (#15259)', () => {
  const generation = gpuParametricGeneration();
  const shared = new ArrayBuffer(1);
  const other = new ArrayBuffer(2);
  const membership = () => ['a', 'b', 'c'].map((id) => hasPendingGpuParametricBlobs(id));
  enqueueGpuParametricBlobs('a', [shared, shared], generation);
  enqueueGpuParametricBlobs('b', [shared], generation);
  enqueueGpuParametricBlobs('c', [], generation);
  assert.deepEqual(membership(), [true, true, false]);
  const first = takePendingGpuParametricBlobs();
  assert.deepEqual(first.map((blob) => blob.modelId), ['a', 'a', 'b']);
  assert.deepEqual(membership(), [false, false, false]);

  enqueueGpuParametricBlobs('c', [other], generation);
  requeueGpuParametricBlobs([...first, ...first]);
  assert.deepEqual(membership(), [true, true, true]);
  const restored = takePendingGpuParametricBlobs();
  assert.deepEqual(restored.map((blob) => blob.modelId), ['a', 'b', 'c']);
  assert.equal(restored[0], first[0]);
  assert.equal(restored[1], first[2]);
  assert.equal(restored[2].bytes, other);

  markGpuParametricInFlight('c', 1);
  assert.deepEqual(membership(), [false, false, true]);
  assert.equal(replayRetainedGpuParametricBlobs(new Set(['a', 'b'])), 2);
  assert.equal(replayRetainedGpuParametricBlobs(new Set(['a', 'b'])), 0);
  assert.deepEqual(membership(), [true, true, true]);
  discardGpuParametricBlobs('a');
  enqueueGpuParametricBlobs('a', [other], generation, first[0].modelGeneration);
  markGpuParametricInFlight('c', -1);
  assert.deepEqual(membership(), [false, true, false]);
  discardGpuParametricBlobs();
  enqueueGpuParametricBlobs('b', [other], generation);
  assert.deepEqual(membership(), [false, false, false]);
  assert.equal(hasPendingGpuParametricBlobs(), false);
});

it('tracks membership only for blobs actually pushed during enqueue (#15259)', () => {
  const generation = gpuParametricGeneration();

  const emptyIterator: ArrayBuffer[] = [new ArrayBuffer(1)];
  Object.defineProperty(emptyIterator, Symbol.iterator, {
    value: function* () {},
  });
  enqueueGpuParametricBlobs('empty-iter', emptyIterator, generation);
  assert.equal(hasPendingGpuParametricBlobs('empty-iter'), false);
  assert.equal(hasPendingGpuParametricBlobs(), false);
  assert.deepEqual(takePendingGpuParametricBlobs(), []);

  const firstThrow = new Array<ArrayBuffer>(1);
  Object.defineProperty(firstThrow, 0, {
    enumerable: true,
    get() {
      throw new Error('fail-first');
    },
  });
  assert.throws(() => enqueueGpuParametricBlobs('fail-first', firstThrow, generation), /fail-first/);
  assert.equal(hasPendingGpuParametricBlobs('fail-first'), false);
  assert.equal(hasPendingGpuParametricBlobs(), false);

  const partial = new Array<ArrayBuffer>(2);
  partial[0] = new ArrayBuffer(4);
  Object.defineProperty(partial, 1, {
    enumerable: true,
    get() {
      throw new Error('fail-second');
    },
  });
  assert.throws(() => enqueueGpuParametricBlobs('partial', partial, generation), /fail-second/);
  assert.equal(hasPendingGpuParametricBlobs('partial'), true);
  assert.equal(hasPendingGpuParametricBlobs(), true);
  const taken = takePendingGpuParametricBlobs();
  assert.equal(taken.length, 1);
  assert.equal(taken[0].modelId, 'partial');
  assert.equal(taken[0].bytes, partial[0]);
  assert.equal(hasPendingGpuParametricBlobs('partial'), false);
  assert.equal(hasPendingGpuParametricBlobs(), false);
});
