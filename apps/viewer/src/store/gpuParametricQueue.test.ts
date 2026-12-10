/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  discardGpuParametricBlobs,
  enqueueGpuParametricBlobs,
  getGpuParametricEntityIds,
  gpuParametricGeneration,
  gpuParametricModelGeneration,
  gpuParametricRevision,
  hasPendingGpuParametricBlobs,
  hasRetainedGpuParametricBlobs,
  markGpuParametricInFlight,
  noteGpuParametricDrained,
  replayRetainedGpuParametricBlobs,
  requeueGpuParametricBlobs,
  resetGpuParametricForPrimaryLoad,
  subscribeGpuParametricBlobs,
  takePendingGpuParametricBlobs,
} from './gpuParametricQueue.js';

describe('gpuParametricQueue', () => {
  afterEach(() => {
    discardGpuParametricBlobs();
  });

  it('enqueues, drains, tracks in-flight/revisions/entityIds, and fences stale generations on reset', () => {
    const events: Array<{ kind: string; modelId?: string }> = [];
    const off = subscribeGpuParametricBlobs((e) => events.push(e));
    try {
      const gen0 = gpuParametricGeneration();
      const b1 = new ArrayBuffer(16);
      const b2 = new ArrayBuffer(20);
      enqueueGpuParametricBlobs('m1', [b1, b2], gen0);
      assert.equal(hasPendingGpuParametricBlobs(), true);
      assert.equal(hasPendingGpuParametricBlobs('m1'), true);
      assert.equal(hasPendingGpuParametricBlobs('m2'), false);
      assert.equal(hasRetainedGpuParametricBlobs('m1'), true);
      assert.deepEqual(events, [{ kind: 'enqueued', modelId: 'm1' }]);

      const taken = takePendingGpuParametricBlobs();
      assert.equal(taken.length, 2);
      assert.equal(hasPendingGpuParametricBlobs(), false);

      markGpuParametricInFlight('m1', 1);
      assert.equal(hasPendingGpuParametricBlobs(), true);
      assert.equal(hasPendingGpuParametricBlobs('m1'), true);
      markGpuParametricInFlight('m1', -1);
      assert.equal(hasPendingGpuParametricBlobs('m1'), false);

      const revBefore = gpuParametricRevision('m1');
      noteGpuParametricDrained('m1', [101, 102]);
      assert.equal(gpuParametricRevision('m1'), revBefore + 1);
      assert.deepEqual([...(getGpuParametricEntityIds('m1') ?? [])], [101, 102]);
      assert.deepEqual(events[events.length - 1], { kind: 'drained', modelId: 'm1' });

      requeueGpuParametricBlobs(taken.slice(0, 1));
      assert.equal(hasPendingGpuParametricBlobs(), true);

      const removedModels: number[] = [];
      resetGpuParametricForPrimaryLoad({
        getGpuTessellatedBatches: () => [{ modelIndices: [0] }, { modelIndices: [2] }],
        removeGpuTessellatedModel: (idx) => { removedModels.push(idx); return true; },
      });
      assert.deepEqual(removedModels, [0, 2]);
      assert.equal(hasPendingGpuParametricBlobs(), false);
      assert.equal(hasRetainedGpuParametricBlobs(), false);
      assert.equal(getGpuParametricEntityIds('m1'), undefined);
      assert.ok(gpuParametricGeneration() > gen0);

      // Stale enqueue from gen0 is ignored.
      enqueueGpuParametricBlobs('m1', [b1], gen0);
      assert.equal(hasPendingGpuParametricBlobs(), false);
      assert.equal(hasRetainedGpuParametricBlobs(), false);
    } finally {
      off();
    }
  });

  it('replays retained blobs only for live models on device recovery and discards per model', () => {
    const gen = gpuParametricGeneration();
    const b1 = new ArrayBuffer(12);
    const b2 = new ArrayBuffer(12);
    enqueueGpuParametricBlobs('m1', [b1], gen);
    enqueueGpuParametricBlobs('m2', [b2], gen);
    takePendingGpuParametricBlobs();

    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1'])), 1);
    const replayed = takePendingGpuParametricBlobs();
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0]!.modelId, 'm1');
    assert.equal(replayed[0]!.bytes, b1);

    const m1GenBefore = gpuParametricModelGeneration('m1');
    discardGpuParametricBlobs('m1');
    assert.equal(gpuParametricModelGeneration('m1'), m1GenBefore + 1);
    assert.equal(hasRetainedGpuParametricBlobs('m1'), false);
    assert.equal(hasRetainedGpuParametricBlobs('m2'), true);
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1', 'm2'])), 1);

    // Late enqueue carrying the pre-removal model generation is fenced out.
    enqueueGpuParametricBlobs('m1', [b1], gen, m1GenBefore);
    assert.equal(hasRetainedGpuParametricBlobs('m1'), false);
    assert.equal(hasPendingGpuParametricBlobs('m1'), false);
    // Re-enqueuing with the current model generation captures it on PendingGpuParametricBlob.
    const currentM1Gen = gpuParametricModelGeneration('m1');
    enqueueGpuParametricBlobs('m1', [b1], gen, currentM1Gen);
    const fresh = takePendingGpuParametricBlobs().filter((b) => b.modelId === 'm1');
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]!.modelGeneration, currentM1Gen);
  });
});
